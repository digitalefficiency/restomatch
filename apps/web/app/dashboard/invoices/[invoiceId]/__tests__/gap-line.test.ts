// INV-01 · the gap in one line at the foot of the whole-screen dialog (SPEC §4.4): the two numbers the
// engine compared, quantities in the line's unit and prices through the shared money component.
import '../../../../../lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { stripTags } from '@/test/stripTags';

const { I18nProvider } = await import('@/lib/i18n/client');
const { GapLine } = await import('../gap-card');

const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const text = (html: string) => stripTags(html).replace(/\u00a0/g, ' ');
const render = (ev: unknown, locale: 'he' | 'en' = 'he') => renderToStaticMarkup(h(I18nProvider, { locale }, h(GapLine, { ev, locale })));

describe('GapLine', () => {
  it('a bill for more than was received: "חויבו 9.5 ק״ג, התקבלו 6.5 ק״ג"', () => {
    const html = render({ kind: 'qty', compare: 'billed', ordered: 9.5, received: 6.5, billed: 9.5, unit: 'ק״ג', diff: 3, notCounted: false });
    expect(html).toContain('data-testid="doc-dialog-gap-line"');
    expect(text(html)).toBe('חויבו 9.5 ק״ג, התקבלו 6.5 ק״ג');
  });

  it('a delivery against the order: "הוזמנו 10 ק״ג, התקבלו 13 ק״ג"', () => {
    const html = render({ kind: 'qty', compare: 'received', ordered: 10, received: 13, billed: 10, unit: 'ק״ג', diff: 3, notCounted: false });
    expect(text(html)).toBe('הוזמנו 10 ק״ג, התקבלו 13 ק״ג');
  });

  it('a price gap: the expected and the invoiced unit price, each through the money component', () => {
    const html = render({ kind: 'price', expected: 11.5, actual: 12.9, qty: 9.5, unit: 'ק״ג', rise: 0.12 });
    expect(text(html)).toMatch(/^מחיר צפוי .*11\.50.*, בחשבונית .*12\.90/);
    expect(html.match(/₪/g)?.length).toBe(2);
  });

  it('says nothing when one of the two is unknown, or for a gap with no pair', () => {
    expect(render({ kind: 'qty', compare: 'billed', ordered: 9.5, received: null, billed: 9.5, unit: 'ק״ג', diff: null, notCounted: true })).toBe('');
    expect(render(null)).toBe('');
  });

  it('in English too', () => {
    const html = render({ kind: 'qty', compare: 'billed', ordered: 9.5, received: 6.5, billed: 9.5, unit: 'kg', diff: 3, notCounted: false }, 'en');
    expect(text(html)).toBe('9.5 kg billed, 6.5 kg received');
  });
});
