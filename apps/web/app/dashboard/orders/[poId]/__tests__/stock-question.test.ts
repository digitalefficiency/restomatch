import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { createTranslator } from '@/lib/i18n/translate';
import type { Locale } from '@/lib/i18n/config';
import { I18nProvider } from '@/lib/i18n/client';

let locale: Locale = 'he';
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock('@/lib/trpc/client', () => ({ trpc: { orders: { markStockAsked: { useMutation: () => ({ mutate: () => undefined }) } } } }));
vi.mock('@/lib/i18n/server', () => ({ getLocale: async () => locale, getT: async (ns: Parameters<typeof createTranslator>[1]) => createTranslator(locale, ns) }));
(globalThis as unknown as { React?: unknown }).React = React;
const { StockQuestionCard } = await import('../stock-question-card');

const question = {
  poId: 'po',
  supplierName: 'ירקות השדה',
  supplierNameEn: 'Field Greens',
  lines: [
    { poLineId: 'a', name: 'בצל', nameEn: null, unit: 'ק״ג', ordered: 5, received: 0 },
    { poLineId: 'b', name: 'עגבניות שרי', nameEn: 'Cherry tomatoes', unit: 'ק״ג', ordered: 1250, received: 1000.5 },
  ],
  text: 'שלום',
  waHref: null,
  mailtoHref: null,
  askedAt: null as Date | null,
};
async function card(l: Locale, q = question) {
  locale = l;
  const el = await StockQuestionCard({ question: q });
  return renderToStaticMarkup(React.createElement(I18nProvider as React.ComponentType<{ locale: Locale }>, { locale: l }, el)).replace(/[\u2068\u2069]/g, '');
}
const text = (html: string) => html.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');

it('names what is missing, with one button and no ₪', async () => {
  const html = text(await card('he'));
  expect(html).toBe('|חסרים 2 פריטים במשלוח|בצל: 0 מתוך 5 ק״ג|עגבניות שרי: 1,000.5 מתוך 1,250 ק״ג|שאלו את הספק|');
  expect(html).not.toContain('₪');
  expect(text(await card('he', { ...question, lines: question.lines.slice(0, 1) }))).toContain('|חסר פריט אחד במשלוח|');
  expect(text(await card('en'))).toBe('|2 items are missing from the delivery|בצל: 0 of 5 kg|Cherry tomatoes: 1,000.5 of 1,250 kg|Ask the supplier|');
});

it('says when the question was taken out, and keeps the button', async () => {
  const html = text(await card('he', { ...question, askedAt: new Date('2027-01-02T08:05:00Z') }));
  expect(html).toMatch(/\|שאלו את הספק\|שאלתם ב-02\.01\.2027 · \d\d:05\|$/);
});
