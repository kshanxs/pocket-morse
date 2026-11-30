/**
 * Pocket Morse: app entry point.
 * Wires together: tree data, PCB builder, keyer input, encode & quiz
 * modes, the agent face, the physics loop, settings persistence and controls.
 */
import {
  COLORS,
  NODE_BY_ID,
  NODE_BY_CODE,
  TREE_NODES,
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
import { agent, setAgentState, triggerAgentBlink, renderAgent } from './agent.js';
import { spawnBurst } from './fx.js';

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

// Haptics: vibrate() on Android. iOS Safari has no vibrate(), but toggling a
// native switch input gives a light haptic tick (iOS 18+), so touch devices
// without vibrate() use a hidden one.
const coarsePointer = window.matchMedia('(pointer: coarse)');
let iosHapticLabel = null;

function buzz(pattern) {
  try {
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
      return;
    }
    if (!coarsePointer.matches) return;
    if (!iosHapticLabel) {
      iosHapticLabel = document.createElement('label');
      iosHapticLabel.setAttribute('aria-hidden', 'true');
      iosHapticLabel.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.setAttribute('switch', '');
      input.tabIndex = -1;
      iosHapticLabel.appendChild(input);
      document.body.appendChild(iosHapticLabel);
    }
    iosHapticLabel.click();
  } catch {
    /* haptics unavailable */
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
  inspectLabel: '',
  isKeyDown: false,
  keyDownAt: 0,
  pendingSym: '.',
  lastInputAt: 0,
  letterGapActive: false,

  // Encode playback state
  isPlayingEncode: false,
  encodeRunId: 0,

  // Inspect playback state
  inspectRunId: 0,

  // Quiz state
  quizTarget: 'A',
  quizFilter: '',
  quizBlind: false,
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
  return !state.currentCode && !state.isPlayingEncode;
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

function renderReadout() {
  const pendingNode = state.currentCode ? NODE_BY_CODE[state.currentCode] : null;
  if (!state.decodedText && !pendingNode) {
    elReadout.innerHTML =
      '<span class="readout-placeholder">Key or tap a letter</span><span class="led-cursor"></span>';
    return;
  }
  const safe = escapeHtml(state.decodedText);
  const pendingHtml = pendingNode
    ? `<span class="readout-pending" aria-hidden="true">${pendingNode.id}</span>`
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
function inputSymbol(sym) {
  if (state.isPlayingEncode) stopEncodePlayback();
  state.inspectLabel = '';
  state.inspectRunId++;

  const nextCode = state.currentCode + sym;
  const matchedNode = NODE_BY_CODE[nextCode];

  if (!matchedNode || nextCode.length > 4) {
    state.currentCode = '';
    resetGap();
    clearTreeHighlights();
    setAgentState('ERROR');
    AudioEngine.playChime(false);
    buzz([24, 30, 24]);
    renderReadout();
    renderActiveMorsePills();
    return;
  }

  state.currentCode = nextCode;
  state.lastInputAt = performance.now();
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
  const node = NODE_BY_CODE[code];

  state.currentCode = '';
  resetGap();
  renderActiveMorsePills();

  if (!node) {
    clearTreeHighlights();
    setAgentState('ERROR');
    renderReadout();
    return;
  }

  clearPreview();
  if (state.mode === 'quiz') {
    handleQuizSubmission(node.id, code);
  } else {
    state.decodedText += node.id;
    renderReadout();
    shimmerCommitPath(code, isIdle);
    setAgentState('DECODED', { duration: 0.9 });
    burstAtReadout();
  }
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
  buzz(10);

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

  const { dashThreshold } = getTimings();
  const sym = heldMs >= dashThreshold ? '-' : '.';
  inputSymbol(sym);
}

thumbBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  try {
    thumbBtn.setPointerCapture(e.pointerId);
  } catch {
    /* ignore capture errors */
  }
  handleKeyerDown();
});
thumbBtn.addEventListener('pointerup', (e) => {
  e.preventDefault();
  handleKeyerUp();
});
thumbBtn.addEventListener('pointercancel', () => handleKeyerUp());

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
  buzz(sym === '.' ? 12 : 26);
  inputSymbol(sym);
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
    state.decodedText = state.decodedText.slice(0, -1);
    renderReadout();
  }
}

// Keyboard controls (Space = key, G or Left = dash, H or Right = dot, Backspace = delete)
window.addEventListener('keydown', (e) => {
  const active = document.activeElement;
  if (active && active.tagName === 'INPUT') return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === 'Space') {
    if (active && active.tagName === 'BUTTON' && active !== thumbBtn) return;
    e.preventDefault();
    if (!e.repeat) handleKeyerDown();
  } else if (e.code === 'KeyH' || e.code === 'ArrowRight') {
    e.preventDefault();
    if (!e.repeat) tapPaddle('.', btnDotPaddle);
  } else if (e.code === 'KeyG' || e.code === 'ArrowLeft') {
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
const encodeInput = document.getElementById('encodeInput');
const btnPlayEncode = document.getElementById('btnPlayEncode');
const playEncodeLabel = document.getElementById('playEncodeLabel');
const encodeTape = document.getElementById('encodeTape');

const ENCODE_MAX = Number(encodeInput.maxLength) || 32;
const encodeCount = document.getElementById('encodeCount');
let encodeNoteTimer = 0;

function updateEncodeCount() {
  if (encodeCount.classList.contains('is-note')) return;
  const n = encodeInput.value.length;
  encodeCount.textContent = `${n}/${ENCODE_MAX}`;
  encodeCount.classList.toggle('is-full', n >= ENCODE_MAX);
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
function fitEncodeTape() {
  encodeTape.classList.remove('is-compact');
  if (encodeTape.scrollWidth > encodeTape.clientWidth + 1) encodeTape.classList.add('is-compact');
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

// Draw the message as a tape of letter cells. `activeIdx` is the letter
// being played (cells before it are done); -1 = not playing.
function renderEncodeChars(text, activeIdx = -1) {
  const clean = text.toUpperCase().replace(/[^A-Z ]/g, '');
  encodeTape.innerHTML = '';
  encodeTape.setAttribute('aria-label', clean.trim() ? `Morse: ${textToMorse(clean)}` : 'Morse code preview, empty');
  if (!clean.trim()) {
    const empty = document.createElement('span');
    empty.className = 'tape-empty';
    empty.textContent = 'type a message to see its morse';
    encodeTape.appendChild(empty);
    fitEncodeTape();
    return;
  }
  let activeCell = null;
  const wasCompact = encodeTape.classList.contains('is-compact');
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const cell = document.createElement('span');
    if (ch === ' ') {
      cell.className = 'tape-cell tape-gap';
      cell.textContent = '/';
    } else {
      cell.className = 'tape-cell';
      const letter = document.createElement('b');
      letter.textContent = ch;
      const syms = document.createElement('span');
      syms.className = 'tape-syms';
      appendSymbolChips(syms, NODE_BY_ID[ch].code);
      cell.append(letter, syms);
    }
    if (activeIdx >= 0 && i < activeIdx) cell.classList.add('done');
    if (i === activeIdx) {
      cell.classList.add('active');
      activeCell = cell;
    }
    encodeTape.appendChild(cell);
  }
  // Re-measure only when the message changes, not on every played letter.
  if (activeIdx < 0) fitEncodeTape();
  else encodeTape.classList.toggle('is-compact', wasCompact);

  // Keep the playing letter in view without scrolling the page.
  if (activeCell) {
    const left = activeCell.offsetLeft; // tape is position: relative
    const right = left + activeCell.offsetWidth;
    if (left < encodeTape.scrollLeft + 8) encodeTape.scrollLeft = left - 8;
    else if (right > encodeTape.scrollLeft + encodeTape.clientWidth - 8) {
      encodeTape.scrollLeft = right - encodeTape.clientWidth + 8;
    }
  } else if (activeIdx < 0) {
    encodeTape.scrollLeft = 0;
  }
  updateTapeFades();
}

function stopEncodePlayback() {
  state.encodeRunId++;
  state.isPlayingEncode = false;
  AudioEngine.stopTone();
  btnPlayEncode.classList.remove('stop-mode');
  playEncodeLabel.textContent = 'Play';
  state.inspectLabel = '';
  renderActiveMorsePills();
  clearTreeHighlights();
  renderEncodeChars(encodeInput.value, -1);
}

async function startEncodePlayback() {
  const raw = encodeInput.value.toUpperCase().replace(/[^A-Z ]/g, '').trim();
  if (!raw) {
    flashEncodeNote('type a message first');
    encodeInput.focus();
    return;
  }

  stopEncodePlayback();
  state.currentCode = '';
  state.letterGapActive = false;
  state.isPlayingEncode = true;
  const runId = ++state.encodeRunId;

  btnPlayEncode.classList.add('stop-mode');
  playEncodeLabel.textContent = 'Stop';
  state.decodedText = '';
  renderReadout();

  for (let idx = 0; idx < raw.length; idx++) {
    if (state.encodeRunId !== runId) return;
    const ch = raw[idx];
    renderEncodeChars(raw, idx);

    if (ch === ' ') {
      clearTreeHighlights();
      state.decodedText += ' ';
      renderReadout();
      await sleep(getTimings().playWordGap);
      continue;
    }

    const node = NODE_BY_ID[ch];
    if (!node) continue;

    state.inspectLabel = `${node.id}  ${codeToMorse(node.code)}`;
    renderActiveMorsePills();

    let prefix = '';
    for (let s = 0; s < node.code.length; s++) {
      if (state.encodeRunId !== runId) return;
      const sym = node.code[s];
      prefix += sym;
      const { playDot, playDash, playIntraGap } = getTimings();
      const dur = sym === '.' ? playDot : playDash;

      highlightPathForCode(prefix, true);
      AudioEngine.playBeep(dur, 680);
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
    btnPlayEncode.classList.remove('stop-mode');
    playEncodeLabel.textContent = 'Play';
    state.inspectLabel = '';
    renderActiveMorsePills();
  }
}

btnPlayEncode.addEventListener('click', () => {
  if (state.isPlayingEncode) {
    stopEncodePlayback();
  } else {
    startEncodePlayback();
  }
});

// Only letters and single spaces are kept; anything else is dropped with a
// short note in the counter, so the field never silently ignores a key.
encodeInput.addEventListener('beforeinput', (e) => {
  if (!e.inputType.startsWith('insert')) return;
  const selected = encodeInput.selectionEnd - encodeInput.selectionStart;
  if (encodeInput.value.length - selected >= ENCODE_MAX) flashEncodeNote(`${ENCODE_MAX} letters max`);
});
encodeInput.addEventListener('input', () => {
  const v = encodeInput.value;
  const cleaned = v.replace(/[^a-zA-Z ]/g, '').replace(/ {2,}/g, ' ').replace(/^ /, '');
  if (cleaned !== v) {
    const caret = Math.max(0, (encodeInput.selectionStart ?? cleaned.length) - (v.length - cleaned.length));
    encodeInput.value = cleaned;
    encodeInput.setSelectionRange(caret, caret);
    flashEncodeNote(/[^a-zA-Z ]/.test(v) ? 'letters a–z only' : '');
  }
  updateEncodeCount();
  if (!state.isPlayingEncode) renderEncodeChars(encodeInput.value, -1);
});

encodeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    if (state.isPlayingEncode) stopEncodePlayback();
    else startEncodePlayback();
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
    // Say what it means; hover titles do not exist on touch screens.
    const meaning = chip.dataset.meaning;
    if (meaning && meaning.toLowerCase() !== chip.dataset.preset.toLowerCase()) flashEncodeNote(meaning, 'ok');
    else updateEncodeCount();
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
  name.textContent = word;
  const pill = document.createElement('span');
  pill.className = 'glossary-pill';
  pill.setAttribute('aria-hidden', 'true');
  [...word].forEach((ch, i) => {
    if (i) pill.appendChild(Object.assign(document.createElement('i'), { className: 'glossary-sep' }));
    appendSymbolChips(pill, NODE_BY_ID[ch].code);
  });
  const meaning = document.createElement('span');
  meaning.className = 'glossary-meaning';
  meaning.textContent = chip.dataset.meaning || 'plain word';
  row.append(name, pill, meaning);
  row.setAttribute('aria-label', `${word}: ${meaning.textContent}. Play it.`);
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

const FILTER_SETS = {
  '': null,
  ETAOINSRHD: 'ETAOINSRHD',
  ETIANM: 'ETIANM',
  BCFJLPQVXYZ: 'BCFJLPQVXYZ'
};

function quizPool() {
  const set = FILTER_SETS[state.quizFilter];
  if (!set) return TREE_NODES.map((n) => n.id);
  const pool = TREE_NODES.filter((n) => set.includes(n.id)).map((n) => n.id);
  return pool.length ? pool : TREE_NODES.map((n) => n.id);
}

function pickNextQuizLetter() {
  const letters = quizPool();
  let next = state.quizTarget;
  while (next === state.quizTarget && letters.length > 1) {
    next = letters[Math.floor(Math.random() * letters.length)];
  }
  state.quizTarget = next;
  elQuizTarget.classList.remove('pop');
  void elQuizTarget.offsetWidth;
  elQuizTarget.classList.add('pop');
  updateQuizUI('Key this letter');
}

function renderQuizHint(code) {
  elQuizHint.innerHTML = '';
  elQuizHint.classList.toggle('is-hidden-hint', state.quizBlind);
  if (state.quizBlind) {
    elQuizHint.textContent = 'Hint hidden — tap letter to hear';
    return;
  }
  appendSymbolChips(elQuizHint, code, false);
}

function updateQuizUI(promptMsg, tone = '') {
  const node = NODE_BY_ID[state.quizTarget];
  elQuizTarget.textContent = state.quizTarget;
  elQuizPrompt.textContent = promptMsg;
  elQuizPrompt.classList.toggle('success', tone === 'success');
  elQuizPrompt.classList.toggle('fail', tone === 'fail');
  renderQuizHint(node.code);
  btnToggleHint.textContent = state.quizBlind ? 'Show hint' : 'Hide hint';
  btnToggleHint.setAttribute('aria-pressed', String(state.quizBlind));
  elQuizStreak.textContent = String(state.quizStreak);
  elQuizStreak.classList.toggle('is-hot', state.quizStreak > 0);
  elQuizBest.textContent = String(state.quizBest);
  // Show the precision beacon reticle on the board unless the hint is hidden
  setTarget(state.mode === 'quiz' && !state.quizBlind ? state.quizTarget : null);
  elQuizAcc.textContent =
    state.quizTotal === 0 ? '–' : `${Math.round((state.quizCorrect / state.quizTotal) * 100)}%`;
}

function handleQuizSubmission(letter, code) {
  state.quizTotal++;
  if (letter === state.quizTarget) {
    state.quizCorrect++;
    state.quizStreak++;
    if (state.quizStreak > state.quizBest) {
      state.quizBest = state.quizStreak;
      storeSet('morse-quiz-best', state.quizBest);
    }
    state.decodedText += letter;
    renderReadout();
    shimmerCommitPath(code, isIdle);
    setAgentState('DECODED', { duration: 0.9 });
    AudioEngine.playChime(true);
    buzz([14, 28, 14]);
    burstAtReadout();
    updateQuizUI(`Correct — ${letter}`, 'success');
    setTimeout(() => {
      if (state.mode === 'quiz') pickNextQuizLetter();
    }, 680);
  } else {
    state.quizStreak = 0;
    clearTreeHighlights();
    setAgentState('ERROR', { duration: 0.95 });
    AudioEngine.playChime(false);
    buzz([30, 30, 30]);
    renderReadout();
    updateQuizUI(`Keyed ${letter} — try ${state.quizTarget} again`, 'fail');
  }
}

elQuizTarget.addEventListener('click', () => {
  const node = NODE_BY_ID[state.quizTarget];
  if (node) inspectNode(node, { audioOnly: state.quizBlind });
});

btnToggleHint.addEventListener('click', () => {
  state.quizBlind = !state.quizBlind;
  updateQuizUI(elQuizPrompt.textContent);
});

btnSkipQuiz.addEventListener('click', () => {
  state.currentCode = '';
  resetGap();
  clearTreeHighlights();
  renderReadout();
  renderActiveMorsePills();
  pickNextQuizLetter();
});

quizFilter.querySelectorAll('.filter-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    state.quizFilter = chip.dataset.filter || '';
    quizFilter.querySelectorAll('.filter-chip').forEach((c) => {
      c.classList.toggle('active', c === chip);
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
  document.getElementById('agentAmbient').style.display = bloomDisp;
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

// Theme (Dark / Light)
const btnQuickTheme = document.getElementById('btnQuickTheme');
function syncThemeButtons() {
  const theme = document.documentElement.getAttribute('data-theme') || 'light';
  document.querySelectorAll('[data-theme-opt]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.themeOpt === theme));
  });
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#e7e7e3' : '#0e0e0d');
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
    buzz(6);
  } else if (!wpmWheel.classList.contains('at-limit')) {
    // End stop: one duller click and a firmer pulse, not one per pixel.
    AudioEngine.playTick(true);
    buzz(18);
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

// Readout Backspace, Space & Clear Buttons
document.getElementById('btnBackspace').addEventListener('click', handleBackspace);

document.getElementById('btnAddSpace').addEventListener('click', () => {
  if (state.currentCode) commitCurrentLetter();
  if (state.decodedText && !state.decodedText.endsWith(' ')) {
    state.decodedText += ' ';
    renderReadout();
  }
});

document.getElementById('btnClearReadout').addEventListener('click', () => {
  state.decodedText = '';
  state.currentCode = '';
  state.inspectLabel = '';
  resetGap();
  clearTreeHighlights();
  renderReadout();
  renderActiveMorsePills();
});

document.getElementById('agentFaceBox').addEventListener('click', () => {
  triggerAgentBlink();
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
        buzz(16);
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
    const ratio = Math.min(1, elapsed / letterGap);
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
const BOARD_MIN_SCALE = { portrait: 0.52, landscape: 0.6 }; // smallest the board may shrink to fit the screen

function fitBoard() {
  const svg = document.getElementById('pcbSvg');
  svg.style.maxHeight = '';
  const L = getLayout();
  if (!L) return;
  const svgHeight = svg.getBoundingClientRect().height;
  const deviceBottom = document.querySelector('.device').getBoundingClientRect().bottom + window.scrollY;
  const rest = deviceBottom - svgHeight;
  const available = window.innerHeight - 12 - rest;
  const minHeight = svgHeight * (BOARD_MIN_SCALE[L.mode] || 0.72);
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

  const savedGlow = storeGet('morse-glow');
  applyGlow(savedGlow === null ? true : savedGlow !== '0');

  const savedHex = storeGet('morse-hex');
  applyHexMask(savedHex === null ? true : savedHex !== '0');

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
