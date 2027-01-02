import { PassThrough } from 'node:stream';
import * as React from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEAK_CLOSE_DAY } from '@restomatch/charts';
import { createTranslator } from '@/lib/i18n/translate';
import type { Locale } from '@/lib/i18n/config';
import { overview } from '@/lib/i18n/messages/overview';
import { views } from '@/lib/i18n/messages/views';
import { leaks } from '@/lib/i18n/messages/leaks';
import { recovery } from '@/lib/i18n/messages/recovery';
import { leakProof } from '@/lib/i18n/messages/leakProof';
import { approvals } from '@/lib/i18n/messages/approvals';
import { stripTags } from '@/test/stripTags';

/**
 * UI-9 · the first days of a month. While the leak card shows a dash, one quiet line under it says what last month's
 * own leak was and leads to its report; on every other day nothing is added and nothing more is read. Only the router
 * is stubbed, and it records what it is asked for: the loaders, the card and the line are the real ones.
 */

const lab = vi.hoisted(() => {
  const asked: Array<{ path: string; input: unknown }> = [];
  const answers: Record<string, (input: never) => unknown> = {};
  const space = (name: string) =>
    new Proxy(
      {},
      {
        get: (_t, procedure) => async (input: unknown) => {
          const path = `${name}.${String(procedure)}`;
          asked.push({ path, input });
          if (!answers[path]) throw new Error(`unexpected procedure ${path}`);
          return answers[path](input as never);
        },
      },
    );
  const caller = new Proxy({}, { get: (_t, name) => (typeof name === 'string' && name !== 'then' ? space(name) : undefined) });
  return { asked, answers, caller };
});

vi.mock('@/lib/trpc/server', () => ({ createServerCaller: async () => lab.caller }));
vi.mock('@/lib/ingest/features', () => ({ enabledFeatures: async () => [] }));
vi.mock('@/lib/trpc/client', () => ({
  trpc: { owner: { leakReport: { useQuery: () => ({ data: undefined, isError: false, isFetching: false, refetch: async () => undefined }) } } },
}));
vi.mock('next/navigation', async (importOriginal) => ({ ...(await importOriginal<object>()), useRouter: () => ({ refresh: () => undefined }) }));

(globalThis as unknown as { React?: unknown }).React = React;
const { FinanceHome } = await import('../finance');

type Role = 'owner' | 'manager' | 'bookkeeper';
type View = { view: { period: string }; compare: string };

const month = (monthStart: string, monthEnd: string, figures: object) => ({
  monthStart,
  monthEnd,
  leakIls: 0,
  spendIls: 0,
  leakPct: null,
  caughtBeforePaymentIls: 0,
  recoveredIls: 0,
  invoiceCount: 0,
  matchedInvoiceCount: 0,
  invoicesWithLeak: 0,
  pendingLinkCount: 0,
  pendingLinkIls: 0,
  awaitingCountCount: 0,
  awaitingCountIls: 0,
  awaitingQuestionCount: 0,
  awaitingQuestionIls: 0,
  ...figures,
});
/** The demo restaurant on 02.01.2027: the month starts at midnight in Israel, which is still December in UTC. */
const january = (figures: object = {}) => month('2026-12-31T22:00:00.000Z', '2027-01-31T22:00:00.000Z', figures);
const december = (figures: object = {}) =>
  month('2026-11-30T22:00:00.000Z', '2026-12-31T22:00:00.000Z', { leakIls: 1390.09, spendIls: 69815.63, invoiceCount: 53, matchedInvoiceCount: 53, invoicesWithLeak: 24, ...figures });
const WAITING = { invoiceCount: 2, pendingLinkCount: 2, pendingLinkIls: 3603 };
const LEAKED = { leakIls: 760.5, spendIls: 41000, leakPct: 0.0185, invoiceCount: 30, matchedInvoiceCount: 30, invoicesWithLeak: 9 };
const CLEAN = { leakIls: 0, spendIls: 41000, leakPct: 0, invoiceCount: 30, matchedInvoiceCount: 30 };

const closing = (state: string, day = LEAK_CLOSE_DAY) => ({
  month: '2026-12',
  gapsClose: { state, month: '2026-12', closesOn: `2027-01-${String(day).padStart(2, '0')}` },
});
const fails = () => {
  throw new Error('the read failed');
};

/** This month, last month, its closing and the report flag, as the router answers them. */
function given(now: object, last: object | (() => never), close: object | (() => never) = closing('open'), monthlyReport = true) {
  const answer = (value: object | (() => never)) => (typeof value === 'function' ? value() : value);
  Object.assign(lab.answers, {
    'owner.leakHero': () => now,
    'owner.leakSummary': ({ view }: View) =>
      view.period === 'last_month'
        ? { current: answer(last), previous: null }
        : // The same days of last month, which the card compares with: another figure, and never this line's.
          { current: now, previous: { ...december(), monthEnd: '2026-12-02T22:00:00.000Z', leakIls: 96.5, matchedInvoiceCount: 4 } },
    'owner.leakTrend': () => ({ bucket: 'day', points: [], previous: [] }),
    'close.checklist': () => answer(close),
    'recovery.flags': () => ({ recovery: false, monthlyReport, monthlyDigestPreview: false, leakProof: true }),
    'tasks.mine': () => ({ tasks: [], failed: [], restaurantClear: true }),
  });
}

function render(node: React.ReactNode): Promise<string> {
  return new Promise((resolve, reject) => {
    const { pipe } = renderToPipeableStream(node, {
      onAllReady() {
        const out = new PassThrough();
        let html = '';
        out.on('data', (c) => (html += c));
        out.on('end', () => resolve(html));
        pipe(out);
      },
      onShellError: reject,
      onError: (e) => reject(e),
    });
  });
}

const element = React.createElement as (...a: unknown[]) => React.ReactElement;

const home = (role: Role, locale: Locale = 'he') =>
  render(
    element(FinanceHome, {
      caller: lab.caller,
      role,
      restaurantId: 'r1',
      restaurantName: 'כפר הזיתים',
      locale,
      view: {},
      fail: new Set<string>(),
      t: createTranslator(locale, overview),
      tv: createTranslator(locale, views),
      tl: createTranslator(locale, leaks),
      tr: createTranslator(locale, recovery),
      tp: createTranslator(locale, leakProof),
      ta: createTranslator(locale, approvals),
    }),
  );

/** From the element with this test id to the end of its closing tag, or '' without one. */
function blockOf(html: string, id: string): string {
  const open = html.match(new RegExp(`<([a-z]+)[^>]*data-testid="${id}"[^>]*>`));
  if (!open || open.index === undefined) return '';
  let depth = 0;
  const tags = new RegExp(`<(/?)${open[1]!}\\b[^>]*>`, 'g');
  tags.lastIndex = open.index;
  for (let tag = tags.exec(html); tag; tag = tags.exec(html)) {
    depth += tag[1] ? -1 : 1;
    if (depth === 0) return html.slice(open.index, tag.index + tag[0].length);
  }
  return html.slice(open.index);
}
const textOf = (html: string) =>
  stripTags(html)
    .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\u00a0/g, ' ');
/** The line's sentences, without its link. */
const sentences = (html: string) => textOf(blockOf(html, 'last-month-words'));
const link = (html: string) => {
  const a = blockOf(html, 'last-month-report');
  return a ? { words: textOf(a), href: a.match(/href="([^"]*)"/)?.[1] } : null;
};
const askedFor = (path: string) => lab.asked.filter((a) => a.path === path).map((a) => a.input);

const CAN_CHANGE = `עוד יכול להשתנות עד ה־${LEAK_CLOSE_DAY} בחודש.`;
const REPORT = { words: 'לדוח דצמבר', href: '/dashboard/reports/monthly?month=2026-12' };

let warned: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  lab.asked.length = 0;
  warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => warned.mockRestore());

describe('the owner home while this month has no number', () => {
  it.each([
    ['nothing came in yet (noData)', january()],
    ['what came in still waits (pendingOnly)', january(WAITING)],
  ])('%s: last month’s own leak, until when it can change, and its report', async (_name, now) => {
    given(now, december());
    const card = blockOf(await home('owner'), 'leak-hero');
    expect(sentences(card)).toBe(`בדצמבר: 1,390 ₪ לפני מע״מ. ${CAN_CHANGE}`);
    expect(blockOf(card, 'last-month-sum')).toContain('data-money-agorot="139009"');
    expect(link(card)).toEqual(REPORT);
    // The dash stays, the line stands right under it, and everything the card said before comes after it.
    expect(textOf(blockOf(card, 'leak-hero-amount'))).toBe('—');
    const at = (id: string) => card.indexOf(`data-testid="${id}"`);
    expect(at('last-month')).toBeGreaterThan(at('leak-hero-amount'));
    expect(at('last-month')).toBeLessThan(now.pendingLinkCount ? at('leak-hero-pending') : at('hero-nodata-cta'));
    // The whole of last month is asked for, never the same days that the card compares with.
    expect(askedFor('owner.leakSummary')).toContainEqual({ view: { period: 'last_month' }, compare: 'off' });
    expect(askedFor('close.checklist')).toEqual([{ month: '2026-12' }]);
  });

  it('closed: the number stays and the promise of a change goes', async () => {
    given(january(), december({ closedAt: '2027-01-10T00:20:00.000Z' }), closing('closed'));
    const card = blockOf(await home('owner'), 'leak-hero');
    expect(sentences(card)).toBe('בדצמבר: 1,390 ₪ לפני מע״מ.');
    expect(link(card)).toEqual(REPORT);
  });

  it.each([
    ['its day came and the night run has not closed it yet', closing('due')],
    ['it ended before the restaurant worked here, so it never closes', closing('updating')],
    ['the closing could not be read', fails],
  ])('no day is promised when %s', async (_name, close) => {
    given(january(), december(), close);
    expect(sentences(await home('owner'))).toBe('בדצמבר: 1,390 ₪ לפני מע״מ.');
  });

  it('the day is the one that the closing names, not a day of the words', async () => {
    given(january(), december(), closing('open', 8));
    expect(sentences(await home('owner'))).toBe('בדצמבר: 1,390 ₪ לפני מע״מ. עוד יכול להשתנות עד ה־8 בחודש.');
    // English writes it as "{day}th": right for the 10th, and for no day that reads 1st, 2nd or 3rd.
    expect(new Intl.PluralRules('en', { type: 'ordinal' }).select(LEAK_CLOSE_DAY)).toBe('other');
  });

  it('last month was checked and nothing leaked: the words of a clean month, never a 0', async () => {
    given(january(), december({ leakIls: 0, invoicesWithLeak: 0 }));
    const card = blockOf(await home('owner'), 'leak-hero');
    expect(sentences(card)).toBe(`בדצמבר: אין דליפה · 53 חשבוניות נבדקו. ${CAN_CHANGE}`);
    expect(textOf(card)).not.toMatch(/₪|(?<!\d)0(?!\d)/);
    expect(link(card)).toEqual(REPORT);
  });

  it('nothing was checked last month either, or it could not be read: the card as it always was', async () => {
    given(january(), december({ leakIls: 0, spendIls: 0, matchedInvoiceCount: 0, invoicesWithLeak: 0 }));
    const nothing = blockOf(await home('owner'), 'leak-hero');
    expect(nothing).not.toContain('last-month');
    for (const words of ['—', 'עוד לא נבדקו חשבוניות בינואר', 'הדליפה תחושב אחרי שחשבונית תותאם להזמנה ולקבלת הסחורה.', 'צלמו חשבונית']) expect(textOf(nothing)).toContain(words);

    given(january(), december({ leakIls: 0, spendIls: 0, matchedInvoiceCount: 0, invoicesWithLeak: 0, ...WAITING }));
    expect(blockOf(await home('owner'), 'leak-hero'), 'invoices that still wait were not checked').toBe(nothing);

    expect(warned).not.toHaveBeenCalled();
    given(january(), fails);
    expect(blockOf(await home('owner'), 'leak-hero')).toBe(nothing);
    expect(warned).toHaveBeenCalled();
  });

  it('a month that turns between the two reads says nothing', async () => {
    given(january(), month('2026-12-31T22:00:00.000Z', '2027-01-31T22:00:00.000Z', LEAKED));
    expect(await home('owner')).not.toContain('last-month');
  });

  it('small and large sums: never "0 ₪", whole shekels otherwise, the exact sum in the title', async () => {
    given(january(), december({ leakIls: 0.4 }));
    expect(sentences(await home('owner'))).toMatch(/^בדצמבר: 0\.40 ₪ לפני מע״מ\./);
    given(january(), december({ leakIls: 1234567.89 }));
    const html = await home('owner');
    expect(sentences(html)).toMatch(/^בדצמבר: 1,234,568 ₪ לפני מע״מ\./);
    expect(blockOf(html, 'last-month-sum')).toMatch(/title="[^"]*1,234,567\.89/);
  });

  it('without the monthly report there is no link to it: the sum itself leads to the leak screen of last month', async () => {
    given(january(), december(), closing('open'), false);
    const card = blockOf(await home('owner'), 'leak-hero');
    expect(sentences(card)).toBe(`בדצמבר: 1,390 ₪ לפני מע״מ. ${CAN_CHANGE}`);
    expect(link(card)).toBeNull();
    expect(blockOf(card, 'last-month-sum')).toMatch(/<a [^>]*href="\/dashboard\/leaks\?p=last_month"/);
  });

  it('English says the same', async () => {
    given(january(), december());
    const card = blockOf(await home('owner', 'en'), 'leak-hero');
    expect(sentences(card)).toBe(`In December: ₪1,390 before VAT. It can still change until the ${LEAK_CLOSE_DAY}th.`);
    expect(link(card)).toEqual({ ...REPORT, words: 'December report' });
    given(january(), december({ leakIls: 0, invoicesWithLeak: 0, matchedInvoiceCount: 1 }), closing('closed'));
    expect(sentences(await home('owner', 'en'))).toBe('In December: No leak · 1 invoice checked.');
  });
});

describe('an ordinary day', () => {
  it.each([
    ['a leak', january(LEAKED)],
    ['a clean month', january(CLEAN)],
  ])('%s: no line, and nothing more is read', async (_name, now) => {
    given(now, december());
    expect(await home('owner')).not.toContain('last-month');
    expect(askedFor('close.checklist')).toEqual([]);
    expect(askedFor('owner.leakSummary').every((input) => (input as View).view.period === 'this_month')).toBe(true);
  });
});

describe('the three roles that see the leak', () => {
  it.each(['manager', 'bookkeeper'] as const)('%s: a home without the card has no line, and nothing is read for it', async (role) => {
    given(january(), december());
    expect(await home(role)).not.toContain('last-month');
    expect(askedFor('close.checklist')).toEqual([]);
    expect(askedFor('owner.leakSummary').every((input) => (input as View).view.period === 'this_month')).toBe(true);
  });

  it.each(['owner', 'manager', 'bookkeeper'] as const)('%s: the same line, as the leak screen puts it', async (role) => {
    const { LastMonthLine } = await import('../last-month');
    const line = (locale: Locale) => render(element(LastMonthLine, { current: january(), role, locale, t: createTranslator(locale, overview) }));
    given(january(), december());
    const html = await line('he');
    expect(sentences(html)).toBe(`בדצמבר: 1,390 ₪ לפני מע״מ. ${CAN_CHANGE}`);
    expect(link(html)).toEqual(REPORT);
  });

  it('a figure without its money (receiving, kitchen) says nothing', async () => {
    const { LastMonthLine } = await import('../last-month');
    given(january(), december({ leakIls: null, spendIls: null }));
    expect(await render(element(LastMonthLine, { current: january(), role: 'receiver', locale: 'he', t: createTranslator('he', overview) }))).toBe('');
  });
});
