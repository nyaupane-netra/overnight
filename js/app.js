/* Overnight: the app. State lives in localStorage; nothing leaves the device. */
(function () {
  'use strict';
  const S = window.Sleep;
  const C = window.Charts;
  const KEY = 'overnight.v1';
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  /* ================= state ================= */

  const DEFAULTS = () => ({
    entries: [],
    settings: { target: 450, workdays: 5, cycle: 90 },
    coach: null,
    plan: { mode: 'wake', wake: '07:00', bed: '23:00', latency: null },
    routine: { date: '', done: [] },
    range: 14,
    watch: { last: null },
    deleted: {},
    stamps: {},
  });

  let state = load();

  function load() {
    const base = DEFAULTS();
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (!raw || typeof raw !== 'object') return base;
      return {
        entries: Array.isArray(raw.entries) ? raw.entries : [],
        settings: Object.assign(base.settings, raw.settings || {}),
        coach: raw.coach && typeof raw.coach === 'object' ? raw.coach : null,
        plan: Object.assign(base.plan, raw.plan || {}),
        routine: Object.assign(base.routine, raw.routine || {}),
        range: [7, 14, 30].indexOf(raw.range) !== -1 ? raw.range : 14,
        watch: Object.assign(base.watch, raw.watch || {}),
        deleted: raw.deleted && typeof raw.deleted === 'object' ? raw.deleted : {},
        stamps: raw.stamps && typeof raw.stamps === 'object' ? raw.stamps : {},
      };
    } catch (e) {
      return base;
    }
  }

  /*
   * Every save compares the state with the last saved copy and stamps what
   * changed: a night gets updatedAt, a removed night gets a tombstone in
   * deleted, and a changed section gets stamps[section]. Sync uses these to
   * merge devices, so no other code has to remember to mark changes.
   */
  const SYNCED = ['settings', 'coach', 'plan'];
  let baseline = null;

  const entryKey = (e) => { const c = Object.assign({}, e); delete c.updatedAt; return JSON.stringify(c); };

  function takeBaseline() {
    baseline = { entries: new Map(state.entries.map((e) => [e.date, entryKey(e)])), sections: {} };
    SYNCED.forEach((k) => { baseline.sections[k] = JSON.stringify(state[k]); });
  }

  function stampChanges() {
    const now = Date.now();
    if (!state.deleted) state.deleted = {};
    if (!state.stamps) state.stamps = {};
    const seen = new Set();
    for (const e of state.entries) {
      seen.add(e.date);
      if (baseline.entries.get(e.date) !== entryKey(e)) e.updatedAt = now;
    }
    for (const date of baseline.entries.keys()) if (!seen.has(date)) state.deleted[date] = now;
    SYNCED.forEach((k) => { if (JSON.stringify(state[k]) !== baseline.sections[k]) state.stamps[k] = now; });
  }

  function save(opts) {
    const fromCloud = opts && opts.fromCloud;
    if (!fromCloud) stampChanges();
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch (e) {
      toast('Could not save. This browser is blocking or out of storage.');
    }
    takeBaseline();
    if (!fromCloud && !(opts && opts.noPush)) schedulePush();
  }

  const nights = () => S.analyzeAll(state.entries);
  const today = () => S.todayLocal();

  /** The date of tonight's night: after 06:00 it is today, before that it is still last night. */
  function tonightDate() {
    const d = new Date();
    if (d.getHours() < 6) d.setDate(d.getDate() - 1);
    return S.todayLocal(d);
  }

  function shortDate(iso) {
    return S.parseDate(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /* ================= toast ================= */

  let toastTimer = null;
  function toast(msg, actionLabel, action, ms) {
    const t = $('#toast');
    const btn = $('#toast-action');
    $('#toast-text').textContent = msg;
    btn.hidden = !action;
    btn.textContent = actionLabel || 'Undo';
    btn.onclick = () => { t.hidden = true; if (action) action(); };
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, ms || (action ? 7000 : 3500));
  }

  /* ================= routing ================= */

  const VIEWS = ['tonight', 'diary', 'insights', 'coach', 'wind-down', 'account'];
  let current = null;

  function route() {
    const id = (location.hash || '#tonight').slice(1);
    const view = VIEWS.indexOf(id) !== -1 ? id : 'tonight';
    if (view === current) return;
    current = view;
    VIEWS.forEach((v) => $('#' + v).classList.toggle('active', v === view));
    $$('.tabs a, .account-link').forEach((a) => {
      if (a.dataset.tab === view) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    C.hideTip();
    render(view);
    window.scrollTo(0, 0);
  }

  function render(view) {
    if (view === 'tonight') renderTonight();
    else if (view === 'diary') renderDiary();
    else if (view === 'insights') renderInsights();
    else if (view === 'coach') renderCoach();
    else if (view === 'wind-down') renderWindDown();
    else if (view === 'account') renderAccount();
  }

  function renderCurrent() { render(current); }

  /* ================= tonight ================= */

  function defaultLatency() {
    const recent = S.lastNights(nights(), 14, S.defaultNightOf());
    if (recent.length >= 3) return Math.round(S.mean(recent.map((n) => n.sol)) / 5) * 5;
    return 15;
  }

  function renderTonight() {
    const plan = state.plan;
    const coach = state.coach;
    const win = $('#window-tonight');
    if (coach) {
      win.hidden = false;
      $('#wt-bed').textContent = S.windowBedtime(coach.wake, coach.tib);
      $('#wt-wake').textContent = coach.wake;
      $('#wt-note').textContent = 'From your sleep window coach: not into bed before ' + S.windowBedtime(coach.wake, coach.tib) + ', and only if sleepy. Up at ' + coach.wake + ' whatever the night was like.';
    } else win.hidden = true;

    $$('[data-plan]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.plan === plan.mode)));
    $('#plan-label').textContent = plan.mode === 'wake' ? 'Wake time' : 'Bedtime';
    $('#plan-now').hidden = plan.mode !== 'bed';
    const timeInput = $('#plan-time');
    if (document.activeElement !== timeInput) timeInput.value = plan.mode === 'wake' ? plan.wake : plan.bed;
    const latInput = $('#plan-latency');
    if (document.activeElement !== latInput) latInput.value = plan.latency == null ? defaultLatency() : plan.latency;
    renderOptions();
  }

  function renderOptions() {
    const plan = state.plan;
    const latency = Math.max(0, Math.min(180, Number($('#plan-latency').value) || 0));
    const cycleLen = state.settings.cycle;
    const target = state.settings.target;
    const list = plan.mode === 'wake'
      ? S.bedtimesFor(plan.wake, { latency, cycleLen, cycles: [6, 5, 4] })
      : S.wakeTimesFor(plan.bed, { latency, cycleLen, cycles: [6, 5, 4] });
    const pickIdx = list.reduce((best, o, i) => (Math.abs(o.sleep - target) < Math.abs(list[best].sleep - target) ? i : best), 0);
    $('#plan-options').innerHTML = list.map((o, i) => {
      const verb = plan.mode === 'wake' ? 'Asleep by ' + S.formatClock(S.parseClock(o.time) + latency) : 'If asleep by ' + S.formatClock(S.parseClock(plan.bed) + latency);
      return '<li class="' + (i === pickIdx ? 'pick' : '') + '">' +
        '<span class="label">' + (plan.mode === 'wake' ? 'Into bed at' : 'Wake at') + (i === pickIdx ? ', closest to your goal' : '') + '</span>' +
        '<span class="t">' + o.time + '</span>' +
        '<span class="d">' + o.cycles + ' cycles, ' + S.formatDuration(o.sleep) + ' of sleep. ' + verb + '.</span>' +
        (o.sleep < 420 ? '<span class="warn">Under 7 hours: fine now and then, not every night.</span>' : '') +
        '</li>';
    }).join('');
  }

  function bindTonight() {
    $$('[data-plan]').forEach((b) => b.addEventListener('click', () => {
      state.plan.mode = b.dataset.plan;
      save();
      renderTonight();
    }));
    $('#plan-time').addEventListener('input', (e) => {
      if (S.parseClock(e.target.value) == null) return;
      state.plan[state.plan.mode] = e.target.value;
      save();
      renderOptions();
    });
    $('#plan-latency').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      state.plan.latency = e.target.value === '' || !isFinite(v) ? null : v;
      save();
      renderOptions();
    });
    $('#plan-now').addEventListener('click', () => {
      const d = new Date();
      state.plan.bed = S.formatClock(d.getHours() * 60 + d.getMinutes());
      save();
      $('#plan-time').value = state.plan.bed;
      renderOptions();
    });
  }

  /* ================= diary ================= */

  const form = () => $('#diary-form');
  let editing = null; // date being edited, or null for a new night

  function entryFor(date) {
    return state.entries.find((e) => e.date === date) || null;
  }

  function fillForm(entry) {
    const f = form();
    f.date.value = entry.date || '';
    ['bed', 'lightsOut', 'finalWake', 'outOfBed'].forEach((k) => { f[k].value = entry[k] || ''; });
    ['sol', 'awakenings', 'waso', 'nap'].forEach((k) => { f[k].value = entry[k] === undefined || entry[k] === null ? '' : entry[k]; });
    $$('input[name="quality"]', f).forEach((r) => { r.checked = String(entry.quality) === r.value; });
    f.free.checked = !!entry.free;
    f.notes.value = entry.notes || '';
    $$('input', f).forEach((i) => i.removeAttribute('aria-invalid'));
    $('#diary-errors').textContent = '';
  }

  function readForm() {
    const f = form();
    const num = (v) => (v === '' ? '' : Number(v));
    const q = $('input[name="quality"]:checked', f);
    return {
      date: f.date.value,
      bed: f.bed.value, lightsOut: f.lightsOut.value, finalWake: f.finalWake.value, outOfBed: f.outOfBed.value,
      sol: num(f.sol.value), awakenings: num(f.awakenings.value), waso: num(f.waso.value), nap: num(f.nap.value),
      quality: q ? Number(q.value) : '',
      free: f.free.checked,
      notes: f.notes.value.trim(),
    };
  }

  function newEntryDefaults() {
    const date = S.defaultNightOf();
    const existing = entryFor(date);
    if (existing) return { entry: existing, edit: date };
    const sorted = state.entries.slice().sort((a, b) => (a.date < b.date ? 1 : -1));
    const last = sorted[0];
    // Prefill the clock times from the latest night; the counts start blank.
    const free = [0, 6].indexOf(S.parseDate(S.addDays(date, 1)).getUTCDay()) !== -1;
    return {
      entry: last ? { date, bed: last.bed, lightsOut: last.lightsOut, finalWake: last.finalWake, outOfBed: last.outOfBed, free } : { date, free },
      edit: null,
    };
  }

  function resetForm() {
    const d = newEntryDefaults();
    editing = d.edit;
    fillForm(d.entry);
    updateFormMode();
    updatePreview();
  }

  function updateFormMode() {
    const f = form();
    const isEdit = !!editing;
    $('#form-title').textContent = isEdit ? 'Edit ' + shortDate(editing) : (f.date.value === S.defaultNightOf() ? 'Last night' : 'Add a night');
    $('#diary-cancel').hidden = !isEdit;
    $('button[type="submit"]', f).textContent = isEdit ? 'Save changes' : 'Save night';
  }

  function updatePreview() {
    const e = readForm();
    const a = S.analyzeNight(Object.assign({}, e, { sol: e.sol || 0, waso: e.waso || 0 }));
    const p = $('#diary-preview');
    if (a.errors.length) { p.innerHTML = '<span class="muted">Fill in the four times to see the night.</span>'; return; }
    p.innerHTML =
      '<span>In bed <b>' + S.formatDuration(a.tib) + '</b></span>' +
      '<span>Asleep <b>' + S.formatDuration(a.tst) + '</b></span>' +
      '<span>Efficiency <b>' + a.se.toFixed(0) + '%</b></span>';
  }

  function submitDiary(ev) {
    ev.preventDefault();
    const e = readForm();
    const a = S.analyzeNight(e);
    const f = form();
    $$('input', f).forEach((i) => i.removeAttribute('aria-invalid'));
    if (a.errors.length) {
      $('#diary-errors').textContent = a.errors.join(' ');
      ['date', 'bed', 'lightsOut', 'finalWake', 'outOfBed'].forEach((k) => { if (!f[k].value) f[k].setAttribute('aria-invalid', 'true'); });
      return;
    }
    const prev = entryFor(editing || e.date);
    if (prev && prev.source) Object.assign(e, { source: prev.source, stages: prev.stages, edited: true });
    if (editing && editing !== e.date) state.entries = state.entries.filter((x) => x.date !== editing);
    const replaced = entryFor(e.date);
    state.entries = state.entries.filter((x) => x.date !== e.date).concat([e]);
    save();
    toast(replaced ? 'Updated ' + shortDate(e.date) + '.' : 'Saved ' + shortDate(e.date) + ': ' + S.formatDuration(a.tst) + ' asleep.');
    resetForm();
    renderDiaryTable();
  }

  const QUALITY = ['', 'Very poor', 'Poor', 'Fair', 'Good', 'Very good'];

  function renderDiaryTable() {
    const sorted = state.entries.slice().sort((a, b) => (a.date < b.date ? 1 : -1));
    const tbody = $('#diary-table tbody');
    $('#diary-empty').hidden = sorted.length > 0;
    $('#diary-table').hidden = sorted.length === 0;
    $('#diary-count').textContent = sorted.length ? sorted.length + (sorted.length === 1 ? ' night' : ' nights') : '';
    tbody.innerHTML = sorted.map((e) => {
      const a = S.analyzeNight(e);
      const ok = a.errors.length === 0;
      return '<tr>' +
        '<td>' + esc(shortDate(e.date)) + (e.free ? ' <span class="tag">free</span>' : '') + (e.source ? ' <span class="tag">watch</span>' : '') + '</td>' +
        '<td>' + esc(e.bed) + ' to ' + esc(e.outOfBed) + '</td>' +
        '<td class="num">' + (ok ? S.formatDuration(a.tst) : '-') + '</td>' +
        '<td class="num">' + (ok ? a.se.toFixed(0) + '%' : '-') + '</td>' +
        '<td>' + (QUALITY[e.quality] || '<span class="muted">-</span>') + '</td>' +
        '<td class="row-actions"><button type="button" class="link-btn" data-edit="' + esc(e.date) + '">Edit</button>' +
        '<button type="button" class="link-btn" data-del="' + esc(e.date) + '">Delete</button></td>' +
        '</tr>';
    }).join('');
  }

  function renderDiary() {
    if (!form().date.value) resetForm();
    $('#watch-last').textContent = state.watch.last ? 'last import ' + shortDate(state.watch.last.slice(0, 10)) : '';
    renderDiaryTable();
    const s = state.settings;
    $('#set-target').value = s.target / 60;
    $('#set-workdays').value = s.workdays;
    $('#set-cycle').value = s.cycle;
  }

  function download(name, type, text) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function importText(name, text) {
    let incoming = [];
    let extra = null;
    if (/\.json$/i.test(name) || /^\s*\{/.test(text)) {
      const data = JSON.parse(text);
      incoming = Array.isArray(data.entries) ? data.entries : [];
      extra = data;
    } else {
      incoming = S.parseCSV(text);
    }
    const valid = incoming.filter((e) => e && S.analyzeNight(e).errors.length === 0);
    const before = JSON.stringify(state);
    const byDate = new Map(state.entries.map((e) => [e.date, e]));
    valid.forEach((e) => byDate.set(e.date, e));
    state.entries = Array.from(byDate.values());
    if (extra && extra.settings) state.settings = Object.assign(state.settings, extra.settings);
    if (extra && extra.coach && !state.coach) state.coach = extra.coach;
    save();
    const skipped = incoming.length - valid.length;
    toast('Imported ' + valid.length + (valid.length === 1 ? ' night' : ' nights') + (skipped ? ', skipped ' + skipped + ' with problems' : '') + '.', 'Undo', () => {
      state = JSON.parse(before);
      save();
      renderCurrent();
    });
    renderCurrent();
  }

  /** A believable fortnight of mildly broken sleep, so the app can be explored before there is real data. */
  function sampleEntries() {
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const end = S.defaultNightOf();
    const out = [];
    for (let i = 13; i >= 0; i--) {
      const date = S.addDays(end, -i);
      const dow = S.parseDate(S.addDays(date, 1)).getUTCDay(); // the morning after
      const free = dow === 0 || dow === 6;
      const bed = (free ? 23 * 60 + 50 : 22 * 60 + 50) + Math.round((rnd() - 0.5) * 50);
      const wake = (free ? 8 * 60 + 40 : 6 * 60 + 45) + Math.round((rnd() - 0.5) * (free ? 60 : 16));
      out.push({
        date,
        bed: S.formatClock(bed),
        lightsOut: S.formatClock(bed + 10 + Math.round(rnd() * 15)),
        sol: 10 + Math.round(rnd() * 8) * 5,
        awakenings: Math.round(rnd() * 3),
        waso: Math.round(rnd() * 9) * 5,
        finalWake: S.formatClock(wake),
        outOfBed: S.formatClock(wake + 5 + Math.round(rnd() * 20)),
        nap: 0,
        quality: 2 + Math.round(rnd() * 2),
        free,
        notes: 'Sample',
      });
    }
    return out;
  }

  function bindDiary() {
    const f = form();
    f.addEventListener('submit', submitDiary);
    f.addEventListener('input', (ev) => {
      if (ev.target.name === 'date') {
        const existing = entryFor(f.date.value);
        if (existing && editing !== f.date.value) { editing = f.date.value; fillForm(existing); }
        else if (!existing && editing) editing = null;
        updateFormMode();
      }
      updatePreview();
    });
    $('#diary-cancel').addEventListener('click', resetForm);
    $('#diary-table').addEventListener('click', (ev) => {
      const edit = ev.target.closest('[data-edit]');
      const del = ev.target.closest('[data-del]');
      if (edit) {
        editing = edit.dataset.edit;
        fillForm(entryFor(editing));
        updateFormMode();
        updatePreview();
        f.scrollIntoView({ behavior: 'smooth', block: 'start' });
        f.bed.focus({ preventScroll: true });
      } else if (del) {
        const date = del.dataset.del;
        const removed = entryFor(date);
        state.entries = state.entries.filter((e) => e.date !== date);
        save();
        if (editing === date) resetForm();
        renderDiaryTable();
        toast('Deleted ' + shortDate(date) + '.', 'Undo', () => {
          state.entries.push(removed);
          save();
          renderDiaryTable();
        });
      }
    });
    $('#load-sample').addEventListener('click', () => {
      state.entries = state.entries.concat(sampleEntries().filter((s) => !entryFor(s.date)));
      save();
      resetForm();
      renderDiaryTable();
      toast('Loaded a sample fortnight. Delete it any time from Settings.', 'Undo', () => {
        state.entries = state.entries.filter((e) => e.notes !== 'Sample');
        save();
        resetForm();
        renderDiaryTable();
      });
    });

    const setNum = (id, key, scale, min, max) => $(id).addEventListener('change', (e) => {
      const v = Number(e.target.value);
      if (!isFinite(v) || e.target.value === '' || v < min || v > max) { e.target.setAttribute('aria-invalid', 'true'); return; }
      e.target.removeAttribute('aria-invalid');
      state.settings[key] = Math.round(v * scale);
      save();
      toast('Settings saved.');
    });
    setNum('#set-target', 'target', 60, 4, 12);
    setNum('#set-workdays', 'workdays', 1, 0, 7);
    setNum('#set-cycle', 'cycle', 1, 60, 120);

    $('#export-csv').addEventListener('click', () => {
      const sorted = state.entries.slice().sort((a, b) => (a.date < b.date ? -1 : 1));
      download('overnight-diary-' + today() + '.csv', 'text/csv', S.toCSV(sorted));
    });
    $('#export-json').addEventListener('click', () => {
      download('overnight-backup-' + today() + '.json', 'application/json', JSON.stringify(Object.assign({ app: 'overnight', version: 1, exported: new Date().toISOString() }, state), null, 2));
    });
    $('#import-file').addEventListener('change', (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try { importText(file.name, String(reader.result)); }
        catch (err) { toast('Could not read that file. Use a CSV exported from Overnight or a backup file.'); }
      };
      reader.onerror = () => toast('Could not open that file.');
      reader.readAsText(file);
    });
    $('#clear-all').addEventListener('click', () => {
      const before = JSON.stringify(state);
      const tombstones = state.deleted;
      state = DEFAULTS();
      state.deleted = tombstones;
      save();
      resetForm();
      renderCurrent();
      toast('Deleted all nights, settings and the coach plan.', 'Undo', () => {
        state = JSON.parse(before);
        save();
        resetForm();
        renderCurrent();
      }, 10000);
    });
  }

  /* ================= apple watch ================= */

  function watchStatus(msg) { $('#watch-status').textContent = msg; }

  function applyWatchNights(entries, what) {
    if (!entries.length) {
      watchStatus('No sleep found in ' + what + '. Check that the Watch is tracking sleep (Sleep app, then Track Sleep with Apple Watch).');
      return;
    }
    const before = JSON.stringify(state);
    const r = window.Health.mergeEntries(state.entries, entries, { replaceManual: $('#watch-replace').checked });
    state.entries = r.entries;
    state.watch.last = new Date().toISOString();
    save();
    const parts = [];
    if (r.added) parts.push(r.added + ' new');
    if (r.updated) parts.push(r.updated + ' updated');
    if (r.kept) parts.push(r.kept + ' kept as you typed them');
    const msg = 'Imported ' + entries.length + (entries.length === 1 ? ' night' : ' nights') + ' from ' + what + ': ' + (parts.join(', ') || 'nothing changed') + '.';
    watchStatus(msg);
    resetForm();
    renderDiary();
    toast(msg, 'Undo', () => {
      state = JSON.parse(before);
      save();
      watchStatus('');
      resetForm();
      renderDiary();
    }, 10000);
  }

  function importWatchText(text, what) {
    const samples = window.Health.samplesFromText(text);
    if (!samples.length) {
      watchStatus('Those lines had no sleep samples. Each line needs a start and end time in ISO 8601 and a stage such as Core, Deep, REM, Awake or In Bed.');
      return;
    }
    applyWatchNights(window.Health.buildNights(samples), what);
  }

  function bindWatch() {
    $('#health-file').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      watchStatus('Reading ' + file.name + '…');
      try {
        const r = await window.Health.readHealthFile(file, (p) => watchStatus('Reading ' + file.name + ': ' + Math.round(p * 100) + '%'));
        applyWatchNights(r.entries, 'the Health export');
      } catch (err) {
        watchStatus('Could not read that file. ' + (err && err.message ? err.message : ''));
      }
    });
    $('#watch-paste').addEventListener('click', async () => {
      let text = '';
      try {
        text = await navigator.clipboard.readText();
      } catch (err) {
        $('#watch-panel details').open = true;
        $('#watch-text').focus();
        watchStatus('This browser would not let the app read the clipboard. Paste the Shortcut\u2019s text into the box below instead.');
        return;
      }
      importWatchText(text, 'the Shortcut');
    });
    $('#watch-text-import').addEventListener('click', () => {
      importWatchText($('#watch-text').value, 'the pasted lines');
      $('#watch-text').value = '';
    });
  }

  /* ================= insights ================= */

  function rangeDates(range) {
    const all = nights();
    let end = S.defaultNightOf();
    const start = S.addDays(end, -(range - 1));
    if (all.length && !all.some((n) => n.date >= start && n.date <= end)) end = all[all.length - 1].date;
    const dates = [];
    for (let i = range - 1; i >= 0; i--) dates.push(S.addDays(end, -i));
    return { dates, end };
  }

  function renderInsights() {
    $$('[data-range]').forEach((b) => b.setAttribute('aria-checked', String(Number(b.dataset.range) === state.range)));
    const range = state.range;
    const { dates, end } = rangeDates(range);
    const inRange = S.lastNights(nights(), range, end);
    const enough = inRange.length >= 2;
    $('#insights-empty').hidden = enough;
    $('#insights-body').hidden = !enough;
    if (!enough) {
      $('#insights-empty p').textContent = inRange.length === 1
        ? 'One night logged in this range. Insights start at two; patterns get clearer after a week.'
        : 'Insights appear once the diary has a few nights in this range.';
      return;
    }
    const sum = S.summarize(inRange);
    const target = state.settings.target;
    const balance = S.sleepBalance(inRange, target);

    const stat = (k, v, small) => '<div><dt>' + k + '</dt><dd>' + v + (small ? '<small>' + small + '</small>' : '') + '</dd></div>';
    $('#stats').innerHTML =
      stat('Asleep, average', S.formatDuration(sum.tst), 'goal ' + S.formatDuration(target)) +
      stat('Efficiency', sum.se.toFixed(0) + '%', sum.se >= 85 ? 'healthy is 85% or more' : 'below the 85% mark') +
      stat('To fall asleep', S.formatDuration(sum.sol), sum.sol > 30 ? 'over 30 minutes is long' : 'average') +
      stat('Awake in the night', S.formatDuration(sum.waso), sum.waso > 30 ? 'over 30 minutes is long' : 'average') +
      stat(balance < 0 ? 'Short of your goal' : 'Over your goal', S.formatDuration(Math.abs(balance)), 'in total, over ' + inRange.length + ' logged nights');

    $('#tst-goal').textContent = 'goal ' + S.formatDuration(target);
    drawCharts(inRange, dates);
    renderStages(inRange);
    renderRegularity(inRange);
    renderChrono(inRange);
    renderInsightsTable(inRange);
  }

  function drawCharts(inRange, dates) {
    C.timeline($('#chart-timeline'), inRange, dates);
    C.bars($('#chart-tst'), inRange, dates, state.settings.target);
    C.line($('#chart-se'), inRange, dates);
  }

  function metric(k, v, p, meter) {
    return '<div class="metric"><span class="k">' + k + '</span><span class="v">' + v + '</span>' +
      (meter != null ? '<div class="meter" aria-hidden="true"><span style="transform: scaleX(' + Math.max(0, Math.min(1, meter)) + ')"></span></div>' : '') +
      (p ? '<p>' + p + '</p>' : '') + '</div>';
  }

  function renderStages(inRange) {
    const withStages = inRange.filter((n) => n.stages && (n.stages.deep || n.stages.rem || n.stages.core));
    const panel = $('#stages-panel');
    panel.hidden = withStages.length === 0;
    if (!withStages.length) return;
    const avg = (k) => S.mean(withStages.map((n) => n.stages[k] || 0));
    const asleep = S.mean(withStages.map((n) => n.tst)) || 1;
    const rows = [['Deep', avg('deep')], ['Core', avg('core')], ['REM', avg('rem')], ['Awake', avg('awake')]];
    $('#stages-count').textContent = 'average of ' + withStages.length + (withStages.length === 1 ? ' night' : ' nights');
    $('#stages').innerHTML = rows.map(([k, v]) =>
      '<div class="stage-row"><span class="k">' + k + '</span><div class="meter" aria-hidden="true"><span style="transform: scaleX(' + Math.min(1, v / asleep) + ')"></span></div>' +
      '<span class="v">' + S.formatDuration(v) + (k !== 'Awake' ? ', ' + Math.round((v / asleep) * 100) + '%' : '') + '</span></div>').join('');
  }

  function renderRegularity(inRange) {
    const sri = S.sleepRegularityIndex(inRange, 7);
    const sum = S.summarize(inRange);
    let html = '';
    if (sri) {
      const word = sri.sri >= 80 ? 'very regular' : sri.sri >= 70 ? 'fairly regular' : sri.sri >= 60 ? 'somewhat irregular' : 'irregular';
      html += metric('Sleep Regularity Index', sri.sri.toFixed(0), 'The chance you are in the same state, asleep or awake, at two moments 24 hours apart, from 0 (random) to 100 (identical days). Over your last ' + sri.nights + ' nights in a row this is ' + word + '. Regular sleepers in studies score around 80 or more.', sri.sri / 100);
    } else {
      const run = S.latestConsecutiveRun(inRange).length;
      html += metric('Sleep Regularity Index', '-', 'Needs 7 nights in a row; your latest run is ' + run + '. Keep logging every night.');
    }
    if (sum.onsetSd != null) {
      html += metric('Falling asleep varies by', '±' + S.formatDuration(sum.onsetSd), 'One standard deviation of your sleep onset time.');
      html += metric('Waking varies by', '±' + S.formatDuration(sum.wakeSd), 'A fixed wake time, weekends included, is the strongest anchor for your body clock.');
    }
    $('#regularity').innerHTML = html;
  }

  function renderChrono(inRange) {
    const c = S.chronotype(inRange, state.settings.workdays);
    if (!c.ready) {
      $('#chrono').innerHTML = metric('Chronotype and social jetlag', '-',
        'Tick "the next day was free" in the diary for nights with no alarm. This needs 2 work nights and 2 free nights in the range; you have ' + c.workCount + ' and ' + c.freeCount + '.');
      return;
    }
    const typeText = { early: 'Early type', intermediate: 'In between', late: 'Late type' }[c.type];
    $('#chrono').innerHTML =
      metric('Chronotype', typeText, 'Mid-sleep on free days, corrected for catch-up sleep, is ' + S.formatClock(c.msfsc) + '. This is the Munich ChronoType measure: before 04:00 is early, after 05:00 is late.') +
      metric('Social jetlag', S.formatDuration(c.socialJetlag), 'The shift between your mid-sleep on work nights (' + S.formatClock(c.msw) + ') and free nights (' + S.formatClock(c.msf) + '). ' +
        (c.socialJetlag >= 60 ? 'An hour or more is common and has been linked with poorer sleep, mood and metabolic health; narrowing the gap usually means earlier, brighter mornings on free days.' : 'Under an hour: your week and weekend are well aligned.')) +
      metric('Sleep on work and free nights', S.formatDuration(c.sdw) + ' and ' + S.formatDuration(c.sdf), c.sdf - c.sdw >= 60 ? 'You sleep much longer when free, a sign of sleep debt from the working week.' : '');
  }

  function renderInsightsTable(inRange) {
    const rows = inRange.slice().reverse().map((n) =>
      '<tr><td>' + shortDate(n.date) + (n.free ? ' <span class="tag">free</span>' : '') + '</td><td>' + S.formatClock(n.bed) + '</td><td>' + S.formatClock(n.onset) + '</td><td>' + S.formatClock(n.finalWake) + '</td>' +
      '<td class="num">' + S.formatDuration(n.tib) + '</td><td class="num">' + S.formatDuration(n.tst) + '</td><td class="num">' + n.se.toFixed(0) + '%</td><td class="num">' + n.sol + 'm</td><td class="num">' + n.waso + 'm</td></tr>').join('');
    $('#insights-table').innerHTML = '<thead><tr><th scope="col">Night of</th><th scope="col">Into bed</th><th scope="col">Asleep at</th><th scope="col">Woke</th><th scope="col" class="num">In bed</th><th scope="col" class="num">Asleep</th><th scope="col" class="num">Efficiency</th><th scope="col" class="num">To sleep</th><th scope="col" class="num">Awake</th></tr></thead><tbody>' + rows + '</tbody>';
  }

  function bindInsights() {
    $$('[data-range]').forEach((b) => b.addEventListener('click', () => {
      state.range = Number(b.dataset.range);
      save();
      renderInsights();
    }));
    let t = null;
    let lastW = window.innerWidth;
    window.addEventListener('resize', () => {
      if (window.innerWidth === lastW) return; // mobile URL bar resizes only change height
      lastW = window.innerWidth;
      clearTimeout(t);
      t = setTimeout(() => { if (current === 'insights') renderInsights(); }, 150);
    });
  }

  /* ================= coach ================= */

  function renderCoach() {
    const coach = state.coach;
    $('#coach-setup').hidden = !!coach;
    $('#coach-active').hidden = !coach;
    if (!coach) return renderCoachSetup();

    const bed = S.windowBedtime(coach.wake, coach.tib);
    $('#cw-bed').textContent = bed;
    $('#cw-wake').textContent = coach.wake;
    $('#cw-tib').textContent = S.formatDuration(coach.tib) + ' in bed. Started ' + shortDate(coach.started) + '.';

    const since = coach.lastChange;
    const days = S.dayDiff(since, today());
    const week = nights().filter((n) => n.date >= since);
    const avgSe = week.length ? S.mean(week.map((n) => n.se)) : null;
    const due = S.addDays(since, 7);
    const ci = $('#checkin');
    $('#ci-when').textContent = days >= 7 ? 'due now' : 'next on ' + shortDate(due);
    let html = '<p>' + (week.length
      ? 'Since ' + shortDate(since) + ': ' + week.length + (week.length === 1 ? ' night' : ' nights') + ' logged, efficiency ' + avgSe.toFixed(0) + '%, asleep ' + S.formatDuration(S.mean(week.map((n) => n.tst))) + ' on average.'
      : 'No nights logged since ' + shortDate(since) + ' yet. Keep the diary every morning.') + '</p>';
    if (days < 7) {
      html += '<p class="muted">Hold the window for a full week before changing it. Check back on ' + shortDate(due) + '.</p>';
    } else if (week.length < 5) {
      html += '<p class="muted">The check-in needs at least 5 logged nights since ' + shortDate(since) + '; you have ' + week.length + '. Fill in the missing mornings in the diary if you can remember them.</p>';
    } else {
      const r = S.titrate(coach.tib, avgSe, { olderAdult: coach.older });
      const verb = { extend: 'Widen the window by 15 minutes', shorten: 'Narrow the window by 15 minutes', hold: 'Keep the window as it is' }[r.action];
      const newBed = S.windowBedtime(coach.wake, r.tib);
      html += '<p><strong>' + verb + '.</strong> ' + r.reason + (r.action !== 'hold' ? ' New window: ' + newBed + ' to ' + coach.wake + ', ' + S.formatDuration(r.tib) + ' in bed.' : '') + '</p>';
      if (r.action === 'extend') html += '<p class="muted">Stop widening once you feel rested in the day, even if efficiency stays high.</p>';
      html += '<div class="actions"><button type="button" class="btn" id="ci-apply" data-tib="' + r.tib + '" data-action="' + r.action + '" data-se="' + avgSe.toFixed(1) + '">' + (r.action === 'hold' ? 'Confirm and start a new week' : 'Apply the new window') + '</button></div>';
    }
    ci.innerHTML = html;

    $('#coach-history').innerHTML = coach.history.slice().reverse().map((h) => {
      const what = { start: 'Started', extend: 'Widened', shorten: 'Narrowed', hold: 'Held' }[h.action] || h.action;
      return '<li><span>' + shortDate(h.date) + '</span><span class="d">' + what + (h.se != null ? ', efficiency ' + Number(h.se).toFixed(0) + '%' : '') + '</span>' +
        '<span class="w">' + S.windowBedtime(coach.wake, h.tib) + ' to ' + coach.wake + '</span></li>';
    }).join('');
  }

  function renderCoachSetup() {
    const end = S.defaultNightOf();
    const base = S.lastNights(nights(), 14, end);
    const w = S.initialWindow(base, { minNights: 7 });
    const el = $('#coach-baseline');
    if (!w.ready) {
      el.innerHTML = '<p>Keep the diary for a week first, without changing your habits. The coach sets your window from what you actually sleep.</p>' +
        metric('Nights logged in the last two weeks', w.have + ' of 7', null, w.have / 7) +
        '<div class="actions"><a class="btn-secondary" href="#diary">Open the diary</a></div>';
      $('#coach-start').hidden = true;
      return;
    }
    const wake = $('#coach-wake').value || '06:30';
    el.innerHTML =
      '<p>From your last ' + w.nights + ' nights you sleep about <strong>' + S.formatDuration(w.avgTst) + '</strong> a night at <strong>' + w.avgSe.toFixed(0) + '%</strong> efficiency.</p>' +
      (w.avgSe >= 85 ? '<p class="muted">Your efficiency is already 85% or more. Sleep restriction helps most when you lie awake a lot; you may not need it. Talk it over with a clinician if your sleep still troubles you.</p>' : '') +
      '<p>Your starting window: <strong>' + S.formatDuration(w.tib) + '</strong> in bed' + (w.tib === 300 ? ' (the 5 hour minimum)' : '') + ', which with a ' + wake + ' rise time is <strong>' + S.windowBedtime(wake, w.tib) + ' to ' + wake + '</strong>.</p>';
    $('#coach-start').hidden = false;
  }

  function bindCoach() {
    $('#coach-wake').addEventListener('input', () => { if (!state.coach) renderCoachSetup(); });
    $('#coach-begin').addEventListener('click', () => {
      const wake = $('#coach-wake').value;
      if (S.parseClock(wake) == null) { $('#coach-wake').setAttribute('aria-invalid', 'true'); return; }
      const base = S.lastNights(nights(), 14, S.defaultNightOf());
      const w = S.initialWindow(base, { minNights: 7 });
      if (!w.ready) return;
      const start = today();
      state.coach = { wake, tib: w.tib, older: $('#coach-older').checked, started: start, lastChange: start, history: [{ date: start, tib: w.tib, action: 'start', se: w.avgSe }] };
      save();
      renderCoach();
      toast('Your sleep window starts tonight: ' + S.windowBedtime(wake, w.tib) + ' to ' + wake + '.');
    });
    $('#checkin').addEventListener('click', (e) => {
      const b = e.target.closest('#ci-apply');
      if (!b) return;
      const before = JSON.stringify(state.coach);
      const tib = Number(b.dataset.tib);
      state.coach.tib = tib;
      state.coach.lastChange = today();
      state.coach.history.push({ date: today(), tib, action: b.dataset.action, se: Number(b.dataset.se) });
      save();
      renderCoach();
      toast('New window: ' + S.windowBedtime(state.coach.wake, tib) + ' to ' + state.coach.wake + '.', 'Undo', () => {
        state.coach = JSON.parse(before);
        save();
        renderCoach();
      });
    });
    $('#coach-stop').addEventListener('click', () => {
      const before = state.coach;
      state.coach = null;
      save();
      renderCoach();
      toast('Ended the programme. Keep the fixed rise time; it is the habit that lasts.', 'Undo', () => {
        state.coach = before;
        save();
        renderCoach();
      });
    });
  }

  /* ================= wind down ================= */

  const PATTERNS = {
    slow: { steps: [['Breathe in', 5.5], ['Breathe out', 5.5]], desc: 'About five and a half breaths a minute, in and out through the nose. Slow breathing near this rate shifts the nervous system toward rest.' },
    box: { steps: [['Breathe in', 4], ['Hold', 4], ['Breathe out', 4], ['Hold', 4]], desc: 'Four counts in, hold, out, hold. Even and easy to follow when your mind is busy.' },
    478: { steps: [['Breathe in', 4], ['Hold', 7], ['Breathe out', 8]], desc: 'In for 4, hold for 7, a long sigh out for 8. If the hold feels strained, use Slow 5.5 instead.' },
  };
  let breath = { pattern: 'slow', timer: null, tick: null, running: false, endsAt: 0 };

  function setPacer(scale, seconds) {
    const dot = $('#pacer-dot');
    dot.style.transitionDuration = seconds + 's';
    dot.style.transform = 'scale(' + scale + ')';
  }

  function stopBreath(done) {
    clearTimeout(breath.timer);
    clearInterval(breath.tick);
    breath.running = false;
    setPacer(0.35, 1.2);
    $('#breath-phase').textContent = done ? 'Done. Notice how you feel.' : 'Ready';
    $('#breath-toggle').textContent = 'Start';
  }

  function startBreath() {
    const mins = Number($('#breath-mins').value) || 5;
    breath.running = true;
    breath.endsAt = Date.now() + mins * 60000;
    $('#breath-toggle').textContent = 'Stop';
    const steps = PATTERNS[breath.pattern].steps;
    let i = 0;
    let lastScale = 0.35;
    const run = () => {
      if (!breath.running) return;
      if (Date.now() >= breath.endsAt && i % steps.length === 0) return stopBreath(true);
      const [label, secs] = steps[i % steps.length];
      const scale = label === 'Breathe in' ? 1 : label === 'Breathe out' ? 0.35 : lastScale;
      lastScale = scale;
      setPacer(scale, secs);
      let left = Math.round(secs);
      const show = () => { $('#breath-phase').textContent = label + ' ' + left; };
      show();
      clearInterval(breath.tick);
      breath.tick = setInterval(() => { left = Math.max(1, left - 1); show(); }, 1000);
      i++;
      breath.timer = setTimeout(run, secs * 1000);
    };
    run();
  }

  const NOISE = {
    white: 'Equal energy at every frequency: bright and hissy, the strongest masker of sudden sounds.',
    pink: 'Softer in the highs, like steady rain. Most people find it gentler than white noise.',
    brown: 'Deep and rumbling, like distant surf or a waterfall.',
  };
  let noise = { color: 'pink', fadeAt: 0, poll: null };

  function updateNoiseUI() {
    const on = window.Sound.playing();
    $('#noise-toggle').textContent = on ? 'Stop' : 'Play';
    const left = noise.fadeAt ? Math.max(0, Math.ceil((noise.fadeAt - Date.now()) / 60000)) : 0;
    $('#noise-left').textContent = on && noise.fadeAt ? 'Fades out in about ' + left + (left === 1 ? ' minute' : ' minutes') : '';
    if (!on) { clearInterval(noise.poll); noise.poll = null; noise.fadeAt = 0; }
  }

  function startNoise() {
    const ok = window.Sound.play(noise.color, Number($('#noise-volume').value));
    if (!ok) { toast('This browser cannot play generated sound.'); return; }
    const mins = Number($('#noise-timer').value);
    noise.fadeAt = mins ? Date.now() + mins * 60000 : 0;
    clearInterval(noise.poll);
    noise.poll = setInterval(() => {
      if (noise.fadeAt && Date.now() >= noise.fadeAt - 60000 && !noise.fading) { noise.fading = true; window.Sound.fadeOut(60); }
      updateNoiseUI();
    }, 1000);
    noise.fading = false;
    updateNoiseUI();
  }

  const ROUTINE = [
    ['dim', 'Dim the lights', 'Bright light in the evening pushes your body clock later.'],
    ['caffeine', 'No caffeine since early afternoon', 'Caffeine taken even six hours before bed cuts sleep.'],
    ['alcohol', 'Go easy on alcohol', 'It makes you drowsy but breaks up the second half of the night.'],
    ['list', 'Write tomorrow’s to-do list', 'Getting it on paper helped people fall asleep faster in a lab study.'],
    ['screens', 'Phone away from the bed', 'Keep the bed for sleep, so it cues sleep.'],
    ['room', 'Room cool, dark and quiet', 'A slightly cool room suits the natural dip in body temperature.'],
    ['alarm', 'Same wake time as always', 'The anchor that keeps your body clock steady.'],
    ['sleepy', 'Into bed only when sleepy', 'Tired is not the same as sleepy: wait for heavy eyes.'],
  ];

  function renderWindDown() {
    $$('[data-pattern]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.pattern === breath.pattern)));
    $('#breath-desc').textContent = PATTERNS[breath.pattern].desc;
    $$('[data-noise]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.noise === noise.color)));
    $('#noise-desc').textContent = NOISE[noise.color];
    updateNoiseUI();
    const date = tonightDate();
    if (state.routine.date !== date) state.routine = { date, done: [] };
    const done = state.routine.done;
    $('#routine').innerHTML = ROUTINE.map(([id, title, why]) =>
      '<li><label class="check"><input type="checkbox" data-routine="' + id + '"' + (done.indexOf(id) !== -1 ? ' checked' : '') + '>' +
      '<span>' + title + '<small>' + why + '</small></span></label></li>').join('');
    $('#routine-count').textContent = done.length + ' of ' + ROUTINE.length + ' done';
  }

  function bindWindDown() {
    $$('[data-pattern]').forEach((b) => b.addEventListener('click', () => {
      const wasRunning = breath.running;
      if (wasRunning) stopBreath(false);
      breath.pattern = b.dataset.pattern;
      renderWindDown();
      if (wasRunning) startBreath();
    }));
    $('#breath-toggle').addEventListener('click', () => (breath.running ? stopBreath(false) : startBreath()));
    $$('[data-noise]').forEach((b) => b.addEventListener('click', () => {
      noise.color = b.dataset.noise;
      renderWindDown();
      if (window.Sound.playing()) startNoise();
    }));
    $('#noise-toggle').addEventListener('click', () => {
      if (window.Sound.playing()) { window.Sound.stop(false); updateNoiseUI(); }
      else startNoise();
    });
    $('#noise-volume').addEventListener('input', (e) => window.Sound.setVolume(Number(e.target.value)));
    $('#noise-timer').addEventListener('change', () => { if (window.Sound.playing()) startNoise(); });
    $('#routine').addEventListener('change', (e) => {
      const id = e.target.dataset.routine;
      if (!id) return;
      const done = state.routine.done.filter((x) => x !== id);
      if (e.target.checked) done.push(id);
      state.routine.done = done;
      save();
      $('#routine-count').textContent = done.length + ' of ' + ROUTINE.length + ' done';
    });
  }

  /* ================= account and sync ================= */

  const cfg = window.OVERNIGHT_CONFIG || {};
  const cloud = window.Cloud.createClient({ url: cfg.supabaseUrl, key: cfg.supabaseKey, storage: localStorage });
  let authMode = 'signin';
  let resetMode = false;
  let syncing = null;
  let syncAgain = false;
  let lastSync = 0;
  let syncError = '';
  let pushTimer = null;

  function schedulePush() {
    if (!cloud.signedIn) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => sync(), 1500);
  }

  /** Pull the cloud copy, merge it, take any Apple Watch nights from the inbox, push the result. */
  async function sync() {
    if (!cloud.signedIn) return;
    if (syncing) { syncAgain = true; return syncing; }
    syncing = (async () => {
      try {
        const remote = await cloud.pull();
        state = window.Cloud.mergeStates(state, remote);
        save({ fromCloud: true });
        const rows = await cloud.inbox();
        let fromWatch = 0;
        if (rows.length) {
          const nightsIn = window.Health.buildNights(window.Health.samplesFromText(rows.map((r) => r.body).join('\n')));
          const r = window.Health.mergeEntries(state.entries, nightsIn);
          state.entries = r.entries;
          state.watch.last = new Date().toISOString();
          fromWatch = r.added + r.updated;
          save({ noPush: true });
        }
        await cloud.push(window.Cloud.cloudCopy(state));
        if (rows.length) await cloud.clearInbox(rows.map((r) => r.id));
        lastSync = Date.now();
        syncError = '';
        if (fromWatch) toast('Added ' + fromWatch + (fromWatch === 1 ? ' night' : ' nights') + ' from your Apple Watch.');
      } catch (e) {
        syncError = e && e.message ? e.message : 'Sync failed.';
        if (!cloud.signedIn) toast(syncError);
      } finally {
        syncing = null;
        renderAccountLink();
        if (current) renderCurrent();
        if (syncAgain) { syncAgain = false; sync(); }
      }
    })();
    return syncing;
  }

  function renderAccountLink() {
    const link = $('#account-link');
    link.textContent = cloud.signedIn && cloud.user ? cloud.user.email : 'Sign in';
  }

  function renderAccount() {
    renderAccountLink();
    $('#acct-off').hidden = cloud.configured;
    $('#acct-out').hidden = !cloud.configured || cloud.signedIn;
    $('#acct-in').hidden = !cloud.configured || !cloud.signedIn || resetMode;
    $('#acct-reset').hidden = !(cloud.configured && cloud.signedIn && resetMode);
    if (!cloud.configured) return;
    if (!cloud.signedIn) {
      $$('[data-auth]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.auth === authMode)));
      const f = $('#auth-form');
      f.password.setAttribute('autocomplete', authMode === 'signup' ? 'new-password' : 'current-password');
      $('#auth-submit').textContent = authMode === 'signup' ? 'Create account' : 'Sign in';
      $('#auth-hint').hidden = authMode !== 'signup';
      $('#auth-forgot').hidden = authMode === 'signup';
      return;
    }
    $('#acct-email').textContent = cloud.user ? cloud.user.email : '';
    $('#acct-sync').textContent = syncing ? 'syncing…' : lastSync ? 'synced ' + new Date(lastSync).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    $('#acct-error').textContent = syncError;
    $('#feed-url').value = cloud.ingestUrl;
    $('#feed-key').value = cloud.key;
    if (!$('#feed-code').value) loadSyncCode();
  }

  async function loadSyncCode(fresh) {
    try {
      let code = fresh ? null : await cloud.syncCode();
      if (!code) code = await cloud.rotateSyncCode();
      $('#feed-code').value = code || '';
    } catch (e) {
      $('#acct-error').textContent = 'Could not load your sync code. ' + (e.message || '');
    }
  }

  function authMessage(err, ok) {
    $('#auth-error').textContent = err || '';
    $('#auth-ok').textContent = ok || '';
  }

  function bindAccount() {
    $$('[data-auth]').forEach((b) => b.addEventListener('click', () => {
      authMode = b.dataset.auth;
      authMessage();
      renderAccount();
    }));
    $('#auth-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = ev.target;
      const email = f.email.value.trim();
      const password = f.password.value;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { authMessage('Enter a valid email address.'); f.email.focus(); return; }
      if (password.length < 8) { authMessage('Use at least 8 characters for the password.'); f.password.focus(); return; }
      const btn = $('#auth-submit');
      btn.disabled = true;
      authMessage();
      try {
        if (authMode === 'signup') {
          const r = await cloud.signUp(email, password);
          if (r.confirm) { authMessage('', 'Almost done: open the link we sent to ' + email + ' to confirm your account, then sign in.'); authMode = 'signin'; renderAccount(); return; }
        } else {
          await cloud.signIn(email, password);
        }
        f.reset();
        renderAccount();
        await sync();
        toast('Signed in. Your diary now syncs across devices.');
      } catch (e) {
        authMessage(e.message || 'Something went wrong.');
      } finally {
        btn.disabled = false;
      }
    });
    $('#auth-forgot').addEventListener('click', async () => {
      const email = $('#auth-form').email.value.trim();
      if (!email) { authMessage('Type your email above first, then tap Forgot password.'); $('#auth-form').email.focus(); return; }
      try {
        await cloud.resetPassword(email);
        authMessage('', 'If there is an account for ' + email + ', a reset link is on its way.');
      } catch (e) { authMessage(e.message); }
    });
    $('#reset-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const pw = ev.target.password.value;
      if (pw.length < 8) { $('#reset-error').textContent = 'Use at least 8 characters.'; return; }
      try {
        await cloud.updatePassword(pw);
        resetMode = false;
        ev.target.reset();
        renderAccount();
        toast('Password changed.');
      } catch (e) { $('#reset-error').textContent = e.message; }
    });
    $('#acct-sync-now').addEventListener('click', async () => { renderAccount(); await sync(); });
    $('#acct-signout').addEventListener('click', async () => {
      await cloud.signOut();
      $('#feed-code').value = '';
      lastSync = 0;
      renderAccount();
      toast('Signed out. Your nights stay on this device.');
    });
    $('#feed-copy').addEventListener('click', async () => {
      const v = $('#feed-code').value;
      try { await navigator.clipboard.writeText(v); toast('Sync code copied.'); }
      catch (e) { $('#feed-code').select(); toast('Select the code and copy it.'); }
    });
    $('#feed-new').addEventListener('click', async () => {
      if (!window.confirm('Make a new sync code? The Shortcut will stop working until you paste the new code into it.')) return;
      await loadSyncCode(true);
      toast('New sync code made. Update it in your Shortcut.');
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - lastSync > 60000) sync();
    });
    window.addEventListener('online', () => sync());
  }

  /** Back from an email link (confirm sign-up or reset password): take the session from the URL. */
  async function takeAuthRedirect() {
    const r = await cloud.takeRedirect(location.hash);
    if (!r) return false;
    history.replaceState(null, '', location.pathname + location.search + '#account');
    if (r.error) toast('That link did not work: ' + r.error);
    else if (r.type === 'recovery') resetMode = true;
    else toast('Email confirmed. You are signed in.');
    return true;
  }

  /* ================= boot ================= */

  // Views are hidden only once the app is running, so a failed script leaves every view readable.
  document.documentElement.classList.add('js');
  bindTonight();
  bindDiary();
  bindWatch();
  bindInsights();
  bindCoach();
  bindWindDown();
  bindAccount();
  window.addEventListener('hashchange', route);
  // Another tab changed the data: reload it.
  window.addEventListener('storage', (e) => { if (e.key === KEY) { state = load(); takeBaseline(); renderCurrent(); } });
  takeBaseline();
  renderAccountLink();
  if (/access_token=|error_description=/.test(location.hash)) {
    takeAuthRedirect().then(() => { route(); sync(); });
  } else {
    route();
    sync();
  }

  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
})();
