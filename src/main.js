/**
 * Pocket Morse: app entry point.
 * Wires together: tree data, PCB builder, keyer input, encode & quiz
 * modes, the agent face, the physics loop and the toolbar controls.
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
import {
  agent,
  setAgentState,
  triggerAgentBlink,
  renderAgentEyesGeometry
} from './agent.js';
import { spawnBurst } from './fx.js';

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
  pendingSym: '.', // what the held key would give right now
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
  const dotUnit = Math.round(1200 / state.wpm); // ms (e.g. 14 WPM -> ~86ms)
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

function renderReadout() {
  if (!state.decodedText) {
    elReadout.innerHTML =
      '<span class="readout-placeholder">Key or tap a letter</span><span class="led-cursor"></span>';
  } else {
    const safe = state.decodedText.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    elReadout.innerHTML = `<span>${safe}</span><span class="led-cursor"></span>`;
    elReadout.scrollLeft = elReadout.scrollWidth;
  }
}

function resetGap() {
  state.letterGapActive = false;
  elGapFill.style.width = '0%';
  elGapFill.classList.remove('leaf');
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

  const chars = [...state.currentCode];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const chip = document.createElement('span');
    chip.className = `sym-chip ${ch === '.' ? 'dot' : 'dash'}`;
    chip.textContent = ch === '.' ? '·' : '—';
    // Animate only the most recent chip
    if (i === chars.length - 1) chip.classList.add('fresh');
    elMorsePills.appendChild(chip);
  }

  // What one more dot / dash would give, or that this letter is a dead end
  if (state.currentCode) {
    const { dot, dash } = childrenOf(state.currentCode);
    if (!dot && !dash) {
      const end = document.createElement('span');
      end.className = 'end-chip';
      end.textContent = 'end';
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
    // Invalid Morse sequence -> ERROR reaction
    state.currentCode = '';
    resetGap();
    clearTreeHighlights();
    setAgentState('ERROR');
    AudioEngine.playChime(false);
    renderActiveMorsePills();
    return;
  }

  state.currentCode = nextCode;
  state.lastInputAt = performance.now();
  state.letterGapActive = true;

  highlightPathForCode(state.currentCode, true);
  showBranchPreview(state.currentCode);
  elGapFill.classList.toggle('leaf', isLeaf(state.currentCode));
  renderActiveMorsePills();

  // Micro-LED Agent looks toward the active branch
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
  AudioEngine.startTone(680);

  // Light the path so far (or just the antenna) and preview where a dot
  // would land; the animation loop switches the preview to the dash child
  // once the hold passes the dash threshold.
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
  AudioEngine.stopTone();

  const { dashThreshold } = getTimings();
  const sym = heldMs >= dashThreshold ? '-' : '.';
  inputSymbol(sym);
}

// Pointer events for reliable touch + mouse hold on the thumb button
thumbBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  try {
    thumbBtn.setPointerCapture(e.pointerId);
  } catch {}
  handleKeyerDown();
});
thumbBtn.addEventListener('pointerup', (e) => {
  e.preventDefault();
  handleKeyerUp();
});
thumbBtn.addEventListener('pointercancel', () => handleKeyerUp());

// Quick-tap paddles
const btnDotPaddle = document.getElementById('btnDotPaddle');
const btnDashPaddle = document.getElementById('btnDashPaddle');

function tapPaddle(sym, btnEl) {
  const { playDot, playDash } = getTimings();
  btnEl.classList.add('pressed');
  setTimeout(() => btnEl.classList.remove('pressed'), 130);
  AudioEngine.playBeep(sym === '.' ? playDot : playDash, 680);
  inputSymbol(sym);
}

btnDotPaddle.addEventListener('click', () => tapPaddle('.', btnDotPaddle));
btnDashPaddle.addEventListener('click', () => tapPaddle('-', btnDashPaddle));

// Keyboard controls (Space = key, G or Left = dash, H or Right = dot)
window.addEventListener('keydown', (e) => {
  const active = document.activeElement;
  if (active && active.tagName === 'INPUT') return;
  if (e.metaKey || e.ctrlKey || e.altKey) return; // leave browser shortcuts alone
  if (e.code === 'Space') {
    e.preventDefault();
    if (!e.repeat) handleKeyerDown();
  } else if (e.code === 'KeyH' || e.code === 'ArrowRight') {
    e.preventDefault();
    if (!e.repeat) tapPaddle('.', btnDotPaddle);
  } else if (e.code === 'KeyG' || e.code === 'ArrowLeft') {
    e.preventDefault();
    if (!e.repeat) tapPaddle('-', btnDashPaddle);
  } else if (e.code === 'Backspace') {
    if (state.decodedText.length > 0) {
      state.decodedText = state.decodedText.slice(0, -1);
      renderReadout();
    }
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

// Unlock the Web Audio context on the very first user gesture (iOS/Android)
['touchstart', 'pointerdown', 'keydown'].forEach((gestureEvent) => {
  const unlockOnce = () => {
    AudioEngine.unlock();
    window.removeEventListener(gestureEvent, unlockOnce);
  };
  window.addEventListener(gestureEvent, unlockOnce, { passive: true });
});

/* =======================================================================
   4. CLICK-TO-INSPECT ANY OF THE 26 LETTER NODES
   ======================================================================= */
async function inspectNode(node) {
  if (state.isPlayingEncode) stopEncodePlayback();
  state.currentCode = '';
  resetGap();

  const runId = ++state.inspectRunId;
  const pretty = codeToMorse(node.code);
  state.inspectLabel = `${node.id}  ${pretty}`;
  renderActiveMorsePills();

  const { playDot, playDash, playIntraGap } = getTimings();
  let prefix = '';

  for (let i = 0; i < node.code.length; i++) {
    if (state.inspectRunId !== runId) return;
    const sym = node.code[i];
    prefix += sym;
    const dur = sym === '.' ? playDot : playDash;

    highlightPathForCode(prefix, true);
    AudioEngine.playBeep(dur, 680);
    setAgentState('KEYING', {
      color: sym === '.' ? COLORS.dot : COLORS.dash,
      gazeX: sym === '.' ? 2.2 : -2.2,
      duration: 0.6
    });

    await sleep(dur + playIntraGap);
  }

  if (state.inspectRunId !== runId) return;
  shimmerCommitPath(node.code, () => state.inspectRunId === runId && isIdle());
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

// "Copy Morse" — copies the pattern of the current input text
const btnCopyMorse = document.getElementById('btnCopyMorse');
btnCopyMorse.addEventListener('click', async () => {
  const morse = textToMorse(encodeInput.value);
  const label = btnCopyMorse.textContent;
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
  AEIO: 'AEIO',
  TUN: 'TUN',
  PQXZ: 'PQXZ'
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
  while (next === state.quizTarget) {
    next = letters[Math.floor(Math.random() * letters.length)];
  }
  state.quizTarget = next;
  // Pop animation on the target badge
  elQuizTarget.classList.remove('pop');
  void elQuizTarget.offsetWidth; // reflow to restart the keyframe
  elQuizTarget.classList.add('pop');
  updateQuizUI('Key this letter');
}

function updateQuizUI(promptMsg, tone = '') {
  const node = NODE_BY_ID[state.quizTarget];
  elQuizTarget.textContent = state.quizTarget;
  elQuizPrompt.textContent = promptMsg;
  elQuizPrompt.classList.toggle('success', tone === 'success');
  elQuizPrompt.classList.toggle('fail', tone === 'fail');
  elQuizHint.textContent = state.quizBlind ? 'Hint hidden' : codeToMorse(node.code);
  elQuizHint.classList.toggle('is-hidden-hint', state.quizBlind);
  btnToggleHint.textContent = state.quizBlind ? 'Show hint' : 'Hide hint';
  btnToggleHint.setAttribute('aria-pressed', String(state.quizBlind));
  elQuizStreak.textContent = String(state.quizStreak);
  elQuizBest.textContent = String(state.quizBest);
  // Glow the target letter on the board, unless the hint is hidden
  // (its position would give the code away)
  setTarget(state.mode === 'quiz' && !state.quizBlind ? state.quizTarget : null);
  elQuizAcc.textContent =
    state.quizTotal === 0 ? '–' : `${Math.round((state.quizCorrect / state.quizTotal) * 100)}%`;
}

function handleQuizSubmission(letter, code) {
  state.quizTotal++;
  if (letter === state.quizTarget) {
    state.quizCorrect++;
    state.quizStreak++;
    state.quizBest = Math.max(state.quizBest, state.quizStreak);
    state.decodedText += letter;
    renderReadout();
    shimmerCommitPath(code, isIdle);
    setAgentState('DECODED', { duration: 0.9 });
    AudioEngine.playChime(true);
    burstAtReadout();
    updateQuizUI(`Correct, that was ${letter}`, 'success');
    setTimeout(() => {
      if (state.mode === 'quiz') pickNextQuizLetter();
    }, 720);
  } else {
    state.quizStreak = 0;
    clearTreeHighlights();
    setAgentState('ERROR', { duration: 0.95 });
    AudioEngine.playChime(false);
    updateQuizUI(`You keyed ${letter}. Try ${state.quizTarget} again`, 'fail');
  }
}

btnToggleHint.addEventListener('click', () => {
  state.quizBlind = !state.quizBlind;
  updateQuizUI(elQuizPrompt.textContent);
});

btnSkipQuiz.addEventListener('click', () => {
  state.currentCode = '';
  resetGap();
  clearTreeHighlights();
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
   7. MODE SWITCHER & FLOATING TOOLBAR CONTROLS
   ======================================================================= */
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
    renderActiveMorsePills();

    document.querySelectorAll('.mode-btn').forEach((b) => {
      const active = b.dataset.mode === mode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });

    document.querySelector('.device').dataset.mode = mode;
    encodePanel.classList.toggle('is-hidden', mode !== 'encode');
    quizPanel.classList.toggle('is-hidden', mode !== 'quiz');

    if (mode !== 'quiz') setTarget(null);
    if (mode === 'encode') {
      renderEncodeChars(encodeInput.value, -1);
    } else if (mode === 'quiz') {
      pickNextQuizLetter();
    }
    fitBoard();
  });
});

// Hex Mask Toggle
const toggleHexMask = document.getElementById('toggleHexMask');
toggleHexMask.addEventListener('click', () => {
  state.hexMaskOn = !state.hexMaskOn;
  toggleHexMask.classList.toggle('on', state.hexMaskOn);
  toggleHexMask.setAttribute('aria-pressed', String(state.hexMaskOn));

  const pcbMaskVal = state.hexMaskOn ? 'url(#hex-led-mask)' : 'none';
  const agentMaskVal = state.hexMaskOn ? 'url(#hex-agent-mask)' : 'none';

  document.getElementById('pcbActiveTracesCrisp').setAttribute('mask', pcbMaskVal);
  document.getElementById('pcbNodesCrispLayer').setAttribute('mask', pcbMaskVal);
  document.getElementById('agentCrispLayer').setAttribute('mask', agentMaskVal);
});

// Glow Toggle
const toggleGlow = document.getElementById('toggleGlow');
toggleGlow.addEventListener('click', () => {
  state.glowOn = !state.glowOn;
  toggleGlow.classList.toggle('on', state.glowOn);
  toggleGlow.setAttribute('aria-pressed', String(state.glowOn));

  const bloomDisp = state.glowOn ? '' : 'none';
  document.getElementById('pcbAmbientLayer').style.display = bloomDisp;
  document.getElementById('pcbActiveTracesBloom').style.display = bloomDisp;
  document.getElementById('pcbNodesBloomLayer').style.display = bloomDisp;
  document.getElementById('agentBloomLayer').style.display = bloomDisp;
  document.getElementById('agentAmbient').style.display = bloomDisp;
});

// Sound Toggle
const toggleSound = document.getElementById('toggleSound');
toggleSound.addEventListener('click', () => {
  state.soundOn = !state.soundOn;
  toggleSound.classList.toggle('on', state.soundOn);
  toggleSound.setAttribute('aria-pressed', String(state.soundOn));
  AudioEngine.setEnabled(state.soundOn);
});

// Theme (dark / light) and look (Instrument / Synth). Both are pure CSS:
// html[data-theme] x html[data-design] pick the token set in main.css.
const TINTS = ['paper', 'butter', 'apricot', 'rose', 'sky', 'mint', 'lilac'];

/** The page colour as hex, for the browser's theme-color (the CSS may use oklch). */
function pageColourHex() {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const ctx = c.getContext('2d');
    ctx.fillStyle = getComputedStyle(document.body).backgroundColor;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  } catch {
    return '#0e0e10';
  }
}
function syncLookButtons() {
  const root = document.documentElement;
  document.querySelectorAll('[data-theme-opt]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.themeOpt === root.dataset.theme));
  });
  document.querySelectorAll('[data-design-opt]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.designOpt === root.dataset.design));
  });
  document.querySelectorAll('[data-tint-opt]').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.tintOpt === root.dataset.tint));
  });
  // Tints only apply to the light theme
  document.getElementById('tintRow').hidden = root.dataset.theme !== 'light';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', pageColourHex());
}
function applyTint(tint) {
  if (!TINTS.includes(tint)) return;
  document.documentElement.setAttribute('data-tint', tint);
  try {
    localStorage.setItem('morse-tint', tint);
  } catch {}
  syncLookButtons();
}
document.querySelectorAll('[data-tint-opt]').forEach((b) => {
  b.addEventListener('click', () => applyTint(b.dataset.tintOpt));
});
function applyTheme(theme) {
  const changed = document.documentElement.getAttribute('data-theme') !== theme;
  document.documentElement.setAttribute('data-theme', theme);
  try {
    localStorage.setItem('morse-theme', theme);
  } catch {}
  syncLookButtons();
  // LEDs use deeper colours on the light display, so redraw the board
  if (changed) refreshLedColours(true);
}
function applyDesign(design) {
  document.documentElement.setAttribute('data-design', design);
  try {
    localStorage.setItem('morse-design', design);
  } catch {}
  syncLookButtons();
  fitBoard();
}
document.querySelectorAll('[data-theme-opt]').forEach((b) => {
  b.addEventListener('click', () => applyTheme(b.dataset.themeOpt));
});
document.querySelectorAll('[data-design-opt]').forEach((b) => {
  b.addEventListener('click', () => applyDesign(b.dataset.designOpt));
});

// Colour-blind safe palette (rebuilds the board with the new LED colours)
const btnPalette = document.getElementById('btnPalette');
/** Apply the LED colours for the current palette and theme. */
function refreshLedColours(rebuild) {
  applyPalette(state.palette, document.documentElement.getAttribute('data-theme'));
  if (rebuild) {
    rebuildBoard();
    agent.lastShapeKey = '';
    setAgentState('IDLE');
  }
}
function setPalette(name, rebuild = true) {
  state.palette = name === 'contrast' ? 'contrast' : 'classic';
  applyPalette(state.palette, document.documentElement.getAttribute('data-theme'));
  document.documentElement.setAttribute('data-palette', state.palette);
  btnPalette.setAttribute('aria-pressed', String(state.palette === 'contrast'));
  btnPalette.classList.toggle('on', state.palette === 'contrast');
  try {
    localStorage.setItem('morse-palette', state.palette);
  } catch {}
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
wpmSlider.addEventListener('input', () => {
  state.wpm = Number(wpmSlider.value);
  wpmValue.textContent = `${state.wpm} wpm`;
  document.getElementById('settingsWpm').textContent = String(state.wpm);
});

// Settings sheet: opens above the toolbar, closes on an outside tap or Escape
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

// Readout Space & Clear Buttons
document.getElementById('btnAddSpace').addEventListener('click', () => {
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

// Clicking the Agent face triggers a manual playful blink
document.getElementById('agentFaceBox').addEventListener('click', () => {
  triggerAgentBlink();
});

/* =======================================================================
   8. SINGLE CLAMPED REQUESTANIMATIONFRAME PHYSICS LOOP (dt <= 0.05s)
   ======================================================================= */
const elAgentLeftBloom = document.getElementById('agentLeftBloom');
const elAgentRightBloom = document.getElementById('agentRightBloom');
const elAgentLeftCrisp = document.getElementById('agentLeftCrisp');
const elAgentRightCrisp = document.getElementById('agentRightCrisp');
const elAgentJitter = document.getElementById('agentJitterGroup');

let lastFrameTime = performance.now();

function animate(now) {
  const dt = Math.min((now - lastFrameTime) / 1000, 0.05);
  lastFrameTime = now;

  // 1. Live thumb-switch hold phase indicator (DOT green -> DASH red-amber)
  if (state.isKeyDown) {
    const heldMs = now - state.keyDownAt;
    const { dashThreshold } = getTimings();
    if (heldMs >= dashThreshold) {
      if (!thumbBtn.classList.contains('phase-dash')) {
        thumbBtn.classList.remove('phase-dot');
        thumbBtn.classList.add('phase-dash');
      }
      if (state.pendingSym !== '-') {
        state.pendingSym = '-';
        showBranchPreview(state.currentCode, '-');
      }
    }
  }

  // 2. Auto-commit letter gap timer & smooth progress bar
  if (state.letterGapActive && state.currentCode && !state.isKeyDown) {
    const elapsed = now - state.lastInputAt;
    const { letterGap } = getTimings();
    const pct = Math.min(100, (elapsed / letterGap) * 100);
    elGapFill.style.width = `${pct.toFixed(1)}%`;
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

  // 5. Step Micro-LED Agent Eyes (Disney blinks, gaze drift, reactions)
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

  renderAgentEyesGeometry(agent.mode, agent.color);

  const gx = agent.gazeX.step(dt);
  const gy = agent.gazeY.step(dt);
  const asx = agent.scaleX.step(dt);
  const asy = agent.scaleY.step(dt);
  const jx = agent.jitterX.step(dt);

  const leftTf = `translate(${(17 + gx).toFixed(2)}, ${(20 + gy).toFixed(2)}) scale(${asx.toFixed(3)}, ${asy.toFixed(3)})`;
  const rightTf = `translate(${(37 + gx).toFixed(2)}, ${(20 + gy).toFixed(2)}) scale(${asx.toFixed(3)}, ${asy.toFixed(3)})`;

  elAgentLeftBloom.setAttribute('transform', leftTf);
  elAgentRightBloom.setAttribute('transform', rightTf);
  elAgentLeftCrisp.setAttribute('transform', leftTf);
  elAgentRightCrisp.setAttribute('transform', rightTf);
  elAgentJitter.setAttribute('transform', `translate(${jx.toFixed(2)}, 0)`);

  requestAnimationFrame(animate);
}

/* =======================================================================
   9. BOARD LAYOUT — wide board on tablets/desktops, tall board on phones
   ======================================================================= */
const phoneBoard = window.matchMedia('(max-width: 560px)');

/**
 * Shrink the board so the KEY row stays above the bottom toolbar, but never
 * below 72% size on the tall phone board or 60% on the wide board (letters
 * stay readable; the page scrolls instead on very short screens).
 */
const BOARD_MIN_SCALE = { portrait: 0.72, landscape: 0.6 };
function fitBoard() {
  const svg = document.getElementById('pcbSvg');
  svg.style.maxHeight = '';
  const L = getLayout();
  if (!L) return;
  const svgHeight = svg.getBoundingClientRect().height;
  // Everything on the page above and below the board, down to the device's bottom edge
  const deviceBottom = document.querySelector('.device').getBoundingClientRect().bottom + window.scrollY;
  const rest = deviceBottom - svgHeight;
  const toolbarTop = toolbar.querySelector('.toolbar-main').getBoundingClientRect().top;
  const available = toolbarTop - 8 - rest;
  // The board's natural height at the current width, times the floor for this board
  const minHeight = svgHeight * (BOARD_MIN_SCALE[L.mode] || 0.72);
  svg.style.maxHeight = `${Math.round(Math.max(available, minHeight))}px`;
}
window.addEventListener('resize', fitBoard);
if (document.fonts) document.fonts.ready.then(fitBoard);

function rebuildBoard() {
  buildPcbSvg(computeLayout(phoneBoard.matches ? 'portrait' : 'landscape'), inspectNode);
  fitBoard();
  // Re-light whatever is in progress on the new board
  if (state.currentCode) {
    highlightPathForCode(state.currentCode, true);
    showBranchPreview(state.currentCode);
  }
}

/* =======================================================================
   10. INITIALIZE
   ======================================================================= */
function init() {
  // Restore persisted theme
  let stored = null;
  try {
    stored = localStorage.getItem('morse-theme');
  } catch {}
  if (stored === 'dark' || stored === 'light') document.documentElement.setAttribute('data-theme', stored);
  syncLookButtons();

  try {
    if (localStorage.getItem('morse-palette') === 'contrast') setPalette('contrast', false);
  } catch {}
  refreshLedColours(false);

  initPcbInteractions(inspectNode);
  rebuildBoard();
  phoneBoard.addEventListener('change', rebuildBoard);
  renderReadout();
  renderAgentEyesGeometry('IDLE', COLORS.dot);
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
