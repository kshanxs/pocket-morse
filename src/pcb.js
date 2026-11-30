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

const MONO = { 'font-family': 'JetBrains Mono, monospace', 'font-weight': 700 };

function buildDecor(layer, L) {
  const { width: W, height: H, root } = L;
  const portrait = L.mode === 'portrait';

  // Corner screws (top-right corner holds the lanyard slot)
  const screws = el('g', { class: 'pcb-screw', 'stroke-width': 1 });
  for (const [x, y] of [[18, 18], [18, H - 18], [W - 18, H - 18]]) {
    screws.appendChild(el('circle', { cx: x, cy: y, r: 5 }));
    screws.appendChild(el('path', { d: `M${x - 2.5} ${y} H${x + 2.5} M${x} ${y - 2.5} V${y + 2.5}` }));
  }
  layer.appendChild(screws);

  const lanyard = el('g', { class: 'pcb-lanyard' });
  lanyard.appendChild(el('rect', { x: W - 48, y: 12, width: 32, height: 13, rx: 6.5 }));
  lanyard.appendChild(el('rect', { x: W - 46, y: 14, width: 28, height: 9, rx: 4.5 }));
  layer.appendChild(lanyard);

  // Header silkscreen
  const title = { class: 'pcb-title', 'font-size': 16, 'letter-spacing': '0.26em', ...MONO };
  if (portrait) {
    // Top-right is empty on the tall board, so the title sits there
    layer.appendChild(el('text', { ...title, x: W - 24, y: 58, 'text-anchor': 'end' }, 'MORSE CODE'));
  } else {
    layer.appendChild(el('text', { ...title, x: root.x - 48, y: 34, 'text-anchor': 'end' }, 'MORSE'));
    layer.appendChild(el('text', { ...title, x: root.x + 48, y: 34, 'text-anchor': 'start' }, 'CODE'));
  }

  // Branch direction marks beside the root
  const [dashAt, dotAt] = portrait
    ? [[root.x - 22, root.y - 28], [root.x - 22, root.y + 34]]
    : [[root.x - 34, root.y - 8], [root.x + 34, root.y - 8]];
  layer.appendChild(el('text', { class: 'chev-dash', x: dashAt[0], y: dashAt[1], 'text-anchor': 'middle', 'font-size': 11, ...MONO }, '—'));
  layer.appendChild(el('text', { class: 'chev-dot', x: dotAt[0], y: dotAt[1], 'text-anchor': 'middle', 'font-size': 13, ...MONO }, '·'));

  // Legend: bottom corners on the wide board; on the tall board it sits
  // under the title in the empty top-right corner, which keeps the board short.
  const legend = el('g', { 'font-size': 10, 'letter-spacing': '0.08em', ...MONO, 'font-weight': 600 });
  if (portrait) {
    legend.appendChild(el('text', { class: 'legend-text', x: W - 46, y: 88, 'text-anchor': 'end' }, 'DASH (—) UP'));
    legend.appendChild(el('rect', { class: 'legend-dash', x: W - 40, y: 81, width: 16, height: 7, rx: 3.5 }));
    legend.appendChild(el('text', { class: 'legend-text', x: W - 46, y: 108, 'text-anchor': 'end' }, 'DOT (·) DOWN'));
    legend.appendChild(el('circle', { class: 'legend-dot', cx: W - 32, cy: 104.5, r: 4.5 }));
  } else {
    legend.appendChild(el('rect', { class: 'legend-dash', x: 34, y: 346, width: 16, height: 7, rx: 3.5 }));
    legend.appendChild(el('text', { class: 'legend-text', x: 58, y: 353 }, 'DASH (—) LEFT'));
    legend.appendChild(el('circle', { class: 'legend-dot', cx: W - 34, cy: 349.5, r: 4.5 }));
    legend.appendChild(el('text', { class: 'legend-text', x: W - 46, y: 353, 'text-anchor': 'end' }, 'DOT (·) RIGHT'));
  }
  layer.appendChild(legend);
}

export function getLayout() {
  return current;
}

export function buildPcbSvg(L, onInspectNode) {
  current = L;
  hovered = null;
  const svg = $('pcbSvg');
  svg.setAttribute('viewBox', `0 0 ${L.width} ${L.height}`);
  svg.dataset.layout = L.mode;

  const layers = {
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

  buildDecor(layers.decor, L);

  // Traces
  for (const { from, to } of L.edges) {
    const color = to.type === 'dot' ? COLORS.dot : COLORS.dash;
    const d = `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
    const line = { d, 'stroke-linecap': 'round', fill: 'none' };
    layers.baseTraces.appendChild(el('path', { ...line, class: 'pcb-trace', 'stroke-width': 2.2 }));
    const bloomEl = el('path', { ...line, stroke: color, 'stroke-width': 5.2, opacity: 0 });
    const crispEl = el('path', { ...line, stroke: color, 'stroke-width': 3.6, opacity: 0 });
    layers.tracesBloom.appendChild(bloomEl);
    layers.tracesCrisp.appendChild(crispEl);
    tracePhys[`${from.id}->${to.id}`] = { active: false, glow: new Spring(0, 210, 18), bloomEl, crispEl };
  }

  // Root, letters, digits and blank junctions
  for (const node of [L.root, ...L.nodes]) {
    const color = node.type === 'root' ? COLORS.rootAccent : node.type === 'dot' ? COLORS.dot : COLORS.dash;
    const at = { transform: `translate(${node.x}, ${node.y})` };

    const ambientCircle = el('circle', { cx: node.x, cy: node.y, r: node.type === 'root' ? 24 : node.kind === 'junction' ? 10 : 20, fill: color, opacity: 0 });
    layers.ambient.appendChild(ambientCircle);

    const baseGroup = el('g', at);
    let outlineEl = null;
    let labelEl = null;
    if (node.type === 'root') {
      baseGroup.appendChild(makeNodeShape(node, { class: 'pcb-root' }));
    } else {
      outlineEl = makeNodeShape(node, { class: node.kind === 'junction' ? 'pcb-pad pcb-via' : 'pcb-pad', 'stroke-width': 1.5 });
      baseGroup.appendChild(outlineEl);
    }
    if (node.type !== 'root' && node.kind !== 'junction') {
      labelEl = el('text', {
        x: node.lx,
        y: node.ly,
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        class: node.kind === 'digit' ? 'pcb-label pcb-label-digit' : 'pcb-label',
        'font-size': L.labelSize,
        'pointer-events': 'none',
        ...MONO
      }, node.id);
      baseGroup.appendChild(labelEl);
    }
    layers.baseNodes.appendChild(baseGroup);

    const lit = () => {
      const wrap = el('g', at);
      const inner = el('g', { opacity: 0 });
      inner.appendChild(makeNodeShape(node, { fill: color, stroke: color }));
      wrap.appendChild(inner);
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

    // Keyboard target (pointer taps are handled by nearest-letter below)
    if (node.type !== 'root' && node.kind !== 'junction') {
      const hit = el('g', { ...at, class: 'node-hit', tabindex: 0, role: 'button', 'aria-label': `Play ${node.kind === 'digit' ? 'digit' : 'letter'} ${node.id}` });
      hit.appendChild(el('circle', { cx: 0, cy: 0, r: 18, fill: 'transparent' }));
      hit.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onInspectNode(node);
        }
      });
      layers.hit.appendChild(hit);
    }
  }
  drawTarget();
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
