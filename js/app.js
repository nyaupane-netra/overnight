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
    settings: { target: 450, workdays: 5, cycle: 90, name: '', older: false, wake: '07:00', clock: '24' },
    coach: null,
    plan: { mode: 'wake', wake: '07:00', bed: '23:00', latency: null, chosen: null },
    routine: { date: '', done: [] },
    range: 14,
    watch: { last: null, skip: '' },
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

  const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ================= clock: 12 or 24 hour, as the person chose ================= */

  const twelve = () => state.settings.clock === '12';
  function to12(m) {
    const t = ((Math.round(m) % 1440) + 1440) % 1440;
    const h = Math.floor(t / 60);
    return (h % 12 || 12) + ':' + String(t % 60).padStart(2, '0') + (h < 12 ? ' am' : ' pm');
  }
  /** Minutes (any day offset) to a clock time for display. */
  function clk(m) { return m == null || !isFinite(m) ? '--:--' : twelve() ? to12(m) : S.formatClock(m); }
  /** An HH:MM string to a clock time for display. */
  function clkS(str) { const m = S.parseClock(str); return m == null ? String(str || '') : clk(m); }
  function hourLabel(m) {
    if (!twelve()) return S.formatClock(m);
    const h = ((Math.round(m / 60) % 24) + 24) % 24;
    return (h % 12 || 12) + (h < 12 ? ' am' : ' pm');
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

  const VIEWS = ['tonight', 'diary', 'insights', 'coach', 'wind-down', 'account', 'profile'];
  let current = null;
  let afterRoute = null;

  function route() {
    let id = (location.hash || '#tonight').slice(1);
    if (id === 'account' && cloud.signedIn && !resetMode) {
      history.replaceState(null, '', location.pathname + location.search + '#profile');
      id = 'profile';
    }
    const view = VIEWS.indexOf(id) !== -1 ? id : 'tonight';
    if (view !== current) {
      current = view;
      VIEWS.forEach((v) => {
        const el = $('#' + v);
        const on = v === view;
        el.classList.toggle('active', on);
        el.classList.remove('enter');
        if (on) { void el.offsetWidth; el.classList.add('enter'); }
      });
      $$('.tabs a').forEach((a) => {
        if (a.dataset.tab === view) a.setAttribute('aria-current', 'page');
        else a.removeAttribute('aria-current');
      });
      C.hideTip();
      closeMenu(false);
      render(view);
      window.scrollTo(0, 0);
    }
    const then = afterRoute;
    afterRoute = null;
    if (then) then();
  }

  function render(view) {
    if (view === 'tonight') renderTonight();
    else if (view === 'diary') renderDiary();
    else if (view === 'insights') renderInsights();
    else if (view === 'coach') renderCoach();
    else if (view === 'wind-down') renderWindDown();
    else if (view === 'account') renderAccount();
    else if (view === 'profile') renderProfile();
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
      $('#wt-bed').textContent = clkS(S.windowBedtime(coach.wake, coach.tib));
      $('#wt-wake').textContent = clkS(coach.wake);
      $('#wt-note').textContent = 'From your sleep window coach: not into bed before ' + clkS(S.windowBedtime(coach.wake, coach.tib)) + ', and only if sleepy. Up at ' + clkS(coach.wake) + ' whatever the night was like.';
    } else win.hidden = true;

    $$('[data-plan]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.plan === plan.mode)));
    $('#plan-label').textContent = plan.mode === 'wake' ? 'Wake time' : 'Bedtime';
    $('#plan-now').hidden = plan.mode !== 'bed';
    const timeInput = $('#plan-time');
    if (document.activeElement !== timeInput) timeInput.value = plan.mode === 'wake' ? plan.wake : plan.bed;
    const latInput = $('#plan-latency');
    if (document.activeElement !== latInput) latInput.value = plan.latency == null ? defaultLatency() : plan.latency;
    renderMorning();
    renderChosen();
    renderOptions();
  }

  /* ---------- morning check-in: how did the Watch night feel? ---------- */

  const FELT = ['', 'Very poorly', 'Poorly', 'Fair', 'Well', 'Very well'];

  function morningNight() {
    const last = S.defaultNightOf();
    for (const d of [last, S.addDays(last, -1)]) {
      const e = entryFor(d);
      if (e && e.source && !e.quality && state.watch.skip !== d && S.analyzeNight(e).errors.length === 0) return e;
    }
    return null;
  }

  function renderMorning() {
    const e = morningNight();
    const box = $('#morning');
    box.hidden = !e;
    if (!e) return;
    const a = S.analyzeNight(e);
    box.dataset.date = e.date;
    $('#morning-when').textContent = e.date === S.defaultNightOf() ? 'Last night' : shortDate(e.date);
    const w = a.awakenings;
    $('#morning-line').textContent = S.formatDuration(a.tst) + ' asleep' + (w ? ', ' + w + (w === 1 ? ' wake-up' : ' wake-ups') : ', no wake-ups');
  }

  /* ---------- tonight's plan and its countdown ---------- */

  let countdown = null;

  function localMidnight(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).getTime();
  }

  function planTimes(c) {
    let bed = S.parseClock(c.bed);
    if (bed < 12 * 60) bed += 1440;
    let wake = S.parseClock(c.wake);
    while (wake <= bed) wake += 1440;
    const base = localMidnight(c.date);
    return { bedAt: base + bed * 60000, wakeAt: base + wake * 60000 };
  }

  function activePlan() {
    const c = state.plan.chosen;
    if (!c || !c.date || S.parseClock(c.bed) == null || S.parseClock(c.wake) == null) return null;
    return Date.now() < planTimes(c).wakeAt ? c : null;
  }

  function untilText(ms) {
    const m = Math.max(0, Math.round(ms / 60000));
    const h = Math.floor(m / 60);
    return h ? h + ' h ' + String(m % 60).padStart(2, '0') + ' min' : m + ' min';
  }

  let plannerOpen = false;

  function renderChosen() {
    const c = activePlan();
    $('#plan-chosen').hidden = !c;
    $('#planner').hidden = !!c && !plannerOpen;
    $('#plan-change').setAttribute('aria-expanded', String(!!c && plannerOpen));
    $('#plan-change').textContent = plannerOpen ? 'Hide other times' : 'See other times';
    clearInterval(countdown);
    if (!c) { plannerOpen = false; return; }
    $('#pc-bed').textContent = clkS(c.bed);
    $('#pc-wake').textContent = clkS(c.wake);
    const tick = () => {
      const t = planTimes(c);
      const now = Date.now();
      if (now >= t.wakeAt) { clearInterval(countdown); renderTonight(); return; }
      $('#pc-count').textContent = now < t.bedAt
        ? 'Bed in ' + untilText(t.bedAt - now)
        : 'Bedtime. Up at ' + clkS(c.wake) + ', in ' + untilText(t.wakeAt - now) + '. Sleep well.';
    };
    tick();
    countdown = setInterval(() => { if (current === 'tonight' && !document.hidden) tick(); }, 20000);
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
    const chosen = activePlan();
    $('#plan-options').innerHTML = list.map((o, i) => {
      const bed = plan.mode === 'wake' ? o.time : plan.bed;
      const wake = plan.mode === 'wake' ? plan.wake : o.time;
      const on = !!chosen && chosen.bed === bed && chosen.wake === wake;
      const verb = plan.mode === 'wake' ? 'Asleep by ' + clk(S.parseClock(o.time) + latency) : 'If asleep by ' + clk(S.parseClock(plan.bed) + latency);
      return '<li><button type="button" class="option' + (i === pickIdx ? ' pick' : '') + '" data-bed="' + bed + '" data-wake="' + wake + '" aria-pressed="' + on + '">' +
        '<span class="label">' + (plan.mode === 'wake' ? 'Into bed at' : 'Wake at') + (i === pickIdx ? ', closest to your goal' : '') + '</span>' +
        '<span class="t">' + clkS(o.time) + '</span>' +
        '<span class="d">' + o.cycles + ' cycles, ' + S.formatDuration(o.sleep) + ' of sleep. ' + verb + '.</span>' +
        (o.sleep < 420 ? '<span class="warn">Under 7 hours: fine now and then, not every night.</span>' : '') +
        (on ? '<span class="state">Tonight’s plan</span>' : '') +
        '</button></li>';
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
    $('#plan-options').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-bed]');
      if (!b) return;
      const cur = activePlan();
      if (cur && cur.bed === b.dataset.bed && cur.wake === b.dataset.wake) {
        state.plan.chosen = null;
        save();
        renderTonight();
        return;
      }
      state.plan.chosen = { date: tonightDate(), bed: b.dataset.bed, wake: b.dataset.wake };
      plannerOpen = false;
      save();
      renderTonight();
      $('#plan-chosen').scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' });
    });
    $('#plan-change').addEventListener('click', () => {
      plannerOpen = !plannerOpen;
      renderChosen();
      if (plannerOpen) $('#planner').scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' });
    });
    $('#plan-clear').addEventListener('click', () => {
      const before = state.plan.chosen;
      state.plan.chosen = null;
      save();
      renderTonight();
      toast('Cleared tonight’s plan.', 'Undo', () => { state.plan.chosen = before; save(); renderTonight(); });
    });
    $('#morning-rate').addEventListener('click', (e) => {
      const b = e.target.closest('[data-q]');
      const e2 = entryFor($('#morning').dataset.date);
      if (!b || !e2) return;
      e2.quality = Number(b.dataset.q);
      save();
      renderTonight();
      toast('Saved: you slept ' + FELT[e2.quality].toLowerCase() + '.', 'Undo', () => { e2.quality = ''; save(); renderTonight(); });
    });
    $('#morning-skip').addEventListener('click', () => {
      state.watch.skip = $('#morning').dataset.date;
      save({ noPush: true });
      renderMorning();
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
    if (prev && prev.source) Object.assign(e, { source: prev.source, stages: prev.stages, hyp: prev.hyp, edited: true });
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
    const has = sorted.length > 0;
    $('#diary-empty').hidden = has;
    $('#night-list').hidden = !has;
    $('.nights-head').hidden = !has;
    $('#nights-tip').hidden = !has;
    $('#diary-count').textContent = has ? sorted.length + (sorted.length === 1 ? ' night' : ' nights') : '';
    $('#night-list').innerHTML = sorted.map((e) => {
      const a = S.analyzeNight(e);
      const ok = a.errors.length === 0;
      const d = esc(e.date);
      const label = shortDate(e.date) + ', ' + (ok ? S.formatDuration(a.tst) + ' asleep, ' + a.se.toFixed(0) + '% efficiency' : 'times incomplete') +
        (QUALITY[e.quality] ? ', ' + QUALITY[e.quality].toLowerCase() : '') + '. Show the night';
      return '<li class="night-row" data-date="' + d + '">' +
        '<button type="button" class="row-main" data-open="' + d + '" aria-label="' + esc(label) + '">' +
          '<span class="c-date">' + esc(shortDate(e.date)) + (e.free ? ' <span class="tag">free</span>' : '') + (e.source ? ' <span class="tag">watch</span>' : '') + '</span>' +
          '<span class="c-bed">' + esc(clkS(e.bed)) + ' to ' + esc(clkS(e.outOfBed)) + '</span>' +
          '<span class="num">' + (ok ? S.formatDuration(a.tst) : '-') + '</span>' +
          '<span class="num">' + (ok ? a.se.toFixed(0) + '%' : '-') + '</span>' +
          '<span class="c-q">' + (QUALITY[e.quality] || '<span class="muted">-</span>') + '</span>' +
        '</button>' +
        '<div class="row-actions">' +
          '<button type="button" class="row-act" data-edit="' + d + '">Edit<span class="visually-hidden"> ' + esc(shortDate(e.date)) + '</span></button>' +
          '<button type="button" class="row-act del" data-del="' + d + '">Delete<span class="visually-hidden"> ' + esc(shortDate(e.date)) + '</span></button>' +
        '</div>' +
        '</li>';
    }).join('');
  }

  function renderDiary() {
    if (!form().date.value) resetForm();
    $('#watch-last').textContent = state.watch.last ? 'last import ' + shortDate(state.watch.last.slice(0, 10)) : '';
    renderDiaryTable();
  }

  /** Edit a night in the diary form, from anywhere. */
  function startEdit(date) {
    const run = () => {
      if (!entryFor(date)) return;
      editing = date;
      fillForm(entryFor(date));
      updateFormMode();
      updatePreview();
      form().scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' });
      form().bed.focus({ preventScroll: true });
    };
    go('diary', run);
  }

  function deleteNight(date) {
    const removed = entryFor(date);
    if (!removed) return;
    state.entries = state.entries.filter((e) => e.date !== date);
    save();
    if (editing === date) resetForm();
    renderCurrent();
    toast('Deleted ' + shortDate(date) + '.', 'Undo', () => {
      state.entries.push(removed);
      save();
      renderCurrent();
    });
  }

  /* ---------- swipe a night on a phone to show Edit and Delete ---------- */

  let swallowClick = false;
  const closeRows = (except) => $$('.night-row.open').forEach((r) => { if (r !== except) r.classList.remove('open'); });

  function bindSwipe(list) {
    let st = null;
    list.addEventListener('pointerdown', (e) => {
      const main = e.target.closest('.row-main');
      if (!main || e.pointerType === 'mouse' || !window.matchMedia('(max-width: 48rem)').matches) return;
      const row = main.parentElement;
      st = { row, main, id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, moving: false, open: row.classList.contains('open') };
    });
    list.addEventListener('pointermove', (e) => {
      if (!st || e.pointerId !== st.id) return;
      const dx = e.clientX - st.x;
      const dy = e.clientY - st.y;
      if (!st.moving) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { st = null; return; }
        if (Math.abs(dx) < 10) return;
        st.moving = true;
        st.row.classList.add('swiping');
        closeRows(st.row);
        try { st.main.setPointerCapture(st.id); } catch (err) { /* capture is optional */ }
      }
      const w = st.row.querySelector('.row-actions').offsetWidth;
      st.dx = Math.max(-w - 24, Math.min(0, dx - (st.open ? w : 0)));
      st.main.style.transform = 'translateX(' + st.dx + 'px)';
    });
    const end = (e) => {
      if (!st || (e && e.pointerId !== st.id)) return;
      if (st.moving) {
        const w = st.row.querySelector('.row-actions').offsetWidth;
        st.row.classList.remove('swiping');
        st.main.style.transform = '';
        st.row.classList.toggle('open', st.dx < -w / 2);
        swallowClick = true;
        setTimeout(() => { swallowClick = false; }, 350);
      }
      st = null;
    };
    list.addEventListener('pointerup', end);
    list.addEventListener('pointercancel', end);
    document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.night-row.open')) closeRows(null); });
  }

  /* ---------- one night in full ---------- */

  let openDate = null;
  let returnTo = null;

  function openNight(date) {
    const e = entryFor(date);
    if (!e) return;
    openDate = date;
    // Safari doesn't focus a clicked button, so fall back to the night's row when closing
    const active = document.activeElement;
    returnTo = active && active !== document.body ? active : $('#night-list [data-open="' + date + '"]');
    C.hideTip();
    const a = S.analyzeNight(e);
    $('#nd-title').textContent = C.longDay(date);
    const row = (k, v) => '<div><dt>' + k + '</dt><dd>' + v + '</dd></div>';
    let html = '';
    if (a.errors.length) html += '<p class="error">' + esc(a.errors.join(' ')) + '</p>';
    else {
      html += '<dl class="facts">' + row('Into bed', clk(a.bed)) + row('Asleep at', clk(a.onset)) + row('Woke', clk(a.finalWake)) + row('Out of bed', clk(a.outOfBed)) + '</dl>';
      html += '<dl class="facts">' + row('Asleep', S.formatDuration(a.tst)) + row('In bed', S.formatDuration(a.tib)) + row('Efficiency', a.se.toFixed(0) + '%') +
        row('To fall asleep', S.formatDuration(a.sol)) + row('Awake in the night', S.formatDuration(a.waso)) + row('Wake-ups', String(a.awakenings)) +
        (a.nap ? row('Napped the day before', S.formatDuration(a.nap)) : '') + '</dl>';
    }
    html += '<p>' + (QUALITY[e.quality] ? 'How it felt: <strong>' + esc(FELT[e.quality].toLowerCase()) + '</strong>' : '<span class="muted">No rating yet. Edit the night to add one.</span>') +
      (e.free ? '<span class="muted">. The next day was free.</span>' : '') + '</p>';
    if (e.notes) html += '<p class="muted">' + esc(e.notes) + '</p>';
    if (e.hyp && e.hyp.length) html += '<h3 class="sub">Sleep stages</h3><div class="chart" id="nd-hyp"></div>';
    else if (e.stages && (e.stages.deep || e.stages.rem || e.stages.core)) {
      html += '<h3 class="sub">Sleep stages</h3><p>Deep ' + S.formatDuration(e.stages.deep) + ', core ' + S.formatDuration(e.stages.core) + ', REM ' + S.formatDuration(e.stages.rem) + ', awake ' + S.formatDuration(e.stages.awake) + '.</p>' +
        '<p class="muted note">Send this night again from your Shortcut or a Health export to see its stages through the night.</p>';
    }
    if (e.source) html += '<p class="muted note">From ' + (e.source === 'watch' ? 'Apple Watch' : 'Apple Health') + (e.edited ? ', then edited by you' : '') + '.</p>';
    $('#nd-body').innerHTML = html;
    const dlg = $('#night-dialog');
    dlg.appendChild($('#tip')); // the tooltip has to live in the dialog's top layer to show above it
    if (!dlg.open) dlg.showModal();
    if (e.hyp && e.hyp.length) C.hypnogram($('#nd-hyp'), e.hyp);
  }

  function bindNightDialog() {
    const dlg = $('#night-dialog');
    $('#nd-close').addEventListener('click', () => dlg.close());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dlg.addEventListener('close', () => {
      C.hideTip();
      document.body.appendChild($('#tip'));
      if (returnTo && document.contains(returnTo) && returnTo.offsetParent !== null) returnTo.focus({ preventScroll: true });
      returnTo = null;
    });
    $('#nd-edit').addEventListener('click', () => { returnTo = null; dlg.close(); startEdit(openDate); });
    $('#nd-delete').addEventListener('click', () => { returnTo = null; dlg.close(); deleteNight(openDate); });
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
    const list = $('#night-list');
    list.addEventListener('click', (ev) => {
      const open = ev.target.closest('[data-open]');
      const edit = ev.target.closest('[data-edit]');
      const del = ev.target.closest('[data-del]');
      if (edit) { closeRows(null); startEdit(edit.dataset.edit); }
      else if (del) deleteNight(del.dataset.del);
      else if (open) {
        if (swallowClick) return;
        const row = open.parentElement;
        if (row.classList.contains('open')) { row.classList.remove('open'); return; }
        openNight(open.dataset.open);
      }
    });
    bindSwipe(list);
    $('#load-sample').addEventListener('click', () => {
      state.entries = state.entries.concat(sampleEntries().filter((s) => !entryFor(s.date)));
      save();
      resetForm();
      renderDiaryTable();
      toast('Loaded a sample fortnight. Delete it any time from Profile.', 'Undo', () => {
        state.entries = state.entries.filter((e) => e.notes !== 'Sample');
        save();
        resetForm();
        renderDiaryTable();
      });
    });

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
    // the same number of nights just before this range, for the change on each figure
    const before = S.lastNights(nights(), range, S.addDays(end, -range));
    const was = before.length >= 2 ? S.summarize(before) : null;
    const change = (now, then, kind) => {
      if (!was) return '';
      const d = kind === 'pct' ? Math.round(now) - Math.round(then) : Math.round(now - then);
      if (d === 0) return 'same as the ' + range + ' before';
      const size = kind === 'pct' ? Math.abs(d) + (Math.abs(d) === 1 ? ' point' : ' points') : S.formatDuration(Math.abs(d));
      return (d > 0 ? 'up ' : 'down ') + size + ' on the ' + range + ' before';
    };

    const stat = (k, v, small, delta) => '<div><dt>' + k + '</dt><dd>' + v + (small ? '<small>' + small + '</small>' : '') + (delta ? '<small class="delta">' + delta + '</small>' : '') + '</dd></div>';
    $('#stats').innerHTML =
      stat('Asleep, average', S.formatDuration(sum.tst), '', was && change(sum.tst, was.tst)) +
      stat('Efficiency', sum.se.toFixed(0) + '%', sum.se < 85 ? 'below the 85% mark' : '', was && change(sum.se, was.se, 'pct')) +
      stat('To fall asleep', S.formatDuration(sum.sol), sum.sol > 30 ? 'over 30 minutes is long' : '', was && change(sum.sol, was.sol)) +
      stat('Awake in the night', S.formatDuration(sum.waso), sum.waso > 30 ? 'over 30 minutes is long' : '', was && change(sum.waso, was.waso));

    $('#tst-goal').textContent = 'goal ' + S.formatDuration(target) + ', ' + S.formatDuration(Math.abs(balance)) + (balance < 0 ? ' short' : ' over') + ' in total';
    drawCharts(inRange, dates);
    renderStages(inRange);
    renderRegularity(inRange);
    renderChrono(inRange);
    renderInsightsTable(inRange);
  }

  function drawCharts(inRange, dates) {
    C.timeline($('#chart-timeline'), inRange, dates, openNight);
    C.bars($('#chart-tst'), inRange, dates, state.settings.target, openNight);
    C.line($('#chart-se'), inRange, dates, openNight);
  }

  function metric(k, v, p, meter) {
    return '<div class="metric"><span class="k">' + k + '</span><span class="v">' + v + '</span>' +
      (meter != null ? '<div class="meter" aria-hidden="true"><span style="transform: scaleX(' + Math.max(0, Math.min(1, meter)) + ')"></span></div>' : '') +
      (p ? '<p>' + p + '</p>' : '') + '</div>';
  }

  let hypDates = [];
  let hypDate = null;

  function renderHyp() {
    const has = hypDates.length > 0;
    $('#hyp-none').hidden = has;
    $('.hyp-head').hidden = !has;
    $('#chart-hyp').hidden = !has;
    if (!has) return;
    if (hypDates.indexOf(hypDate) === -1) hypDate = hypDates[hypDates.length - 1];
    const i = hypDates.indexOf(hypDate);
    $('#hyp-title').textContent = 'Night of ' + C.longDay(hypDate);
    $('#hyp-prev').disabled = i === 0;
    $('#hyp-next').disabled = i === hypDates.length - 1;
    C.hypnogram($('#chart-hyp'), entryFor(hypDate).hyp);
  }

  function renderStages(inRange) {
    const withStages = inRange.filter((n) => n.stages && (n.stages.deep || n.stages.rem || n.stages.core));
    const panel = $('#stages-panel');
    panel.hidden = withStages.length === 0;
    if (!withStages.length) return;
    hypDates = inRange.map((n) => n.date).filter((d) => { const e = entryFor(d); return e && e.hyp && e.hyp.length; });
    renderHyp();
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
      html += metric('Sleep Regularity Index', sri.sri.toFixed(0), 'How alike your days are, asleep or awake at the same times. ' + word[0].toUpperCase() + word.slice(1) + ' over ' + sri.nights + ' nights; regular sleepers score 80 or more.', sri.sri / 100);
    } else {
      const run = S.latestConsecutiveRun(inRange).length;
      html += metric('Sleep Regularity Index', '-', 'Needs 7 nights in a row; you have ' + run + '.');
    }
    if (sum.onsetSd != null) {
      html += metric('Falling asleep varies by', '±' + S.formatDuration(sum.onsetSd), '');
      html += metric('Waking varies by', '±' + S.formatDuration(sum.wakeSd), 'A fixed wake time steadies your body clock most.');
    }
    $('#regularity').innerHTML = html;
  }

  function renderChrono(inRange) {
    const c = S.chronotype(inRange, state.settings.workdays);
    if (!c.ready) {
      $('#chrono').innerHTML = metric('Chronotype and social jetlag', '-',
        'Needs 2 work nights and 2 free nights; you have ' + c.workCount + ' and ' + c.freeCount + '. Mark free nights in the diary.');
      return;
    }
    const typeText = { early: 'Early type', intermediate: 'In between', late: 'Late type' }[c.type];
    $('#chrono').innerHTML =
      metric('Chronotype', typeText, 'Mid-sleep on free days: ' + clk(c.msfsc) + '. Before 04:00 is early, after 05:00 late.') +
      metric('Social jetlag', S.formatDuration(c.socialJetlag), 'Mid-sleep moves from ' + clk(c.msw) + ' on work nights to ' + clk(c.msf) + ' on free nights. ' +
        (c.socialJetlag >= 60 ? 'An hour or more is linked with poorer sleep and mood.' : 'Under an hour is well aligned.')) +
      metric('Sleep on work and free nights', S.formatDuration(c.sdw) + ' and ' + S.formatDuration(c.sdf), c.sdf - c.sdw >= 60 ? 'Much longer when free: a sign of sleep debt.' : '');
  }

  function renderInsightsTable(inRange) {
    // data-label names each figure when a phone stacks the row (the header row is hidden there)
    const cell = (label, v, num) => '<td' + (num ? ' class="num"' : '') + ' data-label="' + label + '">' + v + '</td>';
    const rows = inRange.slice().reverse().map((n) =>
      '<tr><td class="night"><button type="button" class="link-btn" data-open="' + n.date + '">' + shortDate(n.date) + '</button>' + (n.free ? ' <span class="tag">free</span>' : '') + '</td>' +
      cell('Into bed', clk(n.bed)) + cell('Asleep at', clk(n.onset)) + cell('Woke', clk(n.finalWake)) +
      cell('In bed', S.formatDuration(n.tib), true) + cell('Asleep', S.formatDuration(n.tst), true) + cell('Efficiency', n.se.toFixed(0) + '%', true) +
      cell('To sleep', n.sol + 'm', true) + cell('Awake', n.waso + 'm', true) + '</tr>').join('');
    $('#insights-table').innerHTML = '<thead><tr><th scope="col">Night of</th><th scope="col">Into bed</th><th scope="col">Asleep at</th><th scope="col">Woke</th><th scope="col" class="num">In bed</th><th scope="col" class="num">Asleep</th><th scope="col" class="num">Efficiency</th><th scope="col" class="num">To sleep</th><th scope="col" class="num">Awake</th></tr></thead><tbody>' + rows + '</tbody>';
  }

  function bindInsights() {
    $$('[data-range]').forEach((b) => b.addEventListener('click', () => {
      state.range = Number(b.dataset.range);
      save();
      renderInsights();
    }));
    $('#insights-table').addEventListener('click', (e) => { const b = e.target.closest('[data-open]'); if (b) openNight(b.dataset.open); });
    $('#hyp-prev').addEventListener('click', () => { hypDate = hypDates[Math.max(0, hypDates.indexOf(hypDate) - 1)]; renderHyp(); });
    $('#hyp-next').addEventListener('click', () => { hypDate = hypDates[Math.min(hypDates.length - 1, hypDates.indexOf(hypDate) + 1)]; renderHyp(); });
    let t = null;
    let lastW = window.innerWidth;
    window.addEventListener('resize', () => {
      if (window.innerWidth === lastW) return; // mobile URL bar resizes only change height
      lastW = window.innerWidth;
      clearTimeout(t);
      t = setTimeout(() => {
        if (current === 'insights') renderInsights();
        if ($('#night-dialog').open && $('#nd-hyp')) C.hypnogram($('#nd-hyp'), (entryFor(openDate) || {}).hyp);
      }, 150);
    });
  }

  /* ================= coach ================= */

  function renderCoach() {
    const coach = state.coach;
    $('#coach-setup').hidden = !!coach;
    $('#coach-active').hidden = !coach;
    if (!coach) return renderCoachSetup();

    const bed = S.windowBedtime(coach.wake, coach.tib);
    $('#cw-bed').textContent = clkS(bed);
    $('#cw-wake').textContent = clkS(coach.wake);
    $('#cw-tib').textContent = S.formatDuration(coach.tib) + ' in bed. Started ' + shortDate(coach.started) + '.';

    const since = coach.lastChange;
    const days = S.dayDiff(since, today());
    const week = nights().filter((n) => n.date >= since);
    const avgSe = week.length ? S.mean(week.map((n) => n.se)) : null;
    const due = S.addDays(since, 7);
    const ci = $('#checkin');
    $('#ci-when').textContent = days >= 7 ? 'due now' : 'next on ' + shortDate(due);
    const day = Math.min(7, days + 1);
    const r = 34;
    const c = 2 * Math.PI * r;
    $('#ci-week').innerHTML =
      '<svg class="ring" viewBox="0 0 80 80" width="80" height="80" aria-hidden="true">' +
        '<circle cx="40" cy="40" r="' + r + '" class="ring-track"/>' +
        '<circle cx="40" cy="40" r="' + r + '" class="ring-fill" stroke-dasharray="' + c.toFixed(1) + '" stroke-dashoffset="' + (c * (1 - day / 7)).toFixed(1) + '" transform="rotate(-90 40 40)"/>' +
        '<text x="40" y="46" text-anchor="middle" class="ring-n">' + (days >= 7 ? '7' : day) + '</text>' +
      '</svg>' +
      '<div><p class="week-day">' + (days >= 7 ? 'The week is done' : 'Day ' + day + ' of 7') + '</p>' +
      '<p class="muted">' + week.length + (week.length === 1 ? ' night' : ' nights') + ' logged this week' + (week.length < 5 ? ', 5 needed for the check-in' : '') + '</p></div>';
    let html = '<p>' + (week.length
      ? 'Since ' + shortDate(since) + ': ' + week.length + (week.length === 1 ? ' night' : ' nights') + ' logged, efficiency ' + avgSe.toFixed(0) + '%, asleep ' + S.formatDuration(S.mean(week.map((n) => n.tst))) + ' on average.'
      : 'No nights logged since ' + shortDate(since) + ' yet. Keep the diary every morning.') + '</p>';
    if (days < 7) {
      html += '<p class="muted">Hold the window for a full week before changing it. Check back on ' + shortDate(due) + '.</p>';
    } else if (week.length < 5) {
      html += '<p class="muted">The check-in needs at least 5 logged nights since ' + shortDate(since) + '; you have ' + week.length + '. Fill in the missing mornings in the diary if you can remember them.</p>';
    } else {
      const r = S.titrate(coach.tib, avgSe, { olderAdult: coach.older || state.settings.older });
      const verb = { extend: 'Widen the window by 15 minutes', shorten: 'Narrow the window by 15 minutes', hold: 'Keep the window as it is' }[r.action];
      const newBed = S.windowBedtime(coach.wake, r.tib);
      html += '<p><strong>' + verb + '.</strong> ' + r.reason + (r.action !== 'hold' ? ' New window: ' + clkS(newBed) + ' to ' + clkS(coach.wake) + ', ' + S.formatDuration(r.tib) + ' in bed.' : '') + '</p>';
      if (r.action === 'extend') html += '<p class="muted">Stop widening once you feel rested in the day, even if efficiency stays high.</p>';
      html += '<div class="actions"><button type="button" class="btn" id="ci-apply" data-tib="' + r.tib + '" data-action="' + r.action + '" data-se="' + avgSe.toFixed(1) + '">' + (r.action === 'hold' ? 'Confirm and start a new week' : 'Apply the new window') + '</button></div>';
    }
    ci.innerHTML = html;

    $('#coach-history').innerHTML = coach.history.slice().reverse().map((h) => {
      const what = { start: 'Started', extend: 'Widened', shorten: 'Narrowed', hold: 'Held' }[h.action] || h.action;
      return '<li><span>' + shortDate(h.date) + '</span><span class="d">' + what + (h.se != null ? ', efficiency ' + Number(h.se).toFixed(0) + '%' : '') + '</span>' +
        '<span class="w">' + clkS(S.windowBedtime(coach.wake, h.tib)) + ' to ' + clkS(coach.wake) + '</span></li>';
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
    if (!coachTouched) {
      $('#coach-wake').value = state.settings.wake || '06:30';
      $('#coach-older').checked = !!state.settings.older;
    }
    const wake = $('#coach-wake').value || '06:30';
    el.innerHTML =
      '<p>From your last ' + w.nights + ' nights you sleep about <strong>' + S.formatDuration(w.avgTst) + '</strong> a night at <strong>' + w.avgSe.toFixed(0) + '%</strong> efficiency.</p>' +
      (w.avgSe >= 85 ? '<p class="muted">Your efficiency is already 85% or more. Sleep restriction helps most when you lie awake a lot; you may not need it. Talk it over with a clinician if your sleep still troubles you.</p>' : '') +
      '<p>Your starting window: <strong>' + S.formatDuration(w.tib) + '</strong> in bed' + (w.tib === 300 ? ' (the 5 hour minimum)' : '') + ', which with a ' + clkS(wake) + ' rise time is <strong>' + clkS(S.windowBedtime(wake, w.tib)) + ' to ' + clkS(wake) + '</strong>.</p>';
    $('#coach-start').hidden = false;
  }

  let coachTouched = false;

  function bindCoach() {
    $('#coach-wake').addEventListener('input', () => { coachTouched = true; if (!state.coach) renderCoachSetup(); });
    $('#coach-older').addEventListener('change', () => { coachTouched = true; });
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
      toast('Your sleep window starts tonight: ' + clkS(S.windowBedtime(wake, w.tib)) + ' to ' + clkS(wake) + '.');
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
      toast('New window: ' + clkS(S.windowBedtime(state.coach.wake, tib)) + ' to ' + clkS(state.coach.wake) + '.', 'Undo', () => {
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

  /* ================= account, profile and sync ================= */

  const cfg = window.OVERNIGHT_CONFIG || {};
  const cloud = window.Cloud.createClient({ url: cfg.supabaseUrl, key: cfg.supabaseKey, storage: localStorage });
  const EMAIL_KEY = 'overnight.email';
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  let authMode = 'signin'; // signin | signup | link
  let sent = null; // { kind: 'signup' | 'link', email } while the "check your email" card shows
  let resendAt = 0;
  let resetMode = false;
  let syncing = null;
  let syncAgain = false;
  let lastSync = 0;
  let syncError = '';
  let pushTimer = null;
  let syncCodeLoaded = false;

  function schedulePush() {
    if (!cloud.signedIn) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => sync(), 1500);
  }

  /** Pull the cloud copy, merge it, take any Apple Watch nights from the inbox, push the result. */
  async function sync() {
    if (!cloud.signedIn) return;
    if (!navigator.onLine) { renderMe(); return; }
    if (syncing) { syncAgain = true; return syncing; }
    syncing = (async () => {
      renderMe();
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
        renderMe();
        renderOffline();
        if (current) renderCurrent();
        if (syncAgain) { syncAgain = false; sync(); }
      }
    })();
    return syncing;
  }

  /* ---------- the profile button and its menu ---------- */

  function ago(t) {
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60);
    if (h < 24) return h + ' h ago';
    return 'on ' + new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  function syncStatus() {
    if (!cloud.configured || !cloud.signedIn) return 'On this device only';
    if (syncing) return 'Syncing…';
    if (!navigator.onLine) return 'Offline, will sync later';
    if (syncError) return 'Couldn’t sync: ' + syncError;
    if (lastSync) return 'Synced ' + ago(lastSync);
    return 'Not synced yet';
  }

  const userEmail = () => (cloud.signedIn && cloud.user && cloud.user.email) || '';

  function initials() {
    const name = (state.settings.name || '').trim();
    if (name) return name.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
    const email = userEmail();
    return email ? email[0].toUpperCase() : '';
  }

  const PERSON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 19.5c1.2-3.3 3.9-5 7-5s5.8 1.7 7 5"/></svg>';

  function renderMe() {
    const ini = initials();
    const face = ini ? esc(ini) : PERSON;
    $('#me-initials').innerHTML = face;
    $('#pf-initials').innerHTML = face;
    const signedIn = cloud.signedIn;
    const email = userEmail();
    const name = state.settings.name || '';
    $('#me-name').textContent = name || (signedIn ? 'Signed in' : 'Not signed in');
    $('#me-email').textContent = email;
    $('#me-email').hidden = !email;
    $('#me-sync').textContent = syncStatus();
    $('#me-label').textContent = 'Account menu' + (name ? ', ' + name : email ? ', ' + email : '');
    $('#me-btn').classList.toggle('is-in', signedIn);
    $('[data-me="sync"]').hidden = !signedIn;
    $('[data-me="signout"]').hidden = !signedIn;
    $('[data-me="signin"]').hidden = signedIn || !cloud.configured;
    if (current === 'profile') renderProfileStatus();
  }

  const menuItems = () => $$('#me-menu [role="menuitem"]').filter((b) => !b.hidden);

  function openMenu(focusLast) {
    renderMe();
    $('#me-pop').hidden = false;
    $('#me-btn').setAttribute('aria-expanded', 'true');
    const items = menuItems();
    const it = focusLast ? items[items.length - 1] : items[0];
    if (it) it.focus();
  }

  function closeMenu(refocus) {
    if ($('#me-pop').hidden) return;
    $('#me-pop').hidden = true;
    $('#me-btn').setAttribute('aria-expanded', 'false');
    if (refocus) $('#me-btn').focus();
  }

  /** Go to a view, then run `then` once it has rendered. */
  function go(view, then) {
    if (current === view) { if (then) then(); return; }
    afterRoute = then || null;
    location.hash = '#' + view;
  }

  const focusHeading = (id) => () => { const h = $(id); if (h) h.focus({ preventScroll: true }); };

  function bindMenu() {
    const btn = $('#me-btn');
    btn.addEventListener('click', () => ($('#me-pop').hidden ? openMenu(false) : closeMenu(false)));
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); openMenu(false); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); openMenu(true); }
      else if (e.key === 'Escape') closeMenu(false);
    });
    $('#me-pop').addEventListener('keydown', (e) => {
      const items = menuItems();
      const i = items.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeMenu(true); }
      else if (e.key === 'Tab') closeMenu(false);
    });
    document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#me')) closeMenu(false); });
    $('#me-menu').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-me]');
      if (!b) return;
      const what = b.dataset.me;
      closeMenu(what === 'sync' || what === 'signout');
      if (what === 'sync') {
        await sync();
        toast(syncError ? 'Couldn’t sync: ' + syncError : navigator.onLine ? 'Synced.' : 'You’re offline. Overnight will sync when you’re back.');
      } else if (what === 'profile') go('profile', focusHeading('#profile-h'));
      else if (what === 'watch') {
        go('profile', () => {
          const h = $('#pf-watch-h');
          h.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
          h.focus({ preventScroll: true });
        });
      } else if (what === 'signin') go('account', () => $('#auth-email').focus());
      else if (what === 'signout') signOut();
    });
  }

  /* ---------- sign in, sign up, email links ---------- */

  function fieldError(which, msg) {
    const input = which === 'email' ? $('#auth-email') : $('#auth-password');
    $('#auth-' + which + '-err').textContent = msg || '';
    if (msg) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  function authMessage(err, ok) {
    $('#auth-error').textContent = err || '';
    $('#auth-ok').textContent = ok || '';
  }

  function updateChecks() {
    const f = $('#auth-form');
    const rows = [
      ['email', EMAIL_RE.test(f.email.value.trim()), 'A valid email address'],
      ['length', f.password.value.length >= 8, 'At least 8 characters'],
    ];
    for (const [k, met, text] of rows) {
      const li = $('[data-check="' + k + '"]');
      li.classList.toggle('met', met);
      li.setAttribute('aria-label', text + (met ? ', done' : ', not yet'));
      if (met) fieldError(k === 'email' ? 'email' : 'pw', '');
    }
  }

  function renderAccount() {
    const on = cloud.configured;
    const showReset = on && cloud.signedIn && resetMode;
    $('#acct-off').hidden = on;
    $('#acct-reset').hidden = !showReset;
    $('#acct-sent').hidden = !on || showReset || !sent;
    $('#acct-out').hidden = !on || showReset || !!sent || cloud.signedIn;
    $('#account-h').textContent = showReset ? 'New password' : authMode === 'signup' ? 'Create an account' : 'Sign in';
    if (!on) return;
    if (sent) {
      $('#sent-email').textContent = sent.email;
      $('#sent-more').textContent = sent.kind === 'signup'
        ? 'Open it on this device to confirm your account. It can take a minute to arrive, so check spam too.'
        : 'Open it on this device to sign in. The link works once and expires after an hour.';
    }
    const f = $('#auth-form');
    if (!f.email.value) f.email.value = localStorage.getItem(EMAIL_KEY) || '';
    const link = authMode === 'link';
    $$('[data-auth]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.auth === (link ? 'signin' : authMode))));
    $('#auth-pw-field').hidden = link;
    f.password.setAttribute('autocomplete', authMode === 'signup' ? 'new-password' : 'current-password');
    $('#auth-submit').textContent = authMode === 'signup' ? 'Create account' : link ? 'Email me a link' : 'Sign in';
    $('#auth-hint').hidden = authMode !== 'signup';
    $('#auth-forgot').hidden = authMode !== 'signin';
    $('#auth-link-mode').textContent = link ? 'Use my password instead' : 'Email me a sign-in link instead';
    $('#auth-link-mode').parentElement.hidden = authMode === 'signup';
    $('[data-check="length"]').hidden = authMode !== 'signup';
    updateChecks();
  }

  function showAuthError(e) {
    const msg = (e && e.message) || 'Something went wrong.';
    if (/^Confirm/.test(msg)) authMessage(msg);
    else if (/password|match/i.test(msg)) { fieldError('pw', msg); $('#auth-password').focus(); }
    else if (/email|account/i.test(msg)) { fieldError('email', msg); $('#auth-email').focus(); }
    else authMessage(msg);
  }

  async function afterSignIn(msg) {
    sent = null;
    resetMode = false;
    syncCodeLoaded = false;
    renderMe();
    renderOffline();
    go('profile', focusHeading('#profile-h'));
    await sync();
    toast(msg);
  }

  async function signOut() {
    await cloud.signOut();
    afterSignOut('Signed out. Your nights stay on this device.');
  }

  function afterSignOut(msg) {
    $('#feed-code').value = '';
    syncCodeLoaded = false;
    lastSync = 0;
    syncError = '';
    renderMe();
    renderOffline();
    if (current) renderCurrent();
    toast(msg);
  }

  /** Back from an email link (confirm sign-up, sign-in link, email change or password reset). */
  async function takeAuthRedirect() {
    const p = new URLSearchParams(location.hash.replace(/^#/, ''));
    if (p.get('message') && !p.get('access_token')) {
      history.replaceState(null, '', location.pathname + location.search + '#profile');
      toast(p.get('message').replace(/\+/g, ' '));
      return true;
    }
    const r = await cloud.takeRedirect(location.hash);
    if (!r) return false;
    history.replaceState(null, '', location.pathname + location.search + '#account');
    sent = null;
    if (r.error) toast('That link didn’t work: ' + r.error);
    else if (r.type === 'recovery') resetMode = true;
    else if (r.type === 'email_change') toast('Your email is now ' + userEmail() + '.');
    else if (r.type === 'signup') toast('Email confirmed. You’re signed in.');
    else toast('Signed in.');
    return true;
  }

  async function loadSyncCode(fresh) {
    try {
      let code = fresh ? null : await cloud.syncCode();
      if (!code) code = await cloud.rotateSyncCode();
      $('#feed-code').value = code || '';
      syncCodeLoaded = true;
    } catch (e) {
      $('#pf-error').textContent = 'Could not load your sync code. ' + (e.message || '');
    }
  }

  /* ---------- the profile page ---------- */

  function whenText(iso) {
    const d = new Date(iso);
    const day = S.todayLocal(d);
    const label = day === today() ? 'Today' : day === S.addDays(today(), -1) ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    return label + ' at ' + clk(d.getHours() * 60 + d.getMinutes());
  }

  function renderProfileStatus() {
    $('#pf-sync').textContent = cloud.signedIn ? syncStatus() : 'Everything stays on this device';
    $('#pf-error').textContent = cloud.signedIn ? syncError : '';
  }

  function renderProfile() {
    renderMe();
    const signedIn = cloud.signedIn;
    const email = userEmail();
    const s = state.settings;
    $('#pf-who').textContent = s.name ? s.name + (email ? ', ' + email : '') : email || 'Not signed in';
    renderProfileStatus();
    $('#pf-signin').hidden = signedIn || !cloud.configured;
    $('#pf-sync-now').hidden = !signedIn;
    $('#pf-signout').hidden = !signedIn;

    const f = $('#about-form');
    const set = (el, v) => { if (document.activeElement !== el) { el.value = v; el.removeAttribute('aria-invalid'); } };
    set(f.name, s.name || '');
    set(f.target, s.target / 60);
    set(f.wake, s.wake || '07:00');
    set(f.workdays, s.workdays);
    set(f.cycle, s.cycle);
    $$('button[name="age"]', f).forEach((b) => b.setAttribute('aria-checked', String(b.value === (s.older ? 'older' : 'adult'))));
    $$('button[name="clock"]', f).forEach((b) => b.setAttribute('aria-checked', String(b.value === (s.clock || '24'))));
    if (!f.querySelector('[aria-invalid="true"]')) $('#about-saved').textContent = '';

    $('#pw-last').textContent = state.watch.last ? whenText(state.watch.last) : 'Not yet';
    const from = S.addDays(S.defaultNightOf(), -6);
    $('#pw-week').textContent = state.entries.filter((e) => e.source && e.date >= from).length + ' of 7';
    $('#pw-out').hidden = signedIn;
    $('#pw-feed').hidden = !signedIn;
    $('#pf-security').hidden = !signedIn;
    $('#pf-delete').hidden = !signedIn;
    $('#pf-data-text').textContent = signedIn
      ? 'Your data is on this device and in your account. Deleting it here deletes it on all your devices.'
      : 'Everything is kept in this browser. Export a copy if you change devices.';
    if (signedIn) {
      $('#feed-url').value = cloud.ingestUrl;
      $('#feed-key').value = cloud.key;
      if (!syncCodeLoaded) loadSyncCode();
    }
  }

  function renderOffline() {
    $('#offline').hidden = navigator.onLine;
    $('#offline-more').textContent = cloud.signedIn
      ? 'Changes are saved on this device and sync when you’re back online.'
      : 'Everything still works on this device.';
  }

  function formMsg(el, text, good) {
    el.textContent = text || '';
    el.classList.toggle('good', !!good && !!text);
    el.classList.toggle('bad', !good && !!text);
  }

  async function busy(btn, label, work) {
    const was = btn.textContent;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.textContent = label;
    try { return await work(); } finally {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.textContent = was;
    }
  }

  function bindAccount() {
    $$('.pw-toggle').forEach((b) => b.addEventListener('click', () => {
      const input = document.getElementById(b.getAttribute('aria-controls'));
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      b.textContent = show ? 'Hide' : 'Show';
      input.focus();
    }));
    const pw = $('#auth-password');
    const caps = (e) => { $('#auth-caps').hidden = !(e.getModifierState && e.getModifierState('CapsLock')); };
    pw.addEventListener('keydown', caps);
    pw.addEventListener('keyup', caps);
    pw.addEventListener('blur', () => { $('#auth-caps').hidden = true; });

    $$('[data-auth]').forEach((b) => b.addEventListener('click', () => {
      authMode = b.dataset.auth;
      authMessage();
      fieldError('email', '');
      fieldError('pw', '');
      renderAccount();
    }));
    $('#auth-link-mode').addEventListener('click', () => {
      authMode = authMode === 'link' ? 'signin' : 'link';
      authMessage();
      fieldError('pw', '');
      renderAccount();
      $('#auth-email').focus();
    });
    $('#auth-form').addEventListener('input', updateChecks);

    $('#auth-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = ev.target;
      const email = f.email.value.trim();
      const password = f.password.value;
      authMessage();
      fieldError('email', '');
      fieldError('pw', '');
      if (!EMAIL_RE.test(email)) { fieldError('email', 'Enter an email address like name@example.com.'); f.email.focus(); return; }
      if (authMode !== 'link' && !password) { fieldError('pw', 'Enter your password.'); f.password.focus(); return; }
      if (authMode === 'signup' && password.length < 8) { fieldError('pw', 'Use at least 8 characters.'); f.password.focus(); return; }
      const label = authMode === 'signup' ? 'Creating account…' : authMode === 'link' ? 'Sending link…' : 'Signing in…';
      let next = null;
      try {
        await busy($('#auth-submit'), label, async () => {
          localStorage.setItem(EMAIL_KEY, email);
          if (authMode === 'link') {
            await cloud.sendSignInLink(email);
            sent = { kind: 'link', email };
          } else if (authMode === 'signup') {
            const r = await cloud.signUp(email, password);
            if (r.confirm) sent = { kind: 'signup', email };
            else next = 'Account created. Your diary now syncs across devices.';
          } else {
            await cloud.signIn(email, password);
            next = 'Signed in. Your diary now syncs across devices.';
          }
        });
      } catch (e) {
        showAuthError(e);
        return;
      }
      f.password.value = '';
      if (sent) {
        resendAt = Date.now() + 60000;
        $('#sent-status').textContent = '';
        renderAccount();
        $('#sent-resend').focus();
      } else if (next) await afterSignIn(next);
    });

    $('#auth-forgot').addEventListener('click', async () => {
      const email = $('#auth-email').value.trim();
      if (!EMAIL_RE.test(email)) { fieldError('email', 'Type your email first, then tap Forgot password.'); $('#auth-email').focus(); return; }
      try {
        await busy($('#auth-forgot'), 'Sending…', () => cloud.resetPassword(email));
        authMessage('', 'If there’s an account for ' + email + ', a reset link is on its way.');
      } catch (e) { authMessage(e.message); }
    });

    $('#sent-resend').addEventListener('click', async () => {
      if (!sent) return;
      const wait = Math.ceil((resendAt - Date.now()) / 1000);
      if (wait > 0) { $('#sent-status').textContent = 'You can send it again in ' + wait + ' seconds.'; return; }
      try {
        await busy($('#sent-resend'), 'Sending…', () => (sent.kind === 'signup' ? cloud.resendSignup(sent.email) : cloud.sendSignInLink(sent.email)));
        resendAt = Date.now() + 60000;
        $('#sent-status').textContent = 'Sent again. Give it a minute to arrive.';
      } catch (e) { $('#sent-status').textContent = e.message; }
    });
    $('#sent-wrong').addEventListener('click', () => {
      authMode = sent && sent.kind === 'link' ? 'link' : 'signup';
      sent = null;
      $('#sent-status').textContent = '';
      renderAccount();
      const i = $('#auth-email');
      i.focus();
      i.select();
    });

    $('#reset-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const pwd = ev.target.password.value;
      if (pwd.length < 8) { $('#reset-error').textContent = 'Use at least 8 characters.'; return; }
      try {
        await busy($('button[type="submit"]', ev.target), 'Saving…', () => cloud.updatePassword(pwd));
        resetMode = false;
        ev.target.reset();
        toast('Password changed.');
        go('profile');
      } catch (e) { $('#reset-error').textContent = e.message; }
    });

    $('#pf-sync-now').addEventListener('click', () => sync());
    $('#pf-signout').addEventListener('click', signOut);

    let savedT = null;
    const about = $('#about-form');
    about.addEventListener('submit', (e) => e.preventDefault());
    const aboutChange = (e) => {
      const el = e.target;
      const s = state.settings;
      let ok = true;
      const num = (min, max) => {
        const v = Number(el.value);
        if (el.value === '' || !isFinite(v) || v < min || v > max) { el.setAttribute('aria-invalid', 'true'); ok = false; return null; }
        el.removeAttribute('aria-invalid');
        return v;
      };
      switch (el.name) {
        case 'name': s.name = el.value.trim().slice(0, 60); break;
        case 'age': s.older = el.value === 'older'; if (state.coach) state.coach.older = s.older; break;
        case 'clock': s.clock = el.value === '12' ? '12' : '24'; break;
        case 'target': { const v = num(4, 12); if (v != null) s.target = Math.round(v * 60); break; }
        case 'wake':
          if (S.parseClock(el.value) == null) { el.setAttribute('aria-invalid', 'true'); ok = false; }
          else { el.removeAttribute('aria-invalid'); s.wake = el.value; state.plan.wake = el.value; }
          break;
        case 'workdays': { const v = num(0, 7); if (v != null) s.workdays = Math.round(v); break; }
        case 'cycle': { const v = num(60, 120); if (v != null) s.cycle = Math.round(v); break; }
        default: return;
      }
      clearTimeout(savedT);
      if (!ok) { $('#about-saved').textContent = 'Check the highlighted field.'; return; }
      save();
      renderMe();
      $('#pf-who').textContent = s.name ? s.name + (userEmail() ? ', ' + userEmail() : '') : userEmail() || 'Not signed in';
      $('#about-saved').textContent = 'Saved';
      savedT = setTimeout(() => { $('#about-saved').textContent = ''; }, 2500);
      if (el.getAttribute('role') === 'radio') $$('button[name="' + el.name + '"]', about).forEach((b) => b.setAttribute('aria-checked', String(b === el)));
    };
    about.addEventListener('change', aboutChange);
    about.addEventListener('click', (e) => {
      const b = e.target.closest('button[role="radio"]');
      if (b) aboutChange({ target: b });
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

    $('#email-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const input = ev.target.email;
      const v = input.value.trim();
      const msg = $('#email-msg');
      if (!EMAIL_RE.test(v)) { input.setAttribute('aria-invalid', 'true'); formMsg(msg, 'Enter an email address like name@example.com.'); input.focus(); return; }
      if (v.toLowerCase() === userEmail().toLowerCase()) { input.setAttribute('aria-invalid', 'true'); formMsg(msg, 'That’s already your email.'); input.focus(); return; }
      input.removeAttribute('aria-invalid');
      try {
        await busy($('button[type="submit"]', ev.target), 'Sending…', () => cloud.changeEmail(v));
        formMsg(msg, 'Check ' + v + ' for a confirmation link. If your current address gets one too, open both. The change happens once you confirm.', true);
        input.value = '';
      } catch (e) { formMsg(msg, e.message); }
    });
    $('#password-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const input = ev.target.password;
      const msg = $('#password-msg');
      if (input.value.length < 8) { input.setAttribute('aria-invalid', 'true'); formMsg(msg, 'Use at least 8 characters.'); input.focus(); return; }
      input.removeAttribute('aria-invalid');
      try {
        await busy($('button[type="submit"]', ev.target), 'Saving…', () => cloud.updatePassword(input.value));
        formMsg(msg, 'Password changed.', true);
        input.value = '';
      } catch (e) { formMsg(msg, e.message); }
    });
    $('#pf-everywhere').addEventListener('click', async () => {
      if (!window.confirm('Sign out on every device, this one included? Your nights stay on each device.')) return;
      try {
        await busy($('#pf-everywhere'), 'Signing out…', () => cloud.signOutEverywhere());
        afterSignOut('Signed out on all your devices.');
      } catch (e) { $('#pf-error').textContent = e.message; }
    });

    $('#del-confirm').addEventListener('input', (e) => { $('#del-account').disabled = e.target.value.trim() !== 'DELETE'; });
    $('#del-account').addEventListener('click', async () => {
      if ($('#del-confirm').value.trim() !== 'DELETE') return;
      $('#del-error').textContent = '';
      try {
        await busy($('#del-account'), 'Deleting…', () => cloud.deleteAccount());
        $('#del-confirm').value = '';
        $('#del-account').disabled = true;
        localStorage.removeItem(EMAIL_KEY);
        afterSignOut('Your account is deleted. The nights on this device are still here.');
        window.scrollTo(0, 0);
      } catch (e) {
        $('#del-error').textContent = e.message;
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - lastSync > 60000) sync();
    });
    window.addEventListener('offline', () => { renderOffline(); renderMe(); });
    window.addEventListener('online', () => { renderOffline(); sync(); });
  }

  /* ================= boot ================= */

  // Views are hidden only once the app is running, so a failed script leaves every view readable.
  document.documentElement.classList.add('js');
  C.setClock(clk, hourLabel);
  $$('.view h1').forEach((h) => h.setAttribute('tabindex', '-1'));
  bindTonight();
  bindDiary();
  bindWatch();
  bindInsights();
  bindCoach();
  bindWindDown();
  bindAccount();
  bindMenu();
  bindNightDialog();
  window.addEventListener('hashchange', route);
  // Another tab changed the data: reload it.
  window.addEventListener('storage', (e) => { if (e.key === KEY) { state = load(); takeBaseline(); renderMe(); renderCurrent(); } });
  takeBaseline();
  renderMe();
  renderOffline();
  if (/access_token=|error_description=|message=/.test(location.hash)) {
    takeAuthRedirect().then(() => { route(); sync(); });
  } else {
    route();
    sync();
  }

  /*
   * A page left open (or added to the Home Screen) keeps running the version it
   * loaded. Now and then, ask the server which version is current and offer a
   * reload when it is newer than the one running.
   */
  const running = (() => { const m = /[?&]v=(\d+)/.exec(($('script[src*="app.js"]') || {}).src || ''); return m ? Number(m[1]) : 0; })();
  let lastCheck = 0;
  async function checkForUpdate() {
    if (!running || !navigator.onLine || !/^https?:$/.test(location.protocol) || Date.now() - lastCheck < 5 * 60000) return;
    lastCheck = Date.now();
    try {
      const html = await (await fetch('index.html', { cache: 'no-store' })).text();
      const m = /app\.js\?v=(\d+)/.exec(html);
      if (m && Number(m[1]) > running) $('#update').hidden = false;
    } catch (e) { /* offline or blocked: try again later */ }
  }
  $('#update-reload').addEventListener('click', () => location.reload());
  setTimeout(checkForUpdate, 4000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });

  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
  }
})();
