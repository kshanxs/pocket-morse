import { describe, it, expect } from 'vite-plus/test';
import WORDS from './words.json';

// The levels follow the Morse, not the dictionary: easy words use only the
// six shortest letters, medium adds the three-symbol letters, hard needs at
// least one four-symbol letter.
const EASY = 'ETIANM';
const MEDIUM = 'SURWDKGO';
const HARD = 'HVFLPJBXCYZQ';
const only = (word, letters) => [...word].every((ch) => letters.includes(ch));
const some = (word, letters) => [...word].some((ch) => letters.includes(ch));

describe('quiz words', () => {
  it('has three levels', () => {
    expect(Object.keys(WORDS)).toEqual(['easy', 'medium', 'hard']);
  });

  it('holds plain capital words of 1 to 7 letters, no repeats', () => {
    const all = [...WORDS.easy, ...WORDS.medium, ...WORDS.hard];
    for (const w of all) expect(w).toMatch(/^[A-Z]{1,7}$/);
    expect(new Set(all).size).toBe(all.length);
  });

  it('puts each word in the level its letters belong to', () => {
    for (const w of WORDS.easy) expect(only(w, EASY), w).toBe(true);
    for (const w of WORDS.medium) {
      expect(only(w, EASY + MEDIUM) && some(w, MEDIUM), w).toBe(true);
    }
    for (const w of WORDS.hard) expect(some(w, HARD), w).toBe(true);
  });
});
