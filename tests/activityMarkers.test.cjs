const test = require('node:test');
const assert = require('node:assert/strict');
const { parseActivityTitle, formatActivityTitle, EMPTY_ACTIVITY_MARKERS } = require('../.test-dist-notifications/lib/activityMarkers.js');

test('activity markers are stored as a compact title prefix and parsed separately', () => {
  const markers = { people: 'together', place: 'home', timeOfDay: null, duration: null, online: true, travel: false };
  const formatted = formatActivityTitle('Preparare il report', markers);
  assert.equal(formatted, '👥 🏠 💻 Preparare il report');
  assert.deepEqual(parseActivityTitle(formatted), { title: 'Preparare il report', markers });
});

test('unmarked legacy titles remain unchanged and receive neutral marker defaults', () => {
  assert.deepEqual(parseActivityTitle('Chiamare Marco'), {
    title: 'Chiamare Marco',
    markers: EMPTY_ACTIVITY_MARKERS,
  });
  assert.equal(formatActivityTitle('Chiamare Marco', EMPTY_ACTIVITY_MARKERS), 'Chiamare Marco');
});

test('marker formatting replaces old marker choices instead of accumulating conflicts', () => {
  const old = formatActivityTitle('Fare la spesa', { people: 'solo', place: 'anywhere', timeOfDay: null, duration: null, online: false, travel: false });
  const parsed = parseActivityTitle(old);
  assert.equal(formatActivityTitle(parsed.title, { ...parsed.markers, people: 'together', place: 'home' }), '👥 🏠 Fare la spesa');
});

test('leading whitespace and multiple markers are parsed consistently', () => {
  assert.deepEqual(parseActivityTitle(' 👤  🌍  💻  Studiare'), {
    title: 'Studiare',
    markers: { people: 'solo', place: 'anywhere', timeOfDay: null, duration: null, online: true, travel: false },
  });
});

test('new place and time-of-day markers round-trip, with exclusive online/travel state',()=>{const markers={people:null,place:'transport',timeOfDay:'evening',duration:null,online:false,travel:true};const title=formatActivityTitle('Rientrare',markers);assert.equal(title,'🚆 🌆 🚗 Rientrare');assert.deepEqual(parseActivityTitle(title),{title:'Rientrare',markers});const online=formatActivityTitle('Call',{...markers,online:true,travel:true});assert.equal(online,'🚆 🌆 💻 Call');assert.deepEqual(parseActivityTitle(online).markers,{...markers,online:true,travel:false});});


test('duration characteristics round-trip as mutually exclusive markers', () => {
  for (const [duration, emoji] of [['short','⚡'],['medium','🕒'],['long','⏳']]) {
    const title = formatActivityTitle('Preparare la presentazione', { ...EMPTY_ACTIVITY_MARKERS, duration });
    assert.equal(title, `${emoji} Preparare la presentazione`);
    assert.deepEqual(parseActivityTitle(title).markers, { ...EMPTY_ACTIVITY_MARKERS, duration });
  }
});
