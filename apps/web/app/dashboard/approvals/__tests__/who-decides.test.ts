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
    const d = whoDecidesData(effective());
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

  it('the six rows the owner read, in that order; the engine\'s other rules are left out', () => {
    const rows = whoDecidesRows(whoDecidesData(effective()), he, 'he');
    expect(rows.map((r) => r.id)).toEqual([...CARD_RULES]);
    expect(rows.map((r) => r.who)).toEqual(['הנהלת חשבונות', 'בעלים', 'בעלים', 'ניהול', apHe.whoDecides.auto, 'ניהול']);
  });

  it('the default numbers: ₪300 / 5%, ₪50 / 2% (whole shekels), never typed here', () => {
    const [, , large, medium, info] = whoDecidesRows(whoDecidesData(effective()), he, 'he');
    expect(text(large!.found)).toBe('הפערים בחשבונית מעל 300 ₪, או מעל 5%');
    expect(text(medium!.found)).toBe('הפערים בחשבונית בין 50 ₪ ל־300 ₪, או בין 2% ל־5%');
    expect(text(info!.found)).toBe('פער ברמת "מידע", כשהפערים בחשבונית עד 50 ₪ ועד 2%');
  });

  it('a restaurant\'s own thresholds reach the card (400 / 6%, 60 / 3%), and its blocking price rise (8%)', () => {
    const d: WhoDecidesData = whoDecidesData(
      effective({ cumulativeLargeAmount: 400, cumulativeLargePct: 0.06, cumulativeMediumAmountMin: 60, cumulativeMediumPctMin: 0.03 }, 0.08),
    );
    const [, , large, medium] = whoDecidesRows(d, he, 'he');
    expect(text(large!.found)).toBe('הפערים בחשבונית מעל 400 ₪, או מעל 6%');
    expect(text(medium!.found)).toBe('הפערים בחשבונית בין 60 ₪ ל־400 ₪, או בין 3% ל־6%');
    expect(text(priceRiseText(d, he, 'he'))).toBe('מחיר שעלה ב־8% ומעלה');
    expect(priceRiseText(d, he, 'he')).not.toContain('10%');
  });

  it('English: the same rows in its own words', () => {
    const rows = whoDecidesRows(whoDecidesData(effective()), en, 'en');
    expect(rows.map((r) => r.who)).toEqual(['Bookkeeping', 'Owner', 'Owner', 'Management', 'Closes by itself', 'Management']);
    expect(rows[2]!.found).toContain('5%');
  });
});

describe('the card\'s body', () => {
  const html = renderToStaticMarkup(h(I18nProvider, { locale: 'he' }, h(WhoDecidesBody, { data: whoDecidesData(effective()) })));

  it('the base once, the table in the engine\'s order, what blocks payment, what is information, the two notes', () => {
    expect(text(html)).toContain(apHe.whoDecides.base);
    expect(html.split(apHe.whoDecides.base).length - 1).toBe(1);
    expect([...html.matchAll(/data-rule-id="([^"]+)"/g)].map((m) => m[1])).toEqual([...CARD_RULES]);
    expect(text(html)).toContain('מחיר שעלה ב־10% ומעלה');
    expect(text(html)).toContain(apHe.types.PRICE_LOWER.label);
    expect(text(html)).toContain('הבעלים יכולים להחליט גם על פער שהגיע לניהול או להנהלת החשבונות.');
    expect(text(html)).toContain('את הסכומים והאחוזים משנים הבעלים במסך ההגדרות.');
    expect((html.match(/<th scope="col"/g) ?? []).length).toBe(2);
  });
});
