// Run with: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../js/health.js');
const S = require('../js/sleep.js');

const rec = (start, end, value, source) =>
  '<Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="' + (source || 'Sam&#8217;s Apple Watch') +
  '" sourceVersion="11.0" creationDate="' + end + '" startDate="' + start + '" endDate="' + end +
  '" value="HKCategoryValueSleepAnalysis' + value + '">\n  <MetadataEntry key="HKTimeZone" value="America/Los_Angeles"/>\n </Record>';

// One night, 17 Dec 2026 in California (-0800): in bed 22:50, asleep 23:05, a 10 minute
// waking at 02:00, up at 06:40, out of bed 06:55. Plus a phone estimate that should be ignored.
const NIGHT = [
  rec('2026-12-17 22:50:00 -0800', '2026-12-18 06:55:00 -0800', 'InBed', 'iPhone'),
  rec('2026-12-17 23:05:00 -0800', '2026-12-18 00:05:00 -0800', 'AsleepCore'),
  rec('2026-12-18 00:05:00 -0800', '2026-12-18 01:05:00 -0800', 'AsleepDeep'),
  rec('2026-12-18 01:05:00 -0800', '2026-12-18 02:00:00 -0800', 'AsleepREM'),
  rec('2026-12-18 02:00:00 -0800', '2026-12-18 02:10:00 -0800', 'Awake'),
  rec('2026-12-18 02:10:00 -0800', '2026-12-18 06:40:00 -0800', 'AsleepCore'),
  rec('2026-12-17 23:30:00 -0800', '2026-12-18 07:00:00 -0800', 'AsleepUnspecified', 'iPhone'),
].join('\n');

test('stage names', () => {
  assert.equal(H.stageOf('HKCategoryValueSleepAnalysisInBed'), 'inbed');
  assert.equal(H.stageOf('HKCategoryValueSleepAnalysisAsleepREM'), 'rem');
  assert.equal(H.stageOf('HKCategoryValueSleepAnalysisAsleepCore'), 'core');
  assert.equal(H.stageOf('HKCategoryValueSleepAnalysisAsleep'), 'asleep');
  assert.equal(H.stageOf('In Bed'), 'inbed');
  assert.equal(H.stageOf('Deep'), 'deep');
  assert.equal(H.stageOf('nonsense'), null);
});

test('timestamps with offsets', () => {
  const a = H.parseStamp('2026-12-17 23:05:00 -0800');
  const b = H.parseStamp('2026-12-17T23:05:00-08:00');
  assert.equal(a.t, Date.UTC(2026, 11, 18, 7, 5));
  assert.equal(a.off, -480);
  assert.deepEqual(a, b);
  assert.equal(H.parseStamp('2026-12-18T07:05:00Z').t, a.t);
  assert.equal(H.parseStamp('2026-12-17 23:05:00 +0530').off, 330);
});

test('export.xml records to one diary night', () => {
  const samples = H.samplesFromXml('<HealthData>' + NIGHT + '</HealthData>');
  assert.equal(samples.length, 7);
  assert.equal(samples[1].source, 'Sam’s Apple Watch');
  const nights = H.buildNights(samples);
  assert.equal(nights.length, 1);
  const e = nights[0];
  assert.equal(e.date, '2026-12-17');
  assert.equal(e.bed, '22:50');
  assert.equal(e.sol, 15);
  assert.equal(e.finalWake, '06:40');
  assert.equal(e.outOfBed, '06:55');
  assert.equal(e.waso, 10);
  assert.equal(e.awakenings, 1);
  assert.equal(e.source, 'watch');
  assert.deepEqual(e.stages, { deep: 60, rem: 55, core: 330, asleep: 0, awake: 10 });
  // stage periods for the hypnogram: from sleep onset (23:05 = 1385) to final waking (06:40 next day = 1840), no gaps
  const h = e.hyp;
  assert.equal(h[0][0], 1385);
  assert.equal(h[h.length - 1][0] + h[h.length - 1][1], 1840);
  for (let i = 1; i < h.length; i++) assert.equal(h[i][0], h[i - 1][0] + h[i - 1][1]);
  const mins = (c) => h.filter((x) => x[2] === c).reduce((t, x) => t + x[1], 0);
  assert.deepEqual([mins('d'), mins('r'), mins('c'), mins('w')], [60, 55, 330, 10]);
  const a = S.analyzeNight(e);
  assert.deepEqual(a.errors, []);
  assert.equal(a.tst, 445); // 23:05 to 06:40 is 455 minutes, less 10 awake
  assert.equal(a.tib, 485);
});

test('records split across stream chunks are all found', async () => {
  const xml = '<HealthData>' + NIGHT + '</HealthData>';
  const bytes = new TextEncoder().encode(xml);
  let i = 0;
  const stream = new ReadableStream({
    pull(c) {
      if (i >= bytes.length) return c.close();
      c.enqueue(bytes.slice(i, i + 37)); // awkward chunk size cuts through tags
      i += 37;
    },
  });
  const samples = await H.samplesFromXmlStream(stream, bytes.length);
  assert.equal(samples.length, 7);
});

test('naps and separate nights', () => {
  const xml = [
    rec('2026-12-18 14:00:00 -0800', '2026-12-18 14:40:00 -0800', 'AsleepCore'),
    rec('2026-12-19 00:30:00 -0800', '2026-12-19 08:00:00 -0800', 'AsleepCore'),
    NIGHT,
  ].join('\n');
  const nights = H.buildNights(H.samplesFromXml(xml));
  assert.deepEqual(nights.map((n) => n.date), ['2026-12-17', '2026-12-18']);
  assert.equal(nights[1].nap, 40);
  assert.equal(nights[1].bed, '00:30');
  assert.equal(nights[1].sol, 0); // no in-bed sample: bed is sleep onset
  assert.equal(nights[1].free, true); // the morning after is a Saturday
});

test('Shortcut text lines', () => {
  const text = [
    '2026-12-17T22:50:00-08:00 | 2026-12-18T06:55:00-08:00 | In Bed | iPhone',
    '2026-12-17T23:05:00-08:00 | 2026-12-18T02:00:00-08:00 | Core | Apple Watch',
    '2026-12-18T02:00:00-08:00\t2026-12-18T02:10:00-08:00\tAwake\tApple Watch',
    '2026-12-18T02:10:00-08:00, 2026-12-18T06:40:00-08:00, REM, Apple Watch',
    'not a sample',
  ].join('\n');
  const samples = H.samplesFromText(text);
  assert.equal(samples.length, 4);
  const e = H.buildNights(samples)[0];
  assert.equal(e.date, '2026-12-17');
  assert.equal(e.waso, 10);
  assert.equal(e.finalWake, '06:40');
});

test('merging keeps hand-entered nights and the person\'s own ratings', () => {
  const imported = H.buildNights(H.samplesFromXml(NIGHT));
  const manual = [{ date: '2026-12-17', bed: '23:00', lightsOut: '23:00', finalWake: '07:00', outOfBed: '07:00', quality: 2 }];
  let r = H.mergeEntries(manual, imported);
  assert.equal(r.kept, 1);
  assert.equal(r.entries[0].bed, '23:00');
  r = H.mergeEntries(manual, imported, { replaceManual: true });
  assert.equal(r.updated, 1);
  assert.equal(r.entries[0].bed, '22:50');
  assert.equal(r.entries[0].quality, 2);
  // a night that came from the watch earlier is refreshed silently
  const again = H.mergeEntries(r.entries, imported);
  assert.equal(again.updated, 1);
  assert.equal(again.kept, 0);
});
