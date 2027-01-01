// INV-01 · the gap in one line at the foot of the whole-screen dialog (SPEC §4.4): the two numbers the
// engine compared, quantities in the line's unit and prices through the shared money component.
import '../../../../../lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { stripTags } from '@/test/stripTags';

const { I18nProvider } = await import('@/lib/i18n/client');
const { EvidencePair, GapLine } = await import('../gap-card');

const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const text = (html: string) => stripTags(html).replace(/\u00a0/g, ' ');
const render = (ev: unknown, locale: 'he' | 'en' = 'he') => renderToStaticMarkup(h(I18nProvider, { locale }, h(GapLine, { ev, locale })));

describe('GapLine', () => {
  it('a bill for more than was received: "חויבו 9.5 ק״ג, התקבלו 6.5 ק״ג"', () => {
    const html = render({ kind: 'qty', compare: 'billed', ordered: 9.5, received: 6.5, billed: 9.5, unit: 'ק״ג', billedUnit: 'ק״ג', converted: false, diff: 3, notCounted: false });
    expect(html).toContain('data-testid="doc-dialog-gap-line"');
    expect(text(html)).toBe('חויבו 9.5 ק״ג, התקבלו 6.5 ק״ג');
  });

  it('a delivery against the order: "הוזמנו 10 ק״ג, התקבלו 13 ק״ג"', () => {
    const html = render({ kind: 'qty', compare: 'received', ordered: 10, received: 13, billed: 10, unit: 'ק״ג', billedUnit: 'ק״ג', converted: false, diff: 3, notCounted: false });
    expect(text(html)).toBe('הוזמנו 10 ק״ג, התקבלו 13 ק״ג');
  });

  it('a price gap: the expected and the invoiced unit price, each through the money component', () => {
    const html = render({ kind: 'price', expected: 11.5, actual: 12.9, qty: 9.5, unit: 'ק״ג', rise: 0.12 });
    expect(text(html)).toMatch(/^מחיר צפוי .*11\.50.*, בחשבונית .*12\.90/);
    expect(html.match(/₪/g)?.length).toBe(2);
  });

  it('says nothing when one of the two is unknown, or for a gap with no pair', () => {
    expect(render({ kind: 'qty', compare: 'billed', ordered: 9.5, received: null, billed: 9.5, unit: 'ק״ג', billedUnit: 'ק״ג', converted: false, diff: null, notCounted: true })).toBe('');
    expect(render(null)).toBe('');
  });

  it('in English too', () => {
    const html = render({ kind: 'qty', compare: 'billed', ordered: 9.5, received: 6.5, billed: 9.5, unit: 'kg', billedUnit: 'kg', converted: false, diff: 3, notCounted: false }, 'en');
    expect(text(html)).toBe('9.5 kg billed, 6.5 kg received');
  });
});

describe("EvidencePair: each quantity in its own document's unit", () => {
  const pair = (ev: unknown, decided = false) => text(renderToStaticMarkup(h(I18nProvider, { locale: 'he' }, h(EvidencePair, { ev, locale: 'he', decided }))));

  it("received against ordered on a line billed in grams: the pair and the sentence in the order's unit, the bill in the invoice's", () => {
    const out = pair({ kind: 'qty', compare: 'received', ordered: 10, received: 7, billed: 7000, unit: 'ק״ג', billedUnit: 'גרם', converted: false, diff: -3, notCounted: false });
    expect(out).toContain('7,000 גרם');
    expect(out).toContain('10 ק״ג');
    expect(out).toContain('7 ק״ג');
    expect(out).toContain('3 ק״ג');
    expect(out).not.toContain('10 גרם');
    expect(out).not.toContain('3 גרם');
  });

  it('names no unit where the order\'s is not known, and never borrows the invoice\'s for the pair', () => {
    const out = pair({ kind: 'qty', compare: 'received', ordered: 10, received: 7, billed: 7000, unit: null, billedUnit: 'גרם', converted: false, diff: -3, notCounted: false }, true);
    expect(out).toContain('7,000 גרם');
    expect(out).not.toMatch(/(^|[^,\d])10 גרם|(^|[^,\d])7 גרם|(^|[^,\d])3 גרם/);
  });
});
