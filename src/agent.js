/**
 * The agent face: a 13 x 9 dot-matrix LED display. Unlit pixels stay faintly
 * visible, like a real matrix; lit pixels draw pixel-art eyes and a mouth.
 *
 * States: IDLE (open eyes, neutral mouth, blinks), KEYING (eyes shift toward
 * the dot or dash side, small "o" mouth), DECODED (happy eyes, smile) and
 * ERROR (X eyes, frown, a one-pixel shake). Springs still drive the timing
 * (gaze, blink, shake); their values are snapped to whole pixels, which is
 * what makes it read as a matrix rather than vector art.
 */
import { COLORS } from './tree-data.js';
import { Spring } from './spring.js';
import { reduceMotion } from './motion.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const COLS = 13;
const ROWS = 9;
const PITCH = 3;
const DOT_R = 1.15;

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

/* ---------- Pixel art (# = lit). Eyes are 3 x 4, mouths 5 x 2. ---------- */
const EYES = {
  open: ['.#.', '###', '###', '.#.'],
  blink: ['...', '...', '###', '...'],
  happy: ['.#.', '#.#', '...', '...'],
  cross: ['#.#', '.#.', '#.#', '...']
};
const MOUTHS = {
  neutral: ['.....', '.###.'],
  focus: ['.....', '..#..'],
  smile: ['#...#', '.###.'],
  frown: ['.###.', '#...#']
};
const LEFT_EYE_COL = 3;
const RIGHT_EYE_COL = 7;
const EYE_ROW = 1;
const MOUTH_COL = 4;
const MOUTH_ROW = 6;

function face() {
  switch (agent.mode) {
    case 'DECODED':
      return { eyes: 'happy', mouth: 'smile' };
    case 'ERROR':
      return { eyes: 'cross', mouth: 'frown' };
    case 'KEYING':
      return { eyes: 'open', mouth: 'focus' };
    default:
      return { eyes: 'open', mouth: 'neutral' };
  }
}

const clamp1 = (v) => Math.max(-1, Math.min(1, Math.round(v)));

/** The set of lit pixel indexes for the current state and spring values. */
function litPixels() {
  const { eyes, mouth } = face();
  const blinking = agent.scaleY.val < 0.55 && eyes === 'open';
  const eye = EYES[blinking ? 'blink' : eyes];
  const gx = eyes === 'open' ? clamp1(agent.gazeX.val / 2.2) : 0;
  const gy = eyes === 'open' ? clamp1(agent.gazeY.val) : 0;
  const shake = clamp1(agent.jitterX.val / 3);
  const lit = new Set();
  const put = (art, col, row) => {
    art.forEach((line, r) => {
      [...line].forEach((ch, c) => {
        const x = col + c + shake;
        const y = row + r;
        if (ch === '#' && x >= 0 && x < COLS && y >= 0 && y < ROWS) lit.add(y * COLS + x);
      });
    });
  };
  put(eye, LEFT_EYE_COL + gx, EYE_ROW + gy);
  put(eye, RIGHT_EYE_COL + gx, EYE_ROW + gy);
  put(MOUTHS[mouth], MOUTH_COL, MOUTH_ROW);
  return lit;
}

/* ---------- DOM ---------- */
let offDots = null;
let bloomDots = null;
let crispDots = null;

function dot(i, cls) {
  const c = document.createElementNS(SVG_NS, 'circle');
  c.setAttribute('cx', String(2 + (i % COLS) * PITCH));
  c.setAttribute('cy', String(3 + Math.floor(i / COLS) * PITCH));
  c.setAttribute('r', String(DOT_R));
  if (cls) c.setAttribute('class', cls);
  return c;
}

/** Build the matrix once: an unlit grid, plus lit copies for the bloom and crisp layers. */
function ensureMatrix() {
  if (crispDots) return true;
  const off = document.getElementById('agentOffLayer');
  const bloom = document.getElementById('agentBloomLayer');
  const crisp = document.getElementById('agentCrispLayer');
  if (!off || !bloom || !crisp) return false;
  offDots = [];
  bloomDots = [];
  crispDots = [];
  for (let i = 0; i < COLS * ROWS; i++) {
    offDots.push(off.appendChild(dot(i, 'agent-px-off')));
    bloomDots.push(bloom.appendChild(dot(i)));
    crispDots.push(crisp.appendChild(dot(i)));
  }
  return true;
}

export function setAgentState(mode, options = {}) {
  agent.mode = mode;
  if (mode === 'IDLE') {
    agent.modeTimer = 0;
    agent.color = COLORS.dot;
    agent.gazeX.target = 0;
    agent.gazeY.target = 0;
  } else if (mode === 'KEYING') {
    agent.modeTimer = options.duration || 0.7;
    agent.color = options.color || COLORS.dot;
    agent.gazeX.target = options.gazeX || 0;
    agent.gazeY.target = 0.8;
  } else if (mode === 'DECODED') {
    agent.modeTimer = options.duration || 0.95;
    agent.color = COLORS.dot;
    agent.gazeX.target = 0;
    agent.gazeY.target = 0;
  } else if (mode === 'ERROR') {
    agent.modeTimer = options.duration || 0.85;
    agent.color = COLORS.error;
    agent.gazeX.target = 0;
    agent.gazeY.target = 0;
    if (!reduceMotion()) agent.jitterX.impulse(95);
  }
}

export function triggerAgentBlink() {
  if (agent.mode === 'DECODED' || agent.mode === 'ERROR' || reduceMotion()) return;
  agent.scaleY.val = 0.12;
  agent.scaleY.impulse(1.8);
}

/** Step the springs and repaint only when the lit pixels or colour change. */
export function renderAgent(dt) {
  if (!ensureMatrix()) return;
  agent.gazeX.step(dt);
  agent.gazeY.step(dt);
  agent.scaleY.step(dt);
  agent.jitterX.step(dt);

  const lit = litPixels();
  const key = `${agent.color}|${[...lit].join(',')}`;
  if (key === agent.lastShapeKey) return;
  agent.lastShapeKey = key;

  for (let i = 0; i < crispDots.length; i++) {
    const on = lit.has(i);
    crispDots[i].setAttribute('fill', on ? agent.color : 'none');
    bloomDots[i].setAttribute('fill', on ? agent.color : 'none');
    offDots[i].style.visibility = on ? 'hidden' : '';
  }
  const ambient = document.getElementById('agentAmbient');
  if (ambient) ambient.setAttribute('fill', agent.color);
}
