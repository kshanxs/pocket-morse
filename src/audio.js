/**
 * Web Audio CW sidetone synthesizer — 680 Hz, click-free 6 ms envelopes.
 *
 * Unlocking: browsers only let audio start inside a user gesture, and which
 * events count differs (iOS Safari accepts touchend and click, not
 * touchstart; Chrome on Android does not count a touch pointerdown). So the
 * engine listens in the capture phase, before any button's own handler, on
 * every gesture event, and keeps listening until the context is running.
 * It also asks iOS to treat the page as media playback, so the silent switch
 * does not mute the tone.
 */
const AudioEngine = (() => {
  let ctx = null;
  let masterGain = null;
  let liveOsc = null;
  let liveGain = null;
  let enabled = true;
  let unlocked = false;

  function ensureContext() {
    try {
      if (!ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        ctx = new AudioCtx();
        masterGain = ctx.createGain();
        masterGain.gain.value = 0.22;
        masterGain.connect(ctx.destination);
      }
      if (ctx.state !== 'running') {
        ctx.resume().catch(() => {});
        // iOS sometimes reports "running" a tick later — nudge it.
        setTimeout(() => {
          if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
        }, 120);
      }
      return ctx;
    } catch {
      return null;
    }
  }

  function unlock() {
    unlocked = true;
    const ac = ensureContext();
    if (!ac) return;
    // A silent one-sample buffer started inside the gesture unlocks iOS.
    try {
      const buf = ac.createBuffer(1, 1, 22050);
      const src = ac.createBufferSource();
      src.buffer = buf;
      src.connect(ac.destination);
      src.start(0);
    } catch {
      /* ignore */
    }
  }

  // Play through the silent switch on iOS (Safari 16.4+).
  try {
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
  } catch {
    /* ignore */
  }

  const GESTURES = ['pointerdown', 'touchend', 'mousedown', 'click', 'keydown'];
  function onGesture() {
    unlock();
    if (ctx && ctx.state === 'running') {
      GESTURES.forEach((ev) => window.removeEventListener(ev, onGesture, true));
    }
  }
  GESTURES.forEach((ev) => window.addEventListener(ev, onGesture, { capture: true, passive: true }));

  function startTone(freq = 680) {
    if (!enabled || !unlocked) return;
    const ac = ensureContext();
    if (!ac) return;
    stopTone();
    try {
      const now = ac.currentTime;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(1.0, now + 0.006);
      osc.connect(gain);
      gain.connect(masterGain);
      osc.start(now);
      liveOsc = osc;
      liveGain = gain;
    } catch {
      liveOsc = null;
      liveGain = null;
    }
  }

  function stopTone() {
    if (!ctx || !liveOsc || !liveGain) return;
    try {
      const now = ctx.currentTime;
      const osc = liveOsc;
      const gain = liveGain;
      liveOsc = null;
      liveGain = null;
      gain.gain.cancelScheduledValues(now);
      const current = Number.isFinite(gain.gain.value) ? gain.gain.value : 1.0;
      gain.gain.setValueAtTime(Math.max(current, 0.0001), now);
      gain.gain.linearRampToValueAtTime(0.0001, now + 0.006);
      osc.stop(now + 0.012);
    } catch {
      liveOsc = null;
      liveGain = null;
    }
  }

  function playBeep(durationMs, freq = 680) {
    if (!enabled || !unlocked) return;
    const ac = ensureContext();
    if (!ac) return;
    try {
      const now = ac.currentTime;
      const durSec = Math.max(0.03, durationMs / 1000);
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(1.0, now + 0.006);
      gain.gain.setValueAtTime(1.0, Math.max(now + 0.007, now + durSec - 0.006));
      gain.gain.linearRampToValueAtTime(0.0001, now + durSec);
      osc.connect(gain);
      gain.connect(masterGain);
      osc.start(now);
      osc.stop(now + durSec + 0.01);
    } catch {
      /* audio unavailable */
    }
  }

  function playChime(isSuccess) {
    if (!enabled || !unlocked) return;
    const ac = ensureContext();
    if (!ac) return;
    try {
      const now = ac.currentTime;
      const notes = isSuccess ? [880, 1174.66] : [220, 175];
      notes.forEach((f, idx) => {
        const t0 = now + idx * 0.065;
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = isSuccess ? 'triangle' : 'sawtooth';
        osc.frequency.setValueAtTime(f, t0);
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(isSuccess ? 0.35 : 0.25, t0 + 0.008);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.11);
        osc.connect(gain);
        gain.connect(masterGain);
        osc.start(t0);
        osc.stop(t0 + 0.12);
      });
    } catch {
      /* audio unavailable */
    }
  }

  // Detent click for the speed wheel: a 12 ms band-passed noise burst with a
  // tiny tonal body, like a ratchet tooth. `hard` is the duller end stop.
  let noiseBuf = null;
  function playTick(hard = false) {
    if (!enabled || !unlocked) return;
    const ac = ensureContext();
    if (!ac) return;
    try {
      if (!noiseBuf) {
        noiseBuf = ac.createBuffer(1, Math.ceil(ac.sampleRate * 0.03), ac.sampleRate);
        const data = noiseBuf.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      }
      const now = ac.currentTime;
      const len = hard ? 0.022 : 0.012;

      const src = ac.createBufferSource();
      src.buffer = noiseBuf;
      const band = ac.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = hard ? 1400 : 3200;
      band.Q.value = hard ? 2 : 4;
      const nGain = ac.createGain();
      nGain.gain.setValueAtTime(hard ? 0.9 : 0.7, now);
      nGain.gain.exponentialRampToValueAtTime(0.0001, now + len);
      src.connect(band);
      band.connect(nGain);
      nGain.connect(masterGain);
      src.start(now);
      src.stop(now + len + 0.01);

      const body = ac.createOscillator();
      body.type = 'triangle';
      body.frequency.setValueAtTime(hard ? 320 : 1100, now);
      const bGain = ac.createGain();
      bGain.gain.setValueAtTime(hard ? 0.35 : 0.18, now);
      bGain.gain.exponentialRampToValueAtTime(0.0001, now + len);
      body.connect(bGain);
      bGain.connect(masterGain);
      body.start(now);
      body.stop(now + len + 0.01);
    } catch {
      /* audio unavailable */
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) ensureContext();
  });

  return {
    unlock,
    setEnabled(v) {
      enabled = !!v;
      if (!enabled) stopTone();
    },
    isEnabled: () => enabled,
    startTone,
    stopTone,
    playBeep,
    playChime,
    playTick
  };
})();

export { AudioEngine };
