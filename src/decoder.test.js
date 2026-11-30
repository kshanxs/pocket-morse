import { describe, it, expect } from 'vite-plus/test';
import { addSymbol, finishRun } from './decoder.js';
import { CHAR_BY_ID, PROSIGNS, isPrefix } from './tree-data.js';

const DOT = 86; // 14 wpm

/**
 * Key a sequence like "...|---|..." where each character is a symbol and
 * each pause before it comes from `pauseFor(i, prevChar)`. Returns the
 * text, or "!" where a run was dropped.
 */
const LETTER_GAP = Math.round(DOT * 6.5); // as in main.js: the app commits after this pause

function key(symbols, pauses) {
  let code = '';
  let gaps = [];
  let out = '';
  [...symbols].forEach((sym, i) => {
    const pause = pauses[i] ?? 100;
    if (code && pause >= LETTER_GAP) {
      const done = finishRun(code, gaps, DOT);
      out += done ? done.map((c) => c.id).join('') : '!';
      code = '';
      gaps = [];
    }
    const r = addSymbol(code, gaps, sym, pause, DOT);
    if (r.error) {
      out += '!';
      code = '';
      gaps = [];
      return;
    }
    out += r.committed.map((c) => c.id).join('');
    code = r.code;
    gaps = r.gaps;
  });
  const last = finishRun(code, gaps, DOT);
  return out + (last ? last.map((c) => c.id).join('') : '!');
}

/** Pauses for runs written with spaces: "... --- ..." -> 100 inside, `between` at spaces. */
function run(text, between, inside = 100) {
  const symbols = [];
  const pauses = [];
  let nextPause = 0;
  for (const ch of text) {
    if (ch === ' ') {
      nextPause = between;
      continue;
    }
    symbols.push(ch);
    pauses.push(symbols.length === 1 ? 0 : nextPause || inside);
    nextPause = 0;
  }
  return key(symbols.join(''), pauses);
}

describe('keying without a letter gap', () => {
  it('SOS with short gaps between letters', () => {
    expect(run('... --- ...', 180)).toBe('SOS');
    expect(run('... --- ...', 130)).toBe('SOS');
  });

  it('SOS on the paddles with jittery, nearly even timing', () => {
    // Paddle pauses count from the end of each tone: dots ~94 ms apart, a
    // dash's tail makes ~142 ms, the letter breaks are only a little longer.
    // Jitter under one dot (86 ms at 14 wpm) must not move the split. (More
    // than that and the timing really does say something else.)
    for (const j of [-40, -20, 0, 20, 40]) {
      for (const k of [-40, 0, 40]) {
        const p = [0, 94, 94, 184, 142 + j, 142 - j, 142 + k, 94, 94];
        expect(key('...---...', p), `jitter ${j}/${k}`).toBe('SOS');
      }
    }
  });

  it('SOS with perfectly even timing', () => {
    expect(run('... --- ...', 100)).toBe('SOS');
  });

  it('S then O even when ...-- is the digit 3 on the way', () => {
    expect(run('... ---', 160)).toBe('SO');
  });

  it('O then S past the 8 and its junction', () => {
    expect(run('--- ...', 160)).toBe('OS');
  });

  it('with the letter gap, words read right', () => {
    expect(run('-- --- .-. ... .', 600)).toBe('MORSE');
    expect(run('.... . .-.. .--.', 600)).toBe('HELP');
  });

  it('a long run hiding two letters splits at the clear pause (M O, not 0)', () => {
    expect(run('-- --- .-. ... .', 320).startsWith('MOR')).toBe(true);
  });

  it('never loses a symbol, whatever the timing (fuzz)', () => {
    // Random messages keyed with random pauses: every symbol keyed must come
    // out in some character, in order, and nothing is dropped.
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const ids = Object.keys(CHAR_BY_ID).filter((id) => /^[A-Z0-9]$/.test(id));
    for (let n = 0; n < 2000; n++) {
      const len = 1 + Math.floor(rand() * 6);
      const symbols = [];
      const pauses = [];
      for (let c = 0; c < len; c++) {
        const code = CHAR_BY_ID[ids[Math.floor(rand() * ids.length)]].code;
        [...code].forEach((sym, k) => {
          symbols.push(sym);
          pauses.push(symbols.length === 1 ? 0 : k ? 60 + rand() * 200 : 60 + rand() * 900);
        });
      }
      const out = key(symbols.join(''), pauses);
      expect(out).not.toContain('!');
      const tokens = out.match(/<[A-Z]{2}>|./g);
      expect(tokens.map((t) => CHAR_BY_ID[t].code).join(''), out).toBe(symbols.join(''));
    }
  });
});

describe('letters are never second-guessed', () => {
  it('a slow, even V', () => {
    expect(key('...-', [0, 250, 250, 250])).toBe('V');
  });

  it('a hesitant S', () => {
    expect(key('...', [0, 90, 300])).toBe('S');
  });

  it('a very uneven L', () => {
    expect(key('.-..', [0, 400, 90, 90])).toBe('L');
  });
});

describe('digits', () => {
  it('every digit keyed evenly', () => {
    for (const d of '0123456789') {
      const code = CHAR_BY_ID[d].code;
      expect(key(code, [])).toBe(d);
    }
  });

  it('five quick dots are 5', () => {
    expect(key('.....', [])).toBe('5');
  });

  it('a natural pause where dots turn to dashes is still 3', () => {
    expect(key('...--', [0, 100, 100, 250, 100])).toBe('3');
  });

  it('a clear letter-sized pause inside is two letters', () => {
    expect(key('...--', [0, 100, 100, 400, 100])).toBe('SM');
    expect(key('-....', [0, 450, 100, 100, 100])).toBe('TH');
  });
});

describe('signs and prosigns', () => {
  it('decode when keyed evenly', () => {
    expect(key('.-.-.-', [])).toBe('.');
    expect(key('--..--', [])).toBe(',');
    expect(key('..--..', [])).toBe('?');
    expect(key('-..-.', [])).toBe('/');
    for (const [name, { code }] of Object.entries(PROSIGNS)) expect(key(code, [])).toBe(`<${name}>`);
  });
});

describe('stopping on a code that is not a character', () => {
  it('splits it into two letters at the longest pause', () => {
    // ..-- is a junction on the board (on the way to 2), not a character
    expect(key('..--', [0, 100, 300, 100])).toBe('IM');
    expect(key('---.', [0, 100, 100, 300])).toBe('OE');
  });
});

describe('prefixes', () => {
  it('knows which runs can continue', () => {
    expect(isPrefix('...--')).toBe(true); // 3
    expect(isPrefix('...---')).toBe(false);
    expect(isPrefix('..--')).toBe(true); // junction towards 2 and ?
  });
});
