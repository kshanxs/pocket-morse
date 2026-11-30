/**
 * Web Audio CW sidetone synthesizer — 680 Hz, click-free 6 ms envelopes.
 *
 * Fixes over the original inline version:
 *  - `unlock()` must be called from a real user gesture (touchstart/keydown)
 *    so iOS + Android browsers actually allow the context to run.
 *  - `resume()` is retried on a timeout: iOS resolves `resume()` only after
 *    the context is allowed, which can take a beat after a gesture.
 *  - `stopTone()` guards against a null/NaN gain read and never schedules a
 *    ramp from an impossible value (the classic "click on release").
 *  - `unlock()` also runs on `visibilitychange` return, for tab-switch.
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
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
        // iOS sometimes reports "running" a tick later — nudge it.
        setTimeout(() => {
          if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
        }, 120);
      }
      return ctx;
    } catch (err) {
      return null;
    }
  }

  function unlock() {
    unlocked = true;
    ensureContext();
  }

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
    } catch (err) {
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
    } catch (err) {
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
    } catch (err) {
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
    } catch (err) {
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
    playChime
  };
})();

export { AudioEngine };
