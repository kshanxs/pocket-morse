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

function buzz(pattern) {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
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
const encodeLiveChars = document.getElementById('encodeLiveChars');
const encodeMorsePreview = document.getElementById('encodeMorsePreview');

function renderEncodePreview(text) {
  const morse = textToMorse(text);
  encodeMorsePreview.textContent = morse ? morse.replace(/\./g, '·').replace(/-/g, '—') : '';
}

function renderEncodeChars(text, activeIdx = -1) {
  encodeLiveChars.innerHTML = '';
  const clean = text.toUpperCase().replace(/[^A-Z ]/g, '');
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const span = document.createElement('span');
    span.className = 'encode-char';
    if (i < activeIdx) span.classList.add('done');
    if (i === activeIdx) span.classList.add('active');
    span.textContent = ch === ' ' ? '␣' : ch;
    encodeLiveChars.appendChild(span);
  }
  renderEncodePreview(clean);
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
  if (!raw) return;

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

encodeInput.addEventListener('input', () => {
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
btnCopyMorse.addEventListener('click', async () => {
  const morse = textToMorse(encodeInput.value);
  const label = 'Copy Morse';
  try {
    await navigator.clipboard.writeText(morse || '·');
    btnCopyMorse.textContent = 'Copied';
    btnCopyMorse.classList.add('copied');
  } catch {
    btnCopyMorse.textContent = 'Copy failed';
  }
  setTimeout(() => {
    btnCopyMorse.textContent = label;
    btnCopyMorse.classList.remove('copied');
  }, 1400);
});

document.querySelectorAll('[data-preset]').forEach((chip) => {
  chip.addEventListener('click', () => {
    encodeInput.value = chip.dataset.preset;
    renderEncodeChars(encodeInput.value, -1);
    startEncodePlayback();
  });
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
    if (mode === 'encode') {
      renderEncodeChars(encodeInput.value, -1);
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

// WPM Speed Slider
const wpmSlider = document.getElementById('wpmSlider');
const wpmValue = document.getElementById('wpmValue');
const wpmTimingMeta = document.getElementById('wpmTimingMeta');
const settingsWpm = document.getElementById('settingsWpm');

function applyWpm(wpm) {
  const clamped = Math.max(8, Math.min(26, Number(wpm) || 14));
  state.wpm = clamped;
  wpmSlider.value = String(clamped);
  wpmValue.textContent = `${clamped} wpm`;
  settingsWpm.textContent = String(clamped);
  wpmTimingMeta.textContent = `dash ${getTimings().dashThreshold} ms`;
  storeSet('morse-wpm', clamped);
}
wpmSlider.addEventListener('input', () => applyWpm(wpmSlider.value));

// Settings sheet open/close
const toolbar = document.querySelector('.floating-toolbar');
const btnSettings = document.getElementById('btnSettings');
const settingsSheet = document.getElementById('settingsSheet');
function setSettingsOpen(open) {
  toolbar.classList.toggle('settings-open', open);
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
  setSettingsOpen(!toolbar.classList.contains('settings-open'));
});
document.addEventListener('pointerdown', (e) => {
  if (!toolbar.contains(e.target)) setSettingsOpen(false);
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
const BOARD_MIN_SCALE = { portrait: 0.72, landscape: 0.6 };

function fitBoard() {
  const svg = document.getElementById('pcbSvg');
  svg.style.maxHeight = '';
  const L = getLayout();
  if (!L) return;
  const svgHeight = svg.getBoundingClientRect().height;
  const deviceBottom = document.querySelector('.device').getBoundingClientRect().bottom + window.scrollY;
  const rest = deviceBottom - svgHeight;
  const toolbarTop = toolbar.querySelector('.toolbar-main').getBoundingClientRect().top;
  const available = toolbarTop - 10 - rest;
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
