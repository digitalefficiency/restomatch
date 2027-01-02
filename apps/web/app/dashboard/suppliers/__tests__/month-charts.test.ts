// UI-1 · adjustment 11: the two charts of months are one kind of chart. The supplier's purchases (spend-bars.tsx) are
// drawn as the leak's months are (leaks/month-strip.tsx): the same months in the same order, left to right in both
// languages, read out with the same words, in grey, on a baseline, with desk text of 12 px at least.
import '@/lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '@/lib/i18n/client';
import type { Locale } from '@/lib/i18n/config';
import { stripTags } from '@/test/stripTags';
import { MonthStrip } from '../../leaks/month-strip';
import { SpendBars } from '../[id]/spend-bars';

const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const render = (el: ReactElement, locale: Locale) => renderToStaticMarkup(h(I18nProvider, { locale }, el));

/** Six months over the turn of the year; the last one has no purchases yet. */
const MONTHS: Array<[month: string, agorot: number]> = [
  ['2026-08', 98_500_00],
  ['2026-09', 1_250_00],
  ['2026-10', 11_185_00],
  ['2026-11', 11_185_00],
  ['2026-12', 12_097_00],
  ['2027-01', 0],
];
const bars = (locale: Locale, months = MONTHS) =>
  render(h(SpendBars, { spend: months.map(([month, agorot]) => ({ month, agorot })), locale, label: 'x' }), locale);
const strip = (locale: Locale) =>
  render(h(MonthStrip, { months: MONTHS.map(([key, agorot]) => ({ key, leakIls: agorot / 100, current: key === '2026-12' })) }), locale);

const monthsOf = (html: string) => [...html.matchAll(/data-month="([^"]+)"/g)].map((m) => m[1]);
/** The class of the element that holds the months, with its direction. */
const axisOf = (html: string) => /<(?:ol|div)\b[^>]*\bdir="(ltr|rtl)"[^>]*>(?=<(?:li|button)\b[^>]*data-month)/.exec(html)?.[1] ?? null;
const clean = (s: string) => s.replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/&nbsp;|\u00a0/g, ' ').trim();

describe('the two charts of months', () => {
  for (const locale of ['he', 'en'] as const) {
    it(`${locale}: run the same way, the newest month last on a left-to-right axis`, () => {
      const order = MONTHS.map(([m]) => m);
      for (const [name, html] of [['leak', strip(locale)], ['purchases', bars(locale)]] as const) {
        expect(axisOf(html), name).toBe('ltr');
        expect(monthsOf(html), name).toEqual(order);
      }
    });

    it(`${locale}: read each month out with the same words: the month, its year, the sum`, () => {
      const leak = [...strip(locale).matchAll(/aria-label="([^"]+)" data-testid="leak-strip-month"/g)].map((m) => clean(m[1]!));
      const purchases = [...bars(locale).matchAll(/<li[^>]*><span class="sr-only">(.*?)<\/span>/g)].map((m) => clean(stripTags(m[1]!)));
      expect(purchases).toHaveLength(MONTHS.length);
      expect(purchases).toEqual(leak);
    });
  }

  it('the purchases: what is drawn is hidden from a screen reader (it is read from the words), no month twice', () => {
    const html = bars('he');
    for (const li of html.match(/<li\b.*?<\/li>/g) ?? []) {
      expect(li).toMatch(/^<li[^>]*><span class="sr-only">[^<]*<\/span><span aria-hidden="true"/);
    }
  });

  it('the purchases: grey bars on a baseline, no green, no text under 12 px; a month with none is the baseline alone', () => {
    const html = bars('he');
    expect(html).not.toMatch(/\b(?:bg|text)-(?:primary|brand|success)/);
    expect(html).not.toMatch(/text-\[(?:\d|1[01])(?:\.\d+)?px\]/);
    expect(html.match(/border-b border-line-strong/g)).toHaveLength(MONTHS.length);
    expect(html.match(/bg-viz-prev/g)).toHaveLength(MONTHS.length - 1);
  });

  it('the purchases: sums of six digits stand in rows of three where the chart is narrow; shorter ones in one row', () => {
    expect(bars('he')).toContain('grid-cols-6');
    expect(bars('he')).not.toMatch(/@container[^"]*grid-cols-3/);
    const long = bars('he', MONTHS.map(([m, a]) => [m, a * 100]));
    expect(long).toMatch(/\[@container\(max-width:[\d.]+rem\)\]:grid-cols-3/);
  });
});
