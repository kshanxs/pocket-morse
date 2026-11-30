/**
 * The agent face: a 13 x 9 dot-matrix LED display. Unlit pixels stay faintly
 * visible, like a real matrix.
 *
 * Two ways of drawing:
 *  - Pixel art (IDLE, KEYING, DECODED): fixed eyes and mouth, lit or not.
 *  - Shapes sampled per dot (DONE, STUCK, TYPING): every dot gets a
 *    brightness from 0 to 1 and its own colour, so squash, stretch, jitter
 *    and a fading trail show on a coarse grid.
 *
 * DONE and STUCK are ported from the Anim Silo "Agent LED states" faces
 * (same timings, squash and jitter maths); TYPING from its "writing" grid
 * animation, here typing out the real Morse of the message in green dots
 * and orange dashes. The face sits on the black OLED in both themes, so one
 * set of colours serves light and dark.
 */
import { COLORS, CHAR_BY_ID, tokenize } from './tree-data.js';
import { Spring } from './spring.js';
import { reduceMotion } from './motion.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const COLS = 13;
const ROWS = 9;
const PITCH = 3;
const DOT_R = 1.15;

const AMBER = '#fbbf24'; // the Stuck colour, as in Anim Silo
const INK = '#e8e8e4'; // white LEDs on the black screen

export const agent = {
  mode: 'IDLE', // 'IDLE' | 'KEYING' | 'DECODED' | 'DONE' | 'STUCK' | 'TYPING'
  modeTimer: 0,
  modeT: 0, // seconds since the mode started (drives DONE, STUCK, TYPING)
  blinkCooldown: 2.2,
  gazeX: new Spring(0, 140, 15),
  gazeY: new Spring(0, 140, 15),
  scaleX: new Spring(1, 340, 17),
  scaleY: new Spring(1, 340, 17),
  jitterX: new Spring(0, 520, 16),
  color: COLORS.dot,
  typingText: '',
  lastShapeKey: '',
  vibe: null // 'twinkle' | 'chanda' while a found song plays, else null
};

/* =======================================================================
   Pixel art (# = lit). Mouths are 5 x 2. Each eye has its left and right
   column, so 2-wide and 3-wide eyes both sit symmetric around column 6.
   ======================================================================= */
const EYES = {
  open: { art: ['##', '##', '##'], left: 3, right: 8 },
  blink: { art: ['..', '..', '##'], left: 3, right: 8 },
  happy: { art: ['.#.', '#.#'], left: 2, right: 8 }
};
const MOUTHS = {
  neutral: ['.....', '.###.'],
  focus: ['.....', '..#..'],
  smile: ['#...#', '.###.']
};
const EYE_ROW = 1;
const MOUTH_COL = 4;
const MOUTH_ROW = 6;

const clamp1 = (v) => Math.max(-1, Math.min(1, Math.round(v)));
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const lerp = (a, b, t) => a + (b - a) * t;

function pixelArt(pix) {
  const face =
    agent.mode === 'DECODED'
      ? { eyes: 'happy', mouth: 'smile' }
      : agent.mode === 'KEYING'
        ? { eyes: 'open', mouth: 'focus' }
        : { eyes: 'open', mouth: 'neutral' };
  const blinking = agent.scaleY.val < 0.55 && face.eyes === 'open';
  const eye = EYES[blinking ? 'blink' : face.eyes];
  const gx = face.eyes === 'open' ? clamp1(agent.gazeX.val / 2.2) : 0;
  const gy = face.eyes === 'open' ? clamp1(agent.gazeY.val) : 0;
  const put = (art, col, row) => {
    art.forEach((line, r) => {
      [...line].forEach((ch, c) => {
        const x = col + c;
        const y = row + r;
        if (ch === '#' && x >= 0 && x < COLS && y >= 0 && y < ROWS) pix[y * COLS + x] = { i: 1, c: agent.color };
      });
    });
  };
  put(eye.art, eye.left + gx, EYE_ROW + gy);
  put(eye.art, eye.right + gx, EYE_ROW + gy);
  put(MOUTHS[face.mouth], MOUTH_COL, MOUTH_ROW);
}

/* =======================================================================
   Easing (from Anim Silo's motion kit)
   ======================================================================= */
const ease = {
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  inCubic: (t) => t * t * t,
  outQuart: (t) => 1 - Math.pow(1 - t, 4),
  outQuint: (t) => 1 - Math.pow(1 - t, 5),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outBack: (t, s = 1.70158) => {
    const inv = t - 1;
    return 1 + (s + 1) * inv * inv * inv + s * inv * inv;
  },
  outSpring: (t) => (t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.exp(-7.2 * t) * Math.cos(13.2 * t))
};

/* =======================================================================
   Shapes in Anim Silo's glyph space (the 220 x 196 tile; pivot 110, 98).
   One grid step is 10 units there, so the eyes span about 9 x 4 dots.
   ======================================================================= */
const CX = 110;
const CY = 98;
const UNIT = 10; // glyph units per dot
const EDGE = 6; // soft edge, in glyph units: partial brightness at shape borders

const GLYPHS = {
  eyes: [
    { box: [85, 98, 19, 21, 7] },
    { box: [135, 98, 19, 21, 7] }
  ],
  happy: [
    { line: [[65, 111], [85, 83], [105, 111]], w: 13.5 },
    { line: [[115, 111], [135, 83], [155, 111]], w: 13.5 }
  ],
  stuck: [
    { line: [[68, 81], [100, 115]], w: 13 },
    { line: [[100, 81], [68, 115]], w: 13 },
    { line: [[120, 81], [152, 115]], w: 13 },
    { line: [[152, 81], [120, 115]], w: 13 }
  ]
};

function sdBox(px, py, [cx, cy, hw, hh, r]) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, [ax, ay], [bx, by]) {
  const vx = bx - ax;
  const vy = by - ay;
  const t = clamp01(((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy));
  return Math.hypot(px - ax - vx * t, py - ay - vy * t);
}

function sdGlyph(name, px, py) {
  let d = Infinity;
  for (const part of GLYPHS[name]) {
    if (part.box) d = Math.min(d, sdBox(px, py, part.box));
    else {
      for (let k = 0; k < part.line.length - 1; k++) {
        d = Math.min(d, sdSegment(px, py, part.line[k], part.line[k + 1]) - part.w / 2);
      }
    }
  }
  return d;
}

/**
 * Draw a glyph moved, scaled and rotated around the pivot (Anim Silo's
 * pivotTransform), by asking for every dot where it falls in glyph space.
 */
function drawGlyph(pix, name, color, { tx = 0, ty = 0, sx = 1, sy = 1, rot = 0 } = {}) {
  const a = (-rot * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const qx = CX + (col - 6) * UNIT - CX - tx;
      const qy = CY + (row - 4) * UNIT - CY - ty;
      const px = CX + (qx * cos - qy * sin) / sx;
      const py = CY + (qx * sin + qy * cos) / sy;
      const i = clamp01(0.5 - sdGlyph(name, px, py) / EDGE);
      if (i > 0.04) {
        const idx = row * COLS + col;
        if (!pix[idx] || pix[idx].i < i) pix[idx] = { i, c: color };
      }
    }
  }
}

/* ---------- DONE: dip, ^ ^ pop, bob, relax; pixel confetti ---------- */
const DONE_DURATION = 2.35;
const CONFETTI = Array.from({ length: 8 }, (_, k) => ({
  angle: (k - 2) * (Math.PI / 4),
  endR: k % 2 === 0 ? 5.2 : 6.2 // in dots; starts at 3
}));
const confettiColors = () => [COLORS.dot, COLORS.dash, INK];

function drawDone(pix, t) {
  const color = COLORS.dot;
  if (reduceMotion()) {
    drawGlyph(pix, 'happy', color);
    return;
  }
  const dur = DONE_DURATION;
  let glyph = 'eyes';
  let sx = 1;
  let sy = 1;
  let ty = 0;
  if (t < 0.18) {
    // Anticipation: squash down before the jump.
    const p = ease.inOutCubic(t / 0.18);
    sx = lerp(1, 1.24, p);
    sy = lerp(1, 0.7, p);
    ty = lerp(0, 6.5, p);
  } else if (t < 0.52) {
    // Pop into ^ ^ with spring overshoot.
    const sp = ease.outSpring((t - 0.18) / 0.34);
    glyph = 'happy';
    sx = lerp(0.84, 1, sp);
    sy = lerp(1.24, 1, sp);
    ty = lerp(-10, 0, sp);
  } else if (t < dur - 0.32) {
    // Hold with a small bob.
    const bob = Math.sin(((t - 0.52) / (dur - 0.84)) * Math.PI * 2) * 1.8;
    glyph = 'happy';
    ty = bob;
    sx = 1 + bob * 0.012;
    sy = 1 - bob * 0.012;
  } else {
    // Relax: squash the chevrons, then spring back into rounded eyes.
    const p = Math.min(1, (t - (dur - 0.32)) / 0.32);
    if (p < 0.4) {
      const sub = ease.inCubic(p / 0.4);
      glyph = 'happy';
      sx = lerp(1, 1.18, sub);
      sy = lerp(1, 0.54, sub);
      ty = lerp(0, 3, sub);
    } else {
      const sub = ease.outBack((p - 0.4) / 0.6, 1.55);
      sx = lerp(1.16, 1, sub);
      sy = lerp(0.68, 1, sub);
      ty = lerp(2, 0, sub);
    }
  }
  drawGlyph(pix, glyph, color, { sx, sy, ty });

  // Confetti fires with the pop: eight dots burst outward in the signal colours.
  const ct = t - 0.18;
  if (ct < 0 || ct > 1.05) return;
  const norm = ct / 1.05;
  let scale = 1;
  let opacity = 1;
  if (norm < 0.22) {
    scale = ease.outBack(norm / 0.22, 1.8);
    opacity = clamp01(norm / 0.12);
  } else if (norm > 0.62) {
    const fade = ease.inCubic((norm - 0.62) / 0.38);
    scale = lerp(1, 0.22, fade);
    opacity = 1 - fade;
  }
  const colors = confettiColors();
  CONFETTI.forEach((p, k) => {
    const r = lerp(3, p.endR, ease.outQuint(norm));
    const col = Math.round(6 + Math.cos(p.angle) * r);
    const row = Math.round(4 + Math.sin(p.angle) * r * 0.62);
    if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return;
    const i = clamp01(opacity * Math.min(1, scale));
    const idx = row * COLS + col;
    if (!pix[idx] || pix[idx].i < i) pix[idx] = { i, c: colors[k % colors.length] };
  });
}

/* ---------- STUCK: amber X X, a frustrated jitter, then slow squash pulses ---------- */
const JITTER_DURATION = 0.64;

function drawStuck(pix, t) {
  if (reduceMotion()) {
    drawGlyph(pix, 'stuck', AMBER);
    return;
  }
  let jx = 0;
  let jy = 0;
  let rot = 0;
  let sx = 1;
  let sy = 1;
  if (t < JITTER_DURATION) {
    const p = t / JITTER_DURATION;
    const env = Math.sin(p * Math.PI) * ease.outQuart(1 - p * 0.6);
    jx = Math.sin(p * Math.PI * 10) * 4.8 * env;
    jy = Math.cos(p * Math.PI * 8) * 2.4 * env;
    rot = Math.sin(p * Math.PI * 6) * 4.5 * env;
    sx = 1 + Math.sin(p * Math.PI * 5) * 0.14 * env;
    sy = 1 - Math.sin(p * Math.PI * 5) * 0.12 * env;
  } else {
    const pulse = ease.inOutSine((Math.sin(t * 2.4) + 1) / 2);
    sx = lerp(0.98, 1.025, pulse);
    sy = lerp(1.02, 0.975, pulse);
  }
  drawGlyph(pix, 'stuck', AMBER, { tx: jx, ty: jy, sx, sy, rot });
}

/* ---------- TYPING: the message's Morse typed out line by line ---------- */
const TYPE_ROWS = [1, 3, 5, 7];
const TYPE_COL0 = 1;
const TYPE_LEN = 11; // dots per line
const TYPE_RATE = 10.5; // cells per second, as in Anim Silo
const FALLBACK_LINES = [10, 8, 10, 6]; // plain typed lines when there is nothing to show yet

/** Cells for the last letters of `text` that fit on four lines: a dot is one cell, a dash two. */
function typingCells(text) {
  const tokens = tokenize(text);
  if (!tokens.length) return null;
  const letters = [];
  for (const ch of tokens) {
    if (ch === ' ') letters.push([null, null, null]);
    else {
      const cells = [];
      [...CHAR_BY_ID[ch].code].forEach((s, k) => {
        if (k) cells.push(null);
        if (s === '.') cells.push('dot');
        else cells.push('dash', 'dash');
      });
      cells.push(null); // letter gap
      letters.push(cells);
    }
  }
  // Newest letters win: drop from the front until they fit, never splitting a letter across lines.
  const lines = [[]];
  for (let k = letters.length - 1; k >= 0; k--) {
    const cells = letters[k];
    let line = lines[0];
    // The trailing gap may hang off the end of a line.
    if (line.length && line.length + cells.length - 1 > TYPE_LEN) {
      if (lines.length === TYPE_ROWS.length) break;
      lines.unshift((line = []));
    }
    line.unshift(...cells);
  }
  return lines;
}

function hot(hex, h) {
  const n = Number.parseInt(hex.slice(1), 16);
  const k = h * 0.88; // LEDs bleach toward white when driven hard
  const ch = (v) => Math.round(v + (255 - v) * k);
  return `rgb(${ch((n >> 16) & 255)},${ch((n >> 8) & 255)},${ch(n & 255)})`;
}

function drawTyping(pix, t) {
  const lines = typingCells(agent.typingText);
  const flat = [];
  TYPE_ROWS.forEach((row, r) => {
    if (lines) {
      const line = (lines[r] || []).slice(0, TYPE_LEN);
      line.forEach((kind, k) => flat.push({ row, col: TYPE_COL0 + k, kind }));
    } else {
      for (let k = 0; k < FALLBACK_LINES[r]; k++) flat.push({ row, col: TYPE_COL0 + k, kind: 'ink' });
    }
  });
  const cursor = reduceMotion() ? flat.length + 8 : (t * TYPE_RATE) % (flat.length + 8);
  flat.forEach((cell, k) => {
    if (!cell.kind || k > cursor) return;
    const base = cell.kind === 'dot' ? COLORS.dot : cell.kind === 'dash' ? COLORS.dash : INK;
    const age = cursor - k;
    const idx = cell.row * COLS + cell.col;
    if (age < 1.2) pix[idx] = { i: 1, c: hot(base, 0.96) };
    else pix[idx] = { i: Math.max(0.38, 1 - age * 0.045), c: age < 2.2 ? hot(base, 0.35) : base };
  });
}

/* ---------- VIBES: the face while a found song plays ---------- */
const MOON = '#fde68a'; // the moon's warm white

// Twinkle: a starfield around the face, each star blinking at its own pace.
const STARS = [
  [0, 0, 0.0, 1.3], [5, 0, 1.7, 0.9], [12, 0, 3.1, 1.1], [1, 3, 2.2, 1.6], [11, 3, 0.4, 1.0],
  [6, 4, 4.0, 1.4], [2, 5, 0.2, 0.7], [10, 5, 2.5, 1.1], [0, 8, 5.0, 0.8], [6, 8, 2.8, 1.2],
  [12, 8, 1.1, 1.5], [3, 7, 0.9, 1.9], [9, 7, 3.6, 1.3]
];
// Chanda: stars at the edges, around the moon in the middle.
const MOON_STARS = [
  [0, 1, 0.5, 1.2], [1, 6, 2.0, 0.9], [11, 1, 3.3, 1.4], [12, 5, 1.2, 1.0],
  [10, 7, 4.1, 1.6], [0, 4, 5.3, 1.1], [12, 2, 2.6, 0.8]
];

/** Lit dot, keeping the brighter of two if they overlap. */
function setPix(pix, col, row, i, c) {
  if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return;
  const idx = row * COLS + col;
  if (!pix[idx] || pix[idx].i < i) pix[idx] = { i, c };
}

function twinkleStars(pix, t, stars) {
  for (const [col, row, phase, speed] of stars) {
    const s = reduceMotion() ? 0.6 : Math.pow(0.5 + 0.5 * Math.sin(t * speed * 2.2 + phase), 3);
    setPix(pix, col, row, 0.18 + 0.82 * s, INK);
    if (s > 0.8 && !reduceMotion()) {
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) setPix(pix, col + dc, row + dr, 0.28, INK);
    }
  }
}

function drawArt(pix, art, col, row, color) {
  art.forEach((line, r) => {
    [...line].forEach((ch, c) => {
      if (ch === '#') setPix(pix, col + c, row + r, 1, color);
    });
  });
}

function drawTwinkle(pix, t) {
  twinkleStars(pix, t, STARS);
  // The face is happy: ^ ^ eyes and a smile, in the signal green.
  drawArt(pix, EYES.happy.art, EYES.happy.left, EYE_ROW, COLORS.dot);
  drawArt(pix, EYES.happy.art, EYES.happy.right, EYE_ROW, COLORS.dot);
  drawArt(pix, MOUTHS.smile, MOUTH_COL, MOUTH_ROW, COLORS.dot);
}

function drawMoon(pix, t) {
  const still = reduceMotion();
  const drift = still ? 0 : Math.sin(t * 0.6) * 0.35; // the moon rises and sinks slowly
  const glow = still ? 0.92 : 0.84 + 0.16 * Math.sin(t * 1.3);
  const cx = 5.2;
  const cy = 4 + drift;
  const R = 3.4; // the moon
  const bx = 7.0;
  const by = 3.4 + drift;
  const Rb = 2.9; // a second disc bites out of it, leaving a crescent
  for (let row = 0; row < ROWS; row++) {
    for (let col = 0; col < COLS; col++) {
      const d = Math.max(Math.hypot(col - cx, row - cy) - R, Rb - Math.hypot(col - bx, row - by));
      const i = clamp01(0.5 - d / 0.55) * glow;
      if (i > 0.04) setPix(pix, col, row, i, MOON);
      else if (d < 1.2) setPix(pix, col, row, 0.1, MOON); // a faint halo
    }
  }
  // A sleepy eye: two dark dots on the moon's face.
  const row = 4;
  pix[row * COLS + 3] = { i: 1, c: '#0a0a09' };
  pix[row * COLS + 4] = { i: 1, c: '#0a0a09' };
  twinkleStars(pix, t, MOON_STARS);
}

function drawVibe(pix, t) {
  if (agent.vibe === 'twinkle') drawTwinkle(pix, t);
  else drawMoon(pix, t);
}

/* =======================================================================
   DOM
   ======================================================================= */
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

/* =======================================================================
   State
   ======================================================================= */
export function setAgentState(mode, options = {}) {
  // A song's vibe holds while it plays: keying and decoding do not take the face over.
  if (agent.vibe && (mode === 'KEYING' || mode === 'DECODED')) return;
  // Typing keeps flowing across keystrokes; only the text and timer refresh.
  if (mode === 'TYPING' && agent.mode === 'TYPING') {
    agent.typingText = options.text ?? agent.typingText;
    agent.modeTimer = options.duration || 1.8;
    return;
  }
  agent.mode = mode;
  agent.modeT = 0;
  agent.gazeX.target = 0;
  agent.gazeY.target = 0;
  if (mode === 'IDLE') {
    agent.modeTimer = 0;
    agent.color = COLORS.dot;
  } else if (mode === 'KEYING') {
    agent.modeTimer = options.duration || 0.7;
    agent.color = options.color || COLORS.dot;
    agent.gazeX.target = options.gazeX || 0;
    agent.gazeY.target = 0.8;
  } else if (mode === 'DECODED') {
    agent.modeTimer = options.duration || 0.95;
    agent.color = COLORS.dot;
  } else if (mode === 'DONE') {
    agent.modeTimer = options.duration || DONE_DURATION;
    agent.color = COLORS.dot;
  } else if (mode === 'STUCK') {
    agent.modeTimer = options.duration || 1.6;
    agent.color = AMBER;
  } else if (mode === 'TYPING') {
    agent.modeTimer = options.duration || 1.8;
    agent.color = INK;
    agent.typingText = options.text || '';
  }
}

/** A found song starts (kind: 'twinkle' or 'chanda') or stops (null); the face vibes to it. */
export function setAgentVibe(kind) {
  agent.vibe = kind || null;
  agent.modeT = 0;
  agent.lastShapeKey = '';
}

export function triggerAgentBlink() {
  if (agent.mode !== 'IDLE' && agent.mode !== 'KEYING') return;
  if (reduceMotion()) return;
  agent.scaleY.val = 0.12;
  agent.scaleY.impulse(1.8);
}

/** Step the springs and repaint only when the picture changes. */
export function renderAgent(dt) {
  if (!ensureMatrix()) return;
  agent.modeT += dt;
  agent.gazeX.step(dt);
  agent.gazeY.step(dt);
  agent.scaleY.step(dt);
  agent.jitterX.step(dt);

  const pix = Array.from({ length: COLS * ROWS }, () => null);
  if (agent.vibe) drawVibe(pix, agent.modeT);
  else if (agent.mode === 'DONE') drawDone(pix, agent.modeT);
  else if (agent.mode === 'STUCK') drawStuck(pix, agent.modeT);
  else if (agent.mode === 'TYPING') drawTyping(pix, agent.modeT);
  else pixelArt(pix);

  let key = '';
  for (let i = 0; i < pix.length; i++) {
    const p = pix[i];
    key += p ? `${p.c}:${Math.round(p.i * 20)},` : '-,';
  }
  if (key === agent.lastShapeKey) return;
  agent.lastShapeKey = key;

  for (let i = 0; i < crispDots.length; i++) {
    const p = pix[i];
    if (p) {
      const op = p.i.toFixed(2);
      crispDots[i].setAttribute('fill', p.c);
      crispDots[i].setAttribute('fill-opacity', op);
      bloomDots[i].setAttribute('fill', p.c);
      bloomDots[i].setAttribute('fill-opacity', op);
      offDots[i].style.visibility = p.i > 0.45 ? 'hidden' : '';
    } else {
      crispDots[i].setAttribute('fill', 'none');
      bloomDots[i].setAttribute('fill', 'none');
      offDots[i].style.visibility = '';
    }
  }
}
