// Builds tests/fixtures/export.zip: a fake Apple Health export with 14 nights of Apple Watch sleep.
// Run with: node tests/make-fixture.js   (needs the zip command)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const os = require('os');

const pad = (n) => String(n).padStart(2, '0');
function stamp(d) { // d is a Date holding wall-clock time in UTC fields; offset fixed at -0800
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':00 -0800';
}
const rec = (a, b, v, src) => ' <Record type="HKCategoryTypeIdentifierSleepAnalysis" sourceName="' + src + '" sourceVersion="11.0" unit="" creationDate="' + stamp(b) + '" startDate="' + stamp(a) + '" endDate="' + stamp(b) + '" value="HKCategoryValueSleepAnalysis' + v + '"/>';
let seed = 3;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const lines = [];
for (let i = 0; i < 14; i++) {
  const day = new Date(Date.UTC(2026, 11, 4 + i));
  const bed = new Date(day.getTime() + (22 * 60 + 40 + Math.round(rnd() * 50)) * 60000);
  let t = new Date(bed.getTime() + (10 + Math.round(rnd() * 25)) * 60000);
  const stages = ['Core', 'Deep', 'Core', 'REM', 'Awake', 'Core', 'Deep', 'Core', 'REM', 'Core', 'REM'];
  for (const s of stages) {
    const len = s === 'Awake' ? 4 + Math.round(rnd() * 12) : s === 'Deep' ? 30 + Math.round(rnd() * 25) : s === 'REM' ? 20 + Math.round(rnd() * 20) : 35 + Math.round(rnd() * 30);
    const end = new Date(t.getTime() + len * 60000);
    lines.push(rec(t, end, 'Asleep' + (s === 'Awake' ? '' : s), 'Sam&#8217;s Apple Watch').replace('AsleepAwake', 'Awake').replace('"HKCategoryValueSleepAnalysisAsleep"', '"HKCategoryValueSleepAnalysisAwake"'));
    t = end;
  }
  const out = new Date(t.getTime() + (5 + Math.round(rnd() * 15)) * 60000);
  lines.push(rec(bed, out, 'InBed', 'iPhone'));
  lines.push(' <Record type="HKQuantityTypeIdentifierHeartRate" sourceName="Apple Watch" unit="count/min" startDate="' + stamp(bed) + '" endDate="' + stamp(bed) + '" value="58"/>');
}
const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE HealthData [\n<!ATTLIST Record type CDATA #REQUIRED>\n]>\n<HealthData locale="en_US">\n' + lines.join('\n') + '\n</HealthData>\n';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hk-'));
fs.mkdirSync(path.join(dir, 'apple_health_export'));
fs.writeFileSync(path.join(dir, 'apple_health_export', 'export.xml'), xml);
fs.writeFileSync(path.join(dir, 'apple_health_export', 'export_cda.xml'), '<ClinicalDocument/>');
const outZip = path.join(__dirname, 'fixtures', 'export.zip');
fs.rmSync(outZip, { force: true });
execFileSync('zip', ['-r', '-q', outZip, 'apple_health_export'], { cwd: dir });
fs.rmSync(dir, { recursive: true, force: true });
console.log('wrote', outZip, fs.statSync(outZip).size, 'bytes');
