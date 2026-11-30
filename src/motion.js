/**
 * Whether the user asked for less motion (OS setting). Read on every call,
 * so changing the setting takes effect without a reload. Light, colour and
 * sound feedback stay; squash, stretch, jitter and particles are skipped.
 */
const query =
  typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

export function reduceMotion() {
  return !!query?.matches;
}
