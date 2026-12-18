/*
 * Overnight: pure sleep calculations. No DOM, no storage.
 * Loaded as a plain script in the browser (window.Sleep) and as a CommonJS
 * module in Node for the tests.
 *
 * Time model: each diary entry belongs to a "night of" date (YYYY-MM-DD), the
 * calendar date on which the person went to bed in the evening. Clock times are
 * turned into absolute minutes measured from 00:00 of that date. The first time
 * of the night (into bed) is placed on the evening of the date if it is at or
 * after noon, otherwise on the next morning (after midnight). Every later time
 * is placed at its first occurrence at or after the time before it, so a night
 * always runs forward and can cross midnight.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Sleep = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY = 1440;
  const NOON = 720;

  /* ---------- clock and date helpers ---------- */

  function parseClock(hhmm) {
    if (typeof hhmm !== 'string') return null;
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h > 23 || min > 59) return null;
    return h * 60 + min;
  }

  function mod(n, m) {
    return ((n % m) + m) % m;
  }

  /** Minutes (any integer, may be negative or above a day) to "HH:MM" on a 24h clock. */
  function formatClock(minutes) {
    const t = mod(Math.round(minutes), DAY);
    const h = Math.floor(t / 60);
    const m = t % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }

  /** Minutes to "7h 30m" (or "45m"). Negative values keep their sign. */
  function formatDuration(minutes) {
    if (minutes == null || !isFinite(minutes)) return '-';
    const sign = minutes < 0 ? '-' : '';
    const t = Math.round(Math.abs(minutes));
    const h = Math.floor(t / 60);
    const m = t % 60;
    if (h === 0) return sign + m + 'm';
    if (m === 0) return sign + h + 'h';
    return sign + h + 'h ' + m + 'm';
  }

  function parseDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return null;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (d.getUTCMonth() !== Number(m[2]) - 1) return null;
    return d;
  }

  function isoDate(d) {
    return d.toISOString().slice(0, 10);
  }

  function addDays(iso, n) {
    const d = parseDate(iso);
    d.setUTCDate(d.getUTCDate() + n);
    return isoDate(d);
  }

  /** Whole days from a to b (b - a). */
  function dayDiff(a, b) {
    return Math.round((parseDate(b) - parseDate(a)) / 86400000);
  }

  /** Local "today" as YYYY-MM-DD. */
  function todayLocal(now) {
    const d = now || new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  /**
   * The night a morning entry most likely describes: before 18:00 it is the
   * night that began yesterday evening; from 18:00 it is tonight.
   */
  function defaultNightOf(now) {
    const d = now ? new Date(now.getTime()) : new Date();
    if (d.getHours() < 18) d.setDate(d.getDate() - 1);
    return todayLocal(d);
  }

  /* ---------- one night ---------- */

  const NUM_FIELDS = ['sol', 'awakenings', 'waso', 'nap', 'quality'];

  /**
   * Validates a raw entry and returns its absolute timeline and metrics, or
   * { errors: [...] } describing what is wrong.
   *
   * Fields: date, bed, lightsOut, sol (min), awakenings, waso (min),
   * finalWake, outOfBed, quality (1-5), free (bool), nap (min), notes.
   */
  function analyzeNight(entry) {
    const errors = [];
    if (!entry || !parseDate(entry.date)) errors.push('Pick the date of the night.');
    const clocks = {};
    for (const key of ['bed', 'lightsOut', 'finalWake', 'outOfBed']) {
      const v = parseClock(entry && entry[key]);
      if (v == null) errors.push('Enter a time for ' + FIELD_NAMES[key] + '.');
      clocks[key] = v;
    }
    for (const key of NUM_FIELDS) {
      const v = entry ? entry[key] : undefined;
      if (v === undefined || v === null || v === '') continue;
      if (!isFinite(Number(v)) || Number(v) < 0) errors.push(FIELD_NAMES[key] + ' must be zero or more.');
    }
    if (errors.length) return { errors };

    const sol = Number(entry.sol) || 0;
    const waso = Number(entry.waso) || 0;

    let t = clocks.bed;
    if (t < NOON) t += DAY;
    const bed = t;
    const lightsOut = after(bed, clocks.lightsOut);
    const finalWake = after(lightsOut, clocks.finalWake);
    const outOfBed = after(finalWake, clocks.outOfBed);

    const tib = outOfBed - bed;
    if (tib > 20 * 60) errors.push('That is more than 20 hours in bed. Check the times and the AM/PM.');
    const span = finalWake - lightsOut; // trying to sleep until final wake
    if (sol > span) errors.push('Time to fall asleep is longer than the whole night.');
    if (sol + waso > span) errors.push('Time awake adds up to more than the night.');
    if (errors.length) return { errors };

    const onset = lightsOut + sol;
    const tst = Math.max(0, span - sol - waso);
    const se = tib > 0 ? (tst / tib) * 100 : 0;
    // MCTQ-style midpoint: halfway between sleep onset and sleep end.
    const sleepSpan = finalWake - onset;
    const mid = onset + sleepSpan / 2;
    return {
      errors: [],
      date: entry.date,
      free: !!entry.free,
      bed, lightsOut, onset, finalWake, outOfBed,
      sol, waso,
      awakenings: Number(entry.awakenings) || 0,
      nap: Number(entry.nap) || 0,
      quality: entry.quality ? Number(entry.quality) : null,
      tib, tst, se, sleepSpan, mid,
      source: entry.source || null,
      stages: entry.stages || null,
    };
  }

  const FIELD_NAMES = {
    bed: 'getting into bed', lightsOut: 'trying to sleep', finalWake: 'final waking', outOfBed: 'getting out of bed',
    sol: 'Time to fall asleep', awakenings: 'Number of awakenings', waso: 'Time awake during the night',
    nap: 'Nap time', quality: 'Quality',
  };

  function after(prev, clock) {
    let t = mod(prev, DAY);
    let base = prev - t;
    let v = base + clock;
    if (v < prev) v += DAY;
    return v;
  }

  /* ---------- many nights ---------- */

  function analyzeAll(entries) {
    return entries
      .map(analyzeNight)
      .filter((n) => n.errors.length === 0)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  /** Nights whose date falls within the last `days` days ending at `endDate` (inclusive). */
  function lastNights(nights, days, endDate) {
    const start = addDays(endDate, -(days - 1));
    return nights.filter((n) => n.date >= start && n.date <= endDate);
  }

  function mean(xs) {
    if (!xs.length) return null;
    return xs.reduce((s, x) => s + x, 0) / xs.length;
  }

  function sd(xs) {
    if (xs.length < 2) return null;
    const m = mean(xs);
    return Math.sqrt(xs.reduce((s, x) => s + (x - m) * (x - m), 0) / (xs.length - 1));
  }

  function summarize(nights) {
    if (!nights.length) return null;
    const quals = nights.map((n) => n.quality).filter((q) => q != null);
    return {
      count: nights.length,
      tst: mean(nights.map((n) => n.tst)),
      tib: mean(nights.map((n) => n.tib)),
      se: mean(nights.map((n) => n.se)),
      sol: mean(nights.map((n) => n.sol)),
      waso: mean(nights.map((n) => n.waso)),
      quality: quals.length ? mean(quals) : null,
      // Timing spread, in minutes. Times are measured from 00:00 of the night's
      // date, so an evening and the following early morning compare correctly.
      onsetSd: sd(nights.map((n) => n.onset)),
      wakeSd: sd(nights.map((n) => n.finalWake)),
    };
  }

  /**
   * Sleep balance against a nightly target over the given nights: the sum of
   * (sleep - target). Negative means sleep was short of the target.
   */
  function sleepBalance(nights, targetMinutes) {
    return nights.reduce((s, n) => s + (n.tst - targetMinutes), 0);
  }

  /* ---------- chronotype and social jetlag (MCTQ) ---------- */

  /**
   * Chronotype from diary nights, following the Munich ChronoType
   * Questionnaire (Roenneberg et al. 2003; 2012):
   *   MSW / MSF  mid-sleep on work and free days
   *   SDW / SDF  sleep duration (onset to end) on work and free days
   *   SDweek     (SDW * wd + SDF * (7 - wd)) / 7
   *   MSFsc      MSF - (SDF - SDweek) / 2, applied only when SDF > SDW
   *   social jetlag = |MSF - MSW|
   * Midpoints are returned as minutes from 00:00 of the night's date, so 4:30
   * the next morning is 1710. Needs at least two of each kind of night.
   */
  function chronotype(nights, workdaysPerWeek) {
    const wd = workdaysPerWeek == null ? 5 : workdaysPerWeek;
    const work = nights.filter((n) => !n.free);
    const free = nights.filter((n) => n.free);
    const result = { workCount: work.length, freeCount: free.length, ready: false };
    if (work.length < 2 || free.length < 2) return result;
    const msw = mean(work.map((n) => n.mid));
    const msf = mean(free.map((n) => n.mid));
    const sdw = mean(work.map((n) => n.sleepSpan));
    const sdf = mean(free.map((n) => n.sleepSpan));
    const sdweek = (sdw * wd + sdf * (7 - wd)) / 7;
    const msfsc = sdf > sdw ? msf - (sdf - sdweek) / 2 : msf;
    return Object.assign(result, {
      ready: true,
      msw, msf, sdw, sdf, sdweek, msfsc,
      socialJetlag: Math.abs(msf - msw),
      type: chronotypeLabel(msfsc),
    });
  }

  /**
   * Broad label from MSFsc. Cut points are population dependent; these follow
   * the common early (before 4:00), intermediate (4:00 to 4:59), late (5:00 on)
   * grouping used in MCTQ studies.
   */
  function chronotypeLabel(msfsc) {
    const clock = mod(msfsc, DAY);
    // Bring evening midpoints (e.g. 23:30) below small morning values.
    const h = (clock >= NOON ? clock - DAY : clock) / 60;
    if (h < 4) return 'early';
    if (h < 5) return 'intermediate';
    return 'late';
  }

  /* ---------- Sleep Regularity Index (Phillips et al. 2017) ---------- */

  /**
   * SRI = -100 + 200 / (M (N - 1)) * sum over days and epochs of [same state
   * 24 h later]. 100 is identical days, 0 is random. Uses the most recent run
   * of consecutive nights; the paper asks for at least 7. Sleep is treated as
   * one block from onset to final waking (diary data does not say when the
   * night-time awakenings happened); naps are ignored.
   * Returns { sri, nights } or null when the run is shorter than minNights.
   */
  function sleepRegularityIndex(nights, minNights) {
    const need = minNights || 7;
    const run = latestConsecutiveRun(nights);
    if (run.length < need) return null;
    const first = run[0].date;
    const N = run.length; // days, each from noon to noon
    const M = DAY;
    const total = N * M;
    const asleep = new Uint8Array(total);
    for (const n of run) {
      const offset = dayDiff(first, n.date) * DAY - NOON; // timeline starts at noon of the first date
      const a = Math.max(0, Math.round(n.onset + offset));
      const b = Math.min(total, Math.round(n.finalWake + offset));
      for (let i = a; i < b; i++) asleep[i] = 1;
    }
    let same = 0;
    for (let i = 0; i < total - M; i++) if (asleep[i] === asleep[i + M]) same++;
    const sri = -100 + (200 / (M * (N - 1))) * same;
    return { sri, nights: N };
  }

  function latestConsecutiveRun(nights) {
    const byDate = new Map();
    for (const n of nights) byDate.set(n.date, n); // last one wins on duplicates
    const dates = Array.from(byDate.keys()).sort();
    if (!dates.length) return [];
    const run = [byDate.get(dates[dates.length - 1])];
    for (let i = dates.length - 2; i >= 0; i--) {
      if (dayDiff(dates[i], run[0].date) === 1) run.unshift(byDate.get(dates[i]));
      else break;
    }
    return run;
  }

  /* ---------- tonight: cycle-aware bedtime and wake times ---------- */

  /**
   * Bedtimes for a fixed wake time. Each option is `cycles` sleep cycles of
   * `cycleLen` minutes plus the time it takes to fall asleep.
   */
  function bedtimesFor(wakeClock, opts) {
    const o = Object.assign({ latency: 15, cycleLen: 90, cycles: [6, 5, 4] }, opts);
    const wake = parseClock(wakeClock);
    if (wake == null) return [];
    return o.cycles.map((c) => ({
      cycles: c,
      sleep: c * o.cycleLen,
      time: formatClock(wake - c * o.cycleLen - o.latency),
    }));
  }

  /** Wake times if you go to bed at `bedClock` (or now). */
  function wakeTimesFor(bedClock, opts) {
    const o = Object.assign({ latency: 15, cycleLen: 90, cycles: [4, 5, 6] }, opts);
    const bed = parseClock(bedClock);
    if (bed == null) return [];
    return o.cycles.map((c) => ({
      cycles: c,
      sleep: c * o.cycleLen,
      time: formatClock(bed + o.latency + c * o.cycleLen),
    }));
  }

  /* ---------- CBT-I sleep restriction (sleep window) ---------- */

  function roundTo(n, step) {
    return Math.round(n / step) * step;
  }

  /**
   * Starting sleep window: time in bed equals average total sleep time over the
   * baseline diary, never below the floor (5 h by default), rounded to 15 min.
   * Needs at least `minNights` nights (7 by default).
   */
  function initialWindow(nights, opts) {
    const o = Object.assign({ floor: 300, minNights: 7, ceiling: 540 }, opts);
    if (nights.length < o.minNights) return { ready: false, have: nights.length, need: o.minNights };
    const avgTst = mean(nights.map((n) => n.tst));
    const avgSe = mean(nights.map((n) => n.se));
    let tib = roundTo(avgTst, 15);
    tib = Math.min(o.ceiling, Math.max(o.floor, tib));
    return { ready: true, tib, avgTst, avgSe, nights: nights.length };
  }

  /**
   * Weekly titration of the sleep window (Spielman; Perlis et al.):
   *   efficiency at or above `high` (90%, or 85% for older adults): add 15 min
   *   between `low` and `high`: keep it
   *   below `low` (85%, or 80% for older adults): take away 15 min, not below the floor
   */
  function titrate(currentTib, avgSe, opts) {
    const older = opts && opts.olderAdult;
    const o = Object.assign({ step: 15, floor: 300, ceiling: 540, high: older ? 85 : 90, low: older ? 80 : 85 }, opts);
    if (avgSe == null) return { tib: currentTib, action: 'hold', reason: 'No diary nights this week.' };
    if (avgSe >= o.high) {
      const tib = Math.min(o.ceiling, currentTib + o.step);
      return { tib, action: tib > currentTib ? 'extend' : 'hold', reason: 'Efficiency ' + avgSe.toFixed(0) + '% is at or above ' + o.high + '%.' };
    }
    if (avgSe < o.low) {
      const tib = Math.max(o.floor, currentTib - o.step);
      return { tib, action: tib < currentTib ? 'shorten' : 'hold', reason: 'Efficiency ' + avgSe.toFixed(0) + '% is below ' + o.low + '%.' };
    }
    return { tib: currentTib, action: 'hold', reason: 'Efficiency ' + avgSe.toFixed(0) + '% is in the ' + o.low + ' to ' + o.high + '% band.' };
  }

  /** Bedtime for a window anchored on a fixed rise time. */
  function windowBedtime(wakeClock, tib) {
    const wake = parseClock(wakeClock);
    if (wake == null) return null;
    return formatClock(wake - tib);
  }

  /* ---------- CSV ---------- */

  const CSV_FIELDS = ['date', 'bed', 'lightsOut', 'sol', 'awakenings', 'waso', 'finalWake', 'outOfBed', 'nap', 'quality', 'free', 'notes'];

  function csvCell(v) {
    if (v == null) return '';
    const s = String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCSV(entries) {
    const head = CSV_FIELDS.concat(['timeInBed', 'totalSleep', 'efficiency']).join(',');
    const rows = entries.map((e) => {
      const a = analyzeNight(e);
      const ok = a.errors.length === 0;
      return CSV_FIELDS.map((f) => csvCell(e[f]))
        .concat([ok ? Math.round(a.tib) : '', ok ? Math.round(a.tst) : '', ok ? a.se.toFixed(1) : ''])
        .join(',');
    });
    return [head].concat(rows).join('\n');
  }

  function parseCSV(text) {
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    if (!rows.length) return [];
    const head = rows[0].map((h) => h.trim());
    return rows.slice(1).filter((r) => r.some((c) => c.trim() !== '')).map((r) => {
      const e = {};
      head.forEach((h, i) => {
        if (CSV_FIELDS.indexOf(h) === -1) return;
        let v = r[i] == null ? '' : r[i];
        if (h === 'free') v = v === 'true' || v === '1' || v === 'yes';
        else if (NUM_FIELDS.indexOf(h) !== -1) v = v === '' ? '' : Number(v);
        e[h] = v;
      });
      return e;
    });
  }

  return {
    DAY, parseClock, formatClock, formatDuration, parseDate, isoDate, addDays, dayDiff, todayLocal, defaultNightOf,
    analyzeNight, analyzeAll, lastNights, mean, sd, summarize, sleepBalance,
    chronotype, chronotypeLabel, sleepRegularityIndex, latestConsecutiveRun,
    bedtimesFor, wakeTimesFor, initialWindow, titrate, windowBedtime,
    toCSV, parseCSV, CSV_FIELDS,
  };
});
