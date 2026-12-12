const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../.test-dist-agent-api/supabase/functions/agent-api/core.js');
const appDefaults = require('../.test-dist-agent-api/lib/commitmentDefaults.js');

let counter = 0;
const newId = () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`;
const create = (body) => core.validateCommitment(core.applyCreateDefaults(body, newId), newId);

test('capture defaults are identical in the app constants and the API core', () => {
  assert.deepEqual(core.CAPTURE_DEFAULTS, appDefaults.CAPTURE_DEFAULTS);
});

test('task create applies exactly the capture-form defaults', () => {
  const item = create({ title: 'Prova', dueAt: '2026-12-13T00:00:00.000Z' });
  assert.equal(item.kind, 'task');
  assert.equal(item.status, 'active');
  assert.equal(item.allDay, true);
  assert.equal(item.durationMinutes, 1440);
  assert.equal(item.energy, 'medium');
  assert.equal(item.context, 'Google Tasks');
  assert.equal(item.fixed, false);
  assert.equal(item.confidence, 1);
  assert.equal(item.priority, undefined);
  assert.equal(item.reminders.length, 1);
  assert.equal(item.reminders[0].minutesBefore, 0);
});

test('event create applies exactly the capture-form defaults', () => {
  const item = create({ title: 'Visita', kind: 'event', scheduledAt: '2026-12-13T10:00:00.000Z' });
  assert.equal(item.status, 'scheduled');
  assert.equal(item.allDay, false);
  assert.equal(item.durationMinutes, 60);
  assert.equal(item.energy, 'medium');
  assert.equal(item.context, 'Calendario');
  assert.equal(item.fixed, true);
  assert.equal(item.confidence, 1);
  assert.equal(item.reminders[0].minutesBefore, 0);
});

test('explicit values win over defaults and explicit null reminders mean none', () => {
  const item = create({ title: 'X', durationMinutes: 45, allDay: false, reminders: null, context: 'Lavoro' });
  assert.equal(item.durationMinutes, 45);
  assert.equal(item.allDay, false);
  assert.equal(item.reminders, undefined);
  assert.equal(item.context, 'Lavoro');
});

test('validation rejects unknown, read-only and malformed fields', () => {
  assert.throws(() => create({ title: 'X', externalId: 'g1' }), /read-only/);
  assert.throws(() => create({ title: 'X', syncStatus: 'synced' }), /read-only/);
  assert.throws(() => create({ title: '  ' }), /title is required/);
  assert.throws(() => create({ title: 'X', kind: 'note' }), /kind must be/);
  assert.throws(() => create({ title: 'X', priority: 0 }), /priority/);
  assert.throws(() => create({ title: 'X', kind: 'event', priority: 1 }), /priority only/);
  assert.throws(() => create({ title: 'X', dueAt: 'domani' }), /dueAt/);
  assert.throws(() => create({ title: 'X', link: 'javascript:alert(1)' }), /link/);
  assert.throws(() => create({ title: 'X', reminders: [{ minutesBefore: -5 }] }), /minutesBefore/);
  assert.throws(() => create({ title: 'X', recurrenceRule: { frequency: 'hourly', interval: 1 } }), /frequency/);
  assert.throws(() => create({ title: 'X', googleCalendarId: 'cal' }), /googleCalendarId only/);
});

test('patch is a true partial merge and null clears optional fields', () => {
  const current = create({ title: 'Vecchio', notes: 'nota', priority: 2, dueAt: '2026-12-13T09:00:00.000Z' });
  const merged = core.mergePatch(current, { title: 'Nuovo', notes: null }, newId);
  assert.equal(merged.title, 'Nuovo');
  assert.equal(merged.notes, undefined);
  assert.equal(merged.priority, 2);
  assert.equal(merged.durationMinutes, 60); // timed task: 60-minute default
  assert.throws(() => core.mergePatch(current, { title: null }, newId), /title is required/);
  assert.throws(() => core.mergePatch(current, { externalId: 'x' }, newId), /read-only/);
});

test('toRow mirrors the app mapping and preserves unknown ai_metadata keys', () => {
  const item = create({
    title: 'Evento', kind: 'event', scheduledAt: '2026-12-13T10:00:00.000Z',
    notes: 'portare documenti', recurrenceRule: { frequency: 'weekly', interval: 2, count: 4 },
  });
  const existing = {
    external_id: 'google-1', external_provider: 'google',
    external_resource_type: 'calendar_event', google_calendar_id: 'cal-1',
    ai_metadata: { googleHtmlLink: 'https://example.invalid/e', googleRecurringEventId: 'series-1' },
    resolution_pending: false,
  };
  const row = core.toRow(item, 'user-1', existing);
  assert.equal(row.status, 'scheduled');
  assert.equal(row.starts_at, '2026-12-13T10:00:00.000Z');
  assert.equal(row.ai_metadata.recurrenceRule, 'RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=4');
  assert.equal(row.ai_metadata.googleHtmlLink, 'https://example.invalid/e');
  assert.equal(row.ai_metadata.notes, 'portare documenti');
  assert.match(row.description, /Note: portare documenti/);
  assert.equal(row.external_id, 'google-1');
  assert.equal(row.last_sync_origin, 'flowos');
  assert.equal(row.sync_status, 'pending');
});

test('completing a Google-linked event stays FlowOS-only (sync settled)', () => {
  const item = create({ title: 'Evento', kind: 'event', status: 'done' });
  const row = core.toRow(item, 'user-1', { external_id: 'g1', ai_metadata: {} });
  assert.equal(row.status, 'completed');
  assert.equal(row.sync_status, 'synced');
  assert.ok(row.completed_at);
});

test('fromRow round-trips and never exposes user_id', () => {
  const item = create({
    title: 'Task', priority: 3, energy: 'high', context: 'Casa',
    dueAt: '2026-12-14T08:00:00.000Z', allDay: false, durationMinutes: 45,
    reminders: [{ id: 'r1', minutesBefore: 30 }],
    recurrenceRule: { frequency: 'daily', interval: 1, count: 5 },
  });
  const back = core.fromRow(core.toRow(item, 'user-1'));
  assert.equal(back.title, 'Task');
  assert.equal(back.priority, 3);
  assert.equal(back.energy, 'high');
  assert.equal(back.context, 'Casa');
  assert.equal(back.durationMinutes, 45);
  assert.deepEqual(back.reminders, [{ id: 'r1', minutesBefore: 30 }]);
  assert.deepEqual(back.recurrenceRule, { frequency: 'daily', interval: 1, count: 5 });
  assert.equal(back.user_id, undefined);
  assert.equal(back.syncStatus, 'pending');
});

test('event recurrence RRULE parses back to an object', () => {
  assert.deepEqual(
    core.parseRRuleString('RRULE:FREQ=MONTHLY;INTERVAL=1;UNTIL=20270101T000000Z'),
    { frequency: 'monthly', interval: 1, until: '2027-01-01T00:00:00.000Z' },
  );
  assert.equal(core.parseRRuleString('not-a-rule'), undefined);
});

test('token format, scopes and hash', async () => {
  assert.equal(core.isAgentTokenFormat(`flowos_agent_${'a'.repeat(43)}`), true);
  assert.equal(core.isAgentTokenFormat('flowos_agent_short'), false);
  assert.equal(core.isAgentTokenFormat('Bearer x'), false);
  assert.equal(core.hasScope(['commitments:read'], 'commitments:write'), false);
  assert.equal(core.hasScope(['commitments:write'], 'commitments:write'), true);
  const hash = await core.sha256Hex('flowos_agent_test');
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash, await core.sha256Hex('flowos_agent_test'));
});

test('list query parsing maps done to completed and validates bounds', () => {
  const query = core.parseListQuery(new URLSearchParams('kind=task&status=done&limit=10&q=spesa'));
  assert.equal(query.status, 'completed');
  assert.equal(query.limit, 10);
  assert.equal(query.includeDeleted, false);
  assert.throws(() => core.parseListQuery(new URLSearchParams('limit=999')), /limit/);
  assert.throws(() => core.parseListQuery(new URLSearchParams('bogus=1')), /unknown query/);
  assert.throws(
    () => core.parseListQuery(new URLSearchParams('from=2026-12-14T00:00:00Z&to=2026-12-13T00:00:00Z')),
    /from must be before to/,
  );
});

test('completing a recurring task materializes the next occurrence once', () => {
  const item = create({
    title: 'Allenamento', dueAt: '2026-12-13T07:00:00.000Z', allDay: false,
    durationMinutes: 60, recurrenceRule: { frequency: 'weekly', interval: 1, count: 3 },
  });
  const completed = { ...item, status: 'done', completedAt: '2026-12-13T08:00:00.000Z' };
  const next = core.nextOccurrence(completed, [completed], newId);
  assert.equal(next.dueAt, '2026-12-20T07:00:00.000Z');
  assert.equal(next.recurrenceRule.count, 2);
  assert.equal(next.recurrenceSeriesId, item.id);
  assert.equal(next.status, 'active');
  assert.equal(core.nextOccurrence(completed, [completed, next], newId), null);
  const last = { ...completed, recurrenceRule: { frequency: 'weekly', interval: 1, count: 1 } };
  assert.equal(core.nextOccurrence(last, [last], newId), null);
});

test('timing rule: time means timed 60 minutes, date only means all-day 1440', () => {
  const timedTask = create({ title: 'T', dueAt: '2026-12-13T17:00:00+01:00' });
  assert.equal(timedTask.allDay, false);
  assert.equal(timedTask.durationMinutes, 60);
  const dateOnlyTask = create({ title: 'T', dueAt: '2026-12-13' });
  assert.equal(dateOnlyTask.allDay, true);
  assert.equal(dateOnlyTask.durationMinutes, 1440);
  const midnightTask = create({ title: 'T', dueAt: '2026-12-13T00:00:00+01:00' });
  assert.equal(midnightTask.allDay, true);
  assert.equal(midnightTask.durationMinutes, 1440);
  const timedEvent = create({ title: 'E', kind: 'event', scheduledAt: '2026-12-13T17:00:00+01:00' });
  assert.equal(timedEvent.allDay, false);
  assert.equal(timedEvent.durationMinutes, 60);
  const dateOnlyEvent = create({ title: 'E', kind: 'event', scheduledAt: '2026-12-13' });
  assert.equal(dateOnlyEvent.allDay, true);
  assert.equal(dateOnlyEvent.durationMinutes, 1440);
  const explicit = create({ title: 'T', dueAt: '2026-12-13T17:00:00+01:00', durationMinutes: 45 });
  assert.equal(explicit.allDay, false);
  assert.equal(explicit.durationMinutes, 45);
});

test('sync trigger summary reports Google push and phone notification', () => {
  assert.deepEqual(
    core.summarizeSyncTrigger(200, { ok: true, googlePushed: 2, googleFailed: 0, phoneNotified: 1 }),
    { triggered: true, googlePushed: 2, googleFailed: 0, phoneNotified: 1 },
  );
  const partial = core.summarizeSyncTrigger(200,
    { ok: true, googlePushed: 0, googleFailed: 1, phoneNotified: 1, googleError: 'boom' });
  assert.equal(partial.triggered, true);
  assert.equal(partial.googleFailed, 1);
  assert.equal(partial.phoneNotified, 1);
  assert.match(partial.error, /boom/);
});

test('sync trigger summary never throws on worker failure', () => {
  const failed = core.summarizeSyncTrigger(500, { error: 'Unauthorized' });
  assert.equal(failed.triggered, false);
  assert.match(failed.error, /Unauthorized/);
  assert.equal(core.summarizeSyncTrigger(404, null).triggered, false);
});
