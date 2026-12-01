import { describe, it, expect } from 'vite-plus/test';
import { computeLayout, digitBranchFor } from './layout.js';
import { TREE_NODES, NODE_BY_CODE, textToMorse, codeToMorse, isLeaf, tokenize } from './tree-data.js';

describe('tree data', () => {
  it('has 26 letters, 10 digits and 3 blank junctions on the board', () => {
    const count = (kind) => TREE_NODES.filter((n) => n.kind === kind).length;
    expect(count('letter')).toBe(26);
    expect(count('digit')).toBe(10);
    expect(count('junction')).toBe(3);
  });

  it('every board node hangs off its parent', () => {
    for (const n of TREE_NODES) expect(NODE_BY_CODE[n.code.slice(0, -1)]).toBeTruthy();
  });

  it('writes Morse for text, digits, signs and prosigns', () => {
    expect(textToMorse('sos hi')).toBe('... --- ... / .... ..');
    expect(textToMorse('73 <SK>')).toBe('--... ...-- / ...-.-');
    expect(textToMorse('R?')).toBe('.-. ..--..');
    expect(codeToMorse('-.-.')).toBe('— · — ·');
  });

  it('drops what it cannot send', () => {
    expect(tokenize('a#b <XX> c')).toEqual(['A', 'B', ' ', 'C']); // unknown prosign dropped whole
  });

  it('marks dead ends', () => {
    expect(isLeaf('.....')).toBe(true); // 5
    expect(isLeaf('....')).toBe(false); // H: 4 and 5 go on from it
    expect(isLeaf('.')).toBe(false); // E
  });
});

const crosses = (a, b) => {
  // Proper intersection of two segments that share no end point.
  const shared = [a.from, a.to].some((p) => p === b.from || p === b.to);
  if (shared) return false;
  const d = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const [p1, p2, p3, p4] = [a.from, a.to, b.from, b.to];
  return d(p3, p4, p1) * d(p3, p4, p2) < 0 && d(p1, p2, p3) * d(p1, p2, p4) < 0;
};

for (const [mode, digits] of [['landscape', true], ['portrait', true], ['landscape', false], ['portrait', false]]) {
  describe(`${mode} board${digits ? '' : ', letters only'}`, () => {
    const L = computeLayout(mode, { digits });

    it('places every letter inside the board', () => {
      for (const n of L.nodes) {
        expect(n.x).toBeGreaterThan(0);
        expect(n.x).toBeLessThan(L.width);
        expect(n.y).toBeGreaterThan(0);
        expect(n.y).toBeLessThan(L.height);
      }
    });

    it('has no crossing lines', () => {
      for (let i = 0; i < L.edges.length; i++) {
        for (let j = i + 1; j < L.edges.length; j++) {
          expect(crosses(L.edges[i], L.edges[j]), `${L.edges[i].to.id} x ${L.edges[j].to.id}`).toBe(false);
        }
      }
    });

    it('follows the direction rule', () => {
      // Landscape: dash side is left of the root, dot side right; portrait turns it on its side.
      for (const n of L.nodes) {
        const dashSide = n.code[0] === '-';
        if (mode === 'landscape') expect(dashSide ? n.x < L.root.x : n.x > L.root.x).toBe(true);
        else expect(dashSide ? n.y < L.root.y : n.y > L.root.y).toBe(true);
      }
    });
  });
}

describe('letters board', () => {
  for (const mode of ['landscape', 'portrait']) {
    const full = computeLayout(mode);
    const letters = computeLayout(mode, { digits: false });

    it(`${mode}: has all 26 letters and nothing else`, () => {
      expect(letters.nodes.map((n) => n.kind).every((k) => k === 'letter')).toBe(true);
      expect(letters.nodes.length).toBe(26);
    });

    it(`${mode}: keeps the full board's proportions, so the board does not resize`, () => {
      expect(letters.width / letters.height).toBeCloseTo(full.width / full.height, 2);
    });

    it(`${mode}: draws larger in the same space`, () => {
      expect(full.width / letters.width).toBeGreaterThan(1.1);
    });

    it(`${mode}: keeps every letter where the full board has it, relative to the root`, () => {
      for (const n of letters.nodes) {
        const f = full.byId[n.id];
        expect(n.x - letters.root.x).toBeCloseTo(f.x - full.root.x, 6);
        expect(n.y - letters.root.y).toBeCloseTo(f.y - full.root.y, 6);
      }
    });
  }
});

describe('digit branch on the letters board', () => {
  const ids = (code) => digitBranchFor(code).map((n) => n.id);

  it('adds nothing for letters with no digit after them', () => {
    for (const code of ['', '.', '-', '.-', '-.-.', '--.-', '-.-', '.-.']) expect(ids(code)).toEqual([]);
  });

  it('grows the next steps as roots from a letter next to the digits', () => {
    expect(ids('....').sort()).toEqual(['4', '5']); // H
  });

  it('starts the roots two steps early, so they show on the way', () => {
    expect(ids('---').sort()).toEqual(['0', '8', '9', 'j----', 'j---.']); // O
    expect(ids('...').sort()).toEqual(['3', '4', '5']); // S
    expect(ids('--').sort()).toEqual(['j----', 'j---.']); // M: the junctions only
    expect(ids('.--')).toEqual(['1']); // W
  });

  it('keeps the keyed path and grows what one more symbol reaches', () => {
    expect(ids('----').sort()).toEqual(['0', '9', 'j----']);
    expect(ids('-----').sort()).toEqual(['0', 'j----']);
    expect(ids('.----')).toEqual(['1']);
  });

  it('lists parents before children, so each root grows from something drawn', () => {
    const list = digitBranchFor('---');
    for (const n of list) {
      const parentAt = list.findIndex((m) => m.id === n.parent);
      expect(parentAt).toBeLessThan(list.indexOf(n));
    }
  });

  it('only ever adds digits and junctions', () => {
    for (const code of ['....', '---', '----', '..--', '-....']) {
      expect(digitBranchFor(code).every((n) => n.kind !== 'letter')).toBe(true);
    }
  });
});
