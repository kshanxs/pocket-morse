/**
 * Turning keyed symbols into characters, with the timing rules that keep
 * fast keying from losing letters. Pure functions, so the rules are tested
 * directly (decoder.test.js).
 *
 * `gaps[i]` is the pause before symbol i of a code, in ms (gaps[0] is 0).
 *
 * Two rules:
 * 1. A symbol that makes the run impossible (no character starts with it)
 *    means the next character was started without a letter gap. The run is
 *    split at its longest pause: the head must be a character, the tail the
 *    start of one. S then O keyed with no gap (...---) becomes S + O.
 * 2. A finished run of five or more symbols (a digit, sign or prosign) with
 *    one pause far longer than the rest is two characters, not one:
 *    ... then -- with a clear hesitation is S + M, an even ...-- is 3.
 *    Shorter runs (letters) are never second-guessed, so slow, uneven
 *    keying of a letter reads as that letter.
 */
import { charFor, isPrefix } from './tree-data.js';

// Rule 2: the long pause must be at least this many dot units, and this many
// times the typical pause inside the run. A standard letter gap is 3 units.
const SPLIT_MIN_UNITS = 3;
const SPLIT_RATIO = 3;

function median(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * All ways to cut `code` into a character + a valid rest, best first.
 * The longest pause wins, but pauses within `tolerance` ms of it count as a
 * tie (a thumb is never perfectly even); a tie goes to the cut where dots turn
 * into dashes or back (...|---), then to the longest first character.
 */
function cuts(code, gaps, tailOk, tolerance) {
  const out = [];
  for (let i = 1; i < code.length; i++) {
    const head = charFor(code.slice(0, i));
    const tail = code.slice(i);
    if (head && tailOk(tail)) out.push({ at: i, head, tail, pause: gaps[i] || 0 });
  }
  if (!out.length) return out;
  const longest = Math.max(...out.map((c) => c.pause));
  const tier = (c) => (c.pause >= longest - tolerance ? 1 : 0);
  const turn = (c) => (code[c.at - 1] !== code[c.at] ? 1 : 0);
  return out.sort((a, b) => tier(b) - tier(a) || turn(b) - turn(a) || b.at - a.at || b.pause - a.pause);
}

/**
 * Add one symbol to the run.
 * Returns { code, gaps, committed: [chars] } or { error: true } when nothing
 * can be made of it (the run is dropped).
 */
export function addSymbol(code, gaps, sym, pause, dotUnit) {
  const g = gaps.slice(0, code.length);
  g.push(code ? Math.max(0, pause) : 0);
  const next = code + sym;
  if (isPrefix(next)) return { code: next, gaps: g, committed: [] };

  const [best] = cuts(next, g, isPrefix, dotUnit);
  if (!best) return { error: true };
  const tailGaps = [0, ...g.slice(best.at + 1)];
  // The head is a finished run too: a long one may itself be two letters
  // (-- then --- reads 0 until the clear pause splits it into M + O).
  const head = finishRun(best.head.code, g.slice(0, best.at), dotUnit) || [best.head];
  return { code: best.tail, gaps: tailGaps, committed: head };
}

/**
 * The run is finished (letter gap passed): the characters it makes, or null
 * when it is not a character and cannot be split into two.
 */
export function finishRun(code, gaps, dotUnit) {
  if (!code) return [];
  const g = gaps.slice(0, code.length);
  const whole = charFor(code);

  if (whole && code.length < 5) return [whole];

  const [best] = cuts(code, g, (t) => !!charFor(t), dotUnit);
  if (!whole) return best ? [best.head, charFor(best.tail)] : null;

  // A long character: split only on a clear pause.
  if (best) {
    const others = g.slice(1).filter((_, k) => k + 1 !== best.at);
    const typical = Math.max(median(others), dotUnit);
    if (best.pause >= SPLIT_MIN_UNITS * dotUnit && best.pause >= SPLIT_RATIO * typical) {
      return [best.head, charFor(best.tail)];
    }
  }
  return [whole];
}
