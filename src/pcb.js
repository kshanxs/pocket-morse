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
    const g = el('g', node.rotate ? { ...attrs, transform: `rotate(${node.rotate})` } : attrs);
    g.appendChild(el('circle', { cx: 0, cy: 0, r: 4.5, fill: attrs.fill || 'currentColor' }));
    g.appendChild(
      el('path', {
        d: 'M-9 -6 A11 11 0 0 1 9 -6 M-14 -10.5 A17.5 17.5 0 0 1 14 -10.5 M0 4.5 V12',
        fill: 'none',
        stroke: attrs.fill || attrs.stroke || 'currentColor',
        'stroke-width': 2.5,
        'stroke-linecap': 'round'
      })
    );
    return g;
  }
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

  // Root + 26 letters
  for (const node of [L.root, ...L.nodes]) {
    const color = node.type === 'root' ? COLORS.rootGold : node.type === 'dot' ? COLORS.dot : COLORS.dash;
    const at = { transform: `translate(${node.x}, ${node.y})` };

    const ambientCircle = el('circle', { cx: node.x, cy: node.y, r: node.type === 'root' ? 24 : 20, fill: color, opacity: 0 });
    layers.ambient.appendChild(ambientCircle);

    const baseGroup = el('g', at);
    let outlineEl = null;
    let labelEl = null;
    if (node.type === 'root') {
      baseGroup.appendChild(makeNodeShape(node, { class: 'pcb-root' }));
    } else {
      outlineEl = makeNodeShape(node, { class: 'pcb-pad', 'stroke-width': 1.5 });
      baseGroup.appendChild(outlineEl);
      labelEl = el('text', {
        x: node.lx,
        y: node.ly,
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        class: 'pcb-label',
        'font-size': 13,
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
    if (node.type !== 'root') {
      const hit = el('g', { ...at, class: 'node-hit', tabindex: 0, role: 'button', 'aria-label': `Play letter ${node.id}` });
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

function drawTarget() {
  const layer = $('pcbTargetLayer');
  if (!layer) return;
  clear(layer);
  for (const p of Object.values(nodePhys)) p.labelEl?.classList.remove('is-target');
  const node = targetId && current?.byId[targetId];
  if (!node) return;
  // The target lights up as its own LED (dot or dash shape) in the target
  // colour: a bloom copy (dark) or a soft halo (light), and the LED itself
  // under the hex dot grid, like every other lit letter.
  const at = `translate(${node.x}, ${node.y})`;
  const g = el('g', { class: 'pcb-target' });
  const bloom = el('g', { class: 'pcb-target-bloom', filter: 'url(#led-bloom)', transform: at });
  bloom.appendChild(makeNodeShape(node, {}));
  const halo = el('g', { class: 'pcb-target-halo', transform: `${at} scale(1.7)` });
  halo.appendChild(makeNodeShape(node, {}));
  const led = el('g', { class: 'pcb-target-led', mask: 'url(#hex-led-mask)' });
  const ledShape = el('g', { transform: at });
  ledShape.appendChild(makeNodeShape(node, { 'stroke-width': 1.5 }));
  led.appendChild(ledShape);
  g.append(halo, bloom, led);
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
