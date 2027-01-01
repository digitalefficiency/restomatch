import { describe, expect, it } from 'vitest';
import {
  MAX_EXACT_NOTES,
  MAX_FITTING_SETS,
  MAX_SEARCH_STEPS,
  proposeNoteSets,
  setQtyTolerance,
  type NoteSetInput,
  type SetCandidate,
} from '../match/consolidatedPropose';

/**
 * AU-09 acceptance 1 · which delivery notes an invoice covers, by quantities. Pure: no database.
 */
const MILK = 'p:milk';
const EGGS = 'p:eggs';

const cand = (grId: string, day: number, qtyByProduct: Record<string, number>, valueAgorot = 0, number: string | null = null): SetCandidate => ({
  grId,
  number,
  receivedAt: new Date(Date.UTC(2026, 11, day, 6)),
  valueAgorot,
  qtyByProduct,
  otherGoods: false,
});
const input = (billed: Record<string, number>, candidates: SetCandidate[], over: Partial<NoteSetInput> = {}): NoteSetInput => ({
  subtotalAgorot: 0,
  billed: Object.entries(billed).map(([key, qty]) => ({ key, unit: 'יח׳', qty })),
  listedNumbers: [],
  candidates,
  ...over,
});
const ids = (r: ReturnType<typeof proposeNoteSets>) => r.sets.map((s) => s.grIds);

describe('proposeNoteSets · listed', () => {
  it('the set is the listed notes that were found, never searched', () => {
    const r = proposeNoteSets(
      input({ [MILK]: 99 }, [cand('b', 5, { [MILK]: 3 }, 300, '2'), cand('a', 3, { [MILK]: 1 }, 100, '1')], { listedNumbers: ['1', '2'], subtotalAgorot: 500 }),
    );
    expect(r).toMatchObject({ mode: 'listed', result: 'exact', searched: 0, truncated: false, more: false });
    expect(ids(r)).toEqual([['a', 'b']]);
    expect(r.sets[0]!.valueGapAgorot).toBe(100);
  });
  it('a listed note that was not found: the set does not cover the invoice', () => {
    const r = proposeNoteSets(input({ [MILK]: 1 }, [cand('a', 3, { [MILK]: 1 }, 0, '1')], { listedNumbers: ['1', '2'] }));
    expect(r.result).toBe('none');
    expect(ids(r)).toEqual([['a']]);
  });
  it('none of the listed notes was found: no set', () => {
    expect(proposeNoteSets(input({ [MILK]: 1 }, [], { listedNumbers: ['1'] }))).toMatchObject({ mode: 'listed', result: 'none', sets: [] });
  });
});

describe('proposeNoteSets · search by quantities', () => {
  it('one set fits → exact, in date order', () => {
    const r = proposeNoteSets(input({ [MILK]: 15, [EGGS]: 2 }, [cand('c', 9, { [MILK]: 7 }), cand('b', 5, { [MILK]: 5 }), cand('a', 3, { [MILK]: 10, [EGGS]: 2 })]));
    expect(r).toMatchObject({ mode: 'search', result: 'exact', truncated: false, more: false });
    expect(ids(r)).toEqual([['a', 'b']]);
  });
  it('equal ₪ but different products: only the quantities decide', () => {
    const r = proposeNoteSets(input({ [MILK]: 10 }, [cand('a', 3, { [MILK]: 10 }, 5000), cand('b', 4, { [EGGS]: 5 }, 5000)], { subtotalAgorot: 5000 }));
    expect(r.result).toBe('exact');
    expect(ids(r)).toEqual([['a']]);
  });
  it('every price 5% higher: the set still fits, and the ₪ gap is only reported', () => {
    const r = proposeNoteSets(
      input({ [MILK]: 30 }, [cand('a', 3, { [MILK]: 10 }, 10_000), cand('b', 4, { [MILK]: 20 }, 20_000), cand('c', 5, { [MILK]: 31.5 }, 31_500)], { subtotalAgorot: 31_500 }),
    );
    expect(r.result).toBe('exact');
    expect(r.sets[0]).toMatchObject({ grIds: ['a', 'b'], qtyMisfit: 0, valueGapAgorot: 1500 });
  });
  it('two sets with the same quantities → ambiguous, the nearer ₪ first', () => {
    const r = proposeNoteSets(
      input({ [MILK]: 15 }, [cand('a', 3, { [MILK]: 10 }, 1000), cand('b', 4, { [MILK]: 5 }, 900), cand('c', 5, { [MILK]: 5 }, 500)], { subtotalAgorot: 1500 }),
    );
    expect(r.result).toBe('ambiguous');
    expect(ids(r)).toEqual([['a', 'c'], ['a', 'b']]);
    expect(r.more).toBe(false);
  });
  it('sets that differ in quantity misfit: the nearest is proposed, the other is kept as an alternative', () => {
    const r = proposeNoteSets(input({ [MILK]: 1000 }, [cand('a', 3, { [MILK]: 500 }), cand('b', 4, { [MILK]: 498 }), cand('c', 5, { [MILK]: 500 })]));
    expect(r.result).toBe('exact');
    expect(ids(r)[0]).toEqual(['a', 'c']);
    expect(r.sets.length).toBe(3);
  });
  it('a note whose number a line names is always in the set', () => {
    // `72` is billed by the line that names it, so its milk is not among what is searched.
    const notes = [cand('a', 3, { [MILK]: 5 }, 0, '71'), { ...cand('b', 4, {}, 0, '72'), otherGoods: true }, cand('c', 5, { [MILK]: 3 }, 0, '73')];
    expect(ids(proposeNoteSets(input({}, notes, { namedNumbers: ['72'] })))).toEqual([['b']]);
    const r = proposeNoteSets(input({ [MILK]: 5 }, notes, { namedNumbers: ['72'] }));
    expect(r.result).toBe('exact');
    expect(ids(r)).toEqual([['a', 'b']]);
  });
  it('a note with goods the invoice does not bill is never in a set; an empty note makes no second option', () => {
    const r = proposeNoteSets(
      input({ [MILK]: 5 }, [cand('a', 3, { [MILK]: 5 }), { ...cand('b', 4, { [MILK]: 5 }), otherGoods: true }, cand('c', 5, {}), cand('d', 6, { [MILK]: 0 })]),
    );
    expect(r.result).toBe('exact');
    expect(ids(r)).toEqual([['a']]);
  });
  it('nothing fits → none, no set', () => {
    expect(proposeNoteSets(input({ [MILK]: 7 }, [cand('a', 3, { [MILK]: 5 }), cand('b', 4, { [MILK]: 5 })]))).toMatchObject({ result: 'none', sets: [] });
    expect(proposeNoteSets(input({ [MILK]: 7 }, []))).toMatchObject({ result: 'none', sets: [] });
    expect(proposeNoteSets(input({}, [cand('a', 3, { [MILK]: 5 })]))).toMatchObject({ result: 'none', sets: [] });
  });
  it('one piece missing of 24 does not fit; a rounding of the scale does', () => {
    expect(proposeNoteSets(input({ [MILK]: 24 }, [cand('a', 3, { [MILK]: 23 })])).result).toBe('none');
    const kg = { ...input({}, [cand('a', 3, { [MILK]: 12.3 })]), billed: [{ key: MILK, unit: 'ק״ג', qty: 12.35 }] };
    expect(proposeNoteSets(kg).result).toBe('exact');
  });
});

describe('proposeNoteSets · bounded and deterministic', () => {
  it('a branch that overshoots a product is cut: far fewer steps than every subset', () => {
    // Twelve notes of 3 and a bill of 2 notes of 5 and one of 3: 2^14 subsets by brute force.
    const notes = [...Array.from({ length: 12 }, (_, i) => cand(`n${i}`, i + 1, { [MILK]: 7 + i, [EGGS]: 1 })), cand('x', 20, { [MILK]: 2, [EGGS]: 1 }), cand('y', 21, { [MILK]: 3, [EGGS]: 1 })];
    const r = proposeNoteSets(input({ [MILK]: 5, [EGGS]: 2 }, notes));
    expect(ids(r)).toEqual([['x', 'y']]);
    expect(r.searched).toBeLessThan(2 ** 14 / 10);
  });
  it('a daily supplier: 60 notes that are all billed need no search at all, and are proven the only set', () => {
    const notes = Array.from({ length: 60 }, (_, i) => cand(`n${String(i).padStart(2, '0')}`, 1 + i / 2.5, { [MILK]: 3 + (i % 4) }));
    const total = notes.reduce((s, n) => s + n.qtyByProduct[MILK]!, 0);
    const r = proposeNoteSets(input({ [MILK]: total }, notes));
    expect(r).toMatchObject({ result: 'exact', truncated: false });
    expect(r.sets[0]!.grIds).toHaveLength(60);
  });
  it(`more than ${MAX_EXACT_NOTES} notes to choose from → truncated; the two ends of the month are tried`, () => {
    const notes = Array.from({ length: MAX_EXACT_NOTES + 1 }, (_, i) => cand(`n${String(i).padStart(2, '0')}`, i + 1, { [MILK]: 5 }));
    const r = proposeNoteSets(input({ [MILK]: 50 }, notes));
    expect(r).toMatchObject({ truncated: true, more: true, result: 'ambiguous' });
    expect(ids(r)).toEqual([notes.slice(0, 10).map((n) => n.grId), notes.slice(-10).map((n) => n.grId)]);
  });
  it('60 candidates, and the worst case of 24 equal notes: within 300 ms, the same answer in any input order', () => {
    const many = Array.from({ length: 60 }, (_, i) => cand(`n${String(i).padStart(2, '0')}`, 1 + i / 2.5, { [MILK]: 2 + (i % 7), [EGGS]: 1 + (i % 3) }));
    const equal = Array.from({ length: 24 }, (_, i) => cand(`e${String(i).padStart(2, '0')}`, i + 1, { [MILK]: 5 }));
    for (const inp of [input({ [MILK]: 101, [EGGS]: 40 }, many), input({ [MILK]: 60 }, equal)]) {
      const t = performance.now();
      const r = proposeNoteSets(inp);
      expect(performance.now() - t).toBeLessThan(300);
      expect(r.searched).toBeLessThanOrEqual(MAX_SEARCH_STEPS);
      expect(r.sets.length).toBeLessThanOrEqual(MAX_FITTING_SETS);
      const again = proposeNoteSets({ ...inp, candidates: [...inp.candidates].reverse() });
      expect(again).toEqual(r);
    }
  });
  it('agrees with trying every subset, on 300 random small cases', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let k = 0; k < 300; k++) {
      const notes = Array.from({ length: 1 + rnd(8) }, (_, i) => cand(`n${i}`, i + 1, { [MILK]: 1 + rnd(5), ...(rnd(2) ? { [EGGS]: 1 + rnd(3) } : {}) }));
      const billed = { [MILK]: 1 + rnd(15), [EGGS]: 1 + rnd(5) };
      const all: string[][] = [];
      for (let m = 1; m < 2 ** notes.length; m++) {
        const s = notes.filter((_, i) => m & (1 << i));
        const sum = (key: string) => s.reduce((a, n) => a + (n.qtyByProduct[key] ?? 0), 0);
        if (sum(MILK) === billed[MILK] && sum(EGGS) === billed[EGGS]) all.push(s.map((n) => n.grId));
      }
      const r = proposeNoteSets(input(billed, notes));
      expect(r.result).toBe(all.length === 0 ? 'none' : all.length === 1 ? 'exact' : 'ambiguous');
      expect(r.sets.length).toBe(Math.min(all.length, MAX_FITTING_SETS));
      expect(r.more).toBe(all.length > MAX_FITTING_SETS);
      for (const s of ids(r)) expect(all).toContainEqual(s);
    }
  });
});

describe('proposeNoteSets · never exact when it is not known', () => {
  it('a cut search that found one set offers it as an option', () => {
    const qty = [11, 12, 19, 10, 9, 15, 7, 11, 13, 14, 10, 10, 19, 12, 7, 14, 5, 5, 16, 5, 10, 14, 10, 5, 18];
    const r = proposeNoteSets(input({ [MILK]: 253 }, qty.map((q, i) => cand(`n${String(i).padStart(2, '0')}`, i + 1, { [MILK]: q }))));
    expect(r).toMatchObject({ truncated: true, more: true });
    expect(r.result).not.toBe('exact');
  });
  it('two sets whose distance differs only by adding floats are a tie', () => {
    const notes = [4.147, 21.452, 12.451, 13.148].map((q, i) => cand(`n${i}`, i + 1, { [MILK]: q }));
    const r = proposeNoteSets({ ...input({}, notes), billed: [{ key: MILK, unit: 'kg', qty: 25.6 }] });
    expect(r.result).toBe('ambiguous');
    expect(ids(r)).toEqual(expect.arrayContaining([['n0', 'n1'], ['n2', 'n3']]));
  });
  it('a set with no note is no set', () => {
    const r = proposeNoteSets({ ...input({}, [cand('a', 3, { [MILK]: 5 })]), billed: [{ key: MILK, unit: 'kg', qty: 0.001 }] });
    expect(r).toMatchObject({ result: 'none', sets: [] });
  });
  it('a named number with no note to compare: what was found, never exact', () => {
    const notes = [cand('a', 3, { [MILK]: 5 }, 0, '71'), cand('b', 4, { [MILK]: 5 })];
    expect(proposeNoteSets(input({}, notes, { namedNumbers: ['71', '72'] }))).toMatchObject({ result: 'none', sets: [{ grIds: ['a'] }] });
    expect(proposeNoteSets(input({}, notes, { namedNumbers: ['72'] }))).toMatchObject({ result: 'none', sets: [] });
  });
});

describe('setQtyTolerance', () => {
  it('half a percent; at least a gram or a millilitre; pieces have no floor', () => {
    expect(setQtyTolerance(200, 'יח׳')).toBe(1);
    expect(setQtyTolerance(10, 'יח׳')).toBeCloseTo(0.05, 9);
    expect(setQtyTolerance(0.1, 'ק״ג')).toBeCloseTo(0.001, 9);
    expect(setQtyTolerance(100, 'גרם')).toBe(1);
    expect(setQtyTolerance(0.1, 'ליטר')).toBeCloseTo(0.001, 9);
  });
});
