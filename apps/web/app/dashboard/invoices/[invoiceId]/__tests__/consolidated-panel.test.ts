import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ConsolidatedProposal } from '@restomatch/api';
import { createTranslator } from '@/lib/i18n/translate';
import { consolidated } from '@/lib/i18n/messages/consolidated';

// The JSX compiles to React.createElement (classic runtime in vitest), and the
// components barrel builds JSX at module load: set React first, then import the panel.
(globalThis as unknown as { React?: typeof React }).React = React;
const { ConsolidatedPanel } = await import('../consolidated-panel');

/**
 * G-04 §9: the ריכוז panel shows the proposal's review items and notes still being
 * counted as read-only rows, and never a red "פערים" card or a supplier letter asking
 * ₪0 when only review items keep the invoice from "תואמת".
 */
const note = (number: string, value: number) => ({
  grId: `gr-${number}`,
  poId: `po-${number}`,
  number,
  poRef: null,
  receivedAt: '2026-06-10T09:00:00.000Z',
  receivedValueIls: value,
  deltaIls: 0,
  status: 'covered' as const,
  alreadyBilledOn: null,
});

function proposal(over: Partial<ConsolidatedProposal>): ConsolidatedProposal {
  return {
    invoiceId: 'inv-1',
    supplierId: 's-1',
    invoiceStatus: 'parsed',
    periodStart: '2026-05-31T21:00:00.000Z',
    periodEnd: '2026-06-30T21:00:00.000Z',
    deliveryNotes: [note('9001', 34)],
    products: [],
    findings: [],
    claim: { exclIls: 0, inclIls: 0 },
    totals: { deliveryNotesIls: 34, invoiceSubtotalIls: 34, differenceIls: 0, leakIls: 0, invoiceTotalInclVat: 40.12 },
    status: 'matched',
    pendingNotes: [],
    reviewItems: [],
    ...over,
  };
}

const render = (p: ConsolidatedProposal, locale: 'he' | 'en' = 'he') =>
  renderToStaticMarkup(
    createElement(ConsolidatedPanel, {
      proposal: p,
      t: createTranslator(locale, consolidated),
      locale,
      supplierName: 'ספק',
      invoiceNumber: 'R-1',
    }),
  );
/** The text of the element carrying this data-testid (first match), tags stripped. */
const textOf = (html: string, testId: string) => {
  const i = html.indexOf(`data-testid="${testId}"`);
  if (i < 0) return null;
  const start = html.lastIndexOf('<', i);
  const tag = /^<(\w+)/.exec(html.slice(start))![1]!;
  const end = html.indexOf(`</${tag}>`, i);
  // Strip tags until none is left (one pass can rebuild a tag from the pieces around one it removed).
  let text = html.slice(start, end);
  for (let prev = ''; prev !== text; ) {
    prev = text;
    text = text.replace(/<[^<>]*>/g, '');
  }
  return text.replace(/[<>]/g, '').replace(/[‎‏⁦-⁩]/g, '');
};

describe('ConsolidatedPanel · G-04 §9 review items', () => {
  it('billed twice only: a T2 review row with the ₪ and the other invoice — no red "פערים" card, no ₪0 letter', () => {
    const html = render(
      proposal({
        status: 'differences',
        reviewItems: [
          { flag: 'note_billed_twice', tier: 'T2', noteNumber: '9001', amountIls: 36, otherInvoice: { invoiceId: 'i0', invoiceNumber: 'A-M-1' }, blocksMatched: true },
        ],
      }),
    );
    expect(html).not.toContain('data-testid="xmatch-differences"');
    expect(html).not.toContain('data-testid="xmatch-letter"');
    expect(html).not.toContain('נא לזכות');
    expect(html).toContain('data-testid="xmatch-review-only"');
    const row = textOf(html, 'xmatch-review-note_billed_twice')!;
    expect(row).toContain('אפשר שחויב פעמיים');
    expect(row).toContain('ת.מ. 9001');
    expect(row).toContain('חשבונית A-M-1');
    expect(row).toMatch(/36\.00/);
  });

  it('a note not in the system with an unknown ₪ never shows ₪0', () => {
    const html = render(
      proposal({
        status: 'differences',
        reviewItems: [{ flag: 'note_not_in_system', tier: 'warn', noteNumber: '7822', amountIls: null, otherInvoice: null, blocksMatched: true }],
      }),
    );
    const row = textOf(html, 'xmatch-review-note_not_in_system')!;
    expect(row).toContain('תעודה שלא נקלטה במערכת');
    expect(row).toContain('ת.מ. 7822');
    expect(row).not.toMatch(/0\.00/);
    expect(html).not.toContain('data-testid="xmatch-letter"');
  });

  it('a month-total line repeated on an earlier ריכוז reads as such, with its overlapping ₪', () => {
    const html = render(
      proposal({
        status: 'differences',
        reviewItems: [
          { flag: 'note_billed_twice', tier: 'T2', noteNumber: null, amountIls: 170, otherInvoice: { invoiceId: 'i0', invoiceNumber: 'R-JUN-A' }, blocksMatched: true },
        ],
      }),
    );
    const row = textOf(html, 'xmatch-review-note_billed_twice')!;
    expect(row).toContain('שורת סה״כ חודש');
    expect(row).toContain('חשבונית R-JUN-A');
    expect(row).toMatch(/170\.00/);
    expect(html).not.toContain('נא לזכות');
  });

  it('a note still being counted is a calm T4 row with the ₪ billed on it; the ריכוז reads neutral "pending", never green (Q6)', () => {
    const html = render(proposal({ status: 'pending', pendingNotes: [{ number: '7702', billedIls: 51 }] }));
    expect(textOf(html, 'xmatch-pending')).toContain('ממתינה לסיום ספירה');
    expect(html).not.toContain('data-testid="xmatch-matched"');
    expect(html).not.toContain('data-testid="xmatch-differences"');
    expect(html).not.toContain('data-testid="xmatch-letter"');
    expect(html).not.toContain('data-testid="xmatch-none"');
    const row = textOf(html, 'xmatch-review-pending')!;
    expect(row).toContain('עדיין בספירה');
    expect(row).toContain('ת.מ. 7702');
    expect(row).toMatch(/51\.00/);
  });

  it('a note from another month is a non-blocking row with its receipt day; the edge case is neutral', () => {
    const html = render(
      proposal({
        status: 'matched',
        reviewItems: [
          { flag: 'note_other_month', tier: 'T4', noteNumber: '7812', amountIls: 8.5, otherInvoice: null, receivedOn: '2026-07-01', daysOutside: 1, blocksMatched: false },
        ],
      }),
    );
    expect(html).toContain('data-testid="xmatch-matched"');
    const row = textOf(html, 'xmatch-review-note_other_month')!;
    expect(row).toContain('תעודת משלוח מחודש אחר');
    expect(row).toContain('ת.מ. 7812');
  });

  it('a real claim still gets its T2 card and its letter (no regression)', () => {
    const html = render(
      proposal({
        status: 'differences',
        claim: { exclIls: 2, inclIls: 0 },
        totals: { deliveryNotesIls: 34, invoiceSubtotalIls: 36, differenceIls: 2, leakIls: 2, invoiceTotalInclVat: 42.48 },
        findings: [
          {
            type: 'PRICE_HIGHER', severity: 'warn', productId: 'p', deliveryNoteNumber: '9001', alreadyBilledOn: null, basis: 'excl',
            productName: 'חלב', productNameEn: 'Milk', unit: 'kg', qty: 4, expected: 8.5, actual: 9, deltaAmount: 2, countsAsLeak: true,
          },
        ],
        reviewItems: [{ flag: 'note_not_in_system', tier: 'warn', noteNumber: '7822', amountIls: null, otherInvoice: null, blocksMatched: true }],
      }),
    );
    expect(html).toContain('data-testid="xmatch-differences"');
    expect(html).toContain('data-testid="xmatch-letter"');
    expect(html).not.toContain('data-testid="xmatch-review-only"');
    expect(html).toContain('data-testid="xmatch-review-note_not_in_system"');
  });

  /** Item 21: only what is wrong is marked, dates are whole, and the retired words are gone. */
  const product = (key: string, status: ConsolidatedProposal['products'][number]['status'], deltaIls = 0) => ({
    key, productId: key, name: key, nameEn: null, unit: null, qtyReceived: 4, qtyBilled: 4, poPrice: 8.5, billedPrice: 8.5, deltaIls, status,
  });
  const headers = (html: string) => {
    const at = html.indexOf('data-testid="xmatch-products"');
    return (html.slice(at, html.indexOf('</thead>', at)).match(/<th /g) ?? []).length;
  };

  it('products that match carry no badge and no empty column; a product with a gap keeps its own', () => {
    const quiet = render(proposal({ products: [product('בגט', 'ok'), product('פיתות', 'ok')] as never }));
    expect(quiet).not.toContain('תקין');
    expect(headers(quiet)).toBe(6);
    const gap = render(proposal({ products: [product('בגט', 'ok'), product('חלב', 'difference', 2)] as never }));
    expect(gap).not.toContain('תקין');
    expect(headers(gap)).toBe(7);
    const rows = gap.slice(gap.indexOf('data-testid="xmatch-products"')).split('<tr').slice(2);
    expect(rows[0]).not.toContain('פער');
    expect(rows[1]).toContain('פער');
  });

  it('dates are whole: the period and every note, in both languages', () => {
    const he = render(proposal({}));
    expect(he).toContain('01.06.2026 – 30.06.2026');
    expect(textOf(he, 'xmatch-notes')).toContain('10.06.2026');
    expect(he).not.toMatch(/ביוני|ביונ׳/);
    const en = render(proposal({}), 'en');
    expect(en).toContain('01/06/2026 – 30/06/2026');
    expect(textOf(en, 'xmatch-notes')).toContain('10/06/2026');
  });

  it('says "התאמה" and "פער", never the retired words', () => {
    const all = JSON.stringify(consolidated.he);
    expect(consolidated.he.title).toBe('התאמה מול תעודות משלוח');
    expect(consolidated.he.finding.vat).toBe('פער במע״מ');
    expect(all).not.toMatch(/הצלב|יוצלב|הפרש/);
    expect(JSON.stringify(consolidated.en)).not.toMatch(/cross-?match/i);
  });

  it('en: the pending card has its own copy (parity)', () => {
    const html = render(proposal({ status: 'pending', pendingNotes: [{ number: '7702', billedIls: 51 }] }), 'en');
    expect(textOf(html, 'xmatch-pending')).toContain('Waiting for a count to finish');
  });

  it('en renders the same rows (copy parity)', () => {
    const html = render(
      proposal({
        status: 'differences',
        reviewItems: [{ flag: 'note_billed_twice', tier: 'T2', noteNumber: '9001', amountIls: 36, otherInvoice: { invoiceId: 'i0', invoiceNumber: 'A-M-1' }, blocksMatched: true }],
      }),
      'en',
    );
    expect(textOf(html, 'xmatch-review-note_billed_twice')).toContain('Possibly billed twice');
  });
});

describe('ConsolidatedPanel · an invoice that lists notes and their sums (AU-09)', () => {
  type Row = NonNullable<ConsolidatedProposal['noteSums']>[number];
  const row = (number: string, state: Row['state'], billed: number | null, received: number | null, over: Partial<Row> = {}): Row => ({
    number, state, day: '2026-06-10', billedAgorot: billed, receivedAgorot: received, gapAgorot: billed == null || received == null ? null : billed - received, otherInvoice: null, ...over,
  });
  const gap = (number: string, actual: number, expected: number) => ({
    type: 'TOTAL_MISMATCH' as const, severity: 'block' as const, productId: null, deliveryNoteNumber: number, alreadyBilledOn: null, basis: 'excl' as const, productName: null, productNameEn: null,
    unit: null, qty: null, expected, actual, deltaAmount: actual - expected, countsAsLeak: true, key: `NOTE_SUM|${number}`, noteSum: true as const,
  });
  const above = () =>
    proposal({
      status: 'differences',
      deliveryNotes: [{ ...note('9001', 100), deltaIls: 20 }, note('9002', 60)],
      noteSums: [row('9001', 'above', 12000, 10000), row('9002', 'fits', 6000, 6000)],
      findings: [gap('9001', 120, 100)],
      claim: { exclIls: 20, inclIls: 0 },
      totals: { deliveryNotesIls: 160, invoiceSubtotalIls: 180, differenceIls: 20, leakIls: 20, invoiceTotalInclVat: 212.4 },
    });
  const clean = (v: string | null) => (v ?? '').replace(/\s+/g, ' ');

  it('the letter holds the note billed above what came, and nothing else', () => {
    const letter = clean(textOf(render(above()), 'xmatch-letter'));
    expect(letter).toMatch(/ת\.מ\. 9001 · חויב (₪120\.00|120\.00 ₪) במקום (₪100\.00|100\.00 ₪) = (₪20\.00|20\.00 ₪)/);
    expect(letter).not.toContain('9002');
    expect(letter).toMatch(/נא לזכות (₪20\.00|20\.00 ₪) \+ מע״מ/);
  });
  it('the notes table: the sum billed beside the value, a word for each, no red, no products table', () => {
    const html = render(above());
    const table = clean(textOf(html, 'xmatch-notes'));
    expect(table).toContain('חויב');
    expect(table).toContain('120.00');
    expect(table).toContain('חויב יותר');
    // One word in the whole column: the note that fits has none.
    expect(table).not.toContain('תואם');
    expect(table.match(/חויב יותר/g)).toHaveLength(1);
    expect(html).not.toContain('text-danger');
    expect(html).not.toContain('data-testid="xmatch-products"');
  });
  it.each([
    [20, 20, 0, 'לזיכוי, לפני מע״מ'],
    [20, 0, 20, 'לזיכוי, כולל מע״מ'],
    [20, 12, 8, 'לזיכוי'],
    [0, 20, 0, 'לפני מע״מ'],
    [20, 0, 0, null], // the credit notes already took it all: nothing is asked
  ] as const)('the large number says what it is: leak %s, asked %s before VAT and %s with it', (leakIls, exclIls, inclIls, words) => {
    const p = above();
    const caption = textOf(render({ ...p, claim: { exclIls, inclIls }, totals: { ...p.totals, leakIls } }), 'xmatch-hero-caption');
    expect(caption === null ? null : clean(caption)).toBe(words);
  });
  it.each([
    [180, 160, /פער(₪20\.00|20\.00 ₪)$/],
    [150, 160, /פערפחות (₪10\.00|10\.00 ₪)$/],
  ])('the gap tile is an amount like its neighbours: %s against %s, no arrow, no minus, no words of a trend', (invoiceSubtotalIls, deliveryNotesIls, words) => {
    const p = above();
    const html = render({ ...p, totals: { ...p.totals, invoiceSubtotalIls, deliveryNotesIls, differenceIls: invoiceSubtotalIls - deliveryNotesIls } });
    const tiles = html.slice(html.indexOf('data-testid="xmatch-totals"'), html.indexOf('</dl>'));
    expect(tiles).not.toContain('<svg');
    const said = clean(textOf(html, 'xmatch-totals')).replace(/[\u200e\u200f\u2066-\u2069]/g, '');
    expect(said).toMatch(words);
    expect(said).not.toMatch(/עלייה|ירידה|[-−]/);
  });
  it('every note fits: no state column at all', () => {
    const html = render(
      proposal({
        status: 'matched',
        deliveryNotes: [note('9001', 100), note('9002', 60)],
        noteSums: [row('9001', 'fits', 10000, 10000), row('9002', 'fits', 6000, 6000)],
      }),
    );
    expect(textOf(html, 'xmatch-notes')).not.toContain('בחשבונית');
    expect(textOf(html, 'xmatch-notes')).toContain('9002');
  });
  it.each([
    ['below', 9000, 10000, 'חויב פחות'],
    ['no_price', 12000, null, 'אין מחיר בהזמנה'],
    ['no_sum', null, 10000, 'אין סכום בחשבונית'],
  ] as const)('%s: a word, no minus, no letter', (state, billed, received, words) => {
    const html = render(
      proposal({
        status: 'differences',
        deliveryNotes: [note('9001', (received ?? 5000) / 100)],
        noteSums: [row('9001', state, billed, received)],
        totals: { deliveryNotesIls: 100, invoiceSubtotalIls: 90, differenceIls: -10, leakIls: 0, invoiceTotalInclVat: 106.2 },
      }),
    );
    expect(html).not.toContain('data-testid="xmatch-letter"');
    expect(html).not.toContain('data-testid="xmatch-differences"');
    expect(html).toContain('data-testid="xmatch-review-only"');
    const table = clean(textOf(html, 'xmatch-notes'));
    expect(table).toContain(words);
    expect(table).not.toMatch(/[-−]\s?₪?\d/);
    if (state === 'no_price') expect(table).not.toContain('50.00'); // part of the goods is no value
  });
  it.each([[0.03, '3%'], [0.05, '5%'], [0.025, '2.5%']])('within %s: a neutral word with the number, the gap in the table, no letter', (noteSumPercent, words) => {
    const html = render(
      proposal({
        status: 'differences', noteSumPercent,
        deliveryNotes: [{ ...note('9001', 100), deltaIls: 1 }],
        noteSums: [row('9001', 'within', 10100, 10000)],
        totals: { deliveryNotesIls: 100, invoiceSubtotalIls: 101, differenceIls: 1, leakIls: 0, invoiceTotalInclVat: 119.18 },
      }),
    );
    expect(html).not.toContain('data-testid="xmatch-letter"');
    const table = clean(textOf(html, 'xmatch-notes'));
    expect(table).toContain(`עד ${words} יותר`);
    expect(table).toMatch(/(₪1\.00|1\.00 ₪)/);
  });
  it('says under the totals when a price is the contract’s, and only then', () => {
    expect(render(proposal({}))).not.toContain('data-testid="xmatch-by-contract"');
    expect(clean(textOf(render(proposal({ byContract: true })), 'xmatch-by-contract'))).toBe('חלק מהמחירים הם לפי החוזה עם הספק.');
  });
  it('a note still being counted with no sum shows no amount', () => {
    const html = render(proposal({ status: 'pending', noteSums: [row('9003', 'being_counted', null, null)], pendingNotes: [{ number: '9003', billedIls: null }] }));
    const li = clean(textOf(html, 'xmatch-review-pending'));
    expect(li).toContain('ת.מ. 9003');
    expect(li).not.toContain('₪');
  });
});
