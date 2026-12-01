/**
 * Where each letter sits on the board.
 *
 * Every letter lives on one grid cell (column c, row r). The root antenna is
 * (0, 0); dash-first letters have c < 0, dot-first letters c > 0. One rule
 * holds for every letter and digit:
 *   - dash side (left):  a dash goes left,   a dot goes down
 *   - dot side (right):  a dot goes right,   a dash goes down
 * Some lines span more than one cell (T→M, E→A, I→U, N→D) because they
 * have to clear the branch underneath; there are no crossings.
 *
 * The landscape board draws (c, r) as (x, y). The portrait board (phones)
 * transposes it: the spine runs top to bottom, dashes go up from the root,
 * dots go down, and depth grows to the right.
 */
import { NODE_BY_CODE, ROOT_NODE, TREE_NODES } from './tree-data.js';

export const GRID = {
  // Dash side
  T: [-1, 0], M: [-4, 0], O: [-5, 0], 'j----': [-6, 0], 0: [-7, 0],
  N: [-1, 1], K: [-2, 1], Y: [-3, 1], 'j---.': [-5, 1], 9: [-6, 1],
  C: [-2, 2], 8: [-5, 2],
  D: [-1, 3], X: [-2, 3], G: [-4, 3], Q: [-5, 3],
  B: [-1, 4], Z: [-4, 4],
  6: [-1, 5], 7: [-4, 5],
  // Dot side
  E: [1, 0], I: [4, 0], S: [5, 0], H: [6, 0], 5: [7, 0],
  A: [1, 1], R: [2, 1], L: [3, 1], V: [5, 1], 4: [6, 1],
  W: [1, 2], P: [2, 2], 3: [5, 2],
  J: [1, 3], U: [4, 3], F: [5, 3],
  1: [1, 4], 'j..--': [4, 4],
  2: [4, 5]
};
// Found by an exhaustive search (shortest board that keeps the direction
// rule with no crossings): the digits need a fifth level, which does not fit
// the old 10 x 6 grid, but does fit 15 x 6.

// labelSize is in board units. Phones always draw the portrait board below
// its natural size, so its letters start larger to stay readable on screen.
//
// The letters board leaves out the digits (and the blank junctions that only
// lead to them), which takes two of the six levels and four of the fifteen
// columns. Each letters board keeps its full board's proportions, so the board
// on screen stays the same size when the digits come and go: the letters
// just draw larger in it.
const LAYOUTS = {
  landscape: { width: 780, height: 392, step: [50, 54], origin: [390, 80], transpose: false, labelSize: 13 },
  // Phones are short of height, not width: thin top and bottom margins, and a
  // left band wide enough that the root column clears the left corner keys
  // (and holds the title). Only the spine reaches the top and bottom rows.
  portrait: { width: 460, height: 656, step: [62, 42], origin: [108, 328], transpose: true, labelSize: 18 },
  // Columns -5..6 and rows 0..4, centred across
  'landscape-letters': { width: 672, height: 338, step: [50, 54], origin: [311, 80], transpose: false, labelSize: 13 },
  // Rows -5..6 down the spine with the same margins; levels 0..4 across
  'portrait-letters': { width: 371.65, height: 530, step: [62, 42], origin: [92, 244], transpose: true, labelSize: 18 }
};

const DIRS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
const OPPOSITE = { up: 'down', down: 'up', left: 'right', right: 'left' };

function dirOf(dx, dy) {
  if (Math.abs(dx) > Math.abs(dy)) return dx < 0 ? 'left' : 'right';
  return dy < 0 ? 'up' : 'down';
}

/** Distance from a node's centre to its edge in direction `dir`. */
function halfExtent(node, dir) {
  if (node.type === 'dot') return 9.5;
  const alongX = dir === 'left' || dir === 'right';
  return (node.orient === 'h') === alongX ? 12.5 : 6;
}

function labelPoint(node, dir) {
  const [ux, uy] = DIRS[dir];
  const off = halfExtent(node, dir) + (ux ? 10 : 9);
  return { x: node.x + ux * off, y: node.y + uy * off };
}

/** `digits: false` gives the letters board (no digits, no blank junctions). */
export function computeLayout(mode = 'landscape', { digits = true } = {}) {
  if (!LAYOUTS[mode]) mode = 'landscape';
  const cfg = LAYOUTS[digits ? mode : `${mode}-letters`];
  const [sx, sy] = cfg.step;
  const [ox, oy] = cfg.origin;
  const place = (c, r) =>
    cfg.transpose ? { x: ox + r * sx, y: oy + c * sy } : { x: ox + c * sx, y: oy + r * sy };

  const root = { ...ROOT_NODE, ...place(0, 0), rotate: cfg.transpose ? 90 : 0 };
  const byId = { ROOT: root };
  const nodes = TREE_NODES.filter((n) => digits || n.kind === 'letter').map((n) => {
    const [c, r] = GRID[n.id];
    const node = { ...n, ...place(c, r), spine: r === 0 };
    byId[n.id] = node;
    return node;
  });

  // Edges decide each dash's orientation and which sides are taken.
  const taken = {};
  for (const id of Object.keys(byId)) taken[id] = new Set();
  const edges = nodes.map((n) => {
    const p = byId[n.parent];
    const d = dirOf(n.x - p.x, n.y - p.y);
    taken[p.id].add(d);
    taken[n.id].add(OPPOSITE[d]);
    n.orient = n.type === 'dash' ? (d === 'left' || d === 'right' ? 'h' : 'v') : 'c';
    return { from: p, to: n };
  });

  // Labels: first free side, in order of preference, that is clear of
  // other letters (36 units) and of labels already placed (18 units).
  const placed = [];
  const all = Object.values(byId);
  for (const n of nodes) {
    if (n.kind === 'junction') {
      n.lx = n.ly = 0; // a blank junction has no label
      continue;
    }
    const pref = n.spine
      ? cfg.transpose ? ['left', 'right', 'down', 'up'] : ['up', 'down', 'right', 'left']
      : ['right', 'down', 'up', 'left'];
    const free = pref.filter((d) => !taken[n.id].has(d));
    let choice = free[0] || 'up';
    for (const d of free) {
      const pt = labelPoint(n, d);
      const clearOfNodes = all.every((o) => o === n || Math.hypot(o.x - pt.x, o.y - pt.y) >= 36);
      const clearOfLabels = placed.every((q) => Math.hypot(q.x - pt.x, q.y - pt.y) >= 18);
      if (clearOfNodes && clearOfLabels) {
        choice = d;
        break;
      }
    }
    const pt = labelPoint(n, choice);
    n.lx = pt.x - n.x;
    n.ly = pt.y - n.y;
    placed.push(pt);
  }

  return {
    mode,
    digits,
    width: cfg.width,
    height: cfg.height,
    labelSize: cfg.labelSize,
    root,
    nodes,
    edges,
    byId,
    hitRadius: Math.min(sx, sy) * 0.75
  };
}

/**
 * The digits and blank junctions the letters board needs for a keyed code:
 * the ones on its path, and those up to `ahead` more dots or dashes away
 * (drawn fainter the further off they are). Parents come before children.
 * Empty while no digit is that close.
 */
export const BRANCH_AHEAD = 2;

export function digitBranchFor(code, ahead = BRANCH_AHEAD) {
  const out = [];
  const add = (c) => {
    const n = NODE_BY_CODE[c];
    if (n && n.kind !== 'letter' && n !== ROOT_NODE) out.push(n);
  };
  for (let i = 1; i <= code.length; i++) add(code.slice(0, i));
  if (!NODE_BY_CODE[code]) return out;
  let level = [code];
  for (let d = 1; d <= ahead; d++) {
    level = level.flatMap((c) => [c + '.', c + '-']).filter((c) => NODE_BY_CODE[c]);
    level.forEach(add);
  }
  return out;
}
