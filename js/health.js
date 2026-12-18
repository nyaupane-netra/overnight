/*
 * Overnight: Apple Health / Apple Watch sleep import.
 *
 * A web page cannot read HealthKit, so sleep comes in two ways:
 *  1. The Health app's own export (Profile > Export All Health Data), a zip
 *     holding export.xml. Every HKCategoryTypeIdentifierSleepAnalysis record in
 *     it is read, streaming, so a file of several hundred megabytes is fine.
 *  2. Text from an iOS Shortcut that runs "Find Health Samples" for sleep and
 *     copies one line per sample (start, end, stage, source) to the clipboard.
 *
 * Samples are grouped into nights and turned into ordinary diary entries.
 * Pure functions are shared with Node for the tests; the file and zip reading
 * at the bottom needs a browser.
 */
(function (root, factory) {
  const api = factory(root.Sleep || (typeof require === 'function' ? require('./sleep.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Health = api;
})(typeof self !== 'undefined' ? self : this, function (S) {
  'use strict';

  const MIN = 60000;
  const ASLEEP = { core: 1, deep: 1, rem: 1, asleep: 1 };

  /* ---------- parsing samples ---------- */

  /** HealthKit sleep value (or a Shortcuts label) to a stage name. */
  function stageOf(value) {
    const v = String(value || '').toLowerCase().replace(/[^a-z]/g, '');
    if (!v) return null;
    if (v.indexOf('inbed') !== -1) return 'inbed';
    if (v.indexOf('awake') !== -1) return 'awake';
    if (v.indexOf('deep') !== -1) return 'deep';
    if (v.indexOf('rem') !== -1) return 'rem';
    if (v.indexOf('core') !== -1 || v.indexOf('light') !== -1) return 'core';
    if (v.indexOf('asleep') !== -1 || v.indexOf('unspecified') !== -1 || v === 'sleep') return 'asleep';
    return null;
  }

  const TS = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s?(Z|[+-]\d{2}:?\d{2})?/g;

  /**
   * "2026-12-17 23:10:00 -0800" (Health export) or "2026-12-17T23:10:00-08:00"
   * (ISO 8601, as Shortcuts writes it) to { t: epoch ms, off: minutes east of UTC }.
   * A time without an offset is taken as this device's local time.
   */
  function parseStamp(str) {
    TS.lastIndex = 0;
    const m = TS.exec(str);
    if (!m) return null;
    return stampFromMatch(m);
  }

  function stampFromMatch(m) {
    const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    let off;
    if (m[7] === 'Z') off = 0;
    else if (m[7]) {
      const z = m[7].replace(':', '');
      off = (z[0] === '-' ? -1 : 1) * (Number(z.slice(1, 3)) * 60 + Number(z.slice(3, 5)));
    } else {
      off = -new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTimezoneOffset();
    }
    return { t: wall - off * MIN, off };
  }

  function decodeXml(s) {
    return s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (all, e) => {
      const k = e.toLowerCase();
      if (k === 'amp') return '&';
      if (k === 'lt') return '<';
      if (k === 'gt') return '>';
      if (k === 'quot') return '"';
      if (k === 'apos') return "'";
      const code = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return isFinite(code) ? String.fromCodePoint(code) : all;
    });
  }

  const RECORD = /<Record\b[^>]*?type="HKCategoryTypeIdentifierSleepAnalysis"[^>]*>/g;
  const ATTR = /(\w+)="([^"]*)"/g;

  /** Sleep samples from a piece of export.xml (any number of complete tags). */
  function samplesFromXml(text) {
    const out = [];
    RECORD.lastIndex = 0;
    let m;
    while ((m = RECORD.exec(text))) {
      const a = {};
      ATTR.lastIndex = 0;
      let am;
      while ((am = ATTR.exec(m[0]))) a[am[1]] = am[2];
      const s = sample(a.startDate, a.endDate, a.value, decodeXml(a.sourceName || ''));
      if (s) out.push(s);
    }
    return out;
  }

  /** Sleep samples from Shortcut text: one sample per line, two timestamps and a stage in any order. */
  function samplesFromText(text) {
    const out = [];
    for (const line of String(text || '').split(/\r?\n/)) {
      TS.lastIndex = 0;
      const stamps = [];
      let m;
      while ((m = TS.exec(line))) stamps.push({ m, at: m.index, len: m[0].length });
      if (stamps.length < 2) continue;
      // What is left once the timestamps are removed holds the stage and the source.
      let rest = line;
      for (let i = stamps.length - 1; i >= 0; i--) rest = rest.slice(0, stamps[i].at) + ' ' + rest.slice(stamps[i].at + stamps[i].len);
      const parts = rest.split(/[|\t;,]/).map((p) => p.trim()).filter(Boolean);
      let stage = null;
      const source = [];
      for (const p of parts) {
        const st = stage ? null : stageOf(p);
        if (st) stage = st;
        else source.push(p);
      }
      if (!stage) continue;
      const a = stampFromMatch(stamps[0].m);
      const b = stampFromMatch(stamps[1].m);
      if (b.t > a.t) out.push({ start: a.t, end: b.t, off: a.off, stage, source: source.join(' ') });
    }
    return out;
  }

  function sample(startStr, endStr, value, source) {
    const a = parseStamp(startStr || '');
    const b = parseStamp(endStr || '');
    const stage = stageOf(value);
    if (!a || !b || !stage || b.t <= a.t) return null;
    return { start: a.t, end: b.t, off: a.off, stage, source: source || '' };
  }

  /* ---------- samples to nights ---------- */

  /** Merge overlapping or touching intervals; returns a new sorted array. */
  function union(intervals) {
    const xs = intervals.map((i) => [i[0], i[1]]).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const x of xs) {
      const last = out[out.length - 1];
      if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]);
      else out.push(x);
    }
    return out;
  }

  function total(intervals) {
    return intervals.reduce((s, i) => s + (i[1] - i[0]), 0);
  }

  /** Wall clock pieces of an instant at a given UTC offset. */
  function wall(t, off) {
    const d = new Date(t + off * MIN);
    return { date: S.isoDate(d), minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), hour: d.getUTCHours() };
  }

  /**
   * Group samples into sleep sessions (a gap of more than `gap` minutes starts a
   * new one), then turn each night's main session into a diary entry. Short
   * daytime sessions count as naps for that day's night.
   */
  function buildNights(samples, opts) {
    const o = Object.assign({ gap: 90 }, opts);
    const seen = new Set();
    const xs = samples.filter((s) => {
      const k = s.start + '|' + s.end + '|' + s.stage + '|' + s.source;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    }).sort((a, b) => a.start - b.start);

    const sessions = [];
    let cur = null;
    for (const s of xs) {
      if (cur && s.start <= cur.end + o.gap * MIN) {
        cur.samples.push(s);
        cur.end = Math.max(cur.end, s.end);
      } else {
        cur = { samples: [s], end: s.end };
        sessions.push(cur);
      }
    }

    const nights = new Map(); // date -> { main, napMinutes }
    for (const sess of sessions) {
      const n = summarizeSession(sess.samples);
      if (!n) continue;
      const startWall = wall(n.onset, n.off);
      const isNap = n.asleep < 180 * MIN && startWall.hour >= 9 && startWall.hour < 20;
      const date = isNap || startWall.hour >= 12 ? startWall.date : S.addDays(startWall.date, -1);
      const slot = nights.get(date) || { main: null, nap: 0 };
      if (isNap) slot.nap += n.asleep;
      else if (!slot.main || n.asleep > slot.main.asleep) {
        slot.main = n;
      }
      nights.set(date, slot);
    }

    const entries = [];
    for (const [date, slot] of nights) {
      if (!slot.main) continue;
      entries.push(toEntry(date, slot.main, Math.round(slot.nap / MIN)));
    }
    return entries.sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  function summarizeSession(samples) {
    // When an Apple Watch recorded stages, prefer it over phone estimates for the same night.
    const stageSamples = samples.filter((s) => s.stage !== 'inbed');
    const fromWatch = stageSamples.filter((s) => /watch/i.test(s.source));
    const stages = fromWatch.length ? fromWatch : stageSamples;
    const asleepIv = union(stages.filter((s) => ASLEEP[s.stage]).map((s) => [s.start, s.end]));
    if (!asleepIv.length) return null;
    const onset = asleepIv[0][0];
    const finalWake = asleepIv[asleepIv.length - 1][1];
    const asleep = total(asleepIv);
    const inBed = union(samples.filter((s) => s.stage === 'inbed').map((s) => [s.start, s.end]));
    const bed = inBed.length ? Math.min(inBed[0][0], onset) : onset;
    const outOfBed = inBed.length ? Math.max(inBed[inBed.length - 1][1], finalWake) : finalWake;
    let awakenings = 0;
    for (let i = 1; i < asleepIv.length; i++) if (asleepIv[i][0] - asleepIv[i - 1][1] >= MIN) awakenings++;
    const by = (st) => Math.round(total(union(stages.filter((s) => s.stage === st).map((s) => [s.start, s.end]))) / MIN);
    const off = (stages.find((s) => s.start === onset) || samples[0]).off;
    // Each stage period in order, for the night's hypnogram; overlaps are clipped and gaps between sleep count as awake.
    const periods = [];
    let edge = -Infinity;
    for (const st of stages.filter((x) => ASLEEP[x.stage] || x.stage === 'awake').sort((a, b) => a.start - b.start)) {
      const a = Math.max(st.start, edge, onset);
      const b = Math.min(st.end, finalWake);
      if (b <= a) continue;
      if (edge > -Infinity && a > edge) periods.push([edge, a, 'awake']);
      periods.push([a, b, st.stage]);
      edge = b;
    }
    return {
      onset, finalWake, bed, outOfBed, asleep, awakenings, off, periods,
      stages: { deep: by('deep'), rem: by('rem'), core: by('core'), asleep: by('asleep'), awake: Math.round((finalWake - onset - asleep) / MIN) },
      watch: fromWatch.length > 0,
    };
  }

  function toEntry(date, n, nap) {
    const clock = (t) => S.formatClock(wall(t, n.off).minutes);
    const r = (ms) => Math.round(ms / MIN);
    const morning = S.parseDate(S.addDays(date, 1)).getUTCDay();
    return {
      date,
      bed: clock(n.bed),
      lightsOut: clock(n.bed),
      sol: r(n.onset - n.bed),
      awakenings: n.awakenings,
      waso: Math.max(0, r(n.finalWake - n.onset) - r(n.asleep)),
      finalWake: clock(n.finalWake),
      outOfBed: clock(n.outOfBed),
      nap,
      quality: '',
      free: morning === 0 || morning === 6,
      notes: '',
      source: n.watch ? 'watch' : 'health',
      stages: n.stages,
      hyp: hypnogram(date, n),
    };
  }

  const CODE = { deep: 'd', core: 'c', rem: 'r', awake: 'w', asleep: 's' };

  /**
   * The night's stage periods as [start, minutes, stage code], with start in
   * minutes from 00:00 on the night's date (so 23:30 is 1410 and 02:00 the next
   * morning is 1560). Neighbouring periods of the same stage are joined.
   */
  function hypnogram(date, n) {
    const base = S.parseDate(date).getTime();
    const out = [];
    for (const [a, b, stage] of n.periods || []) {
      const start = Math.round((a + n.off * MIN - base) / MIN);
      const len = Math.round((b + n.off * MIN - base) / MIN) - start;
      if (len <= 0) continue;
      const last = out[out.length - 1];
      if (last && last[2] === CODE[stage] && last[0] + last[1] === start) last[1] += len;
      else out.push([start, len, CODE[stage]]);
    }
    return out;
  }

  /**
   * Merge imported nights into the diary. Nights typed or edited by hand are
   * kept unless replaceManual is set. When an imported night replaces one,
   * the person's own quality rating, notes and free-day choice are kept.
   */
  function mergeEntries(existing, imported, opts) {
    const replaceManual = !!(opts && opts.replaceManual);
    const byDate = new Map(existing.map((e) => [e.date, e]));
    let added = 0, updated = 0, kept = 0;
    for (const e of imported) {
      const old = byDate.get(e.date);
      if (!old) { byDate.set(e.date, e); added++; continue; }
      const manual = !old.source || old.edited;
      if (manual && !replaceManual) { kept++; continue; }
      byDate.set(e.date, Object.assign({}, e, {
        quality: old.quality === undefined ? e.quality : old.quality,
        notes: old.notes || e.notes,
        free: old.free === undefined ? e.free : old.free,
      }));
      updated++;
    }
    return { entries: Array.from(byDate.values()), added, updated, kept };
  }

  /* ---------- reading files (browser) ---------- */

  async function eachTextChunk(stream, onText) {
    const reader = stream.getReader();
    const dec = new TextDecoder('utf-8');
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onText(dec.decode(value, { stream: true }), value.byteLength);
    }
    onText(dec.decode(), 0);
  }

  /** Stream export.xml text and collect sleep samples. onProgress gets a 0..1 fraction. */
  async function samplesFromXmlStream(stream, totalBytes, onProgress) {
    const out = [];
    let buf = '';
    let read = 0;
    let lastReport = 0;
    await eachTextChunk(stream, (text, bytes) => {
      read += bytes;
      buf += text;
      if (buf.indexOf('SleepAnalysis') !== -1) for (const s of samplesFromXml(buf)) out.push(s);
      const cut = buf.lastIndexOf('<');
      buf = cut !== -1 && buf.indexOf('>', cut) === -1 ? buf.slice(cut) : '';
      if (onProgress && totalBytes && read - lastReport > 4 * 1024 * 1024) {
        lastReport = read;
        onProgress(Math.min(1, read / totalBytes));
      }
    });
    return out;
  }

  /** Find export.xml inside the Health export zip and return a stream of its bytes. */
  async function zipEntryStream(file, wanted) {
    const u16 = (v, o) => v.getUint16(o, true);
    const u32 = (v, o) => v.getUint32(o, true);
    const tailLen = Math.min(file.size, 65557);
    const tail = new DataView(await file.slice(file.size - tailLen).arrayBuffer());
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (u32(tail, i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('This is not a zip file.');
    let cdSize = u32(tail, eocd + 12);
    let cdOffset = u32(tail, eocd + 16);
    if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
      // Zip64: the locator sits just before the end record.
      const loc = eocd - 20;
      if (loc < 0 || u32(tail, loc) !== 0x07064b50) throw new Error('Unsupported zip layout.');
      const rec64At = Number(tail.getBigUint64(loc + 8, true));
      const rec = new DataView(await file.slice(rec64At, rec64At + 56).arrayBuffer());
      cdSize = Number(rec.getBigUint64(40, true));
      cdOffset = Number(rec.getBigUint64(48, true));
    }
    const cd = new DataView(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
    const names = new TextDecoder();
    let p = 0;
    while (p + 46 <= cd.byteLength && u32(cd, p) === 0x02014b50) {
      const method = u16(cd, p + 10);
      let comp = u32(cd, p + 20);
      let size = u32(cd, p + 24);
      const nameLen = u16(cd, p + 28), extraLen = u16(cd, p + 30), commentLen = u16(cd, p + 32);
      let local = u32(cd, p + 42);
      const name = names.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
      // Zip64 sizes live in extra field 0x0001, in this order, only for the fields that overflowed.
      let x = p + 46 + nameLen;
      const xEnd = x + extraLen;
      while (x + 4 <= xEnd) {
        const id = u16(cd, x), len = u16(cd, x + 2);
        if (id === 0x0001) {
          let q = x + 4;
          if (size === 0xffffffff) { size = Number(cd.getBigUint64(q, true)); q += 8; }
          if (comp === 0xffffffff) { comp = Number(cd.getBigUint64(q, true)); q += 8; }
          if (local === 0xffffffff) { local = Number(cd.getBigUint64(q, true)); }
        }
        x += 4 + len;
      }
      if (wanted(name)) {
        const lh = new DataView(await file.slice(local, local + 30).arrayBuffer());
        const dataAt = local + 30 + u16(lh, 26) + u16(lh, 28);
        const raw = file.slice(dataAt, dataAt + comp).stream();
        if (method === 0) return { stream: raw, size };
        if (method !== 8) throw new Error('Unsupported zip compression.');
        if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot unzip. Unzip the export first and choose export.xml.');
        return { stream: raw.pipeThrough(new DecompressionStream('deflate-raw')), size };
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    throw new Error('No export.xml found in that zip. Choose the export.zip from the Health app.');
  }

  /** Read a Health export (export.zip or export.xml) into diary entries. */
  async function readHealthFile(file, onProgress) {
    const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    const isZip = head[0] === 0x50 && head[1] === 0x4b;
    let samples;
    if (isZip) {
      const entry = await zipEntryStream(file, (n) => /(^|\/)export\.xml$/i.test(n));
      samples = await samplesFromXmlStream(entry.stream, entry.size, onProgress);
    } else {
      samples = await samplesFromXmlStream(file.stream(), file.size, onProgress);
    }
    return { samples: samples.length, entries: buildNights(samples) };
  }

  return {
    stageOf, parseStamp, samplesFromXml, samplesFromText, union, buildNights, mergeEntries,
    readHealthFile, samplesFromXmlStream,
  };
});
