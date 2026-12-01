/**
 * Tree path lighting, next-letter preview and the commit shimmer.
 */
import { NODE_BY_CODE } from './tree-data.js';
import { nodePhys, tracePhys } from './pcb.js';
import { reduceMotion } from './motion.js';

const PREVIEW_FAINT = 0.26; // both possible next letters
const PREVIEW_STRONG = 0.6; // the one a held key would give right now
const PREVIEW_OTHER = 0.1; // the other one while a key is held

// Told when a path lights (with its code) and when the board goes dark, so
// the board view can follow what is lit.
let pathListener = { lit() {}, cleared() {} };
export function setPathListener(listener) {
  pathListener = listener;
}

export function clearTreeHighlights() {
  pathListener.cleared();
  for (const p of Object.values(nodePhys)) {
    p.active = false;
    p.glow.target = 0;
    if (p.labelEl) p.labelEl.classList.remove('is-lit');
  }
  for (const t of Object.values(tracePhys)) {
    t.active = false;
    t.glow.target = 0;
  }
}

/** Dim everything that is not on the lit path (removes a preview). */
export function clearPreview() {
  for (const p of Object.values(nodePhys)) {
    if (!p.active) p.glow.target = 0;
  }
  for (const t of Object.values(tracePhys)) {
    if (!t.active) t.glow.target = 0;
  }
}

export function popNodeSpring(id, intensity = 1) {
  const p = nodePhys[id];
  if (!p) return;
  if (reduceMotion()) {
    // Light only, no squash and stretch
    p.glow.target = 1;
    return;
  }
  // Squash-and-stretch ignition pop with overshoot settle
  p.scaleX.val = 1 + 0.34 * intensity;
  p.scaleY.val = 1 - 0.24 * intensity;
  p.scaleY.impulse(5.5 * intensity);
  p.glow.val = Math.max(p.glow.val, 0.45);
  p.glow.target = 1;
}

/**
 * Light the root-to-letter path for a code. Returns the letter, or null when
 * the path is not a letter.
 */
export function highlightPathForCode(code, popTipOnly = false) {
  clearTreeHighlights();
  if (!code) return null;

  nodePhys.ROOT.active = true;
  nodePhys.ROOT.glow.target = 1;
  if (!popTipOnly || code.length === 1) popNodeSpring('ROOT', 0.65);

  let prefix = '';
  let prevId = 'ROOT';
  let lastNode = null;

  for (let i = 0; i < code.length; i++) {
    prefix += code[i];
    const node = NODE_BY_CODE[prefix];
    // Signs and prosigns leave the board, and the letters board has no
    // digits: light it as far as it goes.
    if (!node || !nodePhys[node.id]) break;

    const trace = tracePhys[`${prevId}->${node.id}`];
    if (trace) {
      trace.active = true;
      trace.glow.target = 1;
    }

    const p = nodePhys[node.id];
    p.active = true;
    p.glow.target = 1;
    if (p.labelEl) p.labelEl.classList.add('is-lit');

    const isTip = i === code.length - 1;
    if (!popTipOnly || isTip) popNodeSpring(node.id, isTip ? 1.05 : 0.55);

    prevId = node.id;
    lastNode = node;
  }
  pathListener.lit(code);
  return lastNode;
}

/**
 * Faintly light the letters one more dot / dash would reach from `code`.
 * `emphasis` ('.' or '-') brightens the one a held key would give now.
 */
export function showBranchPreview(code, emphasis = null) {
  clearPreview();
  const from = NODE_BY_CODE[code];
  if (!from) return;
  for (const sym of ['.', '-']) {
    const child = NODE_BY_CODE[code + sym];
    if (!child || !nodePhys[child.id]) continue;
    const level = emphasis ? (emphasis === sym ? PREVIEW_STRONG : PREVIEW_OTHER) : PREVIEW_FAINT;
    nodePhys[child.id].glow.target = level;
    const trace = tracePhys[`${from.id}->${child.id}`];
    if (trace) trace.glow.target = level;
  }
}

export function shimmerCommitPath(code, isIdle = () => true) {
  if (!code) return;
  let valid = '';
  for (const sym of code) {
    const node = NODE_BY_CODE[valid + sym];
    if (!node || !nodePhys[node.id]) break;
    valid += sym;
  }

  for (let k = 0; k < valid.length; k++) {
    const nodeId = NODE_BY_CODE[valid.slice(0, k + 1)].id;
    // Skip the pop once the next letter has started, so it never lights the old path.
    setTimeout(() => isIdle() && popNodeSpring(nodeId, 1.15), k * 48);
  }

  setTimeout(() => {
    if (isIdle()) clearTreeHighlights();
  }, valid.length * 48 + 380);
}
