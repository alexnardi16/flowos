import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2.57.4';
import {
  ApiError, applyCreateDefaults, CAPTURE_DEFAULTS, fromRow, hasScope,
  isAgentTokenFormat, isUuid, mergePatch,
  nextOccurrence, parseListQuery, sha256Hex, summarizeSyncTrigger, TIMING_RULES, toRow,
  validateCommitment,
  type AgentScope, type CommitmentRow,
} from './core.ts';

// Agent API: direct, token-authenticated access to one user's FlowOS
// commitments with the full Commitment field set, so an external agent does
// not have to go through Google Calendar/Tasks. Deploy with --no-verify-jwt:
// authentication is the personal agent token (private.agent_tokens, SHA-256
// hash only), not a Supabase user JWT. The service role key stays inside
// this function and every query is filtered by the token's user_id.
// See docs/AGENT_API.md.

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, idempotency-key',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fail = (status: number, code: string, message: string, details?: unknown) =>
  json({ error: { code, message, ...(details !== undefined ? { details } : {}) } }, status);

const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const googleClientId = Deno.env.get('GOOGLE_CLIENT_ID') ?? '';
const googleClientSecret = Deno.env.get('GOOGLE_CLIENT_SECRET') ?? '';
const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
const now = () => new Date().toISOString();
const newId = () => crypto.randomUUID();

interface AgentToken {
  id: string;
  user_id: string;
  scopes: string[];
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
}

async function authenticate(req: Request): Promise<AgentToken> {
  const header = req.headers.get('Authorization') ?? '';
  const token = header.replace(/^Bearer\s+/i, '');
  if (!isAgentTokenFormat(token)) {
    throw new ApiError(401, 'unauthorized', 'Missing or malformed agent token');
  }
  const { data, error } = await admin.schema('private').from('agent_tokens')
    .select('id,user_id,scopes,expires_at,revoked_at,last_used_at')
    .eq('token_hash', await sha256Hex(token))
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError(401, 'unauthorized', 'Unknown agent token');
  const row = data as AgentToken;
  if (row.revoked_at) throw new ApiError(401, 'unauthorized', 'Agent token has been revoked');
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    throw new ApiError(401, 'unauthorized', 'Agent token has expired');
  }
  // Throttled usage stamp; never block the request on it.
  if (!row.last_used_at || Date.now() - new Date(row.last_used_at).getTime() > 5 * 60 * 1000) {
    admin.schema('private').from('agent_tokens')
      .update({ last_used_at: now() }).eq('id', row.id)
      .then(({ error: stampError }) => {
        if (stampError) console.error(JSON.stringify({ event: 'agent-token-stamp-failed' }));
      });
  }
  return row;
}

function requireScope(token: AgentToken, scope: AgentScope) {
  if (!hasScope(token.scopes, scope)) {
    throw new ApiError(403, 'forbidden', `Agent token lacks the ${scope} scope`);
  }
}

async function readJsonBody(req: Request): Promise<unknown> {
  const length = Number(req.headers.get('Content-Length') ?? 0);
  if (length > 65536) throw new ApiError(413, 'payload_too_large', 'Request body exceeds 64 KiB');
  const text = await req.text();
  if (text.length > 65536) throw new ApiError(413, 'payload_too_large', 'Request body exceeds 64 KiB');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, 'validation_error', 'Request body must be valid JSON');
  }
}

async function loadRow(userId: string, id: string, includeDeleted = false): Promise<CommitmentRow> {
  let query = admin.from('commitments').select('*').eq('id', id).eq('user_id', userId);
  if (!includeDeleted) query = query.is('deleted_at', null);
  const { data, error } = await query.maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError(404, 'not_found', 'Commitment not found');
  return data as CommitmentRow;
}

async function saveRow(row: CommitmentRow, userId: string): Promise<CommitmentRow> {
  const { data, error } = await admin.from('commitments')
    .update(row).eq('id', row.id as string).eq('user_id', userId)
    .select('*').maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError(404, 'not_found', 'Commitment not found');
  return data as CommitmentRow;
}

/** After every successful agent write: push pending changes to Google, then
 * wake the phone with a silent push so FlowOS, its widgets and reminders
 * refresh without opening the app. Runs server-side through
 * google-sync-worker with the internal key; never throws, so a sync failure
 * cannot fail a FlowOS write that already happened. */
async function triggerSync(userId: string) {
  try {
    const key = Deno.env.get('FLOWOS_SYNC_INTERNAL_KEY')
      ?? (await admin.rpc('get_flowos_sync_internal_key')).data ?? '';
    if (!key) {
      return { triggered: false, googlePushed: 0, googleFailed: 0, phoneNotified: 0,
        error: 'Missing internal sync key' };
    }
    const response = await fetch(`${supabaseUrl}/functions/v1/google-sync-worker`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-flowos-internal-key': key },
      body: JSON.stringify({ action: 'push-pending', userId }),
      signal: AbortSignal.timeout(25000),
    });
    const payload = await response.json().catch(() => null);
    return summarizeSyncTrigger(response.status, payload);
  } catch (error) {
    console.error(JSON.stringify({ event: 'agent-sync-trigger-failed',
      message: error instanceof Error ? error.message : 'Unknown error' }));
    return { triggered: false, googlePushed: 0, googleFailed: 0, phoneNotified: 0,
      error: error instanceof Error ? error.message : 'Sync trigger failed' };
  }
}

/** Trigger sync, then reload rows so the reply shows the synced state. */
async function syncAndReload(userId: string, ids: string[], includeDeleted = false) {
  const sync = await triggerSync(userId);
  const rows: CommitmentRow[] = [];
  for (const id of ids) {
    try { rows.push(await loadRow(userId, id, includeDeleted)); }
    catch { /* row may have been hard-deleted by the Google push */ }
  }
  return { sync, rows };
}

/** The user's default Google destinations, as the capture form picks them:
 * the selected, writable calendar/list flagged is_default, else the first
 * selected writable one. */
async function defaultDestinations(userId: string) {
  const [{ data: calendars, error: calError }, { data: lists, error: listError }] = await Promise.all([
    admin.from('google_calendars')
      .select('google_calendar_id,access_role,is_default')
      .eq('user_id', userId).eq('selected', true).is('deleted_at', null)
      .in('access_role', ['owner', 'writer']),
    admin.from('google_task_lists')
      .select('google_task_list_id,is_default')
      .eq('user_id', userId).eq('selected', true).is('deleted_at', null),
  ]);
  if (calError) throw calError;
  if (listError) throw listError;
  const calendar = (calendars ?? []).find((row) => row.is_default) ?? (calendars ?? [])[0];
  const list = (lists ?? []).find((row) => row.is_default) ?? (lists ?? [])[0];
  return {
    googleCalendarId: (calendar?.google_calendar_id as string) ?? null,
    googleTaskListId: (list?.google_task_list_id as string) ?? null,
  };
}

async function getDefaults(token: AgentToken) {
  requireScope(token, 'commitments:read');
  return json({
    defaults: CAPTURE_DEFAULTS,
    timingRules: TIMING_RULES,
    destinations: await defaultDestinations(token.user_id),
  });
}

async function listCommitments(req: Request, token: AgentToken) {
  requireScope(token, 'commitments:read');
  const query = parseListQuery(new URL(req.url).searchParams);
  let builder = admin.from('commitments').select('*', { count: 'exact' }).eq('user_id', token.user_id);
  if (!query.includeDeleted) builder = builder.is('deleted_at', null);
  if (query.kind) builder = builder.eq('kind', query.kind);
  if (query.status) builder = builder.eq('status', query.status);
  if (query.q) builder = builder.ilike('title', `%${query.q.replace(/[%_\\]/g, '\\$&')}%`);
  // Date window matches either the scheduled start or the deadline; items
  // with neither date are excluded whenever a bound is given.
  if (query.from) builder = builder.or(`starts_at.gte.${query.from},deadline_at.gte.${query.from}`);
  if (query.to) builder = builder.or(`starts_at.lte.${query.to},deadline_at.lte.${query.to}`);
  const { data, error, count } = await builder
    .order('starts_at', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true })
    .range(query.offset, query.offset + query.limit - 1);
  if (error) throw error;
  return json({
    commitments: (data ?? []).map((row) => fromRow(row as CommitmentRow)),
    total: count ?? (data ?? []).length,
    limit: query.limit,
    offset: query.offset,
  });
}

async function createCommitment(req: Request, token: AgentToken) {
  requireScope(token, 'commitments:write');
  const body = await readJsonBody(req);
  const item = validateCommitment(applyCreateDefaults(body, newId), newId);
  // Destination default only when the field was omitted entirely; an
  // explicit null means "no Google destination".
  const bodyRecord = (typeof body === 'object' && body !== null && !Array.isArray(body))
    ? body as Record<string, unknown> : {};
  if (item.kind === 'event' && !('googleCalendarId' in bodyRecord)) {
    item.googleCalendarId = (await defaultDestinations(token.user_id)).googleCalendarId ?? undefined;
  }
  if (item.kind === 'task' && !('googleTaskListId' in bodyRecord)) {
    item.googleTaskListId = (await defaultDestinations(token.user_id)).googleTaskListId ?? undefined;
  }

  const idempotencyKey = req.headers.get('Idempotency-Key');
  let requestHash: string | null = null;
  if (idempotencyKey !== null) {
    if (!idempotencyKey.trim() || idempotencyKey.length > 200) {
      throw new ApiError(400, 'validation_error', 'Idempotency-Key must be 1 to 200 characters');
    }
    requestHash = await sha256Hex(JSON.stringify(body));
    const { data: seen, error: seenError } = await admin.schema('private')
      .from('agent_idempotency_keys')
      .select('commitment_id,request_hash')
      .eq('token_id', token.id).eq('idempotency_key', idempotencyKey)
      .maybeSingle();
    if (seenError) throw seenError;
    if (seen) {
      if (seen.request_hash !== requestHash) {
        throw new ApiError(409, 'conflict', 'Idempotency-Key was already used with a different body');
      }
      const existing = await loadRow(token.user_id, seen.commitment_id as string, true);
      const { sync, rows } = await syncAndReload(token.user_id, [existing.id as string]);
      return json({ commitment: fromRow(rows[0] ?? existing), idempotentReplay: true, sync });
    }
  }

  const row = toRow(item, token.user_id);
  const { data, error } = await admin.from('commitments').insert(row).select('*').maybeSingle();
  if (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new ApiError(409, 'conflict', 'A commitment with this id already exists');
    }
    throw error;
  }
  if (!data) throw new Error('Insert returned no row');

  if (idempotencyKey !== null && requestHash !== null) {
    const { error: keyError } = await admin.schema('private').from('agent_idempotency_keys')
      .insert({
        token_id: token.id,
        idempotency_key: idempotencyKey,
        commitment_id: item.id,
        request_hash: requestHash,
      });
    if (keyError) {
      // Lost a race with a concurrent retry: drop our duplicate and replay
      // the winner instead of leaving two commitments behind.
      const { data: winner } = await admin.schema('private').from('agent_idempotency_keys')
        .select('commitment_id,request_hash')
        .eq('token_id', token.id).eq('idempotency_key', idempotencyKey)
        .maybeSingle();
      await admin.from('commitments').delete().eq('id', item.id).eq('user_id', token.user_id);
      if (winner && winner.request_hash === requestHash) {
        const existing = await loadRow(token.user_id, winner.commitment_id as string, true);
        const { sync, rows } = await syncAndReload(token.user_id, [existing.id as string]);
        return json({ commitment: fromRow(rows[0] ?? existing), idempotentReplay: true, sync });
      }
      throw new ApiError(409, 'conflict', 'Idempotency-Key was already used with a different body');
    }
  }
  const { sync, rows } = await syncAndReload(token.user_id, [item.id]);
  return json({ commitment: fromRow(rows[0] ?? (data as CommitmentRow)), sync }, 201);
}

function guardLinkedItem(current: CommitmentRow, patch: Record<string, unknown>) {
  if (!current.external_id) return;
  const item = fromRow(current);
  if (patch.kind !== undefined && patch.kind !== item.kind) {
    throw new ApiError(400, 'validation_error', 'kind cannot change on a Google-linked commitment');
  }
  if (patch.googleCalendarId !== undefined && patch.googleCalendarId !== (item.googleCalendarId ?? null)) {
    throw new ApiError(400, 'validation_error', 'googleCalendarId cannot change on a Google-linked commitment');
  }
  if (patch.googleTaskListId !== undefined && patch.googleTaskListId !== (item.googleTaskListId ?? null)) {
    throw new ApiError(400, 'validation_error', 'googleTaskListId cannot change on a Google-linked commitment');
  }
}

async function patchCommitment(req: Request, token: AgentToken, id: string) {
  requireScope(token, 'commitments:write');
  const body = await readJsonBody(req);
  const current = await loadRow(token.user_id, id);
  if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
    guardLinkedItem(current, body as Record<string, unknown>);
  }
  const merged = mergePatch(fromRow(current), body, newId);
  const saved = await saveRow(toRow(merged, token.user_id, current), token.user_id);
  const { sync, rows } = await syncAndReload(token.user_id, [id]);
  return json({ commitment: fromRow(rows[0] ?? saved), sync });
}

async function completeCommitment(token: AgentToken, id: string) {
  requireScope(token, 'commitments:write');
  const current = await loadRow(token.user_id, id);
  const item = fromRow(current);
  if (item.status === 'done') return json({ commitment: item, nextOccurrence: null });
  const completed = { ...item, status: 'done' as const, completedAt: now() };
  const saved = await saveRow(toRow(completed, token.user_id, current), token.user_id);

  let next = null;
  if (completed.kind === 'task' && completed.recurrenceRule) {
    const { data: siblings, error } = await admin.from('commitments')
      .select('*').eq('user_id', token.user_id).is('deleted_at', null)
      .neq('status', 'completed').limit(1000);
    if (error) throw error;
    const candidate = nextOccurrence(
      completed,
      (siblings ?? []).map((row) => fromRow(row as CommitmentRow)),
      newId,
    );
    if (candidate) {
      const { data: inserted, error: insertError } = await admin.from('commitments')
        .insert(toRow(candidate, token.user_id)).select('*').maybeSingle();
      if (insertError) throw insertError;
      if (inserted) next = fromRow(inserted as CommitmentRow);
    }
  }
  const ids = next ? [id, next.id] : [id];
  const { sync, rows } = await syncAndReload(token.user_id, ids);
  const byId = new Map(rows.map((row) => [row.id as string, row]));
  return json({
    commitment: fromRow(byId.get(id) ?? saved),
    nextOccurrence: next ? (byId.has(next.id) ? fromRow(byId.get(next.id) as CommitmentRow) : next) : null,
    sync,
  });
}

async function reopenCommitment(token: AgentToken, id: string) {
  requireScope(token, 'commitments:write');
  const current = await loadRow(token.user_id, id);
  const item = fromRow(current);
  if (item.status !== 'done') return json({ commitment: item });
  const reopened = {
    ...item,
    status: item.kind === 'event' ? ('scheduled' as const) : ('active' as const),
    completedAt: undefined,
    reminderDismissedAt: undefined,
    resolutionPending: false,
  };
  const row = toRow(reopened, token.user_id, current);
  row.resolution_pending = false;
  const saved = await saveRow(row, token.user_id);
  const { sync, rows } = await syncAndReload(token.user_id, [id]);
  return json({ commitment: fromRow(rows[0] ?? saved), sync });
}

async function googleAccessToken(userId: string): Promise<string> {
  const { data, error } = await admin.schema('private').from('google_oauth_tokens')
    .select('*').eq('user_id', userId).maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError(409, 'conflict', 'Google account is not connected in FlowOS');
  if (!data.expires_at || new Date(data.expires_at).getTime() > Date.now() + 60000) {
    return data.access_token as string;
  }
  if (!data.refresh_token || !googleClientId || !googleClientSecret) {
    throw new ApiError(409, 'conflict', 'Google authorization expired; reconnect Google in FlowOS');
  }
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: googleClientId,
      client_secret: googleClientSecret,
      refresh_token: data.refresh_token as string,
      grant_type: 'refresh_token',
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) {
    throw new ApiError(502, 'google_error', 'Could not refresh the Google access token');
  }
  await admin.schema('private').from('google_oauth_tokens').update({
    access_token: payload.access_token,
    expires_at: new Date(Date.now() + (payload.expires_in ?? 3600) * 1000).toISOString(),
    updated_at: now(),
  }).eq('user_id', userId);
  return payload.access_token as string;
}

async function deleteOnGoogle(userId: string, row: CommitmentRow) {
  const accessToken = await googleAccessToken(userId);
  const endpoint = row.external_resource_type === 'calendar_event'
    ? `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(row.google_calendar_id as string)}/events/${encodeURIComponent(row.external_id as string)}`
    : `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(row.google_task_list_id as string)}/tasks/${encodeURIComponent(row.external_id as string)}`;
  const response = await fetch(endpoint, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok && response.status !== 404 && response.status !== 410) {
    throw new ApiError(502, 'google_error', `Google delete failed with HTTP ${response.status}`);
  }
}

async function deleteCommitment(req: Request, token: AgentToken, id: string) {
  requireScope(token, 'commitments:delete');
  const scope = new URL(req.url).searchParams.get('scope') ?? 'flowos';
  if (scope !== 'flowos' && scope !== 'google') {
    throw new ApiError(400, 'validation_error', 'scope must be flowos or google');
  }
  const current = await loadRow(token.user_id, id);
  let googleDeleted = false;
  if (scope === 'google' && current.external_id) {
    // Delete remotely first: on failure nothing changes locally.
    await deleteOnGoogle(token.user_id, current);
    googleDeleted = true;
  }
  // scope=flowos mirrors hide-from-flowos: soft delete, sync settled, the
  // tombstone (deleted_at + last_sync_origin=flowos) stops Google re-import.
  const { data, error } = await admin.from('commitments').update({
    deleted_at: now(),
    last_sync_origin: 'flowos',
    sync_status: 'synced',
    sync_error: null,
    updated_at: now(),
  }).eq('id', id).eq('user_id', token.user_id).select('*').maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError(404, 'not_found', 'Commitment not found');
  const { sync, rows } = await syncAndReload(token.user_id, [id], true);
  return json({ commitment: fromRow(rows[0] ?? (data as CommitmentRow)), scope, googleDeleted, sync });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    if (!supabaseUrl || !serviceKey) {
      return fail(500, 'server_error', 'Agent API is not configured');
    }
    const segments = new URL(req.url).pathname.split('/').filter(Boolean);
    if (segments[segments.length - 1] === 'defaults') {
      if (req.method !== 'GET') return fail(405, 'method_not_allowed', `${req.method} is not supported on /defaults`);
      return await getDefaults(await authenticate(req));
    }
    const at = segments.lastIndexOf('commitments');
    const rest = at >= 0 ? segments.slice(at + 1) : null;
    if (!rest || rest.length > 2) return fail(404, 'not_found', 'Route not found');

    const token = await authenticate(req);

    if (rest.length === 0) {
      if (req.method === 'GET') return await listCommitments(req, token);
      if (req.method === 'POST') return await createCommitment(req, token);
      return fail(405, 'method_not_allowed', `${req.method} is not supported on /commitments`);
    }
    const [id, action] = rest;
    if (!isUuid(id)) return fail(404, 'not_found', 'Commitment not found');
    if (rest.length === 1) {
      if (req.method === 'GET') {
        requireScope(token, 'commitments:read');
        const includeDeleted = new URL(req.url).searchParams.get('includeDeleted') === 'true';
        return json({ commitment: fromRow(await loadRow(token.user_id, id, includeDeleted)) });
      }
      if (req.method === 'PATCH') return await patchCommitment(req, token, id);
      if (req.method === 'DELETE') return await deleteCommitment(req, token, id);
      return fail(405, 'method_not_allowed', `${req.method} is not supported on /commitments/:id`);
    }
    if (req.method === 'POST' && action === 'complete') return await completeCommitment(token, id);
    if (req.method === 'POST' && action === 'reopen') return await reopenCommitment(token, id);
    return fail(404, 'not_found', 'Route not found');
  } catch (error) {
    if (error instanceof ApiError) return fail(error.status, error.code, error.message, error.details);
    console.error(JSON.stringify({
      event: 'agent-api-error',
      message: error instanceof Error ? error.message : 'Unknown error',
    }));
    return fail(500, 'server_error', 'Internal error');
  }
});
