/* Overnight: white, pink and brown noise made in the browser with Web Audio. */
(function () {
  'use strict';
  let ctx = null;
  let source = null;
  let gain = null;
  let fadeTimer = null;
  const buffers = {};
  const SECONDS = 8;

  function makeBuffer(color) {
    const len = ctx.sampleRate * SECONDS;
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      if (color === 'white') {
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * 0.5;
      } else if (color === 'pink') {
        // Paul Kellet's refined pink filter: about -3 dB per octave.
        let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
        for (let i = 0; i < len; i++) {
          const w = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759;
          b2 = 0.96900 * b2 + w * 0.1538520; b3 = 0.86650 * b3 + w * 0.3104856;
          b4 = 0.55000 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.0168980;
          d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
          b6 = w * 0.115926;
        }
      } else {
        // Brown (red) noise: leaky integration of white noise, about -6 dB per octave.
        let last = 0;
        for (let i = 0; i < len; i++) {
          const w = Math.random() * 2 - 1;
          last = (last + 0.02 * w) / 1.02;
          d[i] = last * 3.5;
        }
      }
      // Crossfade the loop seam so there is no click when it repeats.
      const fade = Math.floor(ctx.sampleRate * 0.25);
      for (let i = 0; i < fade; i++) {
        const k = i / fade;
        d[i] = d[i] * k + d[len - fade + i] * (1 - k);
      }
    }
    return buf;
  }

  function ensure() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') ctx.resume();
    return true;
  }

  function play(color, volume) {
    if (!ensure()) return false;
    stop(true);
    if (!buffers[color]) buffers[color] = makeBuffer(color);
    gain = ctx.createGain();
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(level(volume), ctx.currentTime + 1.5);
    gain.connect(ctx.destination);
    source = ctx.createBufferSource();
    source.buffer = buffers[color];
    source.loop = true;
    // skip the crossfaded tail so the loop joins on matching samples
    source.loopEnd = SECONDS - 0.25;
    source.connect(gain);
    source.start();
    return true;
  }

  // Perceived loudness is roughly logarithmic, so square the slider.
  function level(volume) {
    const v = Math.max(0, Math.min(100, volume)) / 100;
    return v * v * 0.9;
  }

  function setVolume(volume) {
    if (gain && ctx) gain.gain.setTargetAtTime(level(volume), ctx.currentTime, 0.1);
  }

  function fadeOut(seconds) {
    if (!gain || !ctx) return;
    const g = gain.gain;
    g.cancelScheduledValues(ctx.currentTime);
    g.setValueAtTime(g.value, ctx.currentTime);
    g.linearRampToValueAtTime(0, ctx.currentTime + seconds);
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => stop(true), seconds * 1000 + 50);
  }

  function stop(immediate) {
    clearTimeout(fadeTimer);
    if (source) {
      try { source.stop(); } catch (e) { /* already stopped */ }
      source.disconnect();
      source = null;
    }
    if (gain) { gain.disconnect(); gain = null; }
    if (!immediate && ctx) ctx.suspend();
  }

  function playing() { return !!source; }

  window.Sound = { play, stop, setVolume, fadeOut, playing };
})();
