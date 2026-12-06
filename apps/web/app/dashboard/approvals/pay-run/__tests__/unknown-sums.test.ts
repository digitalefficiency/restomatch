import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildPayRun } from '../model';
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
 * and a row reads "לא זמין". A sum over such rows only (a group's head, the payable totals, a tile)
 * reads "לא זמין" too, never ₪0.00; a known sum prints as before.
 */
const he: Ctx = { t: payRunT('he'), locale: 'he', now: DEMO_NOW, timeZone: TZ, today: '2026-10-25' };
const UNKNOWN = 'לא זמין';

/** The rendered words, without tags, direction marks and no-break spaces. */
const words = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/[‎‏⁦-⁩]/g, '')
    .replace(/ /g, ' ');

const held = (total: number) => {
  const r = row({ number: 'NT-1', total, holds: [{ kind: 'awaiting_review' }] });
  const m = buildPayRun([r], new Map());
  return words(renderToStaticMarkup(createElement(HeldGroups, { groups: m.groups, viewer: 'owner', ctx: he, supplierOf: () => 'ספק', canAnswer: true })));
};

const payable = (total: number) => {
  const r = row({ number: 'NT-2', total });
  const m = buildPayRun([r], new Map());
  return words(
    renderToStaticMarkup(
      createElement(PayableTable, { rows: m.payable, totalAgorot: m.payableAgorot, count: 1, figuresOnly: false, ctx: he, supplierOf: () => 'ספק' }),
    ),
  );
};

const tiles = (agorot: number, count: number) => {
  const m = buildPayRun([], new Map());
  return words(
    renderToStaticMarkup(
      createElement(PayRunTiles, {
        locale: 'he',
        payable: { label: 'ניתן לשלם', count, agorot },
        // A known held tile beside it (no "0.00" of its own).
        held: { label: 'בהשהיה', count: 1, agorot: 12345 },
        basis: 'כולל מע״מ',
        unknown: UNKNOWN,
        sentence: sentenceText(m.sentence, he),
      }),
    ),
  );
};

describe('an unknown total is never summed into ₪0.00', () => {
  it('a group whose every invoice has no total: the head reads "לא זמין", as its row does', () => {
    const text = held(0);
    expect(text).not.toContain('0.00');
    // The row's amount and the head's sum.
    expect(text.split(UNKNOWN).length - 1).toBe(2);
    // A known total prints, with its basis (the control).
    const known = held(1234.5);
    expect(known).toContain('1,234.50');
    expect(known).not.toContain(UNKNOWN);
  });

  it('the payable table: the totals row reads "לא זמין" at a desk and on a phone', () => {
    const text = payable(0);
    expect(text).not.toContain('0.00');
    // The row (desk + phone card) and the totals (desk + phone).
    expect(text.split(UNKNOWN).length - 1).toBe(4);
    expect(payable(596.18)).toContain('596.18');
  });

  it('a tile with invoices whose totals are all unknown reads "לא זמין"; an empty tile still reads ₪0.00', () => {
    expect(tiles(0, 2)).toContain(UNKNOWN);
    expect(tiles(0, 2)).not.toContain('0.00');
    expect(tiles(0, 0)).toContain('0.00');
    expect(tiles(590102, 8)).toContain('5,901.02');
  });
});
