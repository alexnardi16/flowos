const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { buildCustomReminders, formatReminderOffsetLabel, formatReminderNotificationBody, isReminderNotificationBodyCurrent } = require('../.test-dist-notifications/lib/customReminders.js');

function commitment(overrides) {
  return {
    id: 'c1', title: 'Commitment', kind: 'event', status: 'active',
    durationMinutes: 30, energy: 'medium', context: '', confidence: 1,
    ...overrides,
  };
}

test('every event gets an automatic notification at its exact start', () => {
  const now = new Date(2026, 6, 23, 9, 0);
  const commitments = [commitment({ id: 'ev1', scheduledAt: new Date(2026, 6, 23, 9, 10).toISOString() })];
  assert.equal(buildCustomReminders(commitments, now).length, 1);
  assert.equal(buildCustomReminders(commitments, now)[0].minutesBefore, 0);
});

test('an explicit zero-minute reminder replaces the automatic start reminder instead of duplicating it', () => {
  const now = new Date(2026, 6, 23, 9, 0);
  const event = commitment({
    id: 'ev-zero',
    scheduledAt: new Date(2026, 6, 23, 10, 0).toISOString(),
    reminders: [{ id: 'start-now', minutesBefore: 0, createdAt: now.toISOString() }],
  });
  const reminders = buildCustomReminders([event], now);
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].minutesBefore, 0);
  assert.equal(reminders[0].id, 'ev-zero:start-now');
});

test('individual reminder titles override the activity title while blank titles fall back', () => {
  const now = new Date(2026, 6, 23, 8, 0);
  const event = commitment({
    id: 'ev-title',
    title: 'medico',
    scheduledAt: new Date(2026, 6, 24, 9, 0).toISOString(),
    reminders: [
      { id: 'docs', minutesBefore: 60, title: 'prepara documenti per medico' },
      { id: 'default', minutesBefore: 30, title: '   ' },
    ],
  });
  const reminders = buildCustomReminders([event], now);
  assert.equal(reminders.find((r) => r.id === 'ev-title:docs').title, 'prepara documenti per medico');
  assert.equal(reminders.find((r) => r.id === 'ev-title:default').title, 'medico');
  assert.equal(reminders.find((r) => r.id === 'ev-title:automatic-start').title, 'medico');
});

test('duplicate commitment rows produce only one logical reminder', () => {
  const now = new Date(2026, 6, 23, 9, 0);
  const event = commitment({
    id: 'ev-duplicate',
    scheduledAt: new Date(2026, 6, 23, 10, 0).toISOString(),
    reminders: [{ id: 'a', minutesBefore: 10 }],
  });
  const reminders = buildCustomReminders([event, { ...event }], now);
  assert.equal(reminders.length, 2);
  assert.deepEqual(reminders.map((r) => r.id).sort(), ['ev-duplicate:a','ev-duplicate:automatic-start'].sort());
});

test('a task with no configured reminders still gets the automatic start reminder', () => {
  const now = new Date(2026, 6, 23, 9, 0);
  const commitments = [commitment({ id: 't1', kind: 'task', dueAt: new Date(2026, 6, 23, 9, 10).toISOString() })];
  assert.equal(buildCustomReminders(commitments, now).length, 1);
  assert.equal(buildCustomReminders(commitments, now)[0].minutesBefore, 0);
});

test('an item can have several configured reminders at once', () => {
  const now = new Date(2026, 6, 23, 8, 0);
  const commitments = [commitment({
    id: 'ev1',
    scheduledAt: new Date(2026, 6, 24, 9, 0).toISOString(),
    reminders: [{ id: 'a', minutesBefore: 60 }, { id: 'b', minutesBefore: 1440 }],
  })];
  const reminders = buildCustomReminders(commitments, now);
  assert.equal(reminders.length, 3);
  assert.deepEqual(reminders.map((r) => r.id).sort(), ['ev1:a', 'ev1:b', 'ev1:automatic-start'].sort());
});

test('a reminder whose trigger time has already passed is excluded from the normal plan', () => {
  const now = new Date(2026, 6, 23, 9, 5);
  const commitments = [commitment({ id: 'ev1', scheduledAt: new Date(2026, 6, 23, 9, 10).toISOString(), reminders: [{ id: 'a', minutesBefore: 10 }] })];
  assert.equal(buildCustomReminders(commitments, now).length, 1);
});

test('missed reminders can be explicitly included for recovery', () => {
  const now = new Date(2026, 6, 23, 9, 5);
  const commitments = [commitment({ id: 'ev1', scheduledAt: new Date(2026, 6, 23, 9, 10).toISOString(), reminders: [{ id: 'a', minutesBefore: 10 }] })];
  const reminders = buildCustomReminders(commitments, now, true);
  assert.deepEqual(reminders.map((r) => r.id).sort(), ['ev1:a', 'ev1:automatic-start'].sort());
  assert.equal(reminders.find((r) => r.id === 'ev1:a').triggerAt, new Date(2026, 6, 23, 9, 0).toISOString());
});

test('all-day items never produce reminders (a "minutes before midnight" reminder is not meaningful)', () => {
  const now = new Date(2026, 6, 23, 8, 0);
  const commitments = [commitment({ id: 'ev1', allDay: true, scheduledAt: '2026-07-25T00:00:00.000Z', reminders: [{ id: 'a', minutesBefore: 60 }] })];
  assert.equal(buildCustomReminders(commitments, now).length, 0);
});

test('dismissed reminders suppress existing offsets but allow newly added reminders', () => {
  const now = new Date(2026, 6, 23, 8, 0);
  const dismissedAt = new Date(2026, 6, 23, 8, 30).toISOString();
  const commitments = [commitment({ id: 'ev1', scheduledAt: new Date(2026, 6, 24, 9, 0).toISOString(), reminderDismissedAt: dismissedAt, reminders: [
    { id: 'old', minutesBefore: 60, createdAt: new Date(2026, 6, 23, 8, 0).toISOString() },
    { id: 'new', minutesBefore: 30, createdAt: new Date(2026, 6, 23, 8, 31).toISOString() },
  ] })];
  const reminders = buildCustomReminders(commitments, now);
  assert.deepEqual(reminders.map((r) => r.id).sort(), ['ev1:new','ev1:automatic-start'].sort());
});

test('all-day tasks can still have date-based reminders', () => {
  const now = new Date(2026, 6, 23, 8, 0);
  const task = commitment({ id: 'task-all-day', kind: 'task', allDay: true, dueAt: '2026-07-25T00:00:00.000Z', reminders: [{ id: 'a', minutesBefore: 1440 }] });
  assert.equal(buildCustomReminders([task], now).length, 2);
});

test('done and deleted items never produce reminders', () => {
  const now = new Date(2026, 6, 23, 8, 0);
  const commitments = [
    commitment({ id: 'done', status: 'done', scheduledAt: new Date(2026, 6, 24, 9, 0).toISOString() }),
    commitment({ id: 'deleted', deletedAt: new Date().toISOString(), scheduledAt: new Date(2026, 6, 24, 9, 0).toISOString() }),
  ];
  assert.equal(buildCustomReminders(commitments, now).length, 0);
});

test('formatReminderOffsetLabel renders minutes, hours, and days naturally', () => {
  assert.equal(formatReminderOffsetLabel(0), "All'ora di inizio");
  assert.equal(formatReminderOffsetLabel(15), '15 minuti prima');
  assert.equal(formatReminderOffsetLabel(60), '1 ora prima');
  assert.equal(formatReminderOffsetLabel(120), '2 ore prima');
  assert.equal(formatReminderOffsetLabel(1440), '1 giorno prima');
  assert.equal(formatReminderOffsetLabel(2880), '2 giorni prima');
});


test('Add and Manage show the activity start-time reminder enabled by default with a wrapped preset layout', () => {
  const addSource = fs.readFileSync('app/(tabs)/capture.tsx', 'utf8');
  const manageSource = fs.readFileSync('components/ManageSheet.tsx', 'utf8');
  const reminderSource = fs.readFileSync('lib/customReminders.ts', 'utf8');
  assert.match(addSource, /useState<ReminderOffset\[\]>\(\(\)=>\[\{id:'default-start',minutesBefore:0/);
  assert.match(addSource, /\[0,15,60,1440\]\.map\(m=>/);
  assert.match(manageSource, /minutesBefore: 0/);
  assert.match(manageSource, /SectionTitle title=\{t\('1\. Tipo'\)\}/);
  assert.match(manageSource, /SectionTitle title=\{t\('2\. Destinazione Google'\)\}/);
  assert.match(manageSource, /SectionTitle title=\{t\('3\. Informazioni essenziali'\)\}/);
  assert.match(manageSource, /t\('Durata'\)/);
  assert.match(manageSource, /t\('Data di fine'\)/);
  assert.match(manageSource, /t\('Orario di fine'\)/);
  assert.match(manageSource, /t\('Durata'\)/);
  assert.match(manageSource, /setDurationInput\('days'/);
  assert.match(manageSource, /setDurationInput\('hours'/);
  assert.match(manageSource, /setDurationInput\('minutes'/);
  assert.doesNotMatch(manageSource, /durationMode/);
  assert.match(manageSource, /destinationName/);
  assert.match(manageSource, /t\('Elimina da FlowOS'\)/);
  assert.match(manageSource, /t\('Elimina da FlowOS e Google'\)/);
  assert.match(manageSource, /label=\{t\('Ordine di esecuzione'\)\}/);
  assert.match(manageSource, /t\('Ripeti'\)/);
  assert.match(manageSource, /REPEAT_KEYS\[option\]/);
  assert.match(manageSource, /recurrenceRule: repeat !== 'none'/);
  assert.match(manageSource, /onChangeText=\{updateStartTime\}/);
  assert.match(manageSource, /onChangeText=\{updateEndTime\}/);
  assert.match(manageSource, /detailsToggle/);
  assert.match(manageSource, /rowWrap:\{flexDirection:'row',gap:8,marginTop:8,flexWrap:'wrap'\}/);
  assert.match(reminderSource, /All'ora di inizio/);
});

test('start-time reminder labels are localized in every supported app language', () => {
  assert.equal(formatReminderOffsetLabel(0, 'it'), "All'ora di inizio");
  assert.equal(formatReminderOffsetLabel(0, 'en'), 'At start time');
  assert.equal(formatReminderOffsetLabel(0, 'fr'), 'À l’heure de début');
  assert.equal(formatReminderOffsetLabel(0, 'es'), 'A la hora de inicio');
});

test('start-time reminder notification body omits the relative-time prefix', () => {
  assert.equal(formatReminderNotificationBody(0), 'Inizia adesso');
  assert.equal(formatReminderNotificationBody(15), 'Tra 15 minuti');
  assert.equal(formatReminderNotificationBody(60), 'Tra 1 ora');
});


test('old scheduled start-time notification copy is refreshed without the Tra prefix', () => {
  assert.equal(isReminderNotificationBodyCurrent("Tra All'ora di inizio", 0), false);
  assert.equal(isReminderNotificationBodyCurrent('Inizia adesso', 0), true);
  assert.equal(isReminderNotificationBodyCurrent('Tra 15 minuti prima', 15), false);
  assert.equal(isReminderNotificationBodyCurrent('Tra 15 minuti', 15), true);
});


test('reminder notification body is localized in all supported languages', () => {
  assert.equal(formatReminderNotificationBody(0, 'en'), 'Start now');
  assert.equal(formatReminderNotificationBody(15, 'en'), 'In 15 minutes');
  assert.equal(formatReminderNotificationBody(0, 'fr'), 'Commence maintenant');
  assert.equal(formatReminderNotificationBody(0, 'es'), 'Empieza ahora');
  assert.equal(formatReminderNotificationBody(60, 'fr'), 'Dans 1 heure');
  assert.equal(formatReminderNotificationBody(1440, 'es'), 'En 1 día');
  assert.equal(isReminderNotificationBodyCurrent('In 15 minutes', 15, 'en'), true);
  assert.equal(isReminderNotificationBodyCurrent('Tra 15 minuti', 15, 'en'), false);
});


test('snoozed reminder notifications use the saved app language', () => {
  const source = fs.readFileSync('lib/reminderActions.ts', 'utf8');
  assert.match(source, /const language = await getLanguage\(\)/);
  assert.match(source, /ensureReminderNotificationCategory\(language\)/);
  assert.match(source, /FlowOS reminder postponed/);
  assert.match(source, /Rappel FlowOS reporté/);
  assert.match(source, /Recordatorio de FlowOS pospuesto/);
});
