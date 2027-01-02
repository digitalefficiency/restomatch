import './reactGlobal';
import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { claimPortal } from '@restomatch/api';
import { I18nProvider } from '../../i18n/client';
import { recovery } from '../../i18n/messages/recovery';
import { stripIsolates } from '../../i18n/translate';
import { ActivityFeed } from '../ActivityFeed';
import { activityHref, groupActivity, localizeActivity } from '../activityText';

/**
 * UI-14 · a supplier's "מאשרים" in the bell, under "מה קרה": who, how many lines, their sum with its
 * VAT basis, and the way to that supplier's letter. Before, it stood only inside the credits desk.
 */
const SUPPLIER = '11111111-2222-4333-8444-555555555555';
const row = (over: Record<string, unknown> = {}) => ({
  id: 'e1',
  eventType: 'event',
  title: claimPortal.SUPPLIER_AGREED,
  detail: null,
  createdAt: new Date(Date.now() - 3 * 60_000),
  metadata: {
    v: 2,
    kind: claimPortal.SUPPLIER_AGREED,
    supplierId: SUPPLIER,
    supplierName: 'קצביית הכרם',
    supplierNameEn: 'HaKerem Butchery',
    letterId: 'l1',
    count: 2,
    amountAgorot: 13132,
    basis: 'excl',
    ...over,
  } as Record<string, unknown>,
});
/** The words alone: no direction marks, one kind of space. */
const Provider = I18nProvider as ComponentType<{ locale: 'he' | 'en' }>;
const plain = (s: string | null) => stripIsolates(s ?? '').replace(/[\u200e\u200f]/g, '').replace(/\u00a0/g, ' ');
const said = (locale: 'he' | 'en', over: Record<string, unknown> = {}) => {
  const out = localizeActivity(row(over), locale);
  return [plain(out.title), plain(out.detail)];
};

describe("a supplier's answer in the bell", () => {
  it('says the answer in the word of the desk, and who, how many lines and how much', () => {
    expect(said('he')).toEqual(['הספק ענה: מאשרים', 'קצביית הכרם · 2 שורות · 131.32 ₪ לפני מע״מ']);
    expect(said('en')).toEqual(['Supplier answered: they agree', 'HaKerem Butchery · 2 lines · ₪131.32 before VAT']);
    for (const locale of ['he', 'en'] as const) {
      expect(said(locale)[0]!.toLowerCase().endsWith(recovery[locale].desk.answer.agree.toLowerCase())).toBe(true);
    }
  });

  it('one line is said in words, and every VAT basis has its own', () => {
    expect(said('he', { count: 1, amountAgorot: 5352 })[1]).toBe('קצביית הכרם · שורה אחת · 53.52 ₪ לפני מע״מ');
    expect(said('he', { count: 1, amountAgorot: 1170, basis: 'incl' })[1]).toBe('קצביית הכרם · שורה אחת · 11.70 ₪ כולל מע״מ');
    expect(said('he', { count: 1, amountAgorot: 500, basis: 'vat' })[1]).toBe('קצביית הכרם · שורה אחת · 5.00 ₪ מע״מ');
    expect(said('en', { count: 1, amountAgorot: 5352 })[1]).toBe('HaKerem Butchery · 1 line · ₪53.52 before VAT');
  });

  it('with no sum (two VAT bases) or no basis it says the lines alone, never a bare ₪', () => {
    for (const over of [{ amountAgorot: undefined, basis: undefined }, { basis: undefined }]) {
      expect(said('he', over)[1]).toBe('קצביית הכרם · 2 שורות');
      expect(said('en', over)[1]).toBe('HaKerem Butchery · 2 lines');
    }
  });

  it('₪ stands to the left of its digits on a right-to-left screen: it is written after them', () => {
    expect(localizeActivity(row({ amountAgorot: 123456789 }), 'he').detail).toMatch(/1,234,567\.89\u00a0?\s?\u200f?₪/);
  });

  it("leads to that supplier's letter, and two answers stay two rows", () => {
    expect(activityHref(row())).toBe(`/dashboard/recovery?doc=${SUPPLIER}`);
    expect(activityHref(row({ supplierId: undefined }))).toBeNull();
    expect(groupActivity([row(), { ...row(), id: 'e2' }])).toHaveLength(2);
  });

  it('is drawn as a link whose name says who answered, without the machine title', () => {
    const html = (locale: 'he' | 'en') =>
      renderToStaticMarkup(createElement(Provider, { locale }, createElement(ActivityFeed, { items: [row()] })));
    const he = html('he');
    expect(he).toContain(`href="/dashboard/recovery?doc=${SUPPLIER}"`);
    expect(stripIsolates(he)).toContain('aria-label="הספק ענה: מאשרים · קצביית הכרם"');
    expect(he).not.toContain(claimPortal.SUPPLIER_AGREED);
    expect(he).not.toMatch(/text-(danger|gold)/); // never red on money; green is for money that came back
    expect(html('en')).toContain('aria-label="Supplier answered: they agree · HaKerem Butchery"');
  });
});
