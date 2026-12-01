/**
 * Draws the PCB board from a layout (see layout.js): decoration, etched
 * traces, lit trace/node duplicates (bloom + hex-masked crisp layers),
 * silkscreen labels and keyboard-focusable letter targets.
 *
 * The board can be rebuilt at any time (orientation or palette change);
 * nodePhys / tracePhys are refilled in place so other modules keep their
 * references. Taps and clicks go to the nearest letter, so even small
 * letters on a phone are easy to hit.
 */
import { SVG_NS, COLORS } from './tree-data.js';
import { Spring } from './spring.js';
import { reduceMotion } from './motion.js';

export const nodePhys = {};
export const tracePhys = {};

let current = null;
let hovered = null;
let targetId = null; // quiz target letter, kept across board rebuilds

const $ = (id) => document.getElementById(id);

function el(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text != null) node.textContent = text;
  return node;
}

function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function makeNodeShape(node, attrs = {}) {
  if (node.type === 'root') {
    // Antenna centred at (0, 0); rotated on the portrait board so its waves
    // point at the empty side instead of along the spine.
    // Three arcs broadcast in turn (see .ant-arc in main.css).
    const g = el('g', node.rotate ? { ...attrs, transform: `rotate(${node.rotate})` } : attrs);
    const ink = attrs.fill || attrs.stroke || 'currentColor';
    const line = { fill: 'none', stroke: ink, 'stroke-width': 2.5, 'stroke-linecap': 'round' };
    g.appendChild(el('path', { ...line, d: 'M0 4.5 V12' }));
    g.appendChild(el('circle', { class: 'ant-core', cx: 0, cy: 0, r: 4.5, fill: attrs.fill || 'currentColor' }));
    const arcs = [
      'M-6.6 -4.95 A8.25 8.25 0 0 1 6.6 -4.95',
      'M-11.6 -8.7 A14.5 14.5 0 0 1 11.6 -8.7',
      'M-16.6 -12.45 A20.75 20.75 0 0 1 16.6 -12.45'
    ];
    arcs.forEach((d, i) => g.appendChild(el('path', { ...line, d, class: `ant-arc ant-arc-${i + 1}` })));
    return g;
  }
  // A blank junction: a small via the path passes through (no character here).
  if (node.kind === 'junction') return el('circle', { cx: 0, cy: 0, r: 4.5, ...attrs });
  if (node.type === 'dot') return el('circle', { cx: 0, cy: 0, r: 9.5, ...attrs });
  if (node.orient === 'v') return el('rect', { x: -6, y: -12.5, width: 12, height: 25, rx: 6, ...attrs });
  return el('rect', { x: -12.5, y: -6, width: 25, height: 12, rx: 6, ...attrs });
}

// The full phone board's width, in board units (layout.js 'portrait')
const PORTRAIT_W = 460;

const MONO = { 'font-family': 'JetBrains Mono, monospace', 'font-weight': 700 };

function buildDecor(layer, L) {
  const { width: W, root } = L;
  const portrait = L.mode === 'portrait';

  // The four corners hold keys (digits, zoom, space, delete), so no screws
  // or lanyard slot. Wide boards: title in the top middle, legend in the
  // bottom middle. Phone boards: title up the middle of the left edge,
  // clear of the tree, and legend down the right edge. Both boards have the same shape, so the phone text is drawn
  // in full-board units and scaled: it keeps its spot and size on screen
  // whether or not the digits are on the board.
  const title = { class: 'pcb-title', 'font-size': 16, 'letter-spacing': '0.26em', 'text-anchor': 'middle', ...MONO };
  const side = portrait ? el('g', { transform: `scale(${W / PORTRAIT_W})` }) : null;
  if (portrait) {
    side.appendChild(el('text', { ...title, x: 0, y: 6, transform: `translate(30 328) rotate(-90)` }, 'MORSE CODE'));
    layer.appendChild(side);
  } else layer.appendChild(el('text', { ...title, x: W / 2, y: 34 }, 'MORSE CODE'));

  // Branch direction marks beside the root
  const [dashAt, dotAt] = portrait
    ? [[root.x - 22, root.y - 28], [root.x - 22, root.y + 34]]
    : [[root.x - 34, root.y - 8], [root.x + 34, root.y - 8]];
  layer.appendChild(el('text', { class: 'chev-dash', x: dashAt[0], y: dashAt[1], 'text-anchor': 'middle', 'font-size': 11, ...MONO }, '—'));
  layer.appendChild(el('text', { class: 'chev-dot', x: dotAt[0], y: dotAt[1], 'text-anchor': 'middle', 'font-size': 13, ...MONO }, '·'));

  const legend = el('g', { 'font-size': 10, 'letter-spacing': '0.08em', ...MONO, 'font-weight': 600 });
  if (portrait) {
    // Reads top to bottom, in the gap between the digit column's 6 and 2
    legend.setAttribute('transform', `translate(${PORTRAIT_W - 16} 391) rotate(90)`);
    legend.setAttribute('font-size', 13);
    legend.appendChild(el('rect', { class: 'legend-dash', x: -54, y: -4, width: 18, height: 8, rx: 4 }));
    legend.appendChild(el('text', { class: 'legend-text', x: -30, y: 4.5 }, 'UP'));
    legend.appendChild(el('circle', { class: 'legend-dot', cx: 12, cy: 0, r: 5 }));
    legend.appendChild(el('text', { class: 'legend-text', x: 23, y: 4.5 }, 'DOWN'));
    side.appendChild(legend);
  } else {
    const y = L.height - 16;
    const x0 = W / 2 - 66;
    legend.appendChild(el('rect', { class: 'legend-dash', x: x0, y: y - 7, width: 16, height: 7, rx: 3.5 }));
    legend.appendChild(el('text', { class: 'legend-text', x: x0 + 22, y }, 'LEFT'));
    legend.appendChild(el('circle', { class: 'legend-dot', cx: x0 + 76, cy: y - 3.5, r: 4.5 }));
    legend.appendChild(el('text', { class: 'legend-text', x: x0 + 86, y }, 'RIGHT'));
  }
  if (!portrait) layer.appendChild(legend);
}

export function getLayout() {
  return current;
}

let layers = null;
let inspect = () => {};

// Each node and line in the board's layers; `grow` makes them roots that
// grow in (see setDigitBranch). Returns every element made, for removal.
function addTrace(from, to, grow = null) {
  const color = to.type === 'dot' ? COLORS.dot : COLORS.dash;
  const d = `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
  const line = { d, 'stroke-linecap': 'round', fill: 'none', ...(grow ? { pathLength: 1, class: 'pcb-grow', style: grow } : {}) };
  const baseEl = el('path', { ...line, class: grow ? 'pcb-trace pcb-grow' : 'pcb-trace', 'stroke-width': 2.2 });
  const bloomEl = el('path', { ...line, stroke: color, 'stroke-width': 5.2, opacity: 0 });
  const crispEl = el('path', { ...line, stroke: color, 'stroke-width': 3.6, opacity: 0 });
  layers.baseTraces.appendChild(baseEl);
  layers.tracesBloom.appendChild(bloomEl);
  layers.tracesCrisp.appendChild(crispEl);
  tracePhys[`${from.id}->${to.id}`] = { active: false, glow: new Spring(0, 210, 18), bloomEl, crispEl };
  return [baseEl, bloomEl, crispEl];
}

function addNode(node, labelSize, grow = null) {
  const color = node.type === 'root' ? COLORS.rootAccent : node.type === 'dot' ? COLORS.dot : COLORS.dash;
  const at = { transform: `translate(${node.x}, ${node.y})` };
  // Roots scale in from their centre: a middle group carries that, so it
  // never fights the translate or the springs' squash and stretch.
  const mid = () => el('g', grow ? { class: 'pcb-ghost', style: grow } : {});

  const ambientCircle = el('circle', { cx: node.x, cy: node.y, r: node.type === 'root' ? 24 : node.kind === 'junction' ? 10 : 20, fill: color, opacity: 0 });
  layers.ambient.appendChild(ambientCircle);

  const baseGroup = el('g', at);
  const baseMid = mid();
  baseGroup.appendChild(baseMid);
  let outlineEl = null;
  let labelEl = null;
  if (node.type === 'root') {
    baseMid.appendChild(makeNodeShape(node, { class: 'pcb-root' }));
  } else {
    outlineEl = makeNodeShape(node, { class: node.kind === 'junction' ? 'pcb-pad pcb-via' : 'pcb-pad', 'stroke-width': 1.5 });
    baseMid.appendChild(outlineEl);
  }
  if (node.type !== 'root' && node.kind !== 'junction') {
    labelEl = el('text', {
      x: node.lx,
      y: node.ly,
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
      class: node.kind === 'digit' ? 'pcb-label pcb-label-digit' : 'pcb-label',
      'font-size': labelSize,
      'pointer-events': 'none',
      ...MONO
    }, node.id);
    baseMid.appendChild(labelEl);
  }
  layers.baseNodes.appendChild(baseGroup);

  const lit = () => {
    const wrap = el('g', at);
    const m = mid();
    const inner = el('g', { opacity: 0 });
    inner.appendChild(makeNodeShape(node, { fill: color, stroke: color }));
    m.appendChild(inner);
    wrap.appendChild(m);
    return [wrap, inner];
  };
  const [bloomWrap, bloomInner] = lit();
  const [crispWrap, crispInner] = lit();
  layers.nodesBloom.appendChild(bloomWrap);
  layers.nodesCrisp.appendChild(crispWrap);

  nodePhys[node.id] = {
    node,
    color,
    active: false,
    scaleX: new Spring(1, 320, 16),
    scaleY: new Spring(1, 320, 16),
    glow: new Spring(0, 220, 17),
    bloomInner,
    crispInner,
    ambientCircle,
    outlineEl,
    labelEl
  };
  const made = [ambientCircle, baseGroup, bloomWrap, crispWrap];

  // Keyboard target (pointer taps are handled by nearest-letter below)
  if (grow === null && node.type !== 'root' && node.kind !== 'junction') {
    const hit = el('g', { ...at, class: 'node-hit', tabindex: 0, role: 'button', 'aria-label': `Play ${node.kind === 'digit' ? 'digit' : 'letter'} ${node.id}` });
    hit.appendChild(el('circle', { cx: 0, cy: 0, r: 18, fill: 'transparent' }));
    hit.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        inspect(node);
      }
    });
    layers.hit.appendChild(hit);
    made.push(hit);
  }
  return made;
}

export function buildPcbSvg(L, onInspectNode) {
  current = L;
  hovered = null;
  inspect = onInspectNode;
  const svg = $('pcbSvg');
  svg.setAttribute('viewBox', `0 0 ${L.width} ${L.height}`);
  svg.dataset.layout = L.mode;

  layers = {
    decor: $('pcbDecor'),
    ambient: $('pcbAmbientLayer'),
    baseTraces: $('pcbBaseTracesLayer'),
    target: $('pcbTargetLayer'),
    tracesBloom: $('pcbActiveTracesBloom'),
    tracesCrisp: $('pcbActiveTracesCrisp'),
    baseNodes: $('pcbBaseNodesLayer'),
    nodesBloom: $('pcbNodesBloomLayer'),
    nodesCrisp: $('pcbNodesCrispLayer'),
    hit: $('pcbHitLayer')
  };
  Object.values(layers).forEach(clear);
  for (const k of Object.keys(nodePhys)) delete nodePhys[k];
  for (const k of Object.keys(tracePhys)) delete tracePhys[k];
  for (const g of branch.values()) clearTimeout(g.timer);
  branch.clear();

  buildDecor(layers.decor, L);
  for (const { from, to } of L.edges) addTrace(from, to);
  // Root, letters, digits and blank junctions
  for (const node of [L.root, ...L.nodes]) addNode(node, L.labelSize);
  drawTarget();
}

/* The letters board can grow single digits as roots. setDigitBranch(nodes,
   full) makes the board hold exactly these digits and blank junctions, drawn
   where the full board `full` has them (both boards line up on the root):
   new ones grow out from their parent, a line first and then the node, and
   ones no longer wanted shrink back into it and are removed. */
const branch = new Map(); // id -> { node, els, depth, leaving, timer }
const GROW_STEP = 260; // ms between one root and the next one out (after its parent opens)
const LEAVE_MS = 420; // a node shrinking, then its line pulling back

export function setDigitBranch(nodes, full, code = '') {
  if (!current || current.digits) return;
  const still = reduceMotion();
  const wanted = new Set(nodes.map((n) => n.id));
  const dx = current.root.x - full.root.x;
  const dy = current.root.y - full.root.y;

  // Grow what is new, parents first
  const depth = {};
  for (const n of nodes) {
    const had = branch.get(n.id);
    if (had) {
      if (had.leaving) {
        // Wanted again before it was gone: grow it back from where it is
        clearTimeout(had.timer);
        had.leaving = false;
        for (const e of had.anim) {
          e.style.setProperty('--d', '0ms');
          e.classList.remove('is-leaving');
        }
      }
      continue;
    }
    const f = full.byId[n.id];
    const node = { ...f, x: f.x + dx, y: f.y + dy };
    const parent = current.byId[n.parent] || branch.get(n.parent)?.node;
    if (!parent) continue;
    depth[n.id] = n.parent in depth ? depth[n.parent] + 1 : 0;
    const grow = still ? null : `--d: ${depth[n.id] * GROW_STEP}ms`;
    const els = [...addTrace(parent, node, grow || ''), ...addNode(node, current.labelSize, grow || '')];
    const anim = els.flatMap((e) => [e, ...e.querySelectorAll('*')]).filter((e) => e.classList?.contains('pcb-grow') || e.classList?.contains('pcb-ghost'));
    // The line and the outline, dimmed by how far off the root is
    branch.set(n.id, { node, els, anim, reach: [els[0], els[4]], edge: `${parent.id}->${node.id}`, leaving: false, timer: 0 });
  }

  // Further off is fainter; a step away is brighter; on the path it lights
  for (const g of branch.values()) {
    if (g.leaving) continue;
    const away = g.node.code.length - code.length;
    const reach = away >= 2 ? 'far' : away === 1 ? 'near' : 'on';
    for (const e of g.reach) e.dataset.reach = reach;
  }

  // Shrink what is no longer wanted, the deepest first
  const going = [...branch.entries()].filter(([id, g]) => !wanted.has(id) && !g.leaving);
  const level = (id) => branch.get(id).node.code.length;
  const deepest = Math.max(0, ...going.map(([id]) => level(id)));
  for (const [id, g] of going) {
    g.leaving = true;
    const delay = still ? 0 : (deepest - level(id)) * (LEAVE_MS / 2);
    for (const e of g.anim) {
      e.style.setProperty('--d', `${delay}ms`);
      e.classList.add('is-leaving');
    }
    g.timer = setTimeout(() => {
      for (const e of g.els) e.remove();
      delete nodePhys[id];
      delete tracePhys[g.edge];
      branch.delete(id);
    }, still ? 0 : delay + LEAVE_MS);
  }
}

/** Where the board's roots are now (letters-board units), for the view. */
export function digitBranchPoints() {
  const out = [];
  for (const g of branch.values()) {
    if (g.leaving) continue;
    out.push({ x: g.node.x, y: g.node.y }, { x: g.node.x + (g.node.lx || 0), y: g.node.y + (g.node.ly || 0) });
  }
  return out;
}

/** A node on the board now: from the layout, or a grown root. */
export function boardNode(id) {
  return current?.byId[id] || branch.get(id)?.node || null;
}

/**
 * Mark the quiz target letter with a glowing ring (null clears it). It lives
 * in its own layer, so path lighting and previews never clear it.
 */
export function setTarget(id) {
  targetId = id || null;
  drawTarget();
}

function makeTargetFrame(node, attrs = {}) {
  if (node.type === 'dot') {
    return el('circle', { cx: 0, cy: 0, r: 13, fill: 'none', ...attrs });
  }
  if (node.orient === 'v') {
    return el('rect', { x: -9.5, y: -16, width: 19, height: 32, rx: 9.5, fill: 'none', ...attrs });
  }
  return el('rect', { x: -16, y: -9.5, width: 32, height: 19, rx: 9.5, fill: 'none', ...attrs });
}

function labelSideOf(node) {
  if (Math.abs(node.lx) > Math.abs(node.ly)) return node.lx > 0 ? 'right' : 'left';
  return node.ly > 0 ? 'down' : 'up';
}

function makeTargetTicksPath(node, skipSide) {
  const segs = [];
  if (node.type === 'dot') {
    if (skipSide !== 'up') segs.push('M 0 -15 V -18');
    if (skipSide !== 'down') segs.push('M 0 15 V 18');
    if (skipSide !== 'left') segs.push('M -15 0 H -18');
    if (skipSide !== 'right') segs.push('M 15 0 H 18');
  } else if (node.orient === 'v') {
    if (skipSide !== 'up') segs.push('M 0 -18 V -21');
    if (skipSide !== 'down') segs.push('M 0 18 V 21');
    if (skipSide !== 'left') segs.push('M -11.5 0 H -14.5');
    if (skipSide !== 'right') segs.push('M 11.5 0 H 14.5');
  } else {
    if (skipSide !== 'up') segs.push('M 0 -11.5 V -14.5');
    if (skipSide !== 'down') segs.push('M 0 11.5 V 14.5');
    if (skipSide !== 'left') segs.push('M -18 0 H -21');
    if (skipSide !== 'right') segs.push('M 18 0 H 21');
  }
  return segs.join(' ');
}

function drawTarget() {
  const layer = $('pcbTargetLayer');
  if (!layer) return;
  clear(layer);
  for (const p of Object.values(nodePhys)) p.labelEl?.classList.remove('is-target');
  const node = targetId && current?.byId[targetId];
  if (!node) return;

  const side = labelSideOf(node);
  // Nudge the badge slightly outward from the pad so it clears the reticle ring cleanly
  const nudge = 3.5;
  const bx = node.lx + (side === 'right' ? nudge : side === 'left' ? -nudge : 0);
  const by = node.ly + (side === 'down' ? nudge : side === 'up' ? -nudge : 0);

  // Non-filling precision beacon reticle: frames the pad cleanly without
  // colouring its interior so active dot/dash LEDs illuminate cleanly inside.
  const g = el('g', { class: 'pcb-target', transform: `translate(${node.x}, ${node.y})` });

  // Soft expanding radar wave (GPU transform + opacity around local origin 0,0)
  const pulse = el('g', { class: 'pcb-target-pulse' });
  pulse.appendChild(makeTargetFrame(node, { class: 'pcb-target-wave', 'stroke-width': 1.5 }));

  // Crisp inner targeting ring + cardinal instrument ticks (omitting the badge side)
  const ring = makeTargetFrame(node, { class: 'pcb-target-ring', 'stroke-width': 1.8 });
  const ticks = el('path', {
    class: 'pcb-target-ticks',
    d: makeTargetTicksPath(node, side),
    fill: 'none',
    'stroke-width': 1.6,
    'stroke-linecap': 'round'
  });

  // High-contrast letter callout pill placed cleanly beside the reticle
  const badge = el('g', { class: 'pcb-target-badge', transform: `translate(${bx}, ${by})` });
  badge.appendChild(el('rect', { class: 'pcb-target-pill', x: -8.5, y: -8, width: 17, height: 16, rx: 4.5 }));
  badge.appendChild(
    el(
      'text',
      {
        class: 'pcb-target-pill-text',
        x: 0,
        y: 0.5,
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        'font-size': 11.5,
        ...MONO
      },
      node.id
    )
  );

  g.append(pulse, ring, ticks, badge);
  layer.appendChild(g);
  nodePhys[node.id]?.labelEl?.classList.add('is-target');
}

function setHover(node) {
  if (hovered === node) return;
  if (hovered) nodePhys[hovered.id]?.outlineEl?.classList.remove('is-hover');
  hovered = node;
  if (node) nodePhys[node.id]?.outlineEl?.classList.add('is-hover');
  $('pcbSvg').classList.toggle('is-pointing', !!node);
}

/** Wire pointer input once; it always uses the current layout. */
export function initPcbInteractions(onInspectNode) {
  const svg = $('pcbSvg');

  const nearest = (e) => {
    if (!current) return null;
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    let best = null;
    let bestD = Infinity;
    for (const n of current.nodes) {
      if (n.kind === 'junction') continue;
      const d = Math.hypot(n.x - pt.x, n.y - pt.y);
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    return bestD <= current.hitRadius ? best : null;
  };

  svg.addEventListener('click', (e) => {
    const node = nearest(e);
    if (node) onInspectNode(node);
  });
  svg.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') setHover(nearest(e));
  });
  svg.addEventListener('pointerleave', () => setHover(null));
}
