// Haptics for phones.
//
// Android (and other browsers with navigator.vibrate) play real patterns.
// iOS Safari has no vibrate(), but clicking the label of a native switch
// input gives one light system tick (iOS 18+). A pattern there is played as
// one tick at the start of each "on" segment, so a double buzz still feels
// like two. Ticks only fire while the page has a recent user gesture, which
// covers every key press; playback after that may stay silent on iOS.

const canVibrate = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
const coarse = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)');

let enabled = true;
let iosLabel = null;
let iosTimers = [];

// Named feels, so every part of the app uses the same vocabulary.
export const FEEL = {
  tick: 6, // wheel detent, small UI clicks
  press: 10, // key goes down
  release: 5, // key comes up
  dot: 14,
  dash: 34,
  dashEdge: 18, // a held key turns from dot into dash
  limit: [18, 24, 12], // wheel end stop
  step: [10], // one letter of a word right
  success: [14, 36, 22],
  milestone: [16, 40, 16, 40, 40],
  error: [40, 50, 40]
};

export function hapticsSupported() {
  // Desktop Chrome has vibrate() but no motor, so only touch screens count.
  return !!(coarse && coarse.matches);
}

export function setHapticsEnabled(on) {
  enabled = !!on;
  if (!enabled) stopHaptics();
}

export function hapticsEnabled() {
  return enabled;
}

function iosTick() {
  if (!iosLabel) {
    iosLabel = document.createElement('label');
    iosLabel.setAttribute('aria-hidden', 'true');
    iosLabel.style.cssText =
      'position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;pointer-events:none;';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    iosLabel.appendChild(input);
    document.body.appendChild(iosLabel);
  }
  iosLabel.click();
}

export function stopHaptics() {
  iosTimers.forEach(clearTimeout);
  iosTimers = [];
  try {
    if (canVibrate) navigator.vibrate(0);
  } catch {
    /* ignore */
  }
}

export function buzz(pattern) {
  if (!enabled) return;
  try {
    if (canVibrate) {
      navigator.vibrate(pattern);
      return;
    }
    if (!coarse || !coarse.matches) return;
    const steps = Array.isArray(pattern) ? pattern : [pattern];
    iosTimers.forEach(clearTimeout);
    iosTimers = [];
    let t = 0;
    for (let i = 0; i < steps.length; i += 2) {
      if (t === 0) iosTick();
      else iosTimers.push(setTimeout(iosTick, t));
      t += steps[i] + (steps[i + 1] || 0);
    }
  } catch {
    /* haptics unavailable */
  }
}

// One Morse symbol you can feel, lasting about as long as its tone (capped,
// so slow speeds do not drain the battery).
export function feelSymbol(sym, durMs) {
  if (canVibrate) buzz(Math.round(Math.min(durMs, sym === '.' ? 90 : 260)));
  else buzz(sym === '.' ? FEEL.dot : [FEEL.dot, 40, FEEL.dot]);
}
