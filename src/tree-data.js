/**
 * The 26-letter Morse alphabet as a binary tree (data only, no positions —
 * see layout.js for where each letter is drawn).
 * `code` uses '.' = dot, '-' = dash; a letter's parent is its code minus
 * the last symbol, and its type (dot/dash) is its last symbol.
 */

export const SVG_NS = 'http://www.w3.org/2000/svg';

/** LED palettes. `classic` is green/red; `contrast` is a colour-blind safe cyan/amber. */
export const PALETTES = {
  classic: { dot: '#22ff66', dash: '#ff4422', rootGold: '#fbbf24' },
  contrast: { dot: '#22d3ee', dash: '#ffa31a', rootGold: '#f1f5f9' }
};

// Mutable: applyPalette() swaps the LED colours in place.
export const COLORS = {
  ...PALETTES.classic,
  rootCyan: '#38bdf8',
  error: '#ff3344',
  silkscreen: 'rgba(203, 213, 225, 0.25)',
  silkscreenText: 'rgba(226, 232, 240, 0.78)'
};

export function applyPalette(name) {
  Object.assign(COLORS, PALETTES[name] || PALETTES.classic);
}

const LETTERS = {
  E: '.', T: '-',
  I: '..', A: '.-', N: '-.', M: '--',
  S: '...', U: '..-', R: '.-.', W: '.--', D: '-..', K: '-.-', G: '--.', O: '---',
  H: '....', V: '...-', F: '..-.', L: '.-..', P: '.--.', J: '.---',
  B: '-...', X: '-..-', C: '-.-.', Y: '-.--', Z: '--..', Q: '--.-'
};

export const ROOT_NODE = { id: 'ROOT', code: '', type: 'root' };

export const NODE_BY_ID = { ROOT: ROOT_NODE };
export const NODE_BY_CODE = { '': ROOT_NODE };

export const TREE_NODES = Object.entries(LETTERS).map(([id, code]) => {
  const node = { id, code, type: code.endsWith('.') ? 'dot' : 'dash' };
  NODE_BY_ID[id] = node;
  NODE_BY_CODE[code] = node;
  return node;
});
for (const node of TREE_NODES) {
  node.parent = NODE_BY_CODE[node.code.slice(0, -1)].id;
}

/** The letters one more dot / dash would reach from `code` (null when none). */
export function childrenOf(code) {
  return { dot: NODE_BY_CODE[code + '.'] || null, dash: NODE_BY_CODE[code + '-'] || null };
}

export function isLeaf(code) {
  const { dot, dash } = childrenOf(code);
  return !dot && !dash;
}

/** "-.-." -> "— · — ·" */
export function codeToMorse(code) {
  return code.replace(/\./g, '·').replace(/-/g, '—').split('').join(' ');
}

/** "SOS HI" -> "... --- ... / .... .." */
export function textToMorse(text) {
  const clean = String(text).toUpperCase().replace(/[^A-Z ]/g, '').trim();
  return clean
    .split(' ')
    .filter(Boolean)
    .map((word) => word.split('').map((ch) => NODE_BY_ID[ch].code).join(' '))
    .join(' / ');
}
