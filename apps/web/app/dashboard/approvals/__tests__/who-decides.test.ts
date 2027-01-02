// INV-04 slice 8 · the card "מי מחליט על מה" (SPEC §5.4): the engine's order with the restaurant's numbers.
import '@/lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_APPROVAL_THRESHOLDS, buildRules } from '@restomatch/api';
import { I18nProvider } from '@/lib/i18n/client';
import { createTranslator } from '@/lib/i18n/translate';
import { approvals } from '@/lib/i18n/messages/approvals';
import { he as apHe } from '@/lib/i18n/messages/approvals/he';
import { stripTags } from '@/test/stripTags';
import { CARD_RULES, priceRiseText, whoDecidesRows, type WhoDecidesData } from '../who-decides';
import { whoDecidesData } from '../who-decides-data';
import { WhoDecidesBody } from '../who-decides-card';

const he = createTranslator('he', approvals);
const en = createTranslator('en', approvals);
const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const ALL_ROWS = ['duplicate-invoice', 'large-invoice-without-po', 'no-order-small', 'consolidated', ...CARD_RULES.slice(2)];
const text = (html: string) => stripTags(html).replace(/[\u2066-\u2069\u200e\u200f]/g, '').replace(/[\u00a0\u202f]/g, ' ');

/** `settings.effective` as the server returns it ({value, isDefault} per key), with overrides. */
function effective(appr: Partial<typeof DEFAULT_APPROVAL_THRESHOLDS> = {}, blockPricePercent = 0.1) {
  const t = { ...DEFAULT_APPROVAL_THRESHOLDS, ...appr };
  const wrap = <O extends Record<string, number>>(o: O) =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { value: v, isDefault: false }])) as { [K in keyof O]: { value: number; isDefault: boolean } };
  return {
    tolerances: wrap({ pricePercent: 0.02, priceAbsolute: 5, qtyPercent: 0.02, qtyAbsolute: 0, blockPricePercent }),
    approvalThresholds: { ...wrap(t), payApprovalOverAmount: { value: 5000, isDefault: true } },
    ocrReviewThreshold: { value: 0.8, isDefault: true },
  } as unknown as Parameters<typeof whoDecidesData>[0];
}

describe('the card\'s data: the engine\'s order, its fallback, the restaurant\'s numbers', () => {
  it('the rules in the engine\'s order (highest priority first), then the engine\'s own fallback, with their roles', () => {
    const d = whoDecidesData(effective(), true);
    const engine = [...buildRules(DEFAULT_APPROVAL_THRESHOLDS)].sort((a, b) => b.priority - a.priority).map((r) => r.id);
    expect(d.order.map((r) => r.id)).toEqual([...engine, 'fallback']);
    expect(Object.fromEntries(d.order.map((r) => [r.id, r.role]))).toMatchObject({
      'duplicate-invoice': 'bookkeeper',
      'severity-block': 'owner',
      'cumulative-large': 'owner',
      'cumulative-medium': 'manager',
      'minor-info': null,
      fallback: 'manager',
    });
  });

  it('the rows the owner approved, in the engine\'s order; the rule for a gap the system acknowledges stays out', () => {
    const rows = whoDecidesRows(whoDecidesData(effective(), true), he, 'he');
    expect(rows.map((r) => r.id)).toEqual(ALL_ROWS);
    expect(rows.map((r) => r.id)).not.toContain('non-leak-acknowledge');
    expect(rows.map((r) => r.who)).toEqual(['הנהלת חשבונות', 'בעלים', 'בעלים או ניהול', 'בעלים או ניהול', 'בעלים', 'בעלים', 'בעלים', 'ניהול', apHe.whoDecides.auto, 'ניהול']);
  });

  it('an invoice with no order: from the owner\'s amount up the owner alone, under it management too (owner 01.01.2027)', () => {
    const of = (appr = {}, consolidated = true) => whoDecidesRows(whoDecidesData(effective(appr), consolidated), he, 'he').map((r) => [r.id, text(r.found), r.who]);
    expect(of()).toContainEqual(['large-invoice-without-po', 'חשבונית בלי הזמנה, 5,000 ₪ כולל מע״מ ומעלה', 'בעלים']);
    expect(of()).toContainEqual(['no-order-small', 'חשבונית בלי הזמנה, פחות מ־5,000 ₪ כולל מע״מ', 'בעלים או ניהול']);
    expect(of()).toContainEqual(['consolidated', 'חשבונית מרכזת, בכל סכום', 'בעלים או ניהול']);
    // The restaurant's own amount; with a limit of 0 nothing is under it, so nothing is management's.
    expect(of({ largeInvoiceWithoutPo: 2000 })).toContainEqual(['no-order-small', 'חשבונית בלי הזמנה, פחות מ־2,000 ₪ כולל מע״מ', 'בעלים או ניהול']);
    expect(of({ largeInvoiceWithoutPo: 0 })).toContainEqual(['large-invoice-without-po', 'חשבונית בלי הזמנה, בכל סכום', 'בעלים']);
    expect(of({ largeInvoiceWithoutPo: 0 }).map(([id]) => id)).not.toContain('no-order-small');
    // A restaurant with no comparison of consolidated invoices has no release of one.
    expect(of({}, false).map(([id]) => id)).not.toContain('consolidated');
  });

  it('an unordered item: "בכל סכום", no amount, the owner', () => {
    const rows = whoDecidesRows(whoDecidesData(effective(), true), he, 'he');
    const row = (id: string) => rows.find((r) => r.id === id)!;
    expect(row('unordered-item-significant').found).toBe('פריט שלא הוזמן, בכל סכום');
    for (const id of ['unordered-item-significant']) {
      expect(row(id).found).not.toMatch(/\d|₪/);
      expect(row(id).who).toBe('בעלים');
    }
  });

  it('the engine gives each of the two kinds the same role under its threshold and at it (defaults and a restaurant\'s own)', () => {
    const cases = [
      {},
      { largeInvoiceWithoutPo: 2000, unorderedItemSignificant: 40 },
      { largeInvoiceWithoutPo: 1, unorderedItemSignificant: 1 },
      { largeInvoiceWithoutPo: 0.5, unorderedItemSignificant: 0.5 },
      { largeInvoiceWithoutPo: 0, unorderedItemSignificant: 0 },
    ];
    for (const appr of cases) {
      const d = whoDecidesData(effective(appr), true);
      const at = JSON.stringify(appr);
      expect(d.anyAmount.map((x) => x.id)).toEqual(['large-invoice-without-po', 'unordered-item-significant']);
      for (const x of d.anyAmount) {
        // If the engine ever sends a small one elsewhere, "בכל סכום" is no longer true: this fails, and the card hides the row.
        expect(x.small, `${x.id} ${at}`).toBe(x.large);
        expect(x.small, `${x.id} ${at}`).toBe('owner');
      }
      // Each probe reached the rule it stands for: the large one the kind's own rule, the small one (₪0) the block rule
      // under it, so the agreement is the engine's, whatever the threshold. An invoice with no order at a threshold of 0
      // has nothing under it (₪0 is at it), and an unordered item counts only above its threshold.
      const t = { ...DEFAULT_APPROVAL_THRESHOLDS, ...appr };
      const [noPo, item] = d.anyAmount;
      expect(noPo!.largeRule, at).toBe('large-invoice-without-po');
      expect(noPo!.smallRule, at).toBe(t.largeInvoiceWithoutPo > 0 ? 'severity-block' : 'large-invoice-without-po');
      expect(item!.largeRule, at).toBe('unordered-item-significant');
      expect(item!.smallRule, at).toBe('severity-block');
    }
  });

  it('a kind whose two answers part is left out of the card, never printed "at any amount"', () => {
    const d = whoDecidesData(effective(), true);
    const parted: WhoDecidesData = { ...d, anyAmount: d.anyAmount.map((x) => (x.id === 'unordered-item-significant' ? { ...x, small: 'manager' } : x)) };
    const ids = whoDecidesRows(parted, he, 'he').map((r) => r.id);
    expect(ids).not.toContain('unordered-item-significant');
    expect(ids).toContain('large-invoice-without-po');
    expect(whoDecidesRows({ ...d, anyAmount: [] }, he, 'he').map((r) => r.id)).toEqual(
      CARD_RULES.filter((id) => id !== 'large-invoice-without-po' && id !== 'unordered-item-significant'),
    );
  });

  const byId = (d: WhoDecidesData, t: typeof he, locale: 'he' | 'en') => {
    const rows = whoDecidesRows(d, t, locale);
    return (id: string) => rows.find((r) => r.id === id)!;
  };

  it('the default numbers: ₪300 / 5%, ₪50 / 2% (whole shekels), never typed here', () => {
    const row = byId(whoDecidesData(effective(), true), he, 'he');
    const [large, medium, info] = [row('cumulative-large'), row('cumulative-medium'), row('minor-info')];
    expect(text(large!.found)).toBe('הפערים בחשבונית מעל 300 ₪, או מעל 5%');
    expect(text(medium!.found)).toBe('הפערים בחשבונית בין 50 ₪ ל־300 ₪, או בין 2% ל־5%');
    expect(text(info!.found)).toBe('פער ברמת "מידע", כשהפערים בחשבונית עד 50 ₪ ועד 2%');
  });

  it('a restaurant\'s own thresholds reach the card (400 / 6%, 60 / 3%), and its blocking price rise (8%)', () => {
    const d: WhoDecidesData = whoDecidesData(
      effective({ cumulativeLargeAmount: 400, cumulativeLargePct: 0.06, cumulativeMediumAmountMin: 60, cumulativeMediumPctMin: 0.03 }, 0.08),
      true,
    );
    const [large, medium] = [byId(d, he, 'he')('cumulative-large'), byId(d, he, 'he')('cumulative-medium')];
    expect(text(large!.found)).toBe('הפערים בחשבונית מעל 400 ₪, או מעל 6%');
    expect(text(medium!.found)).toBe('הפערים בחשבונית בין 60 ₪ ל־400 ₪, או בין 3% ל־6%');
    expect(text(priceRiseText(d, he, 'he'))).toBe('מחיר שעלה ב־8% ומעלה');
    expect(priceRiseText(d, he, 'he')).not.toContain('10%');
  });

  it('English: the same rows in its own words', () => {
    const rows = whoDecidesRows(whoDecidesData(effective(), true), en, 'en');
    expect(rows.map((r) => r.who)).toEqual(['Bookkeeping', 'Owner', 'Owner or Management', 'Owner or Management', 'Owner', 'Owner', 'Owner', 'Management', 'Closes by itself', 'Management']);
    expect(rows.find((r) => r.id === 'cumulative-large')!.found).toContain('5%');
    expect(rows.find((r) => r.id === 'large-invoice-without-po')!.found).toMatch(/^An invoice with no order, .*5,000.* incl\. VAT or more$/);
  });
});

describe('the card\'s body', () => {
  const html = renderToStaticMarkup(h(I18nProvider, { locale: 'he' }, h(WhoDecidesBody, { data: whoDecidesData(effective(), true) })));

  it('the base once, the table in the engine\'s order, what blocks payment, what is information, the two notes', () => {
    expect(text(html)).toContain(apHe.whoDecides.base);
    expect(html.split(apHe.whoDecides.base).length - 1).toBe(1);
    expect([...html.matchAll(/data-rule-id="([^"]+)"/g)].map((m) => m[1])).toEqual(ALL_ROWS);
    expect(text(html)).toContain('מחיר שעלה ב־10% ומעלה');
    expect(text(html)).toContain(apHe.types.PRICE_LOWER.label);
    expect(text(html)).toContain('הבעלים יכולים להחליט גם על פער שהגיע לניהול או להנהלת החשבונות.');
    expect(text(html)).toContain('את הסכומים והאחוזים משנים הבעלים במסך ההגדרות.');
    expect((html.match(/<th scope="col"/g) ?? []).length).toBe(2);
  });
});
