// UI-13 · a name too long for its place is cut between its words, and never inside a number: "גבינה … 28% שומן" was
// drawn as "8%…", and "קולה זירו 330 מ״ל" as "קולה זירו 0…". The browser hides a whole part that does not fit, so what
// is checked here is the parts themselves, and that each of them is drawn as one piece.
import '../../__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '@/lib/i18n/client';
import { CutName } from '../CutName';
import { cutParts } from '../cut-parts';

const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const draw = (name: string, lines: 1 | 2, locale: 'he' | 'en' = 'he') =>
  renderToStaticMarkup(h(I18nProvider, { locale }, h(CutName, { name, lines })));
const textOf = (html: string) => html.replace(/<[^>]*>/g, '').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
/** The pieces the browser shows or hides whole. */
const pieces = (html: string) =>
  [...html.matchAll(/<span class="([^"]*inline-block[^"]*)">([^<]*)<\/span>/g)].map((m) => ({ cls: m[1]!, text: textOf(m[2]!) }));

/** Real names of the demo restaurant, and the one the review read wrong. */
const NAMES: Array<[name: string, parts: string[]]> = [
  ['גבינה צהובה עמק פרוסה 28% שומן, אריזה מוסדית 1.5 ק״ג', ['גבינה', 'צהובה', 'עמק', 'פרוסה', '28%', 'שומן,', 'אריזה', 'מוסדית', '1.5 ק״ג']],
  ['קולה זירו 330 מ״ל (ארגז 24)', ['קולה', 'זירו', '330 מ״ל', '(ארגז', '24)']],
  ['מים מינרליים 1.5 ל׳ (שישייה)', ['מים', 'מינרליים', '1.5 ל׳', '(שישייה)']],
  ['בירה מהחבית — חבית 30 ל׳', ['בירה', 'מהחבית', '— חבית', '30 ל׳']],
  ['ת.מ. 61001 · ביצים L (תבנית 30)', ['ת.מ.', '61001', '· ביצים', 'L', '(תבנית', '30)']],
  ['חזה עוף 12 × 500 גר׳ קפוא', ['חזה', 'עוף', '12 × 500 גר׳', 'קפוא']],
  ['שמן קנולה 10 - 12 ליטר', ['שמן', 'קנולה', '10 - 12 ליטר']],
  ['עגבניות שרי', ['עגבניות', 'שרי']],
];

describe('cutParts: what is never cut', () => {
  it('a number stays whole, with the word it counts', () => {
    for (const [name, parts] of NAMES) expect(cutParts(name, 'rtl').parts, name).toEqual(parts);
  });

  it('no digit run is ever split, and nothing of the name is lost', () => {
    for (const [name] of NAMES) {
      const { parts } = cutParts(name, 'rtl');
      expect(parts.join(' '), name).toBe(name);
      for (const number of name.match(/\d+(?:[.,]\d+)*%?/g) ?? []) {
        expect(parts.filter((p) => p.includes(number)).length, `${name} · ${number}`).toBeGreaterThan(0);
      }
    }
  });

  it('words of the other script stay in one piece, so their order holds', () => {
    expect(cutParts('משקה Coca Cola Zero 330 מ״ל', 'rtl')).toEqual({ dir: 'rtl', parts: ['משקה', 'Coca Cola Zero', '330 מ״ל'] });
    expect(cutParts('ויסקי Jack Daniels No 7', 'rtl').parts).toEqual(['ויסקי', 'Jack Daniels No 7']);
    // The same rule on an English page: the Hebrew words hold together.
    expect(cutParts('Milk חלב טרי 3%', 'ltr')).toEqual({ dir: 'ltr', parts: ['Milk', 'חלב טרי 3%'] });
  });

  it('a name all in the other script reads its own way: it is cut at its end, not at its first word', () => {
    expect(cutParts('Heineken 0.0 Alcohol Free 330 ml', 'rtl')).toEqual({ dir: 'ltr', parts: ['Heineken', '0.0 Alcohol', 'Free', '330 ml'] });
    expect(cutParts('גבינה צהובה 28%', 'ltr')).toEqual({ dir: 'rtl', parts: ['גבינה', 'צהובה', '28%'] });
    // No letters at all: as the page reads.
    expect(cutParts('61001', 'rtl')).toEqual({ dir: 'rtl', parts: ['61001'] });
  });
});

describe('CutName', () => {
  it('draws every part in one piece, and the whole name for a reader', () => {
    for (const lines of [1, 2] as const) {
      for (const [name, parts] of NAMES) {
        const html = draw(name, lines);
        expect(textOf(html), name).toBe(name);
        expect(html, name).toContain(`line-clamp-${lines}`);
        expect(pieces(html).map((p) => p.text), name).toEqual(parts);
        // A number and its unit never part over two lines either.
        for (const p of pieces(html)) if (p.text.includes(' ')) expect(p.cls, p.text).toContain('whitespace-nowrap');
      }
    }
  });

  it('takes a direction of its own only when the name reads the other way, and keeps the page’s edge', () => {
    expect(draw('עגבניות שרי', 2)).not.toMatch(/ dir=/);
    expect(draw('Heineken 0.0 Alcohol Free', 2)).toMatch(/^<span data-cut-name="" dir="ltr" class="[^"]*text-right/);
    expect(draw('גבינה צהובה', 2, 'en')).toMatch(/^<span data-cut-name="" dir="rtl" class="[^"]*text-left/);
  });
});
