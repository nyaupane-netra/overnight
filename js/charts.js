/* Overnight: small SVG charts drawn at the container's real width. */
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const S = window.Sleep;
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  // Clock labels follow the person's 12 or 24 hour choice; the app swaps this in.
  let clock = (m) => S.formatClock(m);
  let hourLabel = (m) => S.formatClock(m);
  function setClock(full, hour) { clock = full; hourLabel = hour || full; }

  function el(name, attrs, parent) {
    const n = document.createElementNS(NS, name);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  }
  function text(parent, x, y, str, attrs) {
    const t = el('text', Object.assign({ x, y }, attrs || {}), parent);
    t.textContent = str;
    return t;
  }
  function dayLabel(iso) {
    const d = S.parseDate(iso);
    return WD[d.getUTCDay()] + ' ' + d.getUTCDate();
  }
  function longDay(iso) {
    const d = S.parseDate(iso);
    return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });
  }

  /* ---------- tooltip ---------- */
  const tip = () => document.getElementById('tip');
  function showTip(evt, html) {
    const t = tip();
    t.innerHTML = html;
    t.hidden = false;
    const pad = 14;
    const r = t.getBoundingClientRect();
    let x = evt.clientX + pad;
    let y = evt.clientY + pad;
    if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - pad;
    if (y + r.height > window.innerHeight - 8) y = evt.clientY - r.height - pad;
    t.style.left = Math.max(8, x) + 'px';
    t.style.top = Math.max(8, y) + 'px';
  }
  function hideTip() { tip().hidden = true; }
  function bindHit(hit, hl, html, onPick) {
    const on = (e) => { hl.classList.add('on'); showTip(e, html); };
    const off = () => { hl.classList.remove('on'); hideTip(); };
    hit.addEventListener('pointermove', on);
    hit.addEventListener('pointerdown', on);
    hit.addEventListener('pointerleave', off);
    if (onPick) {
      hit.classList.add('pick');
      hit.addEventListener('click', () => { off(); onPick(); });
    }
  }
  document.addEventListener('scroll', hideTip, { passive: true });

  function nightTip(n, date) {
    if (!n) return '<b>' + longDay(date) + '</b><br><span class="m">No diary entry</span>';
    return '<b>' + longDay(n.date) + '</b>' + (n.free ? ' <span class="m">free night</span>' : '') +
      '<br>In bed ' + clock(n.bed) + ' to ' + clock(n.outOfBed) +
      '<br>Asleep ' + S.formatDuration(n.tst) + ' <span class="m">of ' + S.formatDuration(n.tib) + '</span>' +
      '<br>Efficiency ' + n.se.toFixed(0) + '%' +
      (n.sol ? '<br><span class="m">' + n.sol + 'm to fall asleep, ' + n.waso + 'm awake later</span>' : '') +
      (n.stages && (n.stages.deep || n.stages.rem) ? '<br><span class="m">Deep ' + S.formatDuration(n.stages.deep) + ', REM ' + S.formatDuration(n.stages.rem) + ', core ' + S.formatDuration(n.stages.core) + '</span>' : '');
  }

  function width(container) {
    return Math.max(280, Math.floor(container.clientWidth || 600));
  }

  /* ---------- night timeline (the signature) ---------- */
  function timeline(container, nights, dates, onPick) {
    container.innerHTML = '';
    const byDate = new Map(nights.map((n) => [n.date, n]));
    const W = width(container);
    const left = 56, right = 8, top = 22, rowH = 16, gap = 8;
    const H = top + dates.length * (rowH + gap);
    // Domain: 20:00 to 11:00 by default, stretched to fit the data, on whole hours.
    let lo = 20 * 60, hi = 1440 + 11 * 60;
    for (const n of nights) { lo = Math.min(lo, n.bed); hi = Math.max(hi, n.outOfBed); }
    lo = Math.floor(lo / 60) * 60; hi = Math.ceil(hi / 60) * 60;
    const x = (m) => left + ((m - lo) / (hi - lo)) * (W - left - right);
    const svg = el('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Sleep timing for each night, from getting into bed to getting up' }, container);
    const defs = el('defs', {}, svg);
    const pat = el('pattern', { id: 'hatch', width: 5, height: 5, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, defs);
    el('rect', { width: 5, height: 5, style: 'fill: var(--color-paper-2)' }, pat);
    el('rect', { width: 3, height: 5, style: 'fill: var(--chart-free)' }, pat);

    const grid = el('g', { class: 'grid' }, svg);
    const stepH = (hi - lo) / 60 > 12 ? 3 : 2;
    for (let m = lo; m <= hi; m += 60) {
      if (((m / 60) % stepH) !== 0) continue;
      el('line', { x1: x(m), x2: x(m), y1: top - 6, y2: H }, grid);
      text(svg, x(m), 12, hourLabel(m), { 'text-anchor': 'middle' });
    }
    // midnight in a firmer rule
    el('line', { x1: x(1440), x2: x(1440), y1: top - 6, y2: H, class: 'ref' }, svg);

    dates.forEach((date, i) => {
      const y = top + i * (rowH + gap);
      const n = byDate.get(date);
      text(svg, 0, y + rowH - 4, dayLabel(date), { class: 'day-label' });
      const g = el('g', {}, svg);
      if (n) {
        el('rect', { x: x(n.bed), y, width: Math.max(1, x(n.outOfBed) - x(n.bed)), height: rowH, class: 'bed' }, g);
        el('rect', { x: x(n.onset), y: y + 2, width: Math.max(1, x(n.finalWake) - x(n.onset)), height: rowH - 4, rx: 2, class: n.free ? 'free' : 'sleep' }, g);
      } else {
        el('line', { x1: left, x2: W - right, y1: y + rowH / 2, y2: y + rowH / 2, style: 'stroke: var(--color-rule)', 'stroke-dasharray': '2 6' }, g);
      }
      const hit = el('rect', { x: 0, y: y - gap / 2, width: W, height: rowH + gap, class: 'hit' }, svg);
      const hl = el('rect', { x: 0, y: y - gap / 2, width: W, height: rowH + gap, class: 'hl' }, svg);
      bindHit(hit, hl, nightTip(n, date), n && onPick ? () => onPick(date) : null);
    });
  }

  /* ---------- bars: hours asleep against the goal ---------- */
  function bars(container, nights, dates, target, onPick) {
    container.innerHTML = '';
    const byDate = new Map(nights.map((n) => [n.date, n]));
    const W = width(container), H = 200;
    const left = 30, right = 4, top = 10, bottom = 22;
    const maxV = Math.max(target + 60, 600, ...nights.map((n) => n.tst));
    const maxH = Math.ceil(maxV / 120) * 2; // hours, even
    const y = (min) => top + (1 - min / (maxH * 60)) * (H - top - bottom);
    const svg = el('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Hours asleep each night' }, container);
    const grid = el('g', { class: 'grid' }, svg);
    for (let h = 0; h <= maxH; h += 2) {
      el('line', { x1: left, x2: W - right, y1: y(h * 60), y2: y(h * 60) }, grid);
      text(svg, left - 6, y(h * 60) + 4, h + 'h', { 'text-anchor': 'end' });
    }
    const slot = (W - left - right) / dates.length;
    const bw = Math.max(3, Math.min(28, slot - 4));
    const labelEvery = Math.ceil(dates.length / Math.floor((W - left) / 44));
    dates.forEach((date, i) => {
      const cx = left + slot * i + slot / 2;
      const n = byDate.get(date);
      if (n && n.tst > 0) {
        const top0 = y(n.tst), base = y(0);
        const r = Math.min(4, bw / 2, base - top0);
        // rounded at the data end only, square on the baseline
        const xl = cx - bw / 2, xr = cx + bw / 2;
        el('path', { class: 'bar', d: 'M' + xl + ',' + base + 'V' + (top0 + r) + 'Q' + xl + ',' + top0 + ' ' + (xl + r) + ',' + top0 + 'H' + (xr - r) + 'Q' + xr + ',' + top0 + ' ' + xr + ',' + (top0 + r) + 'V' + base + 'Z' }, svg);
      }
      if (i % labelEvery === 0) text(svg, cx, H - 6, dayLabel(date).split(' ')[1], { 'text-anchor': 'middle' });
      const hit = el('rect', { x: cx - slot / 2, y: top, width: slot, height: H - top - bottom, class: 'hit' }, svg);
      const hl = el('rect', { x: cx - slot / 2, y: top, width: slot, height: H - top - bottom, class: 'hl' }, svg);
      bindHit(hit, hl, nightTip(n, date), n && onPick ? () => onPick(date) : null);
    });
    el('line', { x1: left, x2: W - right, y1: y(target), y2: y(target), class: 'ref' }, svg);
  }

  /* ---------- line: efficiency with the 85% reference ---------- */
  function line(container, nights, dates, onPick) {
    container.innerHTML = '';
    const byDate = new Map(nights.map((n) => [n.date, n]));
    const W = width(container), H = 200;
    const left = 36, right = 8, top = 10, bottom = 22;
    const minV = Math.min(50, Math.floor(Math.min(...nights.map((n) => n.se), 100) / 10) * 10);
    const y = (v) => top + (1 - (v - minV) / (100 - minV)) * (H - top - bottom);
    const svg = el('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Sleep efficiency each night' }, container);
    const grid = el('g', { class: 'grid' }, svg);
    for (let v = minV; v <= 100; v += 10) {
      el('line', { x1: left, x2: W - right, y1: y(v), y2: y(v) }, grid);
      text(svg, left - 6, y(v) + 4, v + '%', { 'text-anchor': 'end' });
    }
    el('line', { x1: left, x2: W - right, y1: y(85), y2: y(85), class: 'ref' }, svg);
    text(svg, left + 4, y(85) - 5, '85%', { class: 'ref-label' });
    const slot = (W - left - right) / dates.length;
    const labelEvery = Math.ceil(dates.length / Math.floor((W - left) / 44));
    // the line breaks where a night is missing
    let d = '';
    let pen = false;
    const pts = [];
    dates.forEach((date, i) => {
      const cx = left + slot * i + slot / 2;
      const n = byDate.get(date);
      if (n) { d += (pen ? 'L' : 'M') + cx + ',' + y(n.se); pen = true; pts.push([cx, y(n.se)]); }
      else pen = false;
      if (i % labelEvery === 0) text(svg, cx, H - 6, dayLabel(date).split(' ')[1], { 'text-anchor': 'middle' });
    });
    el('path', { d, class: 'line' }, svg);
    if (dates.length <= 31) pts.forEach(([cx, cy]) => el('circle', { cx, cy, r: 4, class: 'dot' }, svg));
    dates.forEach((date, i) => {
      const cx = left + slot * i + slot / 2;
      const hit = el('rect', { x: cx - slot / 2, y: top, width: slot, height: H - top - bottom, class: 'hit' }, svg);
      const hl = el('rect', { x: cx - slot / 2, y: top, width: slot, height: H - top - bottom, class: 'hl' }, svg);
      bindHit(hit, hl, nightTip(byDate.get(date), date), byDate.get(date) && onPick ? () => onPick(date) : null);
    });
  }

  /* ---------- hypnogram: one night's stages over time ---------- */
  const LANES = [['w', 'Awake'], ['r', 'REM'], ['c', 'Core'], ['d', 'Deep']];
  const STAGE_NAME = { w: 'Awake', r: 'REM', c: 'Core', d: 'Deep', s: 'Asleep' };
  function hypnogram(container, hyp) {
    container.innerHTML = '';
    if (!hyp || !hyp.length) return;
    const W = width(container);
    const left = 52, right = 8, top = 20, laneH = 22, gap = 6;
    const lanes = hyp.some((p) => p[2] === 's') ? LANES.concat([['s', 'Asleep']]) : LANES;
    const H = top + lanes.length * (laneH + gap);
    const lo = Math.floor(hyp[0][0] / 60) * 60;
    const last = hyp[hyp.length - 1];
    const hi = Math.ceil((last[0] + last[1]) / 60) * 60;
    const x = (m) => left + ((m - lo) / Math.max(60, hi - lo)) * (W - left - right);
    const svg = el('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, role: 'img', 'aria-label': 'Sleep stages through the night, from ' + clock(hyp[0][0]) + ' to ' + clock(last[0] + last[1]) }, container);
    const grid = el('g', { class: 'grid' }, svg);
    const step = (hi - lo) / 60 > 8 ? 2 : 1;
    for (let m = lo; m <= hi; m += 60) {
      if (((m - lo) / 60) % step !== 0) continue;
      el('line', { x1: x(m), x2: x(m), y1: top - 4, y2: H }, grid);
      text(svg, x(m), 12, hourLabel(m), { 'text-anchor': 'middle' });
    }
    const laneY = {};
    lanes.forEach(([code, name], i) => {
      laneY[code] = top + i * (laneH + gap);
      text(svg, 0, laneY[code] + laneH - 7, name, { class: 'day-label' });
    });
    for (const [start, len, code] of hyp) {
      const y = laneY[code];
      if (y === undefined) continue;
      el('rect', { x: x(start), y, width: Math.max(1.5, x(start + len) - x(start)), height: laneH, class: code === 'w' ? 'stage-awake' : 'stage' }, svg);
    }
    // one hit area per period, tall enough to aim at
    for (const [start, len, code] of hyp) {
      const hit = el('rect', { x: x(start), y: top - 4, width: Math.max(6, x(start + len) - x(start)), height: H - top + 4, class: 'hit' }, svg);
      const hl = el('rect', { x: x(start), y: top - 4, width: Math.max(1.5, x(start + len) - x(start)), height: H - top + 4, class: 'hl' }, svg);
      bindHit(hit, hl, '<b>' + STAGE_NAME[code] + '</b><br>' + clock(start) + ' to ' + clock(start + len) + ' <span class="m">' + S.formatDuration(len) + '</span>');
    }
  }

  window.Charts = { timeline, bars, line, hypnogram, hideTip, dayLabel, longDay, setClock };
})();
