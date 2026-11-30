/**
 * The 26-letter Morse alphabet as a binary tree (data only, no positions —
 * see layout.js for where each letter is drawn).
 * `code` uses '.' = dot, '-' = dash; a letter's parent is its code minus
 * the last symbol, and its type (dot/dash) is its last symbol.
 */

export const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * LED palettes. `classic` is green/orange; `contrast` is a colour-blind safe
 * blue/amber. The LEDs only ever light on the black OLED screens, so both
 * themes use the same colours (keep in step with main.css).
 */
export const PALETTES = {
  classic: { dot: '#2fd16b', dash: '#ff5a1f', rootAccent: '#e8e8e4', error: '#ff3b30' },
  contrast: { dot: '#3d9bff', dash: '#ffb000', rootAccent: '#e8e8e4', error: '#ff3b30' }
};

// Mutable: applyPalette() swaps the LED colours in place.
export const COLORS = {
  ...PALETTES.classic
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
