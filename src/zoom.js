/**
 * Zooming the board by moving the SVG viewBox. Three modes:
 *  - locked: the whole board, no gestures (the page scrolls as usual)
 *  - free:   drag to pan, pinch or scroll the wheel to zoom
 *  - follow: the view moves by itself to what is lit (see follow()), and
 *            eases back out when nothing is
 *
 * Taps still play letters at any zoom: pcb.js maps them through the SVG's
 * screen transform. A tap that ends a drag or pinch is swallowed.
 */
import { reduceMotion } from './motion.js';

const MAX_ZOOM = 4; // free mode
const FOLLOW_MAX_ZOOM = 2.4; // follow mode, so the path keeps some context
const FOLLOW_PAD = 46; // board units around what is followed
const DRAG_PX = 6; // movement that turns a tap into a drag

let svg = null;
let mode = 'locked';
let base = null; // the whole board
let home = null; // the resting view: the board, or more of it while roots grow (setExtent)
let view = null; // what is shown now
let goal = null; // where the view is easing to
let restTimer = 0;
let restProvider = () => null; // points to rest on when nothing is lit

const same = (a, b) => ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) < 0.05);

function apply() {
  svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
  // Away from the plain board, it is cut at its window, or what lies outside
  // the view would draw over the page (the board's SVG lets LED glow spill
  // out at full size).
  svg.classList.toggle('is-zoomed', !same(view, base));
}

/** Keep a view the board's shape, inside `within`, and within the zoom limit. */
function clamp(r, maxZoom = MAX_ZOOM, within = home) {
  const aspect = base.w / base.h;
  const w = Math.min(within.w, Math.max(base.w / maxZoom, r.w, r.h * aspect));
  const h = w / aspect;
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  return {
    x: Math.min(within.x + within.w - w, Math.max(within.x, cx - w / 2)),
    y: Math.min(within.y + within.h - h, Math.max(within.y, cy - h / 2)),
    w,
    h
  };
}

function setGoal(r, snap = false) {
  goal = r;
  if (snap || reduceMotion()) {
    view = { ...r };
    apply();
  }
}

/** Every rebuild of the board starts from the whole board. */
export function zoomBoardBuilt(L) {
  base = { x: 0, y: 0, w: L.width, h: L.height };
  home = { ...base };
  view = { ...base };
  goal = { ...base };
  apply();
  if (mode === 'follow') rest(0);
}

/** Ease the view toward its goal; called from the frame loop. */
export function stepZoom(dt) {
  if (!view || same(view, goal)) return;
  const k = 1 - Math.exp(-dt * 8);
  for (const key of ['x', 'y', 'w', 'h']) view[key] += (goal[key] - view[key]) * k;
  if (same(view, goal)) view = { ...goal };
  apply();
}

export function getZoomMode() {
  return mode;
}

export function setZoomMode(next) {
  mode = next;
  clearTimeout(restTimer);
  svg.classList.toggle('is-zoomable', mode === 'free');
  svg.dataset.zoom = mode;
  if (mode === 'locked') setGoal({ ...home });
  else if (mode === 'follow') rest(0);
}

/** In follow mode, frame these board points (null: rest). */
export function follow(points) {
  if (mode !== 'follow' || !base) return;
  clearTimeout(restTimer);
  if (!points || !points.length) {
    rest(1400);
    return;
  }
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs) - FOLLOW_PAD;
  const minY = Math.min(...ys) - FOLLOW_PAD;
  setGoal(clamp({ x: minX, y: minY, w: Math.max(...xs) + FOLLOW_PAD - minX, h: Math.max(...ys) + FOLLOW_PAD - minY }, FOLLOW_MAX_ZOOM));
}

/** What follow mode shows when nothing is lit (null: the whole board). */
export function setRestProvider(fn) {
  restProvider = fn;
}

/** After `delay` ms with nothing lit, go to the resting view. */
export function rest(delay = 1400) {
  if (mode !== 'follow' || !base) return;
  clearTimeout(restTimer);
  restTimer = setTimeout(() => {
    const points = restProvider();
    if (points && points.length) follow(points);
    else setGoal({ ...home });
  }, delay);
}

/**
 * Rest on more than the board: the smallest view of its shape that holds the
 * board and these points (with a margin), inside `outer`. null goes back to
 * the board. A locked view, or a free one that was resting, eases along.
 */
export function setExtent(points, outer) {
  if (!base) return;
  const wasHome = same(goal, home);
  let next = { ...base };
  if (points && points.length && outer) {
    const pad = FOLLOW_PAD * 0.7;
    const x0 = Math.min(base.x, ...points.map((p) => p.x - pad));
    const y0 = Math.min(base.y, ...points.map((p) => p.y - pad));
    const x1 = Math.max(base.x + base.w, ...points.map((p) => p.x + pad));
    const y1 = Math.max(base.y + base.h, ...points.map((p) => p.y + pad));
    next = clamp({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, MAX_ZOOM, outer);
  }
  if (same(next, home)) return;
  home = next;
  if (mode === 'locked' || wasHome) setGoal({ ...home });
  else setGoal(clamp(goal, mode === 'follow' ? FOLLOW_MAX_ZOOM : MAX_ZOOM));
}

/** Wire the gestures once. They act only in free mode. */
export function initZoom(svgEl) {
  svg = svgEl;
  const pointers = new Map();
  let start = null; // view and pointer positions when the gesture began
  let moved = false;

  const toBoard = (clientX, clientY) => {
    const r = svg.getBoundingClientRect();
    return { x: view.x + ((clientX - r.left) / r.width) * view.w, y: view.y + ((clientY - r.top) / r.height) * view.h };
  };
  const centre = () => {
    const ps = [...pointers.values()];
    return { x: ps.reduce((a, p) => a + p.x, 0) / ps.length, y: ps.reduce((a, p) => a + p.y, 0) / ps.length };
  };
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
  };
  const begin = () => {
    start = { view: { ...view }, centre: centre(), spread: spread() };
  };

  svg.addEventListener('pointerdown', (e) => {
    if (mode !== 'free') return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) moved = false;
    try {
      svg.setPointerCapture(e.pointerId);
    } catch {
      /* ignore capture errors */
    }
    begin();
  });

  svg.addEventListener('pointermove', (e) => {
    if (mode !== 'free' || !pointers.has(e.pointerId) || !start) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const c = centre();
    if (!moved && Math.hypot(c.x - start.centre.x, c.y - start.centre.y) < DRAG_PX && pointers.size < 2) return;
    moved = true;
    // Pinch: scale about the start centre; both: pan by how far the centre moved
    const scale = pointers.size > 1 && start.spread ? start.spread / spread() : 1;
    const u = start.view.w / svg.getBoundingClientRect().width;
    const r = svg.getBoundingClientRect();
    const fx = (start.centre.x - r.left) / r.width;
    const fy = (start.centre.y - r.top) / r.height;
    const w = start.view.w * scale;
    const h = start.view.h * scale;
    const x = start.view.x + fx * (start.view.w - w) - (c.x - start.centre.x) * u;
    const y = start.view.y + fy * (start.view.h - h) - (c.y - start.centre.y) * u;
    setGoal(clamp({ x, y, w, h }), true);
  });

  const end = (e) => {
    if (!pointers.delete(e.pointerId)) return;
    if (pointers.size) begin();
    else start = null;
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);

  // A tap that ended a drag or pinch does not also play a letter.
  svg.addEventListener(
    'click',
    (e) => {
      if (mode === 'free' && moved) {
        e.stopImmediatePropagation();
        moved = false;
      }
    },
    true
  );

  svg.addEventListener(
    'wheel',
    (e) => {
      if (mode !== 'free') return;
      e.preventDefault();
      const at = toBoard(e.clientX, e.clientY);
      const factor = Math.exp(Math.max(-1, Math.min(1, e.deltaY * 0.0015)));
      const w = goal.w * factor;
      const h = goal.h * factor;
      // Keep the point under the cursor where it is
      const fx = (at.x - view.x) / view.w;
      const fy = (at.y - view.y) / view.h;
      setGoal(clamp({ x: at.x - fx * w, y: at.y - fy * h, w, h }));
    },
    { passive: false }
  );
}
