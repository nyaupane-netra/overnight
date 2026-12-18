// Run with: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/sleep.js');

const night = (o) => Object.assign({
  date: '2026-12-01', bed: '22:30', lightsOut: '22:45', sol: 20, awakenings: 1, waso: 10,
  finalWake: '06:30', outOfBed: '06:45', quality: 3, free: false,
}, o);

test('clock parsing and formatting', () => {
  assert.equal(S.parseClock('07:05'), 425);
  assert.equal(S.parseClock('7:05'), 425);
  assert.equal(S.parseClock('24:00'), null);
  assert.equal(S.parseClock('ab'), null);
  assert.equal(S.formatClock(-30), '23:30');
  assert.equal(S.formatClock(1440 + 75), '01:15');
  assert.equal(S.formatDuration(450), '7h 30m');
  assert.equal(S.formatDuration(45), '45m');
  assert.equal(S.formatDuration(-90), '-1h 30m');
});

test('dates', () => {
  assert.equal(S.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(S.dayDiff('2026-02-27', '2026-03-01'), 2);
  assert.equal(S.parseDate('2026-02-30'), null);
  assert.equal(S.defaultNightOf(new Date(2026, 11, 18, 7, 0)), '2026-12-17');
  assert.equal(S.defaultNightOf(new Date(2026, 11, 18, 21, 0)), '2026-12-18');
});

test('a normal night across midnight', () => {
  const a = S.analyzeNight(night());
  assert.deepEqual(a.errors, []);
  assert.equal(a.bed, 22 * 60 + 30);
  assert.equal(a.finalWake, 1440 + 390);
  assert.equal(a.tib, 495); // 22:30 -> 06:45
  assert.equal(a.tst, 465 - 20 - 10); // 22:45 -> 06:30 minus latency and WASO
  assert.ok(Math.abs(a.se - (435 / 495) * 100) < 1e-9);
  assert.equal(a.onset, 22 * 60 + 45 + 20);
  assert.equal(a.mid, a.onset + (a.finalWake - a.onset) / 2);
});

test('bed after midnight belongs to the night before', () => {
  const a = S.analyzeNight(night({ bed: '01:10', lightsOut: '01:20', finalWake: '09:00', outOfBed: '09:30' }));
  assert.deepEqual(a.errors, []);
  assert.equal(a.bed, 1440 + 70);
  assert.equal(a.tib, 500);
});

test('invalid entries report errors', () => {
  assert.ok(S.analyzeNight(night({ bed: '' })).errors.length);
  assert.ok(S.analyzeNight(night({ sol: -5 })).errors.length);
  assert.ok(S.analyzeNight(night({ sol: 600 })).errors.length);
  assert.ok(S.analyzeNight(night({ date: 'nope' })).errors.length);
});

test('summary and balance', () => {
  const nights = S.analyzeAll([night({ date: '2026-12-01' }), night({ date: '2026-12-02', waso: 70 })]);
  const s = S.summarize(nights);
  assert.equal(s.count, 2);
  assert.equal(s.tst, (435 + 375) / 2);
  assert.equal(S.sleepBalance(nights, 420), 15 - 45);
});

test('lastNights window is inclusive', () => {
  const nights = S.analyzeAll(['2026-12-01', '2026-12-05', '2026-12-07'].map((d) => night({ date: d })));
  assert.equal(S.lastNights(nights, 7, '2026-12-07').length, 3);
  assert.equal(S.lastNights(nights, 3, '2026-12-07').length, 2);
});

test('cycle calculator', () => {
  const b = S.bedtimesFor('07:00');
  assert.deepEqual(b.map((x) => x.time), ['21:45', '23:15', '00:45']);
  const w = S.wakeTimesFor('23:00');
  assert.deepEqual(w.map((x) => x.time), ['05:15', '06:45', '08:15']);
  assert.equal(S.bedtimesFor('07:00', { latency: 30, cycles: [5] })[0].time, '23:00');
});

test('identical nights give an SRI of 100', () => {
  const entries = [];
  for (let i = 0; i < 7; i++) entries.push(night({ date: S.addDays('2026-12-01', i) }));
  const r = S.sleepRegularityIndex(S.analyzeAll(entries));
  assert.equal(r.nights, 7);
  assert.ok(Math.abs(r.sri - 100) < 1e-9);
});

test('SRI drops with irregular timing and needs 7 consecutive nights', () => {
  const entries = [];
  for (let i = 0; i < 7; i++) {
    const late = i % 2 === 1;
    entries.push(night({ date: S.addDays('2026-12-01', i), bed: late ? '02:00' : '22:00', lightsOut: late ? '02:00' : '22:00', sol: 0, waso: 0, finalWake: late ? '10:00' : '06:00', outOfBed: late ? '10:00' : '06:00' }));
  }
  const nights = S.analyzeAll(entries);
  const r = S.sleepRegularityIndex(nights);
  // 4 of 8 asleep hours shift every day: 240 mismatched minutes per day pair.
  const expected = -100 + (200 / (1440 * 6)) * (6 * (1440 - 2 * 240));
  assert.ok(Math.abs(r.sri - expected) < 1e-9, r.sri + ' vs ' + expected);
  assert.equal(S.sleepRegularityIndex(nights.slice(0, 6)), null);
  // a gap breaks the run
  const gap = nights.filter((n) => n.date !== '2026-12-04');
  assert.equal(S.sleepRegularityIndex(gap), null);
});

test('MCTQ chronotype and social jetlag', () => {
  const entries = [];
  // work nights: asleep 23:00-06:00 (7h, mid 02:30)
  for (let i = 0; i < 5; i++) entries.push(night({ date: S.addDays('2026-12-01', i), bed: '23:00', lightsOut: '23:00', sol: 0, waso: 0, finalWake: '06:00', outOfBed: '06:00' }));
  // free nights: asleep 00:00-09:00 (9h, mid 04:30)
  for (let i = 5; i < 7; i++) entries.push(night({ date: S.addDays('2026-12-01', i), free: true, bed: '00:00', lightsOut: '00:00', sol: 0, waso: 0, finalWake: '09:00', outOfBed: '09:00' }));
  const c = S.chronotype(S.analyzeAll(entries), 5);
  assert.equal(c.ready, true);
  assert.equal(c.msw, 1440 + 150);
  assert.equal(c.msf, 1440 + 270);
  assert.equal(c.socialJetlag, 120);
  const sdweek = (420 * 5 + 540 * 2) / 7;
  assert.ok(Math.abs(c.msfsc - (1440 + 270 - (540 - sdweek) / 2)) < 1e-9);
  assert.equal(c.type, 'early'); // MSFsc about 03:47
  assert.equal(S.chronotype(S.analyzeAll(entries.slice(0, 6))).ready, false);
});

test('chronotype labels', () => {
  assert.equal(S.chronotypeLabel(1440 + 180), 'early');
  assert.equal(S.chronotypeLabel(23 * 60 + 30), 'early');
  assert.equal(S.chronotypeLabel(1440 + 270), 'intermediate');
  assert.equal(S.chronotypeLabel(1440 + 330), 'late');
});

test('sleep restriction: initial window', () => {
  const few = S.analyzeAll([night()]);
  assert.equal(S.initialWindow(few).ready, false);
  const week = [];
  for (let i = 0; i < 7; i++) week.push(night({ date: S.addDays('2026-12-01', i), waso: 120 }));
  const w = S.initialWindow(S.analyzeAll(week));
  assert.equal(w.ready, true);
  assert.equal(w.tib, 330); // avg TST 325 min, rounded to 15
  const short = week.map((e) => Object.assign({}, e, { waso: 250 }));
  assert.equal(S.initialWindow(S.analyzeAll(short)).tib, 300); // floor
});

test('sleep restriction: titration', () => {
  assert.equal(S.titrate(360, 92).tib, 375);
  assert.equal(S.titrate(360, 87).action, 'hold');
  assert.equal(S.titrate(360, 80).tib, 345);
  assert.equal(S.titrate(300, 70).tib, 300);
  assert.equal(S.titrate(360, 86, { olderAdult: true }).tib, 375);
  assert.equal(S.titrate(360, 82, { olderAdult: true }).action, 'hold');
  assert.equal(S.windowBedtime('06:30', 360), '00:30');
});

test('CSV round trip', () => {
  const entries = [night({ notes: 'coffee, late "dinner"' }), night({ date: '2026-12-02', free: true })];
  const csv = S.toCSV(entries);
  const back = S.parseCSV(csv);
  assert.equal(back.length, 2);
  assert.equal(back[0].notes, 'coffee, late "dinner"');
  assert.equal(back[1].free, true);
  assert.equal(back[0].sol, 20);
  assert.deepEqual(S.analyzeNight(back[0]).tst, S.analyzeNight(entries[0]).tst);
});
