const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { parseVoiceCommands } = require('../.test-dist-voice/lib/voiceParser.js');
const { parseVoiceCommand, findBestVoiceMatch } = require('../.test-dist-voice/lib/voiceParser.js');

test('parses natural add command with date and time', () => {
  const command = parseVoiceCommand('Aggiungi visita pediatra domani alle 15');
  assert.equal(command.type, 'add');
  assert.equal(command.title, 'visita pediatra');
  assert.equal(command.kind, 'task');
  assert.ok(command.when);
});

test('parses complete command and resolves an unambiguous title', () => {
  const command = parseVoiceCommand('Completa comprare il latte');
  assert.deepEqual(command, { type: 'complete', query: 'comprare il latte' });
  const item = findBestVoiceMatch([
    { id: '1', title: 'Comprare il latte', status: 'active' },
    { id: '2', title: 'Comprare il pane', status: 'active' },
  ], command.query);
  assert.equal(item.id, '1');
});

test('parses move command with a relative date and time', () => {
  const command = parseVoiceCommand('Sposta visita pediatra a domani alle 15');
  assert.equal(command.type, 'move');
  assert.equal(command.query, 'visita pediatra');
  assert.ok(command.when);
});

test('does not guess when two activities are equally plausible', () => {
  const item = findBestVoiceMatch([
    { id: '1', title: 'Chiamare Marco', status: 'active' },
    { id: '2', title: 'Chiamare Marta', status: 'active' },
  ], 'chiamare mar');
  assert.equal(item, null);
});

test('never leaves a completed activity eligible for voice commands', () => {
  const item = findBestVoiceMatch([
    { id: '1', title: 'Comprare il latte', status: 'done' },
  ], 'comprare il latte');
  assert.equal(item, null);
});


test('rejects invalid calendar dates and clock times instead of silently rolling them over', () => {
  const invalidDate = parseVoiceCommand('Aggiungi visita il 32 gennaio');
  const invalidTime = parseVoiceCommand('Aggiungi visita domani alle 25:90');
  assert.equal(invalidDate.when, undefined);
  assert.equal(invalidTime.when, undefined);
  assert.equal(invalidDate.title, 'visita');
  assert.equal(invalidTime.title, 'visita');
});

test('does not match deleted activities', () => {
  const item = findBestVoiceMatch([
    { id: '1', title: 'Comprare il latte', status: 'active', deletedAt: '2026-01-01T00:00:00.000Z' },
  ], 'comprare il latte');
  assert.equal(item, null);
});


test('parses multiple spoken commands separated by poi and e poi', () => {
  const commands = parseVoiceCommands('Aggiungi comprare il latte domani e poi completa chiamare Marco');
  assert.equal(commands.length, 2);
  assert.equal(commands[0].type, 'add');
  assert.equal(commands[0].title, 'comprare il latte');
  assert.equal(commands[1].type, 'complete');
  assert.equal(commands[1].query, 'chiamare marco');
});

test('rejects impossible dates and times without silently normalizing them', () => {
  for (const phrase of [
    'Aggiungi visita il 32 gennaio 2027',
    'Aggiungi visita il 29 febbraio 2027',
    'Aggiungi visita domani alle 24:00',
    'Aggiungi visita domani alle 12:60',
  ]) {
    const command = parseVoiceCommand(phrase);
    assert.equal(command.type, 'add', phrase);
    assert.equal(command.when, undefined, phrase);
  }
  const leapDay = parseVoiceCommand('Aggiungi visita il 29 febbraio 2028 alle 23:59');
  assert.ok(leapDay.when);
});

test('does not select the first activity when duplicate titles are exact matches', () => {
  const item = findBestVoiceMatch([
    { id: '1', title: 'Chiamare Marco', status: 'active' },
    { id: '2', title: 'Chiamare Marco', status: 'active' },
  ], 'chiamare marco');
  assert.equal(item, null);
});

test('Android speech recognition does not force offline mode and logs failures without adding an AI speech SDK', () => {
  const source = fs.readFileSync('lib/voiceCommands.ts', 'utf8');
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.match(source, /android\.speech\.extra\.PREFER_OFFLINE':false/);
  assert.match(source, /voice-command-failed/);
  const dependencies = { ...pkg.dependencies, ...pkg.devDependencies };
  assert.equal(Object.keys(dependencies).some(name => /openai|anthropic|gemini|speech-to-text|whisper/i.test(name)), false);
});

const { parseVoiceAlternatives } = require('../.test-dist-voice/lib/voiceParser.js');

function localDayOffsetIso(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString();
}

test('date without a clock time is all-day at UTC midnight, never an invented 09:00', () => {
  const command = parseVoiceCommand('Aggiungi comprare il latte domani');
  assert.equal(command.type, 'add');
  assert.equal(command.title, 'comprare il latte');
  assert.equal(command.allDay, true);
  assert.equal(command.when, localDayOffsetIso(1));
});

test('add without any date leaves when empty so execution defaults to today all-day', () => {
  const command = parseVoiceCommand('Aggiungi comprare il latte');
  assert.equal(command.type, 'add');
  assert.equal(command.when, undefined);
  assert.equal(command.allDay, undefined);
});

test('date with a clock time is timed, not all-day', () => {
  const command = parseVoiceCommand('Aggiungi visita domani alle 15');
  assert.equal(command.allDay, false);
  const when = new Date(command.when);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  assert.equal(when.getDate(), tomorrow.getDate());
  assert.equal(when.getHours(), 15);
  assert.equal(when.getMinutes(), 0);
});

test('bare phrases without an initial verb are understood', () => {
  const dateFirst = parseVoiceCommand('Domani chiama Eric');
  assert.equal(dateFirst.type, 'add');
  assert.equal(dateFirst.title, 'chiama Eric');
  assert.equal(dateFirst.allDay, true);
  assert.equal(dateFirst.when, localDayOffsetIso(1));

  const infinitive = parseVoiceCommand('Chiamare Eric domani alle 10');
  assert.equal(infinitive.type, 'add');
  assert.equal(infinitive.title, 'Chiamare Eric');
  assert.equal(infinitive.allDay, false);
  assert.equal(new Date(infinitive.when).getHours(), 10);

  const evening = parseVoiceCommand('Aggiungi pizza stasera');
  assert.equal(evening.type, 'add');
  assert.equal(evening.title, 'pizza');
  assert.equal(evening.allDay, false);
  assert.equal(new Date(evening.when).getHours(), 19);
  assert.equal(new Date(evening.when).getDate(), new Date().getDate());
});

test('domattina, fra mezz\'ora and word clock times are parsed and stripped from the title', () => {
  const morning = parseVoiceCommand('Aggiungi palestra domattina');
  assert.equal(morning.title, 'palestra');
  assert.equal(morning.allDay, false);
  assert.equal(new Date(morning.when).getHours(), 9);

  const halfHour = parseVoiceCommand('Aggiungi chiamare Marco fra mezz\'ora');
  assert.equal(halfHour.title, 'chiamare Marco');
  assert.equal(halfHour.allDay, false);
  const deltaMinutes = (new Date(halfHour.when).getTime() - Date.now()) / 60000;
  assert.ok(deltaMinutes > 28 && deltaMinutes < 32, `delta ${deltaMinutes}`);

  const wordTime = parseVoiceCommand('Aggiungi visita domani alle tre del pomeriggio');
  assert.equal(wordTime.title, 'visita');
  assert.equal(new Date(wordTime.when).getHours(), 15);

  const wordTimeMinutes = parseVoiceCommand('Aggiungi visita domani alle quindici e trenta');
  assert.equal(wordTimeMinutes.title, 'visita');
  assert.equal(new Date(wordTimeMinutes.when).getHours(), 15);
  assert.equal(new Date(wordTimeMinutes.when).getMinutes(), 30);
});

test('move to a date without a clock time carries allDay', () => {
  const command = parseVoiceCommand('Sposta comprare il latte a domani');
  assert.equal(command.type, 'move');
  assert.equal(command.query, 'comprare il latte');
  assert.equal(command.allDay, true);
  assert.equal(command.when, localDayOffsetIso(1));
});

test('transcription alternatives are tried in order until one parses', () => {
  const picked = parseVoiceAlternatives(['aggiungi comprare il latte domani', 'Domani chiama Eric']);
  assert.equal(picked.transcript, 'aggiungi comprare il latte domani');
  assert.equal(picked.commands.length, 1);

  const second = parseVoiceAlternatives(['xyzzy plover', 'Domani chiama Eric']);
  assert.equal(second.transcript, 'Domani chiama Eric');
  assert.equal(second.commands[0].type, 'add');

  const none = parseVoiceAlternatives(['xyzzy plover']);
  assert.equal(none.commands.length, 0);
});

test('voice recognition language is independent from the UI language and defaults to Italian', () => {
  const capture = fs.readFileSync('app/(tabs)/capture.tsx', 'utf8');
  const voiceLanguage = fs.readFileSync('lib/voiceLanguage.ts', 'utf8');
  assert.match(capture, /listenForVoiceCommand\(localeForLanguage\(await getVoiceLanguage\(\)\)\)/);
  assert.doesNotMatch(capture, /listenForVoiceCommand\(localeForLanguage\(language\)\)/);
  assert.match(voiceLanguage, /DEFAULT_VOICE_LANGUAGE:Language='it'/);
});

test('voice execution applies FlowOS defaults and waits for Google destinations', () => {
  const capture = fs.readFileSync('app/(tabs)/capture.tsx', 'utf8');
  assert.match(capture, /durationMinutes:allDay\?1440:60/);
  assert.match(capture, /minutesBefore:0/);
  assert.match(capture, /await destinationsReadyRef\.current/);
  assert.match(capture, /destinationsRef\.current\.calendarId/);
  assert.match(capture, /destinationsRef\.current\.taskListId/);
  assert.match(capture, /dueAt:item\.kind==='event'\?undefined:command\.when/);
});

test('Android recognition returns every alternative and distinguishes cancellation', () => {
  const source = fs.readFileSync('lib/voiceCommands.ts', 'utf8');
  assert.match(source, /values\.map\(value=>String\(value/);
  assert.match(source, /result\.resultCode===0/);
  assert.match(source, /Nessun comando riconosciuto/);
});
