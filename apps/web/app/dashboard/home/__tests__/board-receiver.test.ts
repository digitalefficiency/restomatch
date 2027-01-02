import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { APP_LOCALES, type Locale } from '@/lib/i18n/config';
import { createTranslator } from '@/lib/i18n/translate';
import { overview } from '@/lib/i18n/messages/overview';
import { nav } from '@/lib/i18n/messages/nav';
import { buildBoard, type BoardExpectation } from '../board';

// The classic JSX runtime of the vitest config needs React in scope (see staff-homes.server.test.ts).
(globalThis as unknown as { React?: unknown }).React = React;
const { ReceivingBoard } = await import('../receiving-board');
const { ReceiptsList, receiptWords } = await import('../../receiving/receipts-list');

/**
 * UNSLOP-08 (item 20): a receiver has two tabs. "היום" lists only what still has to be received,
 * "קבלות" only what was already received; together they show every delivery of the owner's one
 * board exactly once, and the owner's board itself does not change.
 */

const NOW = new Date('2026-12-31T09:00:00.000Z'); // 11:00 in Israel
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

function po(poId: string, over: Partial<BoardExpectation> = {}): BoardExpectation {
  return {
    poId,
    supplierName: `ספק ${poId}`,
    supplierNameEn: null,
    expectedAt: at(60),
    hasDeliveryDate: true,
    lineCount: 5,
    receiptId: null,
    receiptStatus: null,
    late: false,
    closedAt: null,
    ...over,
  };
}

/** One of every kind: two late, one due soon, one later, one with no date, two received today, one received last week. */
const DAY = [
  po('late-1', { late: true, expectedAt: at(-24 * 60) }),
  po('late-2', { expectedAt: at(-90) }),
  po('soon', { expectedAt: at(45) }),
  po('later', { expectedAt: at(300) }),
  po('undated', { hasDeliveryDate: false }),
  po('done-1', { receiptId: 'g1', receiptStatus: 'completed', expectedAt: at(-200), closedAt: at(-120) }),
  po('done-2', { receiptId: 'g2', receiptStatus: 'partial', expectedAt: at(-180), closedAt: at(-30) }),
  po('last-week', { hasDeliveryDate: false, receiptId: 'g3', receiptStatus: 'completed', closedAt: at(-7 * 24 * 60) }),
];
const OPEN = ['late-1', 'late-2', 'soon', 'later', 'undated'];
const DONE = ['done-2', 'done-1']; // the latest first

const board = (rows: BoardExpectation[], show?: 'all' | 'open', locale: Locale = 'he') =>
  renderToStaticMarkup(React.createElement(ReceivingBoard, { rows, t: createTranslator(locale, overview), locale, now: NOW, ...(show ? { show } : {}) }));
const receipts = (rows: BoardExpectation[], appLocale: (typeof APP_LOCALES)[number] = 'he') => {
  const t = createTranslator(appLocale, overview);
  return renderToStaticMarkup(React.createElement(ReceiptsList, { received: buildBoard(rows, NOW).received, t, locale: t.locale }));
};
const pos = (html: string) => [...html.matchAll(/data-po="([^"]+)"/g)].map((m) => m[1]!);
const groups = (html: string) => [...html.matchAll(/data-testid="board-(group-[a-z]+|summary|next|no-po|empty)"/g)].map((m) => m[1]!);

describe('"היום": what still has to be received', () => {
  it('lists the summary, the next truck, late, now, later, no date and the no-order box, in that order', () => {
    const html = board(DAY, 'open');
    expect(groups(html)).toEqual(['summary', 'next', 'group-late', 'group-now', 'group-later', 'group-undated', 'no-po']);
    expect(pos(html)).toEqual(OPEN);
    // The count of the day still says how much was received.
    expect(html).toContain('היום: 6 משלוחים · 2 התקבלו · 2 באיחור');
    expect(html).not.toContain('?receipt=');
    expect(html).not.toContain('₪');
  });

  it('a late delivery says when it was due: the date, and an hour only when the order has one', () => {
    const late = (expectedAt: string, locale: Locale = 'he') => board([po('l', { late: true, expectedAt })], 'open', locale);
    expect(late('2026-12-30T07:15:00.000Z')).toContain('היה צפוי 30.12.2026 · 09:15');
    // A day without an hour is stored at 00:00 in Israel: a whole day, never "00:00".
    for (const locale of ['he', 'en'] as const) {
      const html = late('2026-12-29T22:00:00.000Z', locale);
      expect(html).toContain(locale === 'he' ? '30.12.2026' : '30/12/2026');
      expect(html).not.toContain('00:00');
    }
  });

  it('a delivery with a day and no hour says the day, never "00:00"', () => {
    const due = (expectedAt: string, locale: Locale = 'he') => board([po('d', { expectedAt })], 'open', locale);
    expect(due('2026-12-31T10:30:00.000Z')).toContain('12:30');
    for (const locale of ['he', 'en'] as const) {
      const html = due('2026-12-30T22:00:00.000Z', locale); // today, stored at 00:00 in Israel
      expect(html).toContain(locale === 'he' ? '31.12.2026' : '31/12/2026');
      expect(html).not.toContain('00:00');
    }
  });

  it('everything received: the summary says so, and no row is left', () => {
    const html = board(DAY.filter((r) => DONE.includes(r.poId)), 'open');
    expect(groups(html)).toEqual(['summary', 'no-po']);
    expect(html).toContain('היום: 2 משלוחים · 2 התקבלו · 0 באיחור');
    expect(pos(html)).toEqual([]);
  });

  it('an empty day says so, also when only an old receipt is on the list', () => {
    for (const rows of [[], DAY.filter((r) => r.poId === 'last-week')]) {
      expect(groups(board(rows, 'open'))).toEqual(['empty', 'no-po']);
    }
  });
});

describe('"קבלות": what was already received', () => {
  it('lists only today’s closed receipts, the latest first, and every row opens its receipt', () => {
    const html = receipts(DAY);
    expect(pos(html)).toEqual(DONE);
    expect([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual(DONE.map((id) => `/dashboard/receiving?receipt=${id}`));
    expect(html).toContain('התקבל חלקית ✓');
    // The rows are data, as on the board: the copy budget (W2-16) counts only the screen's own words.
    expect(html).toMatch(/<ul data-testid="receipts-list" data-record=""/);
    expect(html).not.toContain('₪');
  });

  it('nothing received yet: says so and leads to "היום"', () => {
    const html = receipts(DAY.filter((r) => OPEN.includes(r.poId)));
    expect(html).toContain('data-testid="receipts-empty"');
    expect(html).toContain('עוד לא התקבלו משלוחים היום');
    expect(html).toContain('href="/dashboard"');
    expect(pos(html)).toEqual([]);
  });

  it('counts in words that fit the number', () => {
    const he = createTranslator('he', overview);
    expect(he('board.receipts.count', { count: 1 })).toBe('משלוח אחד התקבל היום');
    expect(he('board.receipts.count', { count: 2 })).toBe('2 משלוחים התקבלו היום');
    const ru = createTranslator('ru', overview);
    expect([1, 3, 5].map((count) => ru('board.receipts.count', { count }))).toEqual([
      'Сегодня принята 1 поставка',
      'Сегодня приняты 3 поставки',
      'Сегодня принято 5 поставок',
    ]);
  });

  it.each(APP_LOCALES)('every word of the tab is there in %s, with no ₪ and no open placeholder', (locale) => {
    const t = createTranslator(locale, overview);
    const words = [
      createTranslator(locale, nav)('bar.receipts'),
      ...[1, 2, 5, 11].map((count) => t('board.receipts.count', { count })),
      t('board.receipts.empty'),
      t('board.receipts.toDeliveries'),
      t('board.receipts.back'),
    ];
    for (const w of words) {
      expect(w).not.toMatch(/₪|[{}#]|board\.|bar\./);
      // Never the Hebrew fallback in another language.
      if (locale !== 'he') expect(w).not.toMatch(/[֐-׿]/);
    }
  });

  it('a receipt opened from "קבלות" goes back to "קבלות"; every other word of the receipt is unchanged', () => {
    const t = createTranslator('he', overview);
    const words = receiptWords(t);
    expect(words('board.receipt.back')).toBe('חזרה לקבלות');
    expect(words('board.receipt.title', { supplier: 'מאפיית ברנר' })).toBe(t('board.receipt.title', { supplier: 'מאפיית ברנר' }));
    expect([words.locale, words.appLocale]).toEqual([t.locale, t.appLocale]);
  });
});

describe('the owner’s and the manager’s one board', () => {
  it('still shows everything, received last', () => {
    const html = board(DAY);
    expect(groups(html)).toEqual(['summary', 'next', 'group-late', 'group-now', 'group-later', 'group-undated', 'group-received', 'no-po']);
    expect(pos(html)).toEqual([...OPEN, ...DONE]);
  });

  it('is the two tabs of the receiver put together: no delivery is lost and none is shown twice', () => {
    expect([...pos(board(DAY, 'open')), ...pos(receipts(DAY))]).toEqual(pos(board(DAY, 'all')));
  });
});
