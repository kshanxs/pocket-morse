/**
 * The Morse alphabet as a binary tree: letters and digits on the board, plus
 * signs and prosigns that can be keyed (data only, no positions —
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

// Digits are one level deeper: 1-5 start with dots, 6-0 with dashes.
const DIGITS = {
  1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....',
  6: '-....', 7: '--...', 8: '---..', 9: '----.', 0: '-----'
};

// Understood when keyed and played in Encode, but not drawn on the board
// (six-symbol codes would crowd it).
const SIGNS = { '.': '.-.-.-', ',': '--..--', '?': '..--..', '/': '-..-.' };

// Prosigns: two letters sent as one signal, written with a bar over them.
// In text they are written <AR>. AR is also "+", BT "=" and KN "(".
export const PROSIGNS = {
  AR: { code: '.-.-.', meaning: 'end of message' },
  BT: { code: '-...-', meaning: 'break, new paragraph' },
  KN: { code: '-.--.', meaning: 'go ahead, only you' },
  SK: { code: '...-.-', meaning: 'end of contact' }
};

/**
 * Everything that can be keyed, by code and by id. `id` is what is written
 * in text ("A", "7", "?", "<SK>"), `label` what is shown ("SK").
 */
export const CHAR_BY_CODE = {};
export const CHAR_BY_ID = {};
function addChar(id, code, kind, label = id) {
  const ch = { id, code, kind, label };
  CHAR_BY_CODE[code] = ch;
  CHAR_BY_ID[id] = ch;
}
for (const [id, code] of Object.entries(LETTERS)) addChar(id, code, 'letter');
for (const [id, code] of Object.entries(DIGITS)) addChar(id, code, 'digit');
for (const [id, code] of Object.entries(SIGNS)) addChar(id, code, 'sign');
for (const [id, { code }] of Object.entries(PROSIGNS)) addChar(`<${id}>`, code, 'prosign', id);

const PREFIXES = new Set();
for (const code of Object.keys(CHAR_BY_CODE)) {
  for (let i = 1; i <= code.length; i++) PREFIXES.add(code.slice(0, i));
}
/** True when `code` is a character or the start of one (so keying can go on). */
export function isPrefix(code) {
  return PREFIXES.has(code);
}
export function charFor(code) {
  return CHAR_BY_CODE[code] || null;
}

export const ROOT_NODE = { id: 'ROOT', code: '', type: 'root' };

/**
 * The board: letters, digits, and blank junctions where a digit's path passes
 * a code that is not a character itself (..--, ---., ----).
 */
export const NODE_BY_ID = { ROOT: ROOT_NODE };
export const NODE_BY_CODE = { '': ROOT_NODE };

const boardCodes = { ...LETTERS, ...DIGITS };
for (const code of Object.values(DIGITS)) {
  for (let i = 1; i < code.length; i++) {
    const pre = code.slice(0, i);
    if (!Object.values(boardCodes).includes(pre)) boardCodes[`j${pre}`] = pre;
  }
}

export const TREE_NODES = Object.entries(boardCodes)
  .sort((a, b) => a[1].length - b[1].length)
  .map(([id, code]) => {
    const junction = id.startsWith('j');
    const node = {
      id,
      code,
      type: code.endsWith('.') ? 'dot' : 'dash',
      kind: junction ? 'junction' : /\d/.test(id) ? 'digit' : 'letter'
    };
    NODE_BY_ID[id] = node;
    NODE_BY_CODE[code] = node;
    return node;
  });
for (const node of TREE_NODES) {
  node.parent = NODE_BY_CODE[node.code.slice(0, -1)].id;
}

/** Board nodes you can tap and quiz (no junctions). */
export const KEY_NODES = TREE_NODES.filter((n) => n.kind !== 'junction');

/** The characters one more dot / dash would reach from `code` (null when none). */
export function childrenOf(code) {
  return { dot: CHAR_BY_CODE[code + '.'] || null, dash: CHAR_BY_CODE[code + '-'] || null };
}

/** No character continues from here. */
export function isLeaf(code) {
  return !isPrefix(code + '.') && !isPrefix(code + '-');
}

/** "-.-." -> "— · — ·" */
export function codeToMorse(code) {
  return code.replace(/\./g, '·').replace(/-/g, '—').split('').join(' ');
}

/**
 * Split text into characters and word gaps: "73 <SK>" -> ["7","3"," ","<SK>"].
 * Anything that is not a known character is dropped.
 */
export function tokenize(text) {
  const out = [];
  for (const m of String(text).toUpperCase().matchAll(/<[A-Z]{2}>|./g)) {
    const t = m[0];
    if (t === ' ') {
      if (out.length && out[out.length - 1] !== ' ') out.push(' ');
    } else if (CHAR_BY_ID[t]) out.push(t);
  }
  while (out[out.length - 1] === ' ') out.pop();
  return out;
}

/** "SOS HI" -> "... --- ... / .... .." */
export function textToMorse(text) {
  return tokenize(text)
    .map((t) => (t === ' ' ? '/' : CHAR_BY_ID[t].code))
    .join(' ');
}
