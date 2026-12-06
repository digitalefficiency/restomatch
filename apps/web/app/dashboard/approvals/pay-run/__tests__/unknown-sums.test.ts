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
 * a tile) reads "לא זמין" too, never ₪0.00; a partly unknown sum prints the known part and
 * "+ N ללא סכום ידוע" (the batch bar's words); an invoice and its credit note that cancel out print a
 * real ₪0.00.
 */
const he: Ctx = { t: payRunT('he'), locale: 'he', now: DEMO_NOW, timeZone: TZ, today: '2026-10-25' };
const UNKNOWN = 'לא זמין';
const PLUS_ONE = '+ חשבונית אחת ללא סכום ידוע';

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
      createElement(PayableTable, { rows: m.payable, totalAgorot: m.payableAgorot, count: rs.length, figuresOnly: false, ctx: he, supplierOf: () => 'ספק' }),
    ),
  );
};

const tiles = (agorot: number, count: number, allUnknownTile: boolean, plus: string | null = null) => {
  const m = buildPayRun([], new Map());
  return words(
    renderToStaticMarkup(
      createElement(PayRunTiles, {
        locale: 'he',
        payable: { label: 'ניתן לשלם', count, agorot, allUnknown: allUnknownTile, plus },
        // A known held tile beside it (no "0.00" of its own).
        held: { label: 'בהשהיה', count: 1, agorot: 12345, allUnknown: false, plus: null },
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
  it('a group whose every invoice has no total: the head reads "לא זמין", as its row does', () => {
    const text = held(0);
    expect(text).not.toContain('0.00');
    // The row's amount and the head's sum.
    expect(times(text, UNKNOWN)).toBe(2);
    // A known total prints, with its basis (the control).
    const known = held(1234.5);
    expect(known).toContain('1,234.50');
    expect(known).not.toContain(UNKNOWN);
    expect(known).not.toContain('ללא סכום ידוע');
  });

  it('a group of an invoice and its credit note that cancel out: a real ₪0.00, never "לא זמין"', () => {
    const zero = held(120.5, -120.5);
    expect(zero).toContain('0.00');
    expect(zero).not.toContain(UNKNOWN);
  });

  it('a partly unknown group: the known sum, then "+ חשבונית אחת ללא סכום ידוע"', () => {
    const part = held(0, 99);
    expect(part).toContain('99.00');
    expect(part).toContain(PLUS_ONE);
    // Only the unknown row says "לא זמין".
    expect(times(part, UNKNOWN)).toBe(1);
    expect(held(0, 0, 99)).toContain('+ 2 ללא סכום ידוע');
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
    // Desk and phone totals.
    expect(times(part, PLUS_ONE)).toBe(2);
  });

  it('a tile: "לא זמין" when all its invoices have no total, "+ N" when some do; empty or cancelling reads ₪0.00', () => {
    expect(tiles(0, 2, true)).toContain(UNKNOWN);
    expect(tiles(0, 2, true)).not.toContain('0.00');
    expect(tiles(0, 0, false)).toContain('0.00');
    expect(tiles(0, 2, false)).toContain('0.00');
    expect(tiles(0, 2, false)).not.toContain(UNKNOWN);
    expect(tiles(590102, 8, false)).toContain('5,901.02');
    const part = tiles(590102, 9, false, PLUS_ONE);
    expect(part).toContain('5,901.02');
    expect(part).toContain(PLUS_ONE);
  });
});
