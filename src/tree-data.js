/**
 * The 26-letter Morse alphabet as a binary tree (data only, no positions —
 * see layout.js for where each letter is drawn).
 * `code` uses '.' = dot, '-' = dash; a letter's parent is its code minus
 * the last symbol, and its type (dot/dash) is its last symbol.
 */

export const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * LED palettes. `classic` is green/red; `contrast` is a colour-blind safe
 * cyan/amber. The light theme lights LEDs on a pale display, so it uses
 * deeper versions of the same hues (keep in step with main.css).
 */
export const PALETTES = {
  classic: { dot: '#22ff66', dash: '#ff4422', rootGold: '#fbbf24', error: '#ff3344' },
  contrast: { dot: '#22d3ee', dash: '#ffa31a', rootGold: '#f1f5f9', error: '#ff3344' }
};
// Mid-tone LEDs for pale displays (Catppuccin Latte style), each at least 3:1
// against every light tint's board. Keep in step with main.css.
const LIGHT_PALETTES = {
  classic: { dot: '#2b8a36', dash: '#d03830', rootGold: '#b17000', error: '#c42a3c' },
  contrast: { dot: '#0077bd', dash: '#c85d00', rootGold: '#576574', error: '#c42a3c' }
};

// Mutable: applyPalette() swaps the LED colours in place.
export const COLORS = {
  ...PALETTES.classic,
  rootCyan: '#38bdf8'
};

export function applyPalette(name, theme = 'dark') {
  const set = theme === 'light' ? LIGHT_PALETTES : PALETTES;
  Object.assign(COLORS, set[name] || set.classic);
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
