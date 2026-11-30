/**
 * Pocket Morse: app entry point.
 * Wires together: tree data, PCB builder, keyer input, encode & quiz
 * modes, the agent face, the physics loop, settings persistence and controls.
 */
import {
  COLORS,
  NODE_BY_ID,
  KEY_NODES,
  CHAR_BY_ID,
  charFor,
  tokenize,
  applyPalette,
  childrenOf,
  isLeaf,
  codeToMorse,
  textToMorse
} from './tree-data.js';
import { computeLayout } from './layout.js';
import { AudioEngine } from './audio.js';
import { buildPcbSvg, getLayout, initPcbInteractions, nodePhys, setTarget, tracePhys } from './pcb.js';
import {
  clearTreeHighlights,
  clearPreview,
  highlightPathForCode,
  popNodeSpring,
  shimmerCommitPath,
  showBranchPreview
} from './tree-hl.js';
import { agent, setAgentState, setAgentVibe, triggerAgentBlink, renderAgent } from './agent.js';
import { spawnBurst } from './fx.js';
import { addSymbol, finishRun } from './decoder.js';
import { buzz, feelSymbol, FEEL, hapticsSupported, setHapticsEnabled, stopHaptics } from './haptics.js';
import WORDS from './words.json';

/* =======================================================================
   0. STORAGE & HAPTIC HELPERS
   ======================================================================= */
function storeGet(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storeSet(key, val) {
  try {
    localStorage.setItem(key, String(val));
  } catch {
    /* ignore storage quota / private mode errors */
  }
}

/* =======================================================================
   1. APPLICATION STATE & TIMING (SCALES WITH WPM SLIDER)
   ======================================================================= */
const state = {
  mode: 'keyer', // 'keyer' | 'encode' | 'quiz'
  wpm: 14,
  hexMaskOn: true,
  glowOn: true,
  soundOn: true,
  palette: 'classic', // 'classic' | 'contrast'

  // Keying state
  currentCode: '',
  decodedText: '',
  keyerText: '', // what was keyed, kept aside while encode or quiz uses the readout
  inspectLabel: '',
  isKeyDown: false,
  keyDownAt: 0,
  pendingSym: '.',
  lastInputAt: 0, // when the last symbol ended (the letter gap counts from here)
  codeGaps: [], // pause before each symbol of currentCode, in ms
  letterGapActive: false,

  // Encode playback state
  isPlayingEncode: false, // a run is going, playing or paused
  encodePaused: false,
  encodeRunId: 0,

  // Inspect playback state
  inspectRunId: 0,

  // Quiz state
  quizTarget: 'A',
  quizFilter: '',
  quizHintOn: true, // show the dots and dashes (and the board target when seeing)
  quizEar: false, // by ear: the letter is hidden; listen, then key it
  quizShownAt: 0,
  quizUnit: 'letters', // 'letters' | 'words'
  quizLevel: 'easy', // word level: 'easy' | 'medium' | 'hard'
  quizWord: '',
  quizWordIdx: 0,
  quizWordStart: 0,
  quizStreak: 0,
  quizBest: 0,
  quizCorrect: 0,
  quizTotal: 0
};

function getTimings() {
  const dotUnit = Math.round(1200 / state.wpm);
  return {
    dotUnit,
    dashThreshold: Math.max(145, Math.min(280, Math.round(dotUnit * 2.2))),
    letterGap: Math.max(460, Math.round(dotUnit * 6.5)),
    playDot: Math.max(60, dotUnit),
    playDash: Math.max(180, dotUnit * 3),
    playIntraGap: Math.max(55, dotUnit),
    playLetterGap: Math.max(220, dotUnit * 3.4),
    playWordGap: Math.max(420, dotUnit * 6.5)
  };
}

// Antenna on the board: broadcasts faster and in the signal colour while a
// tone is on. `ms` = 0 keeps it on until txOff().
const pcbSvgEl = document.getElementById('pcbSvg');
let txTimer = 0;
function txOn(sym, ms = 0) {
  clearTimeout(txTimer);
  pcbSvgEl.classList.add('is-tx');
  pcbSvgEl.dataset.tx = sym === '-' ? 'dash' : 'dot';
  if (ms) txTimer = setTimeout(txOff, ms);
}
function txOff() {
  clearTimeout(txTimer);
  pcbSvgEl.classList.remove('is-tx');
}

function isIdle() {
  return !state.currentCode && !state.isPlayingEncode && !state.isKeyDown;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* =======================================================================
   2. UI READOUT & SYMBOL PILLS RENDERING
   ======================================================================= */
const elReadout = document.getElementById('decodedReadout');
const elMorsePills = document.getElementById('activeMorsePills');
const elGapFill = document.getElementById('gapProgressFill');
const elKeyHoldFill = document.getElementById('keyHoldFill');
const elStripLamp = document.getElementById('stripLamp');

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Prosigns are kept in text as <SK> and shown with a bar over the letters.
// A zero is set in the sans font: the dot-matrix zero reads badly.
function textHtml(text) {
  return escapeHtml(text)
    .replace(/0/g, '<span class="zero">0</span>')
    .replace(/&lt;([A-Z]{2})&gt;/g, '<span class="prosign">$1</span>');
}

function renderReadout() {
  const pendingNode = state.currentCode ? charFor(state.currentCode) : null;
  if (!state.decodedText && !pendingNode) {
    elReadout.innerHTML =
      '<span class="readout-placeholder">Key or tap a letter</span><span class="led-cursor"></span>';
    return;
  }
  const safe = textHtml(state.decodedText);
  const pendingHtml = pendingNode
    ? `<span class="readout-pending" aria-hidden="true">${textHtml(pendingNode.id)}</span>`
    : '';
  elReadout.innerHTML = `<span>${safe}</span>${pendingHtml}<span class="led-cursor"></span>`;
  elReadout.scrollLeft = elReadout.scrollWidth;
}

function resetGap() {
  state.letterGapActive = false;
  elGapFill.style.transform = 'scaleX(0)';
  elGapFill.classList.remove('leaf');
}

function appendSymbolChips(container, code, animateLast = false) {
  const chars = [...code];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const chip = document.createElement('span');
    chip.className = `sym-chip ${ch === '.' ? 'dot' : 'dash'}`;
    chip.textContent = ch === '.' ? '·' : '—';
    if (animateLast && i === chars.length - 1) chip.classList.add('fresh');
    container.appendChild(chip);
  }
}

function renderActiveMorsePills() {
  elMorsePills.innerHTML = '';
  if (state.inspectLabel) {
    const badge = document.createElement('span');
    badge.className = 'inspect-badge';
    badge.textContent = state.inspectLabel;
    elMorsePills.appendChild(badge);
    return;
  }

  appendSymbolChips(elMorsePills, state.currentCode, true);

  if (state.currentCode) {
    const { dot, dash } = childrenOf(state.currentCode);
    if (!dot && !dash) {
      const end = document.createElement('span');
      end.className = 'end-chip';
      end.textContent = 'final';
      end.title = 'No letter continues from here';
      elMorsePills.appendChild(end);
    } else {
      const hint = document.createElement('span');
      hint.className = 'next-hint';
      hint.title = 'Next dot / dash gives';
      if (dot) hint.insertAdjacentHTML('beforeend', `<span><b class="nh-dot">·</b>${dot.id}</span>`);
      if (dash) hint.insertAdjacentHTML('beforeend', `<span><b class="nh-dash">—</b>${dash.id}</span>`);
      elMorsePills.appendChild(hint);
    }
  }
}

/* =======================================================================
   3. KEYER INPUT LOGIC (THUMB BUTTON, SPACEBAR, & PADDLES)
   ======================================================================= */
// One dot or dash. `startedAt` is when it began (key press), `endedAt` when it
// finished sounding (key release, or the end of a paddle's tone). The rules
// for runs keyed without a letter gap live in decoder.js.
function inputSymbol(sym, startedAt = performance.now(), endedAt = startedAt) {
  if (state.isPlayingEncode) stopEncodePlayback();
  state.inspectLabel = '';
  state.inspectRunId++;

  const r = addSymbol(state.currentCode, state.codeGaps, sym, startedAt - state.lastInputAt, getTimings().dotUnit);
  if (r.error) {
    state.currentCode = '';
    state.codeGaps = [];
    resetGap();
    clearTreeHighlights();
    setAgentState('STUCK');
    AudioEngine.playChime(false);
    buzz(FEEL.error);
    renderReadout();
    renderActiveMorsePills();
    return;
  }
  // Started the next character without a letter gap: the earlier one is done.
  if (r.committed.length) {
    state.currentCode = '';
    commitChars(r.committed);
  }
  const nextCode = r.code;
  const gaps = r.gaps;

  state.currentCode = nextCode;
  state.codeGaps = gaps;
  state.lastInputAt = endedAt;
  state.letterGapActive = true;

  highlightPathForCode(state.currentCode, true);
  showBranchPreview(state.currentCode);
  elGapFill.classList.toggle('leaf', isLeaf(state.currentCode));
  renderReadout();
  renderActiveMorsePills();

  setAgentState('KEYING', {
    color: sym === '.' ? COLORS.dot : COLORS.dash,
    gazeX: sym === '.' ? 2.4 : -2.4,
    duration: 0.75
  });
}

function commitCurrentLetter() {
  if (!state.currentCode) return;
  const code = state.currentCode;
  const chars = finishRun(code, state.codeGaps, getTimings().dotUnit);

  state.currentCode = '';
  state.codeGaps = [];
  resetGap();
  renderActiveMorsePills();

  if (!chars) {
    clearTreeHighlights();
    setAgentState('STUCK');
    AudioEngine.playChime(false);
    buzz(FEEL.error);
    renderReadout();
    return;
  }
  commitChars(chars);
}

// Characters finished by the keyer: typed into the readout, or answered in
// the quiz.
function commitChars(chars) {
  clearPreview();
  if (state.mode === 'quiz') {
    for (const ch of chars) handleQuizSubmission(ch.id, ch.code);
    return;
  }
  for (const ch of chars) state.decodedText += ch.id;
  renderReadout();
  shimmerCommitPath(chars[chars.length - 1].code, isIdle);
  setAgentState('DONE');
  burstAtReadout();
}

function burstAtReadout() {
  const rect = elReadout.getBoundingClientRect();
  spawnBurst(rect, COLORS.dot);
}

// Thumb push-button / Spacebar press & release
const thumbBtn = document.getElementById('thumbKeyerBtn');

function handleKeyerDown() {
  if (state.isKeyDown) return;
  if (state.isPlayingEncode) stopEncodePlayback();
  state.isKeyDown = true;
  state.keyDownAt = performance.now();
  resetGap();

  thumbBtn.classList.add('is-down', 'phase-dot');
  thumbBtn.classList.remove('phase-dash');
  elStripLamp.classList.remove('is-tx-dash');
  AudioEngine.startTone(680);
  txOn('.');
  buzz(FEEL.press);

  if (state.currentCode) {
    highlightPathForCode(state.currentCode, true);
  } else {
    clearTreeHighlights();
    nodePhys.ROOT.active = true;
    nodePhys.ROOT.glow.target = 1;
    popNodeSpring('ROOT', 0.6);
  }
  state.pendingSym = '.';
  showBranchPreview(state.currentCode, '.');
}

function handleKeyerUp() {
  if (!state.isKeyDown) return;
  state.isKeyDown = false;
  const heldMs = performance.now() - state.keyDownAt;

  thumbBtn.classList.remove('is-down', 'phase-dot', 'phase-dash');
  elStripLamp.classList.remove('is-tx-dash');
  elKeyHoldFill.style.transform = 'scaleX(0)';
  AudioEngine.stopTone();
  txOff();
  buzz(FEEL.release);

  const { dashThreshold } = getTimings();
  const sym = heldMs >= dashThreshold ? '-' : '.';
  inputSymbol(sym, state.keyDownAt, state.keyDownAt + heldMs);
}

// The pointer holding the KEY. With two thumbs the next press can land before
// the last one lifts: the earlier press ends there, so no symbol is lost.
let keyPointer = null;
thumbBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  if (state.isKeyDown && keyPointer !== null && keyPointer !== e.pointerId) handleKeyerUp();
  keyPointer = e.pointerId;
  try {
    thumbBtn.setPointerCapture(e.pointerId);
  } catch {
    /* ignore capture errors */
  }
  handleKeyerDown();
});
function onKeyPointerEnd(e) {
  if (e.pointerId !== keyPointer) return;
  keyPointer = null;
  handleKeyerUp();
}
thumbBtn.addEventListener('pointerup', (e) => {
  e.preventDefault();
  onKeyPointerEnd(e);
});
thumbBtn.addEventListener('pointercancel', onKeyPointerEnd);

// Zero-latency paddles (pointerdown + keyboard activation)
const btnDotPaddle = document.getElementById('btnDotPaddle');
const btnDashPaddle = document.getElementById('btnDashPaddle');

function tapPaddle(sym, btnEl) {
  const { playDot, playDash } = getTimings();
  btnEl.classList.add('pressed');
  if (sym === '-') elStripLamp.classList.add('is-tx-dash');
  setTimeout(() => {
    btnEl.classList.remove('pressed');
    elStripLamp.classList.remove('is-tx-dash');
  }, 130);
  AudioEngine.playBeep(sym === '.' ? playDot : playDash, 680);
  txOn(sym, sym === '.' ? playDot : playDash);
  feelSymbol(sym, sym === '.' ? playDot : playDash);
  const now = performance.now();
  inputSymbol(sym, now, now + (sym === '.' ? playDot : playDash));
}

function bindPaddle(btnEl, sym) {
  btnEl.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    tapPaddle(sym, btnEl);
  });
  btnEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!e.repeat) tapPaddle(sym, btnEl);
    }
  });
}
bindPaddle(btnDotPaddle, '.');
bindPaddle(btnDashPaddle, '-');

// Backspace: removes last pending symbol if keying, otherwise last decoded letter
function handleBackspace() {
  if (state.currentCode) {
    state.currentCode = state.currentCode.slice(0, -1);
    if (state.currentCode) {
      state.lastInputAt = performance.now();
      state.letterGapActive = true;
      highlightPathForCode(state.currentCode, true);
      showBranchPreview(state.currentCode);
      elGapFill.classList.toggle('leaf', isLeaf(state.currentCode));
    } else {
      resetGap();
      clearTreeHighlights();
    }
    renderReadout();
    renderActiveMorsePills();
    return;
  }
  if (state.decodedText.length > 0) {
    const t = state.decodedText;
    state.decodedText = /<[A-Z]{2}>$/.test(t) ? t.slice(0, -4) : t.slice(0, -1);
    renderReadout();
  }
}

// Keyboard controls (Space = key, F or Left = dash, J or Right = dot, Backspace = delete)
window.addEventListener('keydown', (e) => {
  const active = document.activeElement;
  if (active && active.tagName === 'INPUT') return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === 'Space') {
    // Space is always the KEY, even when another button has focus, so it never
    // presses whatever was clicked last (Enter still activates a focused button).
    // Keying also drops that leftover focus, so no focus ring appears on it.
    e.preventDefault();
    if (active && active !== document.body && active !== thumbBtn) active.blur();
    if (!e.repeat) handleKeyerDown();
  } else if (e.code === 'KeyJ' || e.code === 'ArrowRight') {
    e.preventDefault();
    if (!e.repeat) tapPaddle('.', btnDotPaddle);
  } else if (e.code === 'KeyF' || e.code === 'ArrowLeft') {
    e.preventDefault();
    if (!e.repeat) tapPaddle('-', btnDashPaddle);
  } else if (e.code === 'Backspace') {
    e.preventDefault();
    handleBackspace();
  }
});

window.addEventListener('keyup', (e) => {
  const active = document.activeElement;
  if (active && active.tagName === 'INPUT') return;
  if (e.code === 'Space') {
    e.preventDefault();
    handleKeyerUp();
  }
});

// Web Audio unlocks itself on the first user gesture (see audio.js).

/* =======================================================================
   4. CLICK-TO-INSPECT ANY OF THE 26 LETTER NODES
   ======================================================================= */
async function inspectNode(node, { audioOnly = false } = {}) {
  if (state.isPlayingEncode) stopEncodePlayback();
  state.currentCode = '';
  resetGap();
  renderReadout();

  const runId = ++state.inspectRunId;
  if (!audioOnly) {
    state.inspectLabel = `${node.id}  ${codeToMorse(node.code)}`;
    renderActiveMorsePills();
  }

  const { playDot, playDash, playIntraGap } = getTimings();
  let prefix = '';

  for (let i = 0; i < node.code.length; i++) {
    if (state.inspectRunId !== runId) return;
    const sym = node.code[i];
    prefix += sym;
    const dur = sym === '.' ? playDot : playDash;

    if (!audioOnly) highlightPathForCode(prefix, true);
    AudioEngine.playBeep(dur, 680);
    feelSymbol(sym, dur);
    txOn(sym, dur);
    setAgentState('KEYING', {
      color: sym === '.' ? COLORS.dot : COLORS.dash,
      gazeX: sym === '.' ? 2.2 : -2.2,
      duration: 0.6
    });

    await sleep(dur + playIntraGap);
  }

  if (state.inspectRunId !== runId) return;
  if (!audioOnly) {
    shimmerCommitPath(node.code, () => state.inspectRunId === runId && isIdle());
  }
  setAgentState('DECODED', { duration: 0.85 });

  await sleep(950);
  if (state.inspectRunId === runId && !state.currentCode) {
    state.inspectLabel = '';
    renderActiveMorsePills();
  }
}

/* =======================================================================
   5. MODE 2 — PLAY / ENCODE MESSAGE
   ======================================================================= */
// A key that acts on a tap and does something bigger when held (backspace:
// a tap deletes one, holding clears all). onHold returns false when there was
// nothing to clear, so it does not buzz.
const CLEAR_HOLD_MS = 550;
function bindTapHold(btn, onTap, onHold) {
  let timer = 0;
  let held = false;
  btn.addEventListener('pointerdown', () => {
    held = false;
    clearTimeout(timer);
    timer = setTimeout(() => {
      held = true;
      if (onHold() !== false) buzz(FEEL.error);
    }, CLEAR_HOLD_MS);
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) {
    btn.addEventListener(ev, () => clearTimeout(timer));
  }
  btn.addEventListener('contextmenu', (e) => e.preventDefault());
  btn.addEventListener('click', () => {
    if (held) {
      held = false;
      return;
    }
    onTap();
  });
}

const encodeInput = document.getElementById('encodeInput');
const btnPlayEncode = document.getElementById('btnPlayEncode');
const playEncodeLabel = document.getElementById('playEncodeLabel');
const encodeTape = document.getElementById('encodeTape');

const encodeCount = document.getElementById('encodeCount');
let encodeNoteTimer = 0;

function updateEncodeCount() {
  if (encodeCount.classList.contains('is-note')) return;
  encodeCount.textContent = String(encodeInput.value.length);
}

// Show a short note in place of the counter, then go back to the count.
function flashEncodeNote(text, tone = 'warn') {
  if (!text) return;
  clearTimeout(encodeNoteTimer);
  encodeCount.textContent = text;
  encodeCount.classList.add('is-note');
  encodeCount.classList.toggle('is-ok', tone === 'ok');
  encodeNoteTimer = setTimeout(() => {
    encodeCount.classList.remove('is-note', 'is-ok');
    updateEncodeCount();
  }, 1600);
}

// Long messages: first shrink the cells; if they still overflow, the tape
// scrolls and fades at the edge that has more letters.
// A compact tape that only got longer stays compact, which skips restyling
// every cell of a long message on each keystroke.
let compactFrom = Infinity; // cell count at which the tape last went compact
function fitEncodeTape() {
  const n = encodeTape.children.length;
  if (!encodeTape.classList.contains('is-compact') || n < compactFrom) {
    encodeTape.classList.remove('is-compact');
    const overflows = encodeTape.scrollWidth > encodeTape.clientWidth + 1;
    encodeTape.classList.toggle('is-compact', overflows);
    compactFrom = overflows ? n : Infinity;
  }
  updateTapeFades();
}

// Sideways-scrolling rows (tape, presets): fade the edge that has more,
// and let a vertical mouse wheel scroll them sideways.
function updateScrollFades(el) {
  const max = el.scrollWidth - el.clientWidth;
  el.classList.toggle('fade-l', max > 1 && el.scrollLeft > 2);
  el.classList.toggle('fade-r', max > 1 && el.scrollLeft < max - 2);
}
function makeSideScroller(el) {
  el.addEventListener('scroll', () => updateScrollFades(el), { passive: true });
  el.addEventListener(
    'wheel',
    (e) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    },
    { passive: false }
  );
}
const updateTapeFades = () => updateScrollFades(encodeTape);
makeSideScroller(encodeTape);
window.addEventListener('resize', fitEncodeTape);

// The playing letter sits in the middle of the tape and the tape eases there.
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
function centreTape(idx) {
  const cell = encodeTape.children[idx];
  if (!cell) return;
  const max = encodeTape.scrollWidth - encodeTape.clientWidth;
  const left = cell.offsetLeft + cell.offsetWidth / 2 - encodeTape.clientWidth / 2;
  encodeTape.scrollTo({
    left: Math.max(0, Math.min(max, left)),
    behavior: reduceMotion.matches ? 'auto' : 'smooth'
  });
}

// Steering by hand: the tape stays where the player puts it. Once they stop
// touching it for a moment, it comes back to the letter being played.
const TAPE_RETURN_MS = 2500;
let tapeHeld = false;
let tapeReturnTimer = 0;
let tapeActiveIdx = -1; // the letter being played, -1 when none
function tapeTouched() {
  tapeHeld = true;
  clearTimeout(tapeReturnTimer);
  tapeReturnTimer = setTimeout(() => {
    tapeHeld = false;
    if (tapeActiveIdx >= 0) centreTape(tapeActiveIdx);
  }, TAPE_RETURN_MS);
}
encodeTape.addEventListener('pointerdown', tapeTouched, { passive: true });
encodeTape.addEventListener('wheel', tapeTouched, { passive: true });

// Draw the message as a tape of letter cells. `activeIdx` is the letter
// being played (cells before it are done); -1 = not playing.
let tapeMarked = false; // some cells carry done/active marks from playback

function makeTapeCell(ch) {
  const cell = document.createElement('span');
  cell.dataset.ch = ch;
  if (ch === ' ') {
    cell.className = 'tape-cell tape-gap';
    cell.textContent = '/';
    return cell;
  }
  cell.className = 'tape-cell';
  const letter = document.createElement('b');
  const info = CHAR_BY_ID[ch];
  letter.textContent = info.label;
  if (info.kind === 'prosign') letter.className = 'prosign';
  if (ch === '0') letter.classList.add('zero');
  const syms = document.createElement('span');
  syms.className = 'tape-syms';
  appendSymbolChips(syms, info.code);
  cell.append(letter, syms);
  return cell;
}

function renderEncodeChars(text, activeIdx = -1) {
  const tokens = Array.isArray(text) ? text : tokenize(text);
  encodeTape.setAttribute('aria-label', tokens.length ? `Morse: ${textToMorse(tokens.join(''))}` : 'Morse code preview, empty');
  if (!tokens.length) {
    encodeTape.innerHTML = '';
    const empty = document.createElement('span');
    empty.className = 'tape-empty';
    empty.textContent = 'type a message to see its morse';
    encodeTape.appendChild(empty);
    fitEncodeTape();
    return;
  }
  // Keep the cells that still match; rebuild only from the first change, so
  // typing at the end of a long message touches one cell, not all of them.
  const cells = encodeTape.children;
  if (cells[0] && !cells[0].dataset.ch) encodeTape.innerHTML = '';
  let same = 0;
  while (same < tokens.length && same < cells.length && cells[same].dataset.ch === tokens[same]) same++;
  while (cells.length > same) encodeTape.lastChild.remove();
  const added = document.createDocumentFragment();
  for (let i = same; i < tokens.length; i++) added.appendChild(makeTapeCell(tokens[i]));
  encodeTape.appendChild(added);

  let activeCell = null;
  const wasCompact = encodeTape.classList.contains('is-compact');
  // Played marks: only walk the cells while playing, or once to wipe them after.
  if (activeIdx >= 0 || tapeMarked) {
    for (let i = 0; i < cells.length; i++) {
      cells[i].classList.toggle('done', activeIdx >= 0 && i < activeIdx);
      cells[i].classList.toggle('active', i === activeIdx);
    }
    tapeMarked = activeIdx >= 0;
  }
  if (activeIdx >= 0) activeCell = cells[activeIdx] || null;
  // Re-measure only when the message changes, not on every played letter.
  if (activeIdx < 0) fitEncodeTape();
  else encodeTape.classList.toggle('is-compact', wasCompact);

  // The playing letter stays centred, unless the player is steering the tape.
  tapeActiveIdx = activeCell ? activeIdx : -1;
  if (activeCell && !tapeHeld) centreTape(activeIdx);
  else if (activeIdx < 0) encodeTape.scrollLeft = 0;
  updateTapeFades();
}

// The button: idle and paused show Play, playing shows Pause.
function setPlayButton(mode) {
  btnPlayEncode.classList.toggle('is-playing', mode === 'playing');
  playEncodeLabel.textContent = mode === 'playing' ? 'Pause' : 'Play';
  btnPlayEncode.title = mode === 'idle' ? 'Play' : 'Tap to pause or play, hold to stop';
}

// A paused run waits here at each symbol. The promise resolves true to carry
// on, or false when the run was stopped while it waited.
let wakeEncode = null;
function waitIfPaused(runId) {
  if (!state.encodePaused) return Promise.resolve(state.encodeRunId === runId);
  return new Promise((resolve) => {
    wakeEncode = resolve;
  }).then(() => state.encodeRunId === runId);
}
function wakeEncodeLoop() {
  const wake = wakeEncode;
  wakeEncode = null;
  wake?.();
}

// Pause keeps the place in the message; resume carries on from the same symbol.
function pauseEncodePlayback() {
  state.encodePaused = true;
  stopHaptics();
  AudioEngine.stopTone();
  txOff();
  setPlayButton('paused');
}

function resumeEncodePlayback() {
  state.encodePaused = false;
  setPlayButton('playing');
  wakeEncodeLoop();
}

function stopEncodePlayback() {
  stopHaptics();
  state.encodeRunId++;
  state.isPlayingEncode = false;
  state.encodePaused = false;
  wakeEncodeLoop();
  AudioEngine.stopTone();
  setPlayButton('idle');
  setAgentVibe(null);
  tapeActiveIdx = -1;
  state.inspectLabel = '';
  renderActiveMorsePills();
  clearTreeHighlights();
  renderEncodeChars(encodeInput.value, -1);
}

async function startEncodePlayback() {
  const raw = tokenize(encodeInput.value);
  if (!raw.length) {
    flashEncodeNote('type a message first');
    encodeInput.focus();
    return;
  }

  stopEncodePlayback();
  state.currentCode = '';
  state.letterGapActive = false;
  state.isPlayingEncode = true;
  const runId = ++state.encodeRunId;

  setPlayButton('playing');
  const songKey = songKeyFor(encodeInput.value);
  if (songKey) {
    songsPlayed++;
    storeSet('morse-songs-played', songsPlayed);
    setAgentVibe(songKey.toLowerCase());
  }
  state.decodedText = '';
  renderReadout();

  for (let idx = 0; idx < raw.length; idx++) {
    if (!(await waitIfPaused(runId))) return;
    const ch = raw[idx];
    renderEncodeChars(raw, idx);

    if (ch === ' ') {
      clearTreeHighlights();
      state.decodedText += ' ';
      renderReadout();
      await sleep(getTimings().playWordGap);
      continue;
    }

    const node = CHAR_BY_ID[ch];
    if (!node) continue;

    state.inspectLabel = `${node.label}  ${codeToMorse(node.code)}`;
    renderActiveMorsePills();

    let prefix = '';
    for (let s = 0; s < node.code.length; s++) {
      if (!(await waitIfPaused(runId))) return;
      const sym = node.code[s];
      prefix += sym;
      const { playDot, playDash, playIntraGap } = getTimings();
      const dur = sym === '.' ? playDot : playDash;

      highlightPathForCode(prefix, true);
      AudioEngine.playBeep(dur, 680);
      feelSymbol(sym, dur);
      txOn(sym, dur);
      setAgentState('KEYING', {
        color: sym === '.' ? COLORS.dot : COLORS.dash,
        gazeX: sym === '.' ? 2.4 : -2.4,
        duration: 0.5
      });

      await sleep(dur + playIntraGap);
    }

    if (state.encodeRunId !== runId) return;
    state.decodedText += node.id;
    renderReadout();
    shimmerCommitPath(node.code, () => state.encodeRunId !== runId);
    setAgentState('DECODED', { duration: 0.5 });

    await sleep(getTimings().playLetterGap);
  }

  if (state.encodeRunId === runId) {
    renderEncodeChars(raw, raw.length);
    state.isPlayingEncode = false;
    setAgentVibe(null);
    setAgentState('DONE');
    setPlayButton('idle');
    state.inspectLabel = '';
    renderActiveMorsePills();
  }
}

// Tap: play, pause or resume. Hold: stop and go back to the start.
function togglePlayEncode() {
  if (!state.isPlayingEncode) startEncodePlayback();
  else if (state.encodePaused) resumeEncodePlayback();
  else pauseEncodePlayback();
}
bindTapHold(btnPlayEncode, togglePlayEncode, () => {
  if (!state.isPlayingEncode) return false;
  stopEncodePlayback();
});

// Hidden songs, not shown as presets. Type a cheat code as the whole message:
// the verse fills the field and plays. Letters and spaces only, as the tape
// has a symbol for each of these.
const HIDDEN_SONGS = {
  TWINKLE:
    'TWINKLE TWINKLE LITTLE STAR HOW I WONDER WHAT YOU ARE UP ABOVE THE WORLD SO HIGH LIKE A DIAMOND IN THE SKY ' +
    'WHEN THE BLAZING SUN IS GONE WHEN HE NOTHING SHINES UPON THEN YOU SHOW YOUR LITTLE LIGHT TWINKLE TWINKLE ALL THE NIGHT ' +
    'THEN THE TRAVELLER IN THE DARK THANKS YOU FOR YOUR TINY SPARK HE COULD NOT SEE WHICH WAY TO GO IF YOU DID NOT TWINKLE SO ' +
    'IN THE DARK BLUE SKY YOU KEEP AND OFTEN THRO MY CURTAINS PEEP FOR YOU NEVER SHUT YOUR EYE TILL THE SUN IS IN THE SKY ' +
    'AS YOUR BRIGHT AND TINY SPARK LIGHTS THE TRAVELLER IN THE DARK THOUGH I KNOW NOT WHAT YOU ARE TWINKLE TWINKLE LITTLE STAR',
  CHANDA: [
    'CHANDA MAMA DOOR KE PUE PAKAYE BUR KE',
    'CHANDA MAMA DOOR KE PUE PAKAYE BUR KE',
    'AAP KHAAYE THAALI MEIN MUNNE KO DE PYAALI MEIN',
    'AAP KHAAYE THAALI MEIN MUNNE KO DE PYAALI MEIN',
    'CHANDA MAMA DOOR KE PUE PAKAYE BUR KE',
    'PYAALI GAYI TOOT MUNNA GAYA ROOTH',
    'PYAALI GAYI TOOT MUNNA GAYA ROOTH',
    'LAAYENGE NAYI PYAALIYAN BAJA BAJAKE TAALIYAN',
    'LAAYENGE NAYI PYAALIYAN BAJA BAJAKE TAALIYAN',
    'MUNNE KO MANAYENGE HUM DOODH MALAAYI KHAAYENGE',
    'CHANDA MAMA DOOR KE PUE PAKAYE BUR KE',
    'AAP KHAAYE THAALI MEIN MUNNE KO DE PYAALI MEIN',
    'CHANDA MAMA DOOR KE PUE PAKAYE BUR KE',
    'UDAN KHATOLE BAITHKE MUNNA CHANDA KE GHAR JAAYEGA',
    'UDAN KHATOLE BAITHKE MUNNA CHANDA KE GHAR JAAYEGA',
    'TAARO KE SANG AANKH MICHOLI KHELKE DIL BEHLAAYEGA',
    'KHEL KUD SE JAB MERE MUNNE KA DIL BHAR JAAYEGA',
    'THUMAK THUMAK MERA MUNNA WAAPIS GHAR KO AAYEGA',
    'CHANDA MAMA DUR KE PUE PAKAYE BUR KE',
    'O CHANDA MAMA DUR KE PUE PAKAYE BUR KE',
    'AAP KHAAYE THAALI MEIN MUNNE KO DE PYAALI MEIN',
    'AAP KHAAYE THAALI MEIN MUNNE KO DE PYAALI MEIN',
    'CHANDA MAMA DUR KE O PUE PAKAYE BUR KE'
  ].join(' ')
};

// What the songbook shows about each song: its title, and the easter egg its
// vibe is. Kept per browser, so a found song stays found.
const SONG_INFO = {
  TWINKLE: { title: 'Twinkle, Twinkle, Little Star', vibe: 'the face turns into a starfield' },
  CHANDA: { title: 'Chanda Mama Door Ke', vibe: 'the face turns into a moon' }
};
function loadFoundSongs() {
  try {
    const list = JSON.parse(storeGet('morse-songs') || '[]');
    return new Set(Array.isArray(list) ? list.filter((k) => SONG_INFO[k]) : []);
  } catch {
    return new Set();
  }
}
const foundSongs = loadFoundSongs();
let songsPlayed = Number(storeGet('morse-songs-played')) || 0;

// The song whose verse is in the field, if the field still holds it exactly.
function songKeyFor(text) {
  return Object.keys(HIDDEN_SONGS).find((k) => HIDDEN_SONGS[k] === text) || null;
}

// The moment a cheat code is found: chime, buzz, the face lights, a burst and
// a glow on the screen, a note with the song's name, and the song is stored.
const encodeScreen = document.querySelector('.encode-screen');
function revealSong(code) {
  AudioEngine.playChime(true);
  buzz(FEEL.milestone);
  setAgentState('DONE');
  spawnBurst(encodeScreen.getBoundingClientRect(), COLORS.dot);
  encodeScreen.classList.remove('found');
  void encodeScreen.offsetWidth; // restart the glow if it is still running
  encodeScreen.classList.add('found');
  flashEncodeNote(`found: ${code.toLowerCase()}`, 'ok');
  foundSongs.add(code);
  storeSet('morse-songs', JSON.stringify([...foundSongs]));
}

// Only letters and single spaces are kept; anything else is dropped with a
// short note in the counter, so the field never silently ignores a key.
encodeInput.addEventListener('input', () => {
  // Changing the message ends a run, so the tape never shows an old message.
  if (state.isPlayingEncode) stopEncodePlayback();
  const v = encodeInput.value;
  const cleaned = v.replace(/[^a-zA-Z0-9 .,?/<>]/g, '').replace(/ {2,}/g, ' ').replace(/^ /, '');
  if (cleaned !== v) {
    const caret = Math.max(0, (encodeInput.selectionStart ?? cleaned.length) - (v.length - cleaned.length));
    encodeInput.value = cleaned;
    encodeInput.setSelectionRange(caret, caret);
    flashEncodeNote(/[^a-zA-Z0-9 .,?/<>]/.test(v) ? 'letters, digits and . , ? / only' : '');
  }
  // A cheat code typed as the whole message: fill the verse in and play it.
  const code = encodeInput.value.trim().toUpperCase();
  const song = HIDDEN_SONGS[code];
  if (song) {
    encodeInput.value = song;
    updateEncodeCount();
    revealSong(code);
    startEncodePlayback();
    return;
  }

  updateEncodeCount();
  if (!state.isPlayingEncode) {
    renderEncodeChars(encodeInput.value, -1);
    setAgentState('TYPING', { text: encodeInput.value });
  }
});

// The message's backspace key: a tap deletes the character before the
// caret (a whole prosign such as <AR> at once), holding it clears the message.
bindTapHold(
  document.getElementById('btnEncodeBackspace'),
  () => {
    if (state.isPlayingEncode) stopEncodePlayback();
    const v = encodeInput.value;
    let start = encodeInput.selectionStart ?? v.length;
    const end = encodeInput.selectionEnd ?? v.length;
    if (start === end) {
      if (start === 0) return;
      start -= /<[A-Z]{2}>$/i.test(v.slice(0, end)) ? 4 : 1;
    }
    encodeInput.value = v.slice(0, start) + v.slice(end);
    encodeInput.setSelectionRange(start, start);
    encodeInput.dispatchEvent(new Event('input'));
  },
  () => {
    if (!encodeInput.value) return false;
    if (state.isPlayingEncode) stopEncodePlayback();
    encodeInput.value = '';
    encodeInput.dispatchEvent(new Event('input'));
    clearReadout();
    setAgentState('IDLE');
  }
);

encodeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    togglePlayEncode();
  }
});

const btnCopyMorse = document.getElementById('btnCopyMorse');
let copyTimer = 0;
btnCopyMorse.addEventListener('click', async () => {
  const morse = textToMorse(encodeInput.value);
  if (!morse) {
    flashEncodeNote('nothing to copy');
    return;
  }
  clearTimeout(copyTimer);
  try {
    await navigator.clipboard.writeText(morse);
    btnCopyMorse.classList.add('copied');
    btnCopyMorse.setAttribute('aria-label', 'Copied');
    flashEncodeNote('morse copied', 'ok');
  } catch {
    flashEncodeNote('copy failed');
  }
  copyTimer = setTimeout(() => {
    btnCopyMorse.classList.remove('copied');
    btnCopyMorse.setAttribute('aria-label', 'Copy the Morse pattern');
  }, 1400);
});

const presetRow = document.getElementById('presetRow');
makeSideScroller(presetRow);
window.addEventListener('resize', () => updateScrollFades(presetRow));

document.querySelectorAll('[data-preset]').forEach((chip) => {
  chip.addEventListener('click', () => {
    encodeInput.value = chip.dataset.preset;
    updateEncodeCount();
    // Say what it means; hover titles do not exist on touch screens.
    const meaning = chip.dataset.meaning;
    if (meaning) flashEncodeNote(chip.classList.contains('prosign') ? `prosign · ${meaning}` : meaning, 'ok');
    renderEncodeChars(encodeInput.value, -1);
    startEncodePlayback();
  });
});

// "?" key: a glossary of the presets (built from the preset keys, so the two
// never drift apart). Tapping an entry plays it, like its preset key.
const btnPresetHelp = document.getElementById('btnPresetHelp');
const presetGlossary = document.getElementById('presetGlossary');
const glossaryList = document.getElementById('glossaryList');

for (const chip of document.querySelectorAll('[data-preset]')) {
  const word = chip.dataset.preset;
  const row = document.createElement('button');
  row.type = 'button';
  row.className = 'glossary-row';
  const name = document.createElement('b');
  name.textContent = chip.textContent.trim();
  if (chip.classList.contains('prosign')) name.className = 'prosign';
  const pill = document.createElement('span');
  pill.className = 'glossary-pill';
  pill.setAttribute('aria-hidden', 'true');
  // One group per character, so a long word wraps between letters, never inside one.
  for (const ch of tokenize(word)) {
    const group = document.createElement('span');
    group.className = 'glossary-char';
    appendSymbolChips(group, CHAR_BY_ID[ch].code);
    pill.appendChild(group);
  }
  const meaning = document.createElement('span');
  meaning.className = 'glossary-meaning';
  meaning.textContent = chip.dataset.meaning || 'plain word';
  row.append(name, pill, meaning);
  row.setAttribute('aria-label', `${chip.textContent.trim()}: ${meaning.textContent}. Play it.`);
  row.addEventListener('click', () => {
    setGlossaryOpen(false);
    chip.click();
  });
  glossaryList.appendChild(row);
}

function setGlossaryOpen(open) {
  presetGlossary.hidden = !open;
  btnPresetHelp.setAttribute('aria-expanded', String(open));
  if (open) glossaryList.querySelector('.glossary-row')?.focus({ preventScroll: true });
}
btnPresetHelp.addEventListener('click', () => setGlossaryOpen(presetGlossary.hidden));
document.addEventListener('pointerdown', (e) => {
  if (!presetGlossary.hidden && !presetGlossary.contains(e.target) && !btnPresetHelp.contains(e.target)) {
    setGlossaryOpen(false);
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !presetGlossary.hidden) {
    setGlossaryOpen(false);
    btnPresetHelp.focus();
  }
});

/* =======================================================================
   6. MODE 3 — PRACTICE / QUIZ DRILL
   ======================================================================= */
const elQuizTarget = document.getElementById('quizTargetLetter');
const elQuizPrompt = document.getElementById('quizPromptText');
const elQuizHint = document.getElementById('quizHintText');
const elQuizStreak = document.getElementById('quizStreak');
const elQuizAcc = document.getElementById('quizAccuracy');
const elQuizBest = document.getElementById('quizBest');
const btnToggleHint = document.getElementById('btnToggleHint');
const btnSkipQuiz = document.getElementById('btnSkipQuiz');
const quizFilter = document.getElementById('quizFilter');
const quizLevels = document.getElementById('quizLevels');
const unitBtns = document.querySelectorAll('.unit-btn');
const elQuizWord = document.getElementById('quizWord');

const FILTER_SETS = {
  '': null,
  ETAOINSRHD: 'ETAOINSRHD',
  ETIANM: 'ETIANM',
  BCFJLPQVXYZ: 'BCFJLPQVXYZ',
  '0123456789': '0123456789'
};

// "All" is the 26 letters; digits are their own set.
const LETTER_IDS = KEY_NODES.filter((n) => n.kind === 'letter').map((n) => n.id);
function quizPool() {
  const set = FILTER_SETS[state.quizFilter];
  if (!set) return LETTER_IDS;
  const pool = KEY_NODES.filter((n) => set.includes(n.id)).map((n) => n.id);
  return pool.length ? pool : LETTER_IDS;
}

// Per-letter record (seen / missed), kept per browser, so practice leans on
// the letters you miss and the ones you have not met yet.
const quizStats = (() => {
  try {
    return JSON.parse(storeGet('morse-quiz-stats') || '{}') || {};
  } catch {
    return {};
  }
})();
function recordQuiz(letter, correct) {
  const r = quizStats[letter] || { seen: 0, miss: 0 };
  r.seen++;
  if (!correct) r.miss++;
  quizStats[letter] = r;
  storeSet('morse-quiz-stats', JSON.stringify(quizStats));
}
function quizWeight(letter) {
  const r = quizStats[letter];
  if (!r || r.seen < 2) return 2.5; // new letters come up often
  return 1 + 4 * (r.miss / r.seen);
}


function playQuizTarget() {
  const node = NODE_BY_ID[state.quizTarget];
  // Audio only unless the full hint is showing, so the board does not give the answer away.
  if (node) inspectNode(node, { audioOnly: state.quizEar || !state.quizHintOn });
}

// Words: a word from the chosen level, keyed one letter at a time. Each
// letter starts again at the root, so the board's target simply moves to the
// next letter, whichever side of the tree it is on.
function pickNextQuizWord() {
  const list = WORDS[state.quizLevel] || WORDS.easy;
  let word = state.quizWord;
  while (word === state.quizWord && list.length > 1) word = list[Math.floor(Math.random() * list.length)];
  state.quizWord = word;
  state.quizWordIdx = 0;
  state.quizTarget = word[0];
  state.quizShownAt = state.quizWordStart = performance.now();
  elQuizTarget.classList.remove('pop');
  void elQuizTarget.offsetWidth;
  elQuizTarget.classList.add('pop');
  updateQuizUI('');
  if (state.quizEar) setTimeout(() => state.mode === 'quiz' && playQuizTarget(), 350);
}

function renderQuizWord(tone = '') {
  const words = state.quizUnit === 'words';
  elQuizWord.hidden = !words;
  elQuizPrompt.hidden = words;
  if (!words) return;
  const ear = state.quizEar;
  const word = state.quizWord;
  elQuizWord.innerHTML = '';
  elQuizWord.classList.toggle('complete', tone === 'complete');
  [...word].forEach((ch, k) => {
    const cell = document.createElement('span');
    const done = tone === 'complete' || k < state.quizWordIdx;
    cell.className = `qw-cell ${done ? 'done' : k === state.quizWordIdx ? 'current' : 'next'}`;
    if (tone === 'miss' && k === state.quizWordIdx) cell.classList.add('miss');
    cell.textContent = ear && !done ? '?' : ch;
    if (cell.textContent === '0') cell.classList.add('zero');
    elQuizWord.appendChild(cell);
  });
  elQuizWord.setAttribute(
    'aria-label',
    tone === 'complete'
      ? `${word}, done`
      : `${ear ? 'Hidden word' : word}, letter ${state.quizWordIdx + 1} of ${word.length}`
  );
}

function setQuizUnit(unit, pick = true) {
  state.quizUnit = unit === 'words' ? 'words' : 'letters';
  storeSet('morse-quiz-unit', state.quizUnit);
  const words = state.quizUnit === 'words';
  unitBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.unit === state.quizUnit)));
  quizFilter.hidden = words;
  quizLevels.hidden = !words;
  if (pick) pickNextQuizLetter();
}

function setQuizLevel(level, pick = true) {
  state.quizLevel = WORDS[level] ? level : 'easy';
  storeSet('morse-quiz-level', state.quizLevel);
  quizLevels.querySelectorAll('.level-chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.level === state.quizLevel)));
  if (pick) pickNextQuizLetter();
}

function pickNextQuizLetter() {
  if (state.quizUnit === 'words') {
    pickNextQuizWord();
    return;
  }
  const letters = quizPool().filter((l) => l !== state.quizTarget || quizPool().length === 1);
  const weights = letters.map(quizWeight);
  let roll = Math.random() * weights.reduce((a, b) => a + b, 0);
  let next = letters[letters.length - 1];
  for (let k = 0; k < letters.length; k++) {
    roll -= weights[k];
    if (roll <= 0) {
      next = letters[k];
      break;
    }
  }
  state.quizTarget = next;
  state.quizShownAt = performance.now();
  elQuizTarget.classList.remove('pop');
  void elQuizTarget.offsetWidth;
  elQuizTarget.classList.add('pop');
  updateQuizUI(state.quizEar ? 'Key what you hear' : 'Key this letter');
  if (state.quizEar) setTimeout(() => state.mode === 'quiz' && playQuizTarget(), 350);
}

// One hint for every way of practising: on shows the dots and dashes,
// off hides them (by ear, the letter itself is always hidden).
function renderQuizHint(code) {
  elQuizHint.innerHTML = '';
  elQuizHint.classList.toggle('is-hidden-hint', !state.quizHintOn);
  if (!state.quizHintOn) {
    elQuizHint.textContent = state.quizEar ? 'Tap ? to replay' : 'Tap the letter to hear it';
    return;
  }
  appendSymbolChips(elQuizHint, code, false);
}

function bumpScore(el) {
  el.classList.remove('bump');
  void el.offsetWidth;
  el.classList.add('bump');
}

function updateQuizUI(promptMsg, tone = '', reveal = false) {
  const node = NODE_BY_ID[state.quizTarget];
  const ear = state.quizEar;
  elQuizTarget.textContent = ear && !reveal ? '?' : state.quizTarget;
  elQuizTarget.classList.toggle('zero', elQuizTarget.textContent === '0');
  elQuizTarget.classList.toggle('is-ear', ear && !reveal);
  elQuizTarget.setAttribute('aria-label', ear && !reveal ? 'Hear the letter again' : `Hear ${state.quizTarget}`);
  elQuizPrompt.textContent = promptMsg;
  elQuizPrompt.classList.toggle('success', tone === 'success');
  elQuizPrompt.classList.toggle('fail', tone === 'fail');
  elQuizPrompt.classList.toggle('milestone', tone === 'milestone');
  renderQuizWord(reveal && state.quizUnit === 'words' ? 'complete' : tone === 'fail' ? 'miss' : '');
  renderQuizHint(node.code);
  btnToggleHint.setAttribute('aria-pressed', String(state.quizHintOn));
  elQuizStreak.textContent = String(state.quizStreak);
  elQuizStreak.classList.toggle('is-hot', state.quizStreak > 0);
  elQuizBest.textContent = String(state.quizBest);
  // The board's target reticle only shows with the full hint
  setTarget(state.mode === 'quiz' && state.quizHintOn && !state.quizEar ? state.quizTarget : null);
  elQuizAcc.textContent =
    state.quizTotal === 0 ? '–' : `${Math.round((state.quizCorrect / state.quizTotal) * 100)}%`;
}

function handleQuizSubmission(letter, code) {
  state.quizTotal++;
  const target = state.quizTarget;
  if (letter === target) {
    recordQuiz(target, true);
    state.quizCorrect++;
    state.quizStreak++;
    const newBest = state.quizStreak > state.quizBest;
    if (newBest) {
      state.quizBest = state.quizStreak;
      storeSet('morse-quiz-best', state.quizBest);
    }
    state.decodedText += letter;
    renderReadout();
    shimmerCommitPath(code, isIdle);

    // A word with letters still to go: a light confirm, then the next letter.
    if (state.quizUnit === 'words' && state.quizWordIdx < state.quizWord.length - 1) {
      state.quizWordIdx++;
      state.quizTarget = state.quizWord[state.quizWordIdx];
      state.quizShownAt = performance.now();
      setAgentState('DECODED', { duration: 0.5 });
      AudioEngine.playTick();
      buzz(FEEL.step);
      updateQuizUI('');
      bumpScore(elQuizStreak);
      if (newBest) bumpScore(elQuizBest);
      if (state.quizEar) setTimeout(() => state.mode === 'quiz' && playQuizTarget(), 300);
      return;
    }
    if (state.quizUnit === 'words') state.decodedText += ' ';

    setAgentState('DONE');
    AudioEngine.playChime(true);
    buzz(FEEL.success);
    burstAtReadout();

    const startedAt = state.quizUnit === 'words' ? state.quizWordStart : state.quizShownAt;
    const secs = ((performance.now() - startedAt) / 1000).toFixed(1);
    const milestone = state.quizStreak % 5 === 0;
    let msg = `Correct — ${letter} · ${secs} s`;
    let tone = 'success';
    if (milestone) {
      msg = `${state.quizStreak} in a row!`;
      tone = 'milestone';
    } else if (newBest && state.quizBest >= 3) {
      msg = `New best · ${state.quizBest}`;
      tone = 'milestone';
    }
    if (tone === 'milestone') {
      // A second burst a beat later, and the numbers bump.
      setTimeout(burstAtReadout, 160);
      buzz(FEEL.milestone);
    }
    updateQuizUI(msg, tone, true);
    bumpScore(elQuizStreak);
    if (newBest) bumpScore(elQuizBest);
    setTimeout(
      () => {
        if (state.mode === 'quiz') pickNextQuizLetter();
      },
      tone === 'milestone' ? 1100 : 760
    );
  } else {
    recordQuiz(target, false);
    state.quizStreak = 0;
    clearTreeHighlights();
    setAgentState('STUCK');
    AudioEngine.playChime(false);
    buzz(FEEL.error);
    renderReadout();
    if (state.quizEar) {
      updateQuizUI(`Keyed ${letter} · listen again`, 'fail');
      setTimeout(() => state.mode === 'quiz' && playQuizTarget(), 700);
    } else {
      updateQuizUI(`Keyed ${letter}, not ${target}`, 'fail');
    }
  }
}

elQuizTarget.addEventListener('click', playQuizTarget);

function quizPromptText() {
  return state.quizEar ? 'Key what you hear' : 'Key this letter';
}

btnToggleHint.addEventListener('click', () => {
  state.quizHintOn = !state.quizHintOn;
  storeSet('morse-quiz-hint-on', state.quizHintOn ? '1' : '0');
  updateQuizUI(quizPromptText());
});

const btnQuizEar = document.getElementById('btnQuizEar');
function setQuizEar(on, announce = true) {
  state.quizEar = !!on;
  storeSet('morse-quiz-by-ear', state.quizEar ? '1' : '0');
  btnQuizEar.setAttribute('aria-pressed', String(state.quizEar));
  if (!announce) return;
  updateQuizUI(quizPromptText());
  if (state.quizEar) playQuizTarget();
}
btnQuizEar.addEventListener('click', () => setQuizEar(!state.quizEar));

// Drop the dots and dashes keyed so far, before a new target replaces them.
function dropPendingKeying() {
  state.currentCode = '';
  state.codeGaps = [];
  resetGap();
  clearTreeHighlights();
  renderReadout();
  renderActiveMorsePills();
}

btnSkipQuiz.addEventListener('click', () => {
  dropPendingKeying();
  pickNextQuizLetter();
});

unitBtns.forEach((b) =>
  b.addEventListener('click', () => {
    dropPendingKeying();
    if (b.dataset.unit !== state.quizUnit) setQuizUnit(b.dataset.unit);
  })
);
quizLevels.querySelectorAll('.level-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    dropPendingKeying();
    setQuizLevel(chip.dataset.level);
  });
});

quizFilter.querySelectorAll('.filter-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    dropPendingKeying();
    state.quizFilter = chip.dataset.filter || '';
    quizFilter.querySelectorAll('.filter-chip').forEach((c) => {
      c.setAttribute('aria-pressed', String(c === chip));
    });
    pickNextQuizLetter();
  });
});

/* =======================================================================
   7. MODE SWITCHER, TOP STRIP & SETTINGS SHEET CONTROLS
   ======================================================================= */
const keyerPanel = document.getElementById('keyerPanel');
const encodePanel = document.getElementById('encodePanel');
const quizPanel = document.getElementById('quizPanel');

document.querySelectorAll('.mode-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode;
    if (state.mode === mode) return;
    if (state.isPlayingEncode) stopEncodePlayback();

    // Each mode starts on a clean readout; the keyer gets its text back.
    if (state.mode === 'keyer') state.keyerText = state.decodedText;
    state.decodedText = mode === 'keyer' ? state.keyerText : '';
    state.mode = mode;
    state.currentCode = '';
    state.inspectLabel = '';
    resetGap();
    clearTreeHighlights();
    renderReadout();
    renderActiveMorsePills();

    document.querySelectorAll('.mode-btn').forEach((b) => {
      const active = b.dataset.mode === mode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });

    document.querySelector('.device').dataset.mode = mode;
    for (const [panel, m] of [[keyerPanel, 'keyer'], [encodePanel, 'encode'], [quizPanel, 'quiz']]) {
      panel.classList.toggle('is-off', mode !== m);
      panel.inert = mode !== m;
    }

    if (mode !== 'quiz') setTarget(null);
    if (mode !== 'encode') setGlossaryOpen(false);
    if (mode === 'encode') {
      renderEncodeChars(encodeInput.value, -1);
      updateScrollFades(presetRow);
    } else if (mode === 'quiz') {
      pickNextQuizLetter();
    }
    fitBoard();
  });
});

// Hex LED Grid Toggle
const toggleHexMask = document.getElementById('toggleHexMask');
function applyHexMask(on) {
  state.hexMaskOn = !!on;
  toggleHexMask.setAttribute('aria-pressed', String(state.hexMaskOn));
  const pcbMaskVal = state.hexMaskOn ? 'url(#hex-led-mask)' : 'none';
  document.getElementById('pcbActiveTracesCrisp').setAttribute('mask', pcbMaskVal);
  document.getElementById('pcbNodesCrispLayer').setAttribute('mask', pcbMaskVal);
  storeSet('morse-hex', state.hexMaskOn ? '1' : '0');
}
toggleHexMask.addEventListener('click', () => applyHexMask(!state.hexMaskOn));

// LED Glow Toggle
const toggleGlow = document.getElementById('toggleGlow');
function applyGlow(on) {
  state.glowOn = !!on;
  toggleGlow.setAttribute('aria-pressed', String(state.glowOn));
  const bloomDisp = state.glowOn ? '' : 'none';
  document.getElementById('pcbAmbientLayer').style.display = bloomDisp;
  document.getElementById('pcbActiveTracesBloom').style.display = bloomDisp;
  document.getElementById('pcbNodesBloomLayer').style.display = bloomDisp;
  document.getElementById('agentBloomLayer').style.display = bloomDisp;
  storeSet('morse-glow', state.glowOn ? '1' : '0');
}
toggleGlow.addEventListener('click', () => applyGlow(!state.glowOn));

// Sound Toggle (synced between top strip quick button and settings sheet)
const toggleSound = document.getElementById('toggleSound');
const btnQuickSound = document.getElementById('btnQuickSound');
function applySound(on) {
  state.soundOn = !!on;
  toggleSound.setAttribute('aria-pressed', String(state.soundOn));
  btnQuickSound.setAttribute('aria-pressed', String(state.soundOn));
  elStripLamp.classList.toggle('is-muted', !state.soundOn);
  AudioEngine.setEnabled(state.soundOn);
  storeSet('morse-sound', state.soundOn ? '1' : '0');
}
toggleSound.addEventListener('click', () => applySound(!state.soundOn));
btnQuickSound.addEventListener('click', () => applySound(!state.soundOn));

// Haptics toggle (only shown on devices that can buzz)
const toggleHaptics = document.getElementById('toggleHaptics');
toggleHaptics.hidden = !hapticsSupported();
function applyHaptics(on) {
  setHapticsEnabled(on);
  toggleHaptics.setAttribute('aria-pressed', String(!!on));
  storeSet('morse-haptics', on ? '1' : '0');
}
toggleHaptics.addEventListener('click', () => {
  const on = toggleHaptics.getAttribute('aria-pressed') !== 'true';
  applyHaptics(on);
  if (on) buzz(FEEL.success);
});

// Theme (Dark / Light)
const btnQuickTheme = document.getElementById('btnQuickTheme');
function syncThemeButtons() {
  const theme = document.documentElement.getAttribute('data-theme') || 'light';
  document.querySelectorAll('[data-theme-opt]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.themeOpt === theme));
  });
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#d9d9d4' : '#0e0e0d');
}

function applyTheme(theme) {
  const next = theme === 'light' ? 'light' : 'dark';
  const changed = document.documentElement.getAttribute('data-theme') !== next;
  document.documentElement.setAttribute('data-theme', next);
  storeSet('morse-theme', next);
  syncThemeButtons();
  if (changed) refreshLedColours(true);
}

document.querySelectorAll('[data-theme-opt]').forEach((b) => {
  b.addEventListener('click', () => applyTheme(b.dataset.themeOpt));
});
btnQuickTheme.addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') || 'light';
  applyTheme(cur === 'dark' ? 'light' : 'dark');
});

// Colour-blind safe palette
const btnPalette = document.getElementById('btnPalette');
function refreshLedColours(rebuild) {
  applyPalette(state.palette);
  if (rebuild) {
    rebuildBoard();
    agent.lastShapeKey = '';
    setAgentState('IDLE');
  }
}

function setPalette(name, rebuild = true) {
  state.palette = name === 'contrast' ? 'contrast' : 'classic';
  applyPalette(state.palette);
  document.documentElement.setAttribute('data-palette', state.palette);
  btnPalette.setAttribute('aria-pressed', String(state.palette === 'contrast'));
  storeSet('morse-palette', state.palette);
  if (rebuild) {
    rebuildBoard();
    agent.lastShapeKey = '';
    setAgentState('IDLE');
  }
}
btnPalette.addEventListener('click', () => {
  setPalette(state.palette === 'contrast' ? 'classic' : 'contrast');
});

// Speed: horizontal thumbwheel (drag, scroll wheel or arrow keys)
const WPM_MIN = 8;
const WPM_MAX = 26;
const WHEEL_STEP_PX = 14; // drag distance per wpm step
const wpmWheel = document.getElementById('wpmWheel');
const wpmTimingMeta = document.getElementById('wpmTimingMeta');
const settingsWpm = document.getElementById('settingsWpm');
let wheelRibOffset = 0;

function applyWpm(wpm) {
  const clamped = Math.max(WPM_MIN, Math.min(WPM_MAX, Math.round(Number(wpm)) || 14));
  state.wpm = clamped;
  settingsWpm.textContent = String(clamped);
  wpmWheel.setAttribute('aria-valuenow', String(clamped));
  wpmWheel.setAttribute('aria-valuetext', `${clamped} words per minute`);
  wpmTimingMeta.textContent = String(getTimings().dashThreshold);
  storeSet('morse-wpm', clamped);
}

function spinWheel(px) {
  wheelRibOffset += px;
  wpmWheel.style.setProperty('--rib', `${wheelRibOffset.toFixed(1)}px`);
}

function stepWpm(delta) {
  const before = state.wpm;
  applyWpm(state.wpm + delta);
  if (state.wpm !== before) {
    AudioEngine.playTick();
    buzz(FEEL.tick);
  } else if (!wpmWheel.classList.contains('at-limit')) {
    // End stop: one duller click and a firmer pulse, not one per pixel.
    AudioEngine.playTick(true);
    buzz(FEEL.limit);
    wpmWheel.classList.add('at-limit');
    setTimeout(() => wpmWheel.classList.remove('at-limit'), 160);
  }
}

{
  let dragX = null;
  let carry = 0;
  wpmWheel.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    dragX = e.clientX;
    carry = 0;
    wpmWheel.classList.add('is-dragging');
    try {
      wpmWheel.setPointerCapture(e.pointerId);
    } catch {
      /* ignore capture errors */
    }
  });
  wpmWheel.addEventListener('pointermove', (e) => {
    if (dragX === null) return;
    const dx = e.clientX - dragX;
    dragX = e.clientX;
    // Ribs stop moving at the ends so the wheel feels like it hits a stop.
    const atMin = state.wpm <= WPM_MIN && dx < 0;
    const atMax = state.wpm >= WPM_MAX && dx > 0;
    if (!atMin && !atMax) spinWheel(dx);
    carry += dx;
    while (Math.abs(carry) >= WHEEL_STEP_PX) {
      const dir = Math.sign(carry);
      stepWpm(dir);
      carry -= dir * WHEEL_STEP_PX;
    }
  });
  const end = () => {
    dragX = null;
    wpmWheel.classList.remove('is-dragging');
  };
  wpmWheel.addEventListener('pointerup', end);
  wpmWheel.addEventListener('pointercancel', end);

  let wheelCarry = 0;
  wpmWheel.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : -e.deltaY;
      wheelCarry += d;
      spinWheel(Math.max(-WHEEL_STEP_PX, Math.min(WHEEL_STEP_PX, d * 0.5)));
      while (Math.abs(wheelCarry) >= 30) {
        const dir = Math.sign(wheelCarry);
        stepWpm(dir);
        wheelCarry -= dir * 30;
      }
    },
    { passive: false }
  );

  wpmWheel.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 4, PageDown: -4 }[e.key];
    if (step) {
      spinWheel(step * WHEEL_STEP_PX);
      stepWpm(step);
    } else if (e.key === 'Home') {
      applyWpm(WPM_MIN);
    } else if (e.key === 'End') {
      applyWpm(WPM_MAX);
    } else {
      return;
    }
    // Keep the global keyer shortcuts (arrows = dash / dot) out of it.
    e.preventDefault();
    e.stopPropagation();
  });
}

// Settings sheet open/close
const btnSettings = document.getElementById('btnSettings');
const settingsSheet = document.getElementById('settingsSheet');
function setSettingsOpen(open) {
  settingsSheet.hidden = !open;
  btnSettings.setAttribute('aria-expanded', String(open));
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !settingsSheet.hidden) {
    setSettingsOpen(false);
    btnSettings.focus();
  }
});
btnSettings.addEventListener('click', () => {
  setSettingsOpen(settingsSheet.hidden);
});
document.addEventListener('pointerdown', (e) => {
  if (!settingsSheet.contains(e.target) && !btnSettings.contains(e.target)) setSettingsOpen(false);
});

// Readout Backspace & Space buttons. Backspace deletes one; holding it clears all.
function clearReadout() {
  state.decodedText = '';
  state.currentCode = '';
  state.codeGaps = [];
  state.inspectLabel = '';
  resetGap();
  clearTreeHighlights();
  renderReadout();
  renderActiveMorsePills();
}

bindTapHold(document.getElementById('btnBackspace'), handleBackspace, () => {
  if (!state.decodedText && !state.currentCode) return false;
  clearReadout();
});

document.getElementById('btnAddSpace').addEventListener('click', () => {
  if (state.currentCode) commitCurrentLetter();
  if (state.decodedText && !state.decodedText.endsWith(' ')) {
    state.decodedText += ' ';
    renderReadout();
  }
});

// The agent face blinks when tapped and opens the songbook: songs found, stats
// and easter eggs.
const btnAgentFace = document.getElementById('agentFaceBox');
const songbook = document.getElementById('songbook');
function renderSongbook() {
  const list = document.getElementById('songbookList');
  list.innerHTML = '';
  for (const key of Object.keys(HIDDEN_SONGS)) {
    const found = foundSongs.has(key);
    const row = document.createElement('li');
    row.className = `song-row${found ? ' found' : ''}`;
    const name = document.createElement('b');
    const note = document.createElement('span');
    name.textContent = found ? SONG_INFO[key].title : '???';
    note.textContent = found ? `code ${key} · ${SONG_INFO[key].vibe}` : 'hidden song: find its cheat code';
    row.append(name, note);
    list.appendChild(row);
  }
  document.getElementById('songbookCount').textContent = `${foundSongs.size} / ${Object.keys(HIDDEN_SONGS).length}`;
  document.getElementById('statBest').textContent = String(state.quizBest);
  document.getElementById('statLetters').textContent = String(Object.keys(quizStats).length);
  document.getElementById('statPlayed').textContent = String(songsPlayed);
}
function setSongbookOpen(open) {
  songbook.hidden = !open;
  btnAgentFace.setAttribute('aria-expanded', String(open));
  if (open) renderSongbook();
}
btnAgentFace.addEventListener('click', () => {
  triggerAgentBlink();
  setSongbookOpen(songbook.hidden);
});
document.addEventListener('pointerdown', (e) => {
  if (!songbook.hidden && !songbook.contains(e.target) && !btnAgentFace.contains(e.target)) setSongbookOpen(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !songbook.hidden) {
    setSongbookOpen(false);
    btnAgentFace.focus();
  }
});

/* =======================================================================
   8. SINGLE CLAMPED REQUESTANIMATIONFRAME PHYSICS LOOP (dt <= 0.05s)
   ======================================================================= */
let lastFrameTime = performance.now();

function animate(now) {
  const dt = Math.min((now - lastFrameTime) / 1000, 0.05);
  lastFrameTime = now;

  // 1. Live thumb-switch hold gauge & phase indicator (DOT -> DASH at 68% tick)
  if (state.isKeyDown) {
    const heldMs = now - state.keyDownAt;
    const { dashThreshold } = getTimings();
    const fillRatio =
      heldMs < dashThreshold
        ? (heldMs / dashThreshold) * 0.68
        : Math.min(1, 0.68 + ((heldMs - dashThreshold) / (dashThreshold * 0.65)) * 0.32);
    elKeyHoldFill.style.transform = `scaleX(${fillRatio.toFixed(4)})`;

    if (heldMs >= dashThreshold) {
      if (!thumbBtn.classList.contains('phase-dash')) {
        thumbBtn.classList.remove('phase-dot');
        thumbBtn.classList.add('phase-dash');
        elStripLamp.classList.add('is-tx-dash');
        txOn('-');
        buzz(FEEL.dashEdge);
      }
      if (state.pendingSym !== '-') {
        state.pendingSym = '-';
        showBranchPreview(state.currentCode, '-');
      }
    }
  }

  // 2. Auto-commit letter gap timer & GPU-accelerated progress bar
  if (state.letterGapActive && state.currentCode && !state.isKeyDown) {
    const elapsed = now - state.lastInputAt;
    const { letterGap } = getTimings();
    const ratio = Math.min(1, Math.max(0, elapsed) / letterGap);
    elGapFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
    if (elapsed >= letterGap) {
      commitCurrentLetter();
    }
  }

  // 3. Step all 26 LED Nodes + Root Antenna springs
  for (const id of Object.keys(nodePhys)) {
    const p = nodePhys[id];
    const sx = p.scaleX.step(dt);
    const sy = p.scaleY.step(dt);
    const g = Math.max(0, Math.min(1.25, p.glow.step(dt)));

    const tf = `scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
    p.bloomInner.setAttribute('transform', tf);
    p.crispInner.setAttribute('transform', tf);

    p.crispInner.setAttribute('opacity', Math.min(1, g).toFixed(3));
    p.bloomInner.setAttribute('opacity', Math.min(1, g * 0.92).toFixed(3));
    p.ambientCircle.setAttribute('opacity', (g * 0.24).toFixed(3));
  }

  // 4. Step all PCB Signal Trace springs
  for (const tid of Object.keys(tracePhys)) {
    const t = tracePhys[tid];
    const g = Math.max(0, Math.min(1, t.glow.step(dt)));
    t.crispEl.setAttribute('opacity', g.toFixed(3));
    t.bloomEl.setAttribute('opacity', (g * 0.85).toFixed(3));
  }

  // 5. Step the dot-matrix agent face (blinks, gaze, reactions)
  if (agent.mode !== 'IDLE') {
    agent.modeTimer -= dt;
    if (agent.modeTimer <= 0) {
      setAgentState('IDLE');
    }
  } else {
    agent.blinkCooldown -= dt;
    if (agent.blinkCooldown <= 0) {
      triggerAgentBlink();
      agent.blinkCooldown = 2.4 + Math.random() * 2.6;
    }
  }

  renderAgent(dt);

  requestAnimationFrame(animate);
}

/* =======================================================================
   9. BOARD LAYOUT — wide board on tablets/desktops, tall board on phones
   ======================================================================= */
const phoneBoard = window.matchMedia('(max-width: 560px)');
// The board shrinks to fit the screen height, but never below readable
// letters: past that the page scrolls instead.
const MIN_LABEL_PX = 10;

function fitBoard() {
  const svg = document.getElementById('pcbSvg');
  svg.style.maxHeight = '';
  const L = getLayout();
  if (!L) return;
  const svgHeight = svg.getBoundingClientRect().height;
  const deviceBottom = document.querySelector('.device').getBoundingClientRect().bottom + window.scrollY;
  const rest = deviceBottom - svgHeight;
  const padBottom = parseFloat(getComputedStyle(document.body).paddingBottom) || 12;
  const available = window.innerHeight - padBottom - rest;
  const minHeight = Math.min(svgHeight, (L.height * MIN_LABEL_PX) / L.labelSize);
  svg.style.maxHeight = `${Math.round(Math.max(available, minHeight))}px`;
}
window.addEventListener('resize', fitBoard);
if (document.fonts) document.fonts.ready.then(fitBoard);

function rebuildBoard() {
  buildPcbSvg(computeLayout(phoneBoard.matches ? 'portrait' : 'landscape'), inspectNode);
  fitBoard();
  if (state.currentCode) {
    highlightPathForCode(state.currentCode, true);
    showBranchPreview(state.currentCode);
  }
}

/* =======================================================================
   10. INITIALIZE
   ======================================================================= */
function init() {
  const savedTheme = storeGet('morse-theme');
  if (savedTheme === 'dark' || savedTheme === 'light') {
    document.documentElement.setAttribute('data-theme', savedTheme);
  }
  syncThemeButtons();

  if (storeGet('morse-palette') === 'contrast') setPalette('contrast', false);
  refreshLedColours(false);

  const savedWpm = storeGet('morse-wpm');
  applyWpm(savedWpm ? Number(savedWpm) : state.wpm);

  const savedSound = storeGet('morse-sound');
  applySound(savedSound === null ? true : savedSound !== '0');
  applyHaptics(storeGet('morse-haptics') !== '0');

  const savedGlow = storeGet('morse-glow');
  applyGlow(savedGlow === null ? true : savedGlow !== '0');

  const savedHex = storeGet('morse-hex');
  applyHexMask(savedHex === null ? true : savedHex !== '0');

  // Settings from the old three-way hint button carry over.
  const oldHint = storeGet('morse-quiz-hint');
  const hintOn = storeGet('morse-quiz-hint-on');
  state.quizHintOn = hintOn !== null ? hintOn === '1' : oldHint !== 'blind';
  const byEar = storeGet('morse-quiz-by-ear');
  setQuizEar(byEar !== null ? byEar === '1' : oldHint === 'ear', false);
  setQuizLevel(storeGet('morse-quiz-level') || 'easy', false);
  setQuizUnit(storeGet('morse-quiz-unit') || 'letters', false);

  const savedBest = Number(storeGet('morse-quiz-best'));
  if (Number.isFinite(savedBest) && savedBest > 0) state.quizBest = savedBest;

  setAgentState('IDLE');
  initPcbInteractions(inspectNode);
  rebuildBoard();
  phoneBoard.addEventListener('change', rebuildBoard);
  renderReadout();
  renderEncodeChars(encodeInput.value, -1);
  updateEncodeCount();
  lastFrameTime = performance.now();
  requestAnimationFrame(animate);

  // Subtle welcome pulse on the Root Antenna on boot
  setTimeout(() => {
    popNodeSpring('ROOT', 0.9);
    setTimeout(() => {
      if (!state.currentCode && !state.isKeyDown) {
        nodePhys.ROOT.glow.target = 0;
      }
    }, 520);
  }, 250);
}

init();

// Offline support and "Add to Home Screen" (production builds only, so the
// dev server never serves stale files).
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      /* offline support unavailable */
    });
  });
}

