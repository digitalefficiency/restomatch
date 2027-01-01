import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { allUnknown, buildPayRun, unknownCount } from '../model';
import { payRunT, sentenceText, type Ctx } from '../text';
import { DEMO_NOW, row, TZ } from './fixtures';

// The JSX compiles to React.createElement (classic runtime in vitest), and the components barrel
// builds JSX at module load: set React first, then import the views.
(globalThis as unknown as { React?: typeof React }).React = React;
// The row's checkbox is the selection's (a client island over tRPC and the session, not under test here).
vi.mock('../selection', () => ({ RowCheck: () => null }));
const { HeldGroups } = await import('../held');
const { PayableTable } = await import('../payable');
const { PayRunTiles } = await import('../tiles');

/**
 * INV-03: `payRun.list` sends 0 for an invoice whose total is unknown (`COALESCE(total_incl_vat, 0)`),
 * and its row reads "לא זמין". A sum over rows that are all unknown (a group's head, the payable totals,
 * a tile) reads "לא זמין" in place of the amount and its basis, never ₪0.00, so the words on the screen
 * do not grow with such data (W2-16's budget holds in any spec order). A partly unknown sum prints the
 * known part; its unknown rows say "לא זמין". An invoice and its credit note that cancel out print a
 * real ₪0.00.
 */
const he: Ctx = { t: payRunT('he'), locale: 'he', now: DEMO_NOW, timeZone: TZ, today: '2026-10-25' };
const UNKNOWN = 'לא זמין';
const BASIS = 'כולל מע״מ';

/** The rendered words, without tags, direction marks and no-break spaces. */
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/[‎‏⁦-⁩]/g, '')
    .replace(/ /g, ' ');
const times = (text: string, part: string) => text.split(part).length - 1;

const held = (...totals: number[]) => {
  const rs = totals.map((total, i) => row({ number: `NT-1${i}`, total, holds: [{ kind: 'awaiting_review' }] }));
  const m = buildPayRun(rs, new Map());
  return words(renderToStaticMarkup(createElement(HeldGroups, { groups: m.groups, viewer: 'owner', ctx: he, supplierOf: () => 'ספק', canAnswer: true })));
};

const payable = (...totals: number[]) => {
  const rs = totals.map((total, i) => row({ number: `NT-2${i}`, total }));
  const m = buildPayRun(rs, new Map());
  return words(
    renderToStaticMarkup(
      createElement(PayableTable, { rows: m.payable, totalAgorot: m.payableAgorot, count: rs.length, figuresOnly: false, marking: false, ctx: he, supplierOf: () => 'ספק' }),
    ),
  );
};

const tiles = (agorot: number, count: number, allUnknownTile: boolean) => {
  const m = buildPayRun([], new Map());
  return words(
    renderToStaticMarkup(
      createElement(PayRunTiles, {
        locale: 'he',
        payable: { label: 'ניתן לשלם', count, agorot, allUnknown: allUnknownTile },
        // A known held tile beside it (no "0.00" of its own).
        held: { label: 'בהשהיה', count: 1, agorot: 12345, allUnknown: false },
        basis: 'כולל מע״מ',
        unknown: UNKNOWN,
        sentence: sentenceText(m.sentence, he),
      }),
    ),
  );
};

describe('the rule: "every row unknown", never "the sum is 0"', () => {
  it('counts the rows without a total', () => {
    expect(unknownCount([{ agorot: 0 }, { agorot: 5 }, { agorot: 0 }])).toBe(2);
    expect(allUnknown([{ agorot: 0 }, { agorot: 0 }])).toBe(true);
    // An invoice and its credit note: a real ₪0.00.
    expect(allUnknown([{ agorot: 12050 }, { agorot: -12050 }])).toBe(false);
    expect(allUnknown([])).toBe(false);
  });
});

describe('an unknown total is never summed into a figure that reads as known', () => {
  it('a group whose every invoice has no total: the head reads "לא זמין" in place of the sum and its basis', () => {
    const text = held(0);
    expect(text).not.toContain('0.00');
    // The row's amount and the head's sum.
    expect(times(text, UNKNOWN)).toBe(2);
    // No basis without an amount: the head's word count is the same as with a known sum.
    expect(text).not.toContain(BASIS);
    // A known total prints, with its basis (the control).
    const known = held(1234.5);
    expect(known).toContain('1,234.50');
    expect(known).toContain(BASIS);
    expect(known).not.toContain(UNKNOWN);
  });

  it('a group of an invoice and its credit note that cancel out: a real ₪0.00, never "לא זמין"', () => {
    const zero = held(120.5, -120.5);
    expect(zero).toContain('0.00');
    expect(zero).not.toContain(UNKNOWN);
  });

  it('a partly unknown group: the known sum with its basis; only the unknown row says "לא זמין"', () => {
    const part = held(0, 99);
    expect(part).toContain('99.00');
    expect(part).toContain(BASIS);
    expect(times(part, UNKNOWN)).toBe(1);
    // No extra words in the head for any number of unknown rows.
    expect(part).not.toContain('ללא סכום ידוע');
    expect(times(held(0, 0, 99), UNKNOWN)).toBe(2);
  });

  it('the payable table: "לא זמין" at a desk and on a phone; a cancelling total prints; a partial one says "+ N"', () => {
    const text = payable(0);
    expect(text).not.toContain('0.00');
    // The row (desk + phone card) and the totals (desk + phone).
    expect(times(text, UNKNOWN)).toBe(4);
    expect(payable(596.18)).toContain('596.18');
    const zero = payable(120.5, -120.5);
    expect(zero).toContain('0.00');
    expect(zero).not.toContain(UNKNOWN);
    const part = payable(0, 596.18);
    expect(part).toContain('596.18');
    expect(part).not.toContain('ללא סכום ידוע');
    // The unknown row only (desk row + phone card).
    expect(times(part, UNKNOWN)).toBe(2);
  });

  it('a tile: "לא זמין" in place of the figure and its basis when all its invoices have no total; empty or cancelling reads ₪0.00', () => {
    const all = tiles(0, 2, true);
    expect(all).toContain(UNKNOWN);
    expect(all).not.toContain('0.00');
    // The held tile beside it keeps its basis: one "כולל מע״מ" on the page, not two.
    expect(times(all, BASIS)).toBe(1);
    expect(tiles(0, 0, false)).toContain('0.00');
    expect(tiles(0, 2, false)).toContain('0.00');
    expect(tiles(0, 2, false)).not.toContain(UNKNOWN);
    expect(times(tiles(590102, 8, false), BASIS)).toBe(2);
    expect(tiles(590102, 8, false)).toContain('5,901.02');
  });
});
