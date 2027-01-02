import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import '@/lib/components/__tests__/reactGlobal';
import { BeforeAfter } from '@/lib/components/BeforeAfter';
import { I18nProvider } from '../client';
import type { AppLocale } from '../config';
import { ALL_NAMESPACES } from '../messages';
import type { MessageTree } from '../translate';
import { leaves } from './copyGate';

/**
 * An old value and the new one are read along the language: old ← new in Hebrew, old → new in English.
 * The dish screens drew it from left to right inside Hebrew pages, so one rise stood on the screen in two
 * opposite directions. (The morning mail: packages/api, price-creep-digest.test.ts.)
 */
const WEB = resolve(__dirname, '../../..');

/** Comments go, and keep their lines. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/(^|\s)\/\/.*$/gm, '$1');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === '__tests__' ? [] : sources(join(dir, e.name))) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

describe('an old value and the new one', () => {
  it('BeforeAfter follows the page: the old value first, the arrow towards the new one', () => {
    const drawn = (locale: AppLocale) =>
      renderToStaticMarkup(h(I18nProvider, { locale, children: h(BeforeAfter, { from: '28%', to: '32%' }) })).replace(/ class="[^"]*"/g, '');
    for (const locale of ['he', 'ar'] as const) expect(drawn(locale), locale).toBe('<bdi dir="rtl"><bdi>28%</bdi> ← <bdi>32%</bdi></bdi>');
    for (const locale of ['en', 'ru', 'th', 'ti'] as const) expect(drawn(locale), locale).toBe('<bdi dir="ltr"><bdi>28%</bdi> → <bdi>32%</bdi></bdi>');
  });

  it('no Hebrew text points back at the old value', () => {
    const wrong = ALL_NAMESPACES.flatMap((ns) =>
      leaves(ns.he as MessageTree)
        .filter(([, text]) => text.includes('→'))
        .map(([key]) => `${ns.name}:${key}`),
    );
    expect(wrong).toEqual([]);
  });

  it('no screen draws the arrow one way for every language', () => {
    const wrong = ['app/dashboard', 'lib/components'].flatMap((dir) =>
      sources(join(WEB, dir)).flatMap((file) => {
        const lines = code(readFileSync(file, 'utf8')).split('\n');
        // Both arrows stand together where the language chooses between them.
        return lines.flatMap((l, i) => (l.includes('→') && !/←/.test(`${l}${lines[i + 1] ?? ''}`) ? [`${relative(WEB, file)}:${i + 1}`] : []));
      }),
    );
    expect(wrong).toEqual([]);
  });
});
