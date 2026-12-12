// Pure validation + Commitment <-> commitments row mapping for the agent API.
// No Deno or Supabase imports here so tests/agentApi.test.cjs can compile and
// exercise this file under Node. The mapping mirrors lib/commitmentsRepository.ts
// (toRow/fromRow); keep the two in sync when fields change.
import type { Commitment, RecurrenceRule } from '../../../types/index.ts';

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const bad = (message: string, details?: unknown) => new ApiError(400, 'validation_error', message, details);

export const AGENT_SCOPES = ['commitments:read', 'commitments:write', 'commitments:delete'] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

export function hasScope(scopes: unknown, needed: AgentScope): boolean {
  return Array.isArray(scopes) && scopes.includes(needed);
}

/** Personal agent tokens: `flowos_agent_` + base64url of at least 32 random bytes. */
export function isAgentTokenFormat(token: unknown): token is string {
  return typeof token === 'string' && /^flowos_agent_[A-Za-z0-9_-]{43,}$/.test(token);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Fields a client may write. Everything else on Commitment is server-managed
// (externalId, syncStatus, ...) and rejected so sync state cannot be spoofed.
const WRITABLE = new Set([
  'title', 'description', 'notes', 'location', 'link', 'kind', 'status',
  'durationMinutes', 'priority', 'energy', 'context', 'dueAt', 'scheduledAt',
  'fixed', 'allDay', 'outcome', 'confidence', 'googleCalendarId',
  'googleTaskListId', 'recurrenceRule', 'recurrenceSeriesId',
  'recurrenceSeriesEndAt', 'reminders', 'reminderDismissedAt', 'completedAt',
  'dailyCompletedDates',
]);
const REQUIRED = new Set(['title', 'kind', 'status', 'durationMinutes', 'energy', 'context', 'confidence']);
const KINDS = new Set(['task', 'event']);
const STATUSES = new Set(['active', 'waiting', 'scheduled', 'blocked', 'someday', 'done']);
const ENERGIES = new Set(['low', 'medium', 'high']);
const FREQUENCIES = new Set(['daily', 'weekly', 'monthly', 'yearly']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * Canonical creation defaults: exactly the capture form's reset() values in
 * app/(tabs)/capture.tsx (the main creation path). Other paths differ today
 * (voice: 60 minutes, no reminders, allDay false; widget quick add: 30
 * minutes; fromRow fallbacks: 30/medium/'generale'/0.5) - see
 * docs/AGENT_API.md. lib/commitmentDefaults.ts holds the same constants for
 * the app and tests/agentApi.test.cjs pins the two copies together.
 */
export const CAPTURE_DEFAULTS = {
  task: {
    kind: 'task', status: 'active', allDay: true, durationMinutes: 1440,
    energy: 'medium', context: 'Google Tasks', fixed: false, confidence: 1,
    reminderMinutesBefore: [0],
  },
  event: {
    kind: 'event', status: 'scheduled', allDay: false, durationMinutes: 60,
    energy: 'medium', context: 'Calendario', fixed: true, confidence: 1,
    reminderMinutesBefore: [0],
  },
} as const;

/**
 * Timing rule (confirmed by Alex): a date with a time means a timed item
 * with a 60-minute default duration, for tasks and events alike; a date
 * without a time means all-day with a 1440-minute duration. Explicit
 * allDay/durationMinutes always win over this rule.
 */
export const TIMING_RULES = {
  taskWithTime: { allDay: false, durationMinutes: 60 },
  taskDateOnly: { allDay: true, durationMinutes: 1440 },
  eventWithTime: { allDay: false, durationMinutes: 60 },
  eventDateOnly: { allDay: true, durationMinutes: 1440 },
} as const;

function hasTimeComponent(value: unknown): boolean | null {
  if (typeof value !== 'string') return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const match = value.match(/T(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  return match[1] !== '00' || match[2] !== '00' || (match[3] ?? '00') !== '00';
}

/** Fills only absent fields with the capture-form defaults (create path). */
export function applyCreateDefaults(input: unknown, newId: () => string): unknown {
  if (!isRecord(input)) return input;
  const kind = input.kind === 'event' ? 'event' : 'task';
  const defaults = CAPTURE_DEFAULTS[kind];
  const filled: Record<string, unknown> = { ...input };
  const fill = (key: string, value: unknown) => {
    if (!(key in filled)) filled[key] = value;
  };
  fill('kind', defaults.kind);
  fill('status', defaults.status);
  fill('energy', defaults.energy);
  fill('context', defaults.context);
  fill('fixed', defaults.fixed);
  fill('confidence', defaults.confidence);
  const timed = hasTimeComponent(input.scheduledAt) ?? hasTimeComponent(input.dueAt);
  if (!('allDay' in filled)) {
    filled.allDay = timed === null ? defaults.allDay : !timed;
  }
  if (!('durationMinutes' in filled)) {
    filled.durationMinutes = timed === null
      ? defaults.durationMinutes
      : timed ? 60 : 1440;
    if (filled.allDay === true && timed === true) filled.durationMinutes = 1440;
    if (filled.allDay === false && timed === false) filled.durationMinutes = 60;
  }
  fill('reminders', defaults.reminderMinutesBefore.map((minutesBefore) => ({
    id: `default-start-${Date.now()}`,
    minutesBefore,
    createdAt: new Date().toISOString(),
  })));
  void newId;
  return filled;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optString(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw bad(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw bad(`${field} must be at most ${max} characters`);
  return trimmed || undefined;
}

function optDate(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    throw bad(`${field} must be an ISO 8601 date-time string`);
  }
  return new Date(value).toISOString();
}

function optBool(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw bad(`${field} must be a boolean`);
  return value;
}

function validateRecurrenceRule(value: unknown): RecurrenceRule | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) throw bad('recurrenceRule must be an object');
  const unknown = Object.keys(value).filter((key) => !['frequency', 'interval', 'until', 'count'].includes(key));
  if (unknown.length) throw bad(`recurrenceRule has unknown fields: ${unknown.join(', ')}`);
  if (!FREQUENCIES.has(value.frequency as string)) {
    throw bad('recurrenceRule.frequency must be daily, weekly, monthly or yearly');
  }
  const interval = value.interval ?? 1;
  if (!Number.isInteger(interval) || (interval as number) < 1 || (interval as number) > 366) {
    throw bad('recurrenceRule.interval must be an integer between 1 and 366');
  }
  const rule: RecurrenceRule = { frequency: value.frequency as RecurrenceRule['frequency'], interval: interval as number };
  if (value.until !== undefined && value.until !== null) rule.until = optDate(value.until, 'recurrenceRule.until');
  if (value.count !== undefined && value.count !== null) {
    if (!Number.isInteger(value.count) || (value.count as number) < 1 || (value.count as number) > 1000) {
      throw bad('recurrenceRule.count must be an integer between 1 and 1000');
    }
    rule.count = value.count as number;
  }
  return rule;
}

function validateReminders(value: unknown, newId: () => string): Commitment['reminders'] {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 20) throw bad('reminders must be an array of at most 20 items');
  return value.map((item, index) => {
    if (!isRecord(item)) throw bad(`reminders[${index}] must be an object`);
    const unknown = Object.keys(item).filter((key) => !['id', 'minutesBefore', 'createdAt'].includes(key));
    if (unknown.length) throw bad(`reminders[${index}] has unknown fields: ${unknown.join(', ')}`);
    if (!Number.isInteger(item.minutesBefore) || (item.minutesBefore as number) < 0 || (item.minutesBefore as number) > 43200) {
      throw bad(`reminders[${index}].minutesBefore must be an integer between 0 and 43200`);
    }
    const reminder: NonNullable<Commitment['reminders']>[number] = {
      id: optString(item.id, `reminders[${index}].id`, 200) ?? newId(),
      minutesBefore: item.minutesBefore as number,
    };
    const createdAt = optDate(item.createdAt, `reminders[${index}].createdAt`);
    if (createdAt) reminder.createdAt = createdAt;
    return reminder;
  });
}

function validateDailyCompletedDates(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 366) throw bad('dailyCompletedDates must be an array of at most 366 dates');
  return value.map((item, index) => {
    if (typeof item !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item) || Number.isNaN(Date.parse(item))) {
      throw bad(`dailyCompletedDates[${index}] must be a YYYY-MM-DD date`);
    }
    return item;
  });
}

/**
 * Validates a full Commitment-shaped object (defaults applied for creates,
 * merged value for patches) and returns a clean copy with only known fields.
 */
export function validateCommitment(input: unknown, newId: () => string): Commitment {
  if (!isRecord(input)) throw bad('body must be a JSON object');
  const unknown = Object.keys(input).filter((key) => key !== 'id' && !WRITABLE.has(key));
  if (unknown.length) {
    throw bad(`unknown or read-only fields: ${unknown.join(', ')}`, { fields: unknown });
  }
  for (const field of REQUIRED) {
    if (input[field] === null) throw bad(`${field} cannot be null`);
  }
  const title = optString(input.title, 'title', 500);
  if (!title) throw bad('title is required');
  const kind = input.kind;
  if (!KINDS.has(kind as string)) throw bad('kind must be task or event');
  const status = input.status;
  if (!STATUSES.has(status as string)) {
    throw bad('status must be active, waiting, scheduled, blocked, someday or done');
  }
  const durationMinutes = input.durationMinutes;
  if (!Number.isInteger(durationMinutes) || (durationMinutes as number) < 1 || (durationMinutes as number) > 10080) {
    throw bad('durationMinutes must be an integer between 1 and 10080');
  }
  const energy = input.energy;
  if (!ENERGIES.has(energy as string)) throw bad('energy must be low, medium or high');
  const context = optString(input.context, 'context', 100);
  if (!context) throw bad('context is required');
  const confidence = input.confidence;
  if (typeof confidence !== 'number' || confidence < 0 || confidence > 1) {
    throw bad('confidence must be a number between 0 and 1');
  }
  let priority: number | undefined;
  if (input.priority !== undefined && input.priority !== null) {
    if (kind !== 'task') throw bad('priority only applies to tasks');
    if (!Number.isInteger(input.priority) || (input.priority as number) < 1) {
      throw bad('priority must be an integer >= 1 (1 is the highest)');
    }
    priority = input.priority as number;
  }
  const link = optString(input.link, 'link', 2000);
  if (link) {
    let parsed: URL;
    try { parsed = new URL(link); } catch { throw bad('link must be a valid URL'); }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw bad('link must be http or https');
  }
  const googleCalendarId = optString(input.googleCalendarId, 'googleCalendarId', 500);
  const googleTaskListId = optString(input.googleTaskListId, 'googleTaskListId', 500);
  if (googleCalendarId && kind !== 'event') throw bad('googleCalendarId only applies to events');
  if (googleTaskListId && kind !== 'task') throw bad('googleTaskListId only applies to tasks');

  const item: Commitment = {
    id: isUuid(input.id) ? input.id : newId(),
    title,
    kind: kind as Commitment['kind'],
    status: status as Commitment['status'],
    durationMinutes: durationMinutes as number,
    energy: energy as Commitment['energy'],
    context,
    confidence,
  };
  const optional: Partial<Commitment> = {
    description: optString(input.description, 'description', 10000),
    notes: optString(input.notes, 'notes', 10000),
    location: optString(input.location, 'location', 500),
    link,
    priority,
    dueAt: optDate(input.dueAt, 'dueAt'),
    scheduledAt: optDate(input.scheduledAt, 'scheduledAt'),
    fixed: optBool(input.fixed, 'fixed'),
    allDay: optBool(input.allDay, 'allDay'),
    outcome: optString(input.outcome, 'outcome', 2000),
    googleCalendarId,
    googleTaskListId,
    recurrenceRule: validateRecurrenceRule(input.recurrenceRule),
    recurrenceSeriesId: optString(input.recurrenceSeriesId, 'recurrenceSeriesId', 200),
    recurrenceSeriesEndAt: optDate(input.recurrenceSeriesEndAt, 'recurrenceSeriesEndAt'),
    reminders: validateReminders(input.reminders, newId),
    reminderDismissedAt: optDate(input.reminderDismissedAt, 'reminderDismissedAt'),
    completedAt: optDate(input.completedAt, 'completedAt'),
    dailyCompletedDates: validateDailyCompletedDates(input.dailyCompletedDates),
  };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined) (item as unknown as Record<string, unknown>)[key] = value;
  }
  if (item.status === 'done' && !item.completedAt) item.completedAt = new Date().toISOString();
  if (item.status !== 'done') delete item.completedAt;
  return item;
}

/** True partial merge: absent fields keep the current value, null clears. */
export function mergePatch(current: Commitment, patch: unknown, newId: () => string): Commitment {
  if (!isRecord(patch)) throw bad('body must be a JSON object');
  if ('id' in patch && patch.id !== current.id) throw bad('id cannot be changed');
  const unknown = Object.keys(patch).filter((key) => key !== 'id' && !WRITABLE.has(key));
  if (unknown.length) throw bad(`unknown or read-only fields: ${unknown.join(', ')}`, { fields: unknown });
  const merged: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'id') continue;
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  // Server-managed fields ride along on `current` for the handler's checks but
  // must not reach validation as client input.
  for (const key of Object.keys(merged)) {
    if (key !== 'id' && !WRITABLE.has(key)) delete merged[key];
  }
  if (patch.status !== undefined && patch.status !== 'done' && patch.completedAt === undefined) {
    delete merged.completedAt;
  }
  return validateCommitment(merged, newId);
}

export function toRRuleString(rule: RecurrenceRule): string {
  const freqMap: Record<RecurrenceRule['frequency'], string> = {
    daily: 'DAILY', weekly: 'WEEKLY', monthly: 'MONTHLY', yearly: 'YEARLY',
  };
  const parts = [`FREQ=${freqMap[rule.frequency]}`, `INTERVAL=${Math.max(1, rule.interval)}`];
  if (rule.count) parts.push(`COUNT=${rule.count}`);
  else if (rule.until) parts.push(`UNTIL=${rule.until.replace(/[-:]/g, '').split('.')[0]}Z`);
  return `RRULE:${parts.join(';')}`;
}

export function parseRRuleString(value: unknown): RecurrenceRule | undefined {
  if (typeof value !== 'string') return undefined;
  const body = value.replace(/^RRULE:/i, '');
  const parts = new Map(body.split(';').map((part) => {
    const [key, ...rest] = part.split('=');
    return [key.toUpperCase(), rest.join('=')] as const;
  }));
  const freqMap: Record<string, RecurrenceRule['frequency']> = {
    DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly',
  };
  const frequency = freqMap[parts.get('FREQ') ?? ''];
  if (!frequency) return undefined;
  const rule: RecurrenceRule = { frequency, interval: Math.max(1, Number(parts.get('INTERVAL')) || 1) };
  const count = Number(parts.get('COUNT'));
  if (Number.isInteger(count) && count > 0) rule.count = count;
  const until = parts.get('UNTIL');
  if (until && !rule.count) {
    const match = until.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/);
    if (match) {
      rule.until = new Date(Date.UTC(
        Number(match[1]), Number(match[2]) - 1, Number(match[3]),
        Number(match[4] ?? 0), Number(match[5] ?? 0), Number(match[6] ?? 0),
      )).toISOString();
    }
  }
  return rule;
}

function googleDescription(item: Commitment): string | null {
  const parts = [
    item.description,
    item.notes ? `Note: ${item.notes}` : undefined,
    item.location ? `Luogo: ${item.location}` : undefined,
    item.link ? `Link: ${item.link}` : undefined,
  ].filter(Boolean);
  return parts.join('\n\n') || null;
}

export type CommitmentRow = Record<string, unknown>;

/**
 * Commitment -> commitments row, mirroring lib/commitmentsRepository.ts toRow.
 * `existing` is the current DB row on updates: unknown ai_metadata keys (for
 * example googleHtmlLink) and Google linkage columns are preserved.
 */
export function toRow(item: Commitment, userId: string, existing?: CommitmentRow | null): CommitmentRow {
  const normalizedAllDayTask = item.kind === 'task' && item.allDay;
  const metadata: Record<string, unknown> = { ...((existing?.ai_metadata as Record<string, unknown>) ?? {}) };
  const knownMetadata: Record<string, unknown> = {
    fixed: item.fixed,
    outcome: item.outcome,
    originalDescription: item.description,
    notes: item.notes,
    location: item.location,
    link: item.link,
    allDay: item.allDay,
    flowosTimedTask: item.kind === 'task' && !item.allDay,
    recurrenceRule: item.recurrenceRule
      ? (item.kind === 'event' ? toRRuleString(item.recurrenceRule) : item.recurrenceRule)
      : undefined,
    recurrenceSeriesId: item.recurrenceSeriesId,
    recurrenceSeriesEndAt: item.recurrenceSeriesEndAt,
    reminders: item.reminders,
    reminderDismissedAt: item.reminderDismissedAt,
    dailyCompletedDates: item.dailyCompletedDates,
  };
  for (const [key, value] of Object.entries(knownMetadata)) {
    if (value === undefined) delete metadata[key];
    else metadata[key] = value;
  }
  const externalId = (existing?.external_id as string | null) ?? null;
  return {
    id: item.id,
    user_id: userId,
    title: item.title,
    description: googleDescription(item),
    kind: item.kind,
    status: item.status === 'done' ? 'completed' : item.status,
    starts_at: item.scheduledAt ?? (normalizedAllDayTask ? item.dueAt ?? null : null),
    deadline_at: item.dueAt ?? null,
    duration_minutes: normalizedAllDayTask ? 1440 : item.durationMinutes,
    priority: item.kind === 'task' ? item.priority ?? null : null,
    energy: item.energy,
    context: item.context,
    confidence_score: item.confidence,
    ai_metadata: metadata,
    external_provider: externalId ? (existing?.external_provider ?? 'google') : null,
    external_resource_type: externalId
      ? (existing?.external_resource_type ?? (item.kind === 'event' ? 'calendar_event' : 'task'))
      : null,
    google_calendar_id: item.googleCalendarId ?? (existing?.google_calendar_id as string | null) ?? null,
    google_task_list_id: item.googleTaskListId ?? (existing?.google_task_list_id as string | null) ?? null,
    external_id: externalId,
    external_etag: (existing?.external_etag as string | null) ?? null,
    external_updated_at: (existing?.external_updated_at as string | null) ?? null,
    last_sync_origin: 'flowos',
    resolution_pending: Boolean(existing?.resolution_pending),
    // Completing a Calendar event is FlowOS-only state; Google has no such
    // transition to push. Everything else waits for the next Google push.
    sync_status: item.kind === 'event' && item.status === 'done' && externalId ? 'synced' : 'pending',
    sync_error: null,
    completed_at: item.completedAt ?? null,
    deleted_at: null,
    updated_at: new Date().toISOString(),
  };
}

/** commitments row -> Commitment, mirroring fromRow. Never exposes user_id. */
export function fromRow(row: CommitmentRow): Commitment {
  const metadata = (row.ai_metadata as Record<string, unknown>) ?? {};
  const kindMap: Record<string, Commitment['kind']> = {
    task: 'task', event: 'event', reminder: 'task', habit: 'task', project: 'task', note: 'task',
  };
  const kind = kindMap[row.kind as string] ?? 'task';
  const allDay = Boolean(metadata.allDay);
  const isGoogleAllDayTask = kind === 'task' && allDay && Boolean(row.deadline_at);
  const item: Commitment = {
    id: row.id as string,
    title: row.title as string,
    kind,
    status: row.status === 'completed' ? 'done' : (row.status as Commitment['status']),
    durationMinutes: isGoogleAllDayTask ? 1440 : ((row.duration_minutes as number) ?? 30),
    energy: (row.energy as Commitment['energy']) ?? 'medium',
    context: (row.context as string) ?? 'generale',
    confidence: Number(row.confidence_score ?? 0.5),
    fixed: Boolean(metadata.fixed),
    allDay,
    resolutionPending: Boolean(row.resolution_pending),
  };
  const optional: Partial<Commitment> = {
    description: (metadata.originalDescription as string) ?? (row.description as string) ?? undefined,
    notes: metadata.notes as string | undefined,
    location: metadata.location as string | undefined,
    link: metadata.link as string | undefined,
    priority: kind === 'task' && Number.isFinite(row.priority) ? Number(row.priority) : undefined,
    dueAt: (row.deadline_at as string) ?? undefined,
    scheduledAt: (row.starts_at as string) ?? (isGoogleAllDayTask ? (row.deadline_at as string) : undefined),
    outcome: metadata.outcome as string | undefined,
    googleCalendarId: (row.google_calendar_id as string) ?? undefined,
    googleTaskListId: (row.google_task_list_id as string) ?? undefined,
    googleRecurringEventId: metadata.googleRecurringEventId as string | undefined,
    googleEventType: metadata.googleEventType as string | undefined,
    recurrenceRule: row.kind === 'event'
      ? parseRRuleString(metadata.recurrenceRule)
      : (metadata.recurrenceRule as RecurrenceRule | undefined),
    recurrenceSeriesId: metadata.recurrenceSeriesId as string | undefined,
    recurrenceSeriesEndAt: metadata.recurrenceSeriesEndAt as string | undefined,
    reminders: metadata.reminders as Commitment['reminders'],
    reminderDismissedAt: metadata.reminderDismissedAt as string | undefined,
    dailyCompletedDates: Array.isArray(metadata.dailyCompletedDates)
      ? (metadata.dailyCompletedDates as string[])
      : undefined,
    externalId: (row.external_id as string) ?? undefined,
    externalEtag: (row.external_etag as string) ?? undefined,
    externalUpdatedAt: (row.external_updated_at as string) ?? undefined,
    syncStatus: row.sync_status as Commitment['syncStatus'],
    syncError: (row.sync_error as string) ?? undefined,
    completedAt: (row.completed_at as string) ?? undefined,
    deletedAt: (row.deleted_at as string) ?? undefined,
  };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined && value !== null) {
      (item as unknown as Record<string, unknown>)[key] = value;
    }
  }
  return item;
}

export interface ListQuery {
  from?: string;
  to?: string;
  kind?: Commitment['kind'];
  status?: string; // DB status value (done -> completed)
  q?: string;
  includeDeleted: boolean;
  limit: number;
  offset: number;
}

export function parseListQuery(params: URLSearchParams): ListQuery {
  const allowed = new Set(['from', 'to', 'kind', 'status', 'q', 'includeDeleted', 'limit', 'offset']);
  const unknown = [...params.keys()].filter((key) => !allowed.has(key));
  if (unknown.length) throw bad(`unknown query parameters: ${unknown.join(', ')}`);
  const query: ListQuery = { includeDeleted: false, limit: 100, offset: 0 };
  query.from = optDate(params.get('from') ?? undefined, 'from');
  query.to = optDate(params.get('to') ?? undefined, 'to');
  if (query.from && query.to && query.from > query.to) throw bad('from must be before to');
  const kind = params.get('kind');
  if (kind !== null) {
    if (!KINDS.has(kind)) throw bad('kind must be task or event');
    query.kind = kind as Commitment['kind'];
  }
  const status = params.get('status');
  if (status !== null) {
    if (!STATUSES.has(status)) throw bad('status must be active, waiting, scheduled, blocked, someday or done');
    query.status = status === 'done' ? 'completed' : status;
  }
  const q = params.get('q');
  if (q !== null) {
    if (q.length > 200) throw bad('q must be at most 200 characters');
    query.q = q;
  }
  const includeDeleted = params.get('includeDeleted');
  if (includeDeleted !== null) {
    if (includeDeleted !== 'true' && includeDeleted !== 'false') throw bad('includeDeleted must be true or false');
    query.includeDeleted = includeDeleted === 'true';
  }
  const limit = params.get('limit');
  if (limit !== null) {
    if (!/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 200) {
      throw bad('limit must be an integer between 1 and 200');
    }
    query.limit = Number(limit);
  }
  const offset = params.get('offset');
  if (offset !== null) {
    if (!/^\d+$/.test(offset)) throw bad('offset must be a non-negative integer');
    query.offset = Number(offset);
  }
  return query;
}

function computeNextOccurrence(fromDate: Date, rule: RecurrenceRule): Date {
  const next = new Date(fromDate);
  switch (rule.frequency) {
    case 'daily': next.setDate(next.getDate() + rule.interval); break;
    case 'weekly': next.setDate(next.getDate() + rule.interval * 7); break;
    case 'monthly': {
      const day = next.getDate();
      next.setDate(1);
      next.setMonth(next.getMonth() + rule.interval);
      const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
      next.setDate(Math.min(day, lastDay));
      break;
    }
    case 'yearly': {
      const month = next.getMonth();
      const day = next.getDate();
      next.setDate(1);
      next.setFullYear(next.getFullYear() + rule.interval);
      next.setMonth(month);
      const lastDay = new Date(next.getFullYear(), month + 1, 0).getDate();
      next.setDate(Math.min(day, lastDay));
      break;
    }
  }
  return next;
}

/**
 * Next occurrence for a completed recurring task, mirroring
 * lib/recurrence.ts materializeNextOccurrence except the id: commitments.id
 * is a uuid column, so the app's `${seriesId}-${timestamp}` id cannot be
 * stored; a fresh uuid is used and recurrenceSeriesId keeps the series link.
 */
export function nextOccurrence(
  completed: Commitment,
  existing: Commitment[],
  newId: () => string,
): Commitment | null {
  if (completed.kind !== 'task' || !completed.recurrenceRule) return null;
  const rule = completed.recurrenceRule;
  const baseDateStr = completed.dueAt ?? completed.scheduledAt;
  if (!baseDateStr) return null;
  const next = computeNextOccurrence(new Date(baseDateStr), rule);
  const seriesId = completed.recurrenceSeriesId ?? completed.id;
  const alreadyThere = existing.some((item) =>
    item.id !== completed.id
    && (item.recurrenceSeriesId ?? (item.recurrenceRule ? item.id : undefined)) === seriesId
    && item.status !== 'done'
    && new Date(item.dueAt ?? item.scheduledAt ?? 0).getTime() >= next.getTime());
  if (alreadyThere) return null;
  if (rule.until && next.getTime() > new Date(rule.until).getTime()) return null;
  const nextRule: RecurrenceRule = rule.count !== undefined ? { ...rule, count: rule.count - 1 } : rule;
  if (nextRule.count !== undefined && nextRule.count <= 0) return null;
  const nextIso = next.toISOString();
  const {
    externalId: _externalId, externalEtag: _externalEtag, externalUpdatedAt: _externalUpdatedAt,
    syncStatus: _syncStatus, syncError: _syncError, completedAt: _completedAt,
    deletedAt: _deletedAt, googleRecurringEventId: _googleRecurringEventId,
    googleEventType: _googleEventType, dailyCompletedDates: _dailyCompletedDates,
    ...rest
  } = completed;
  return {
    ...rest,
    id: newId(),
    recurrenceSeriesId: seriesId,
    recurrenceRule: nextRule,
    status: 'active',
    dueAt: completed.dueAt ? nextIso : undefined,
    scheduledAt: completed.scheduledAt ? nextIso : undefined,
    resolutionPending: false,
  };
}

export interface SyncTriggerResult {
  triggered: boolean;
  googlePushed: number;
  googleFailed: number;
  phoneNotified: number;
  error?: string;
}

/** Normalize the google-sync-worker push-pending reply for API responses.
 * A failed trigger never fails the FlowOS write that already happened. */
export function summarizeSyncTrigger(status: number, payload: unknown): SyncTriggerResult {
  const body = (payload && typeof payload === 'object' && !Array.isArray(payload))
    ? payload as Record<string, unknown> : {};
  const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : 0;
  if (status < 200 || status >= 300 || body.ok !== true) {
    const message = typeof body.error === 'string' && body.error
      ? body.error : `google-sync-worker replied HTTP ${status}`;
    return { triggered: false, googlePushed: 0, googleFailed: 0, phoneNotified: 0, error: message };
  }
  const googleError = typeof body.googleError === 'string' && body.googleError ? body.googleError : undefined;
  const notifyError = typeof body.notifyError === 'string' && body.notifyError ? body.notifyError : undefined;
  const error = [googleError, notifyError].filter(Boolean).join(' — ') || undefined;
  return {
    triggered: true,
    googlePushed: num(body.googlePushed),
    googleFailed: num(body.googleFailed),
    phoneNotified: num(body.phoneNotified),
    ...(error ? { error } : {}),
  };
}
