import { reduceMotion } from './motion.js';
/**
 * Lightweight DOM particle FX for successful commits.
 * Fixed #fxLayer container (CSS handles the flight animation via
 * --dx/--dy custom properties); particles self-destroy.
 */
const FX_LAYER_ID = 'fxLayer';
const MAX_PARTICLES = 24;

function fxLayer() {
  return document.getElementById(FX_LAYER_ID);
}

/**
 * @param {DOMRect} rect   source rect to burst from (center used)
 * @param {string} color   css color, e.g. '#22ff66'
 */
export function spawnBurst(rect, color = '#22ff66') {
  const layer = fxLayer();
  if (!layer || !rect || reduceMotion()) return;

  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const count = 7 + Math.floor(Math.random() * 4);

  for (let i = 0; i < count; i++) {
    const el = document.createElement('span');
    el.className = 'spark';
    const angle = Math.random() * Math.PI * 2;
    const dist = 34 + Math.random() * 46;
    el.style.setProperty('--dx', `${Math.cos(angle) * dist}px`);
    el.style.setProperty('--dy', `${Math.sin(angle) * dist - 14}px`);
    el.style.left = `${cx}px`;
    el.style.top = `${cy}px`;
    el.style.background = color;
    el.style.boxShadow = `0 0 8px ${color}`;
    el.style.animationDuration = `${0.65 + Math.random() * 0.45}s`;
    layer.appendChild(el);
    el.addEventListener('animationend', () => el.remove(), { once: true });
    // Hard cap: drop the oldest extras so nothing piles up
    while (layer.childElementCount > MAX_PARTICLES) {
      layer.firstChild.remove();
    }
  }
}

export function clearFx() {
  const layer = fxLayer();
  if (layer) layer.innerHTML = '';
}
