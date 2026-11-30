/**
 * Micro-LED Agent Face controller — Disney-style squash & stretch blinks,
 * gaze drift and state reactions (IDLE / KEYING / DECODED / ERROR).
 */
import { COLORS } from './tree-data.js';
import { Spring } from './spring.js';
import { reduceMotion } from './motion.js';

export const agent = {
  mode: 'IDLE', // 'IDLE' | 'KEYING' | 'DECODED' | 'ERROR'
  modeTimer: 0,
  blinkCooldown: 2.2,
  gazeX: new Spring(0, 140, 15),
  gazeY: new Spring(0, 140, 15),
  scaleX: new Spring(1, 340, 17),
  scaleY: new Spring(1, 340, 17),
  jitterX: new Spring(0, 520, 16),
  color: COLORS.dot,
  lastShapeKey: ''
};

export function setAgentState(mode, options = {}) {
  agent.mode = mode;
  if (mode === 'IDLE') {
    agent.modeTimer = 0;
    agent.color = COLORS.dot;
    agent.gazeX.target = 0;
    agent.gazeY.target = 0;
  } else if (mode === 'KEYING') {
    agent.modeTimer = options.duration || 0.7;
    agent.color = options.color || COLORS.rootCyan;
    agent.gazeX.target = options.gazeX || 0;
    agent.gazeY.target = 0.8;
    // Subtle focused squash
    if (!reduceMotion()) agent.scaleX.val = 1.16;
    if (!reduceMotion()) agent.scaleY.val = 0.82;
  } else if (mode === 'DECODED') {
    agent.modeTimer = options.duration || 0.95;
    agent.color = COLORS.dot;
    agent.gazeX.target = 0;
    agent.gazeY.target = -1.2;
    // Disney happy pop with overshoot
    if (!reduceMotion()) agent.scaleX.val = 1.32;
    if (!reduceMotion()) agent.scaleY.val = 0.72;
    if (!reduceMotion()) agent.scaleY.impulse(4.8);
  } else if (mode === 'ERROR') {
    agent.modeTimer = options.duration || 0.85;
    agent.color = COLORS.error;
    agent.gazeX.target = 0;
    agent.gazeY.target = 0;
    if (!reduceMotion()) agent.scaleX.val = 1.24;
    if (!reduceMotion()) agent.scaleY.val = 0.8;
    if (!reduceMotion()) agent.jitterX.impulse(95);
  }
}

export function triggerAgentBlink() {
  if (agent.mode === 'DECODED' || agent.mode === 'ERROR' || reduceMotion()) return;
  // Classic Disney squash-and-stretch blink
  agent.scaleY.val = 0.12;
  agent.scaleX.val = 1.28;
  agent.scaleY.impulse(1.8);
}

const EYE_MARKUP = {
  DECODED: (color) =>
    `<path d="M-6.2 2.5 Q0 -6.2 6.2 2.5" fill="none" stroke="${color}" stroke-width="3.4" stroke-linecap="round" />`,
  ERROR: (color) =>
    `<path d="M-5 -5 L5 5 M5 -5 L-5 5" fill="none" stroke="${color}" stroke-width="3.2" stroke-linecap="round" />`,
  DEFAULT: (color) =>
    `<rect x="-5.4" y="-7.2" width="10.8" height="14.4" rx="4.4" fill="${color}" />`
};

/**
 * Only rewrites the four eye groups + ambient fill when the shape/color key
 * actually changes (the original did this too — kept, but centralized).
 */
export function renderAgentEyesGeometry(shapeMode, color) {
  const key = `${shapeMode}:${color}`;
  if (agent.lastShapeKey === key) return;
  agent.lastShapeKey = key;

  const markup = (EYE_MARKUP[shapeMode] || EYE_MARKUP.DEFAULT)(color);
  for (const id of ['agentLeftBloom', 'agentRightBloom', 'agentLeftCrisp', 'agentRightCrisp']) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = markup;
  }
  const ambient = document.getElementById('agentAmbient');
  if (ambient) ambient.setAttribute('fill', color);
}
