// UI-1 · less bold text on a supplier's page (DS3 SPEC §3): weight 600 is for the titles and the totals. The name of a
// card is at 500, as the name of a task on the home screen is, and so are a link in a sentence, the sums of the rows and
// the numbers inside the sentence that explains a gap. On paper these figures stay at 600.
import '@/lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { suppliers } from '@/lib/i18n/messages/suppliers';
import { createTranslator } from '@/lib/i18n/translate';
import { stripTags } from '@/test/stripTags';
import { LeakCardBody } from '../[id]/leak-card-view';

vi.mock('@/lib/i18n/server', () => ({
  getLocale: async () => 'he',
  getT: async (ns: Parameters<typeof createTranslator>[1]) => createTranslator('he', ns),
}));
vi.mock('../[id]/overview-data', () => ({
  loadSupplierOverview: async () => ({
    leakAgorot: 41_142,
    rhythm: null,
    nextDelivery: null,
    spend: [
      { month: '2026-11', agorot: 1_118_500 },
      { month: '2026-12', agorot: 1_209_700 },
    ],
    lastInvoices: [
      { id: 'inv-1', invoiceNumber: 'SH-1', at: '2026-12-31T08:00:00.000Z', totalAgorot: 87_009 },
      { id: 'inv-2', invoiceNumber: null, at: '2026-12-29T08:00:00.000Z', totalAgorot: null },
    ],
  }),
  loadSupplierQueue: async () => ({ count: 1, blockers: 1, toDecide: { amountIls: 38.7 } }),
  loadLeakCardOnce: async () => ({ letterAgorot: 37_272 }),
}));
const { SupplierOverviewTab } = await import('../[id]/tab-overview');

const t = createTranslator('he', suppliers);
const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const render = (el: ReactElement) => renderToStaticMarkup(h(I18nProvider, { locale: 'he' }, el));

/** The classes that draw text at weight 600 or more: the weights themselves, and the type steps that carry one. */
const HEAVY = /(?:^|\s)(?:font-(?:semibold|bold|extrabold|black)|text-(?:title|metric|money)-\S+)(?=\s|$)/;
const clean = (s: string) => s.replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/&nbsp;|\u00a0/g, ' ').trim();
/** Every element that has classes: its tag, its classes and its text. */
const elementsOf = (html: string) =>
  [...html.matchAll(/<(\w+)\b[^>]*?\bclass="([^"]*)"[^>]*>/g)].map((m) => ({
    tag: m[1]!,
    classes: m[2]!,
    text: clean(stripTags(html.slice(m.index + m[0].length, html.indexOf(`</${m[1]}>`, m.index)))),
  }));

describe("UI-1 · the weights of a supplier's page", async () => {
  const overview = elementsOf(render(await SupplierOverviewTab({ supplierId: 's-1', leakCard: true })));

  it('the overview, 600 and more: the titles and the sum of each card, nothing else', () => {
    expect(overview.filter((e) => HEAVY.test(e.classes)).map((e) => [e.tag, e.text])).toEqual([
      ['h2', t('overview.actNowTitle')],
      ['span', '373 ₪'],
      ['span', '39 ₪'],
      ['h2', t('overview.rhythmTitle')],
      ['h2', t('overview.spendTitle', { count: 2 })],
      ['h2', t('overview.lastInvoicesTitle')],
    ]);
  });

  it('the overview, 500: the name of a card, and the link in the sentence about the order days', () => {
    for (const text of [t('overview.openToClaim'), t('overview.awaiting'), t('overview.rhythmSet')]) {
      expect(overview.find((e) => e.text === text)?.classes.split(' '), text).toContain('font-medium');
    }
  });

  it('the largest gaps, 500: the sum of a row and the numbers of its sentence, in ink; on paper as they were', () => {
    const facts = { type: 'PRICE_HIGHER', deltaAmount: '100.00', expectedValue: '139.00', actualValue: '149.00', toleranceUsed: null, qtyBilled: '10', billedUnit: 'kg', poRef: 'PO-1', poDate: '2026-12-20' };
    const line = { discrepancyId: 'd-1', type: 'PRICE_HIGHER', productName: 'עגבניות שרי', amountAgorot: 10_000, invoiceId: 'inv-1', invoiceNumber: 'SH-1', invoiceDate: '2026-12-24', evidence: { facts } };
    const card = {
      window: { from: '2026-10-05', to: '2027-01-02' },
      leakAgorot: 41_142,
      leakCount: 1,
      topTypes: [],
      topLines: [line],
      openAgorot: 3_870,
      openCount: 1,
      letterAgorot: 37_272,
      scorecard: null,
      scorecardGated: false,
      scorecardUnavailable: false,
    };
    const html = render(h(LeakCardBody, { card, supplierId: 's-1', locale: 'he', t, ta: createTranslator('he', approvals) }));
    const row = elementsOf(/<li\b[^>]*data-testid="supplier-leak-line".*?<\/li>/.exec(html)![0]);
    expect(row.filter((e) => HEAVY.test(e.classes))).toEqual([]);
    const figures = row.filter((e) => e.tag === 'bdi' || e.text === '100.00 ₪');
    // 149.00 ₪, 10 kg, 139.00 ₪ and 100.00 ₪ in the sentence, and the sum at the end of the row.
    expect(figures.length).toBeGreaterThanOrEqual(5);
    for (const { text, classes } of figures) {
      expect(classes.split(' '), text).toEqual(expect.arrayContaining(['font-medium', 'tabular-nums', 'text-ink', 'print:font-semibold']));
    }
  });
});
