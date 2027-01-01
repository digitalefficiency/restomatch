// UNSLOP-06 · item 18: a name that is the same at the supplier and at the restaurant is written once.
import '../../../../lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '@/lib/i18n/client';
import type { Locale } from '@/lib/i18n/config';
import { ItemName, sameName } from '../item-name';

const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;

const html = (item: { productId: string | null; canonicalName: string | null; supplierNameRaw: string }, locale: Locale = 'he') =>
  renderToStaticMarkup(h(I18nProvider, { locale }, h(ItemName, { item })));
const read = (s: string) => s.replace(/<[^>]+>/g, '\n').split('\n').map((x) => x.trim()).filter(Boolean);

describe('sameName', () => {
  it.each([
    ['אנטריקוט', 'אנטריקוט'],
    ['  עגבניות   שרי ', 'עגבניות שרי'],
    ['ביצים 30 יח׳', "ביצים 30 יח'"],
    ['קמח 25 ק״ג', 'קמח 25 ק"ג'],
    ['שמן זית ”כתית”', 'שמן זית "כתית"'],
  ])('%s = %s', (a, b) => expect(sameName(a, b)).toBe(true));

  it.each([
    ['עגבניות', 'עגבניות שרי'],
    ['חלב 3%', 'חלב 1%'],
    ['שמן 1 ל׳', 'שמן 5 ל׳'],
    ['Mozzarella', 'mozzarella'],
  ])('%s ≠ %s: a letter, a number or its case is a difference a person should see', (a, b) => {
    expect(sameName(a, b)).toBe(false);
  });
});

describe('ItemName', () => {
  it('writes an identical name once, and the link to the product stays on it', () => {
    const out = html({ productId: 'p1', canonicalName: 'אנטריקוט', supplierNameRaw: 'אנטריקוט ' });
    expect(read(out)).toEqual(['אנטריקוט']);
    expect(out).toContain('href="/dashboard/products/p1"');
  });

  it('two different names: the supplier’s wording first, as the list is sorted, then the product with its link', () => {
    const item = { productId: 'p1', canonicalName: 'עגבניות שרי', supplierNameRaw: 'עגב׳ שרי תמר' };
    expect(read(html(item))).toEqual(['עגב׳ שרי תמר', 'מוצר:', 'עגבניות שרי']);
    expect(read(html(item, 'en'))).toEqual(['עגב׳ שרי תמר', 'Product:', 'עגבניות שרי']);
    expect(html(item).match(/<a [^>]*>([^<]*)<\/a>/)?.[1]).toBe('עגבניות שרי');
  });

  it('an item with no product has no link, and says so', () => {
    const out = html({ productId: null, canonicalName: null, supplierNameRaw: 'פריט חדש' });
    expect(out).not.toContain('<a ');
    expect(read(out)[0]).toBe('פריט חדש');
    expect(read(out)).toHaveLength(2);
  });
});
