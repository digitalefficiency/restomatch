import '../../components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// The side menu's help rows as they are really rendered. Their data and frame are not under test.
vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard' }));
vi.mock('@/lib/trpc/client', () => {
  const query = { useQuery: () => ({ data: undefined }) };
  return { trpc: { nav: { badges: query }, tasks: { mine: query } } };
});
vi.mock('../shell/ShellFrame', () => ({
  useShellUi: () => ({ mode: 'panel', favourites: [], toggleRef: { current: null } }),
}));
vi.mock('../shell/AccountMenu', () => ({ AccountMenu: () => null }));

import { APP_LOCALES, RECEIVER_LOCALES, type AppLocale } from '@/lib/i18n/config';
import { I18nProvider } from '@/lib/i18n/client';
import { nav } from '@/lib/i18n/messages/nav';
import { createTranslator } from '@/lib/i18n/translate';
import { Sidebar } from '../shell/Sidebar';
import { SUPPORT_LINKS } from '../support';

const h = createElement as unknown as (type: unknown, props?: object | null, ...children: unknown[]) => ReactElement;

const unescape = (html: string) => html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');

/**
 * Each link of the rows: its visible word and its accessible name. A link is one word, on the first line after one
 * hidden icon, so the name is the aria-label or that word. A link made of anything else fails here: work out its
 * name again.
 */
function helpRow(locale: AppLocale) {
  const viewer = { role: 'owner', features: [], isPlatformAdmin: false };
  const html = renderToStaticMarkup(h(I18nProvider, { locale }, h(Sidebar, { viewer, restaurantName: '', roleLabel: '', subline: '' })));
  const row = html.match(/<ul[^>]*data-testid="support-links-sidebar"[^>]*>(.*?)<\/ul>/s)?.[1] ?? '';
  return [...row.matchAll(/<a ([^>]*)>(.*?)<\/a>/gs)].map(([, attributes, content]) => {
    const iconAndWord = /^(<svg [^>]*aria-hidden="true"[^>]*>(?:(?!<\/svg>).)*<\/svg>)?<span class="[^"]*">([^<]*)<\/span>$/s;
    expect(content).toMatch(iconAndWord);
    const [, icon, word] = content!.match(iconAndWord)!;
    const shown = unescape(word!);
    return { shown, icon: icon !== undefined, name: unescape(attributes!.match(/aria-label="([^"]*)"/)?.[1] ?? shown) };
  });
}

/** Whole words, as axe compares them (label-content-name-mismatch): no case, punctuation or words in parentheses. */
const words = (text: string) =>
  ` ${[...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text.replace(/\([^()]*\)/g, ' ').toLowerCase())]
    .filter((w) => w.isWordLike)
    .map((w) => w.segment)
    .join(' ')} `;

describe('the help rows: three links with an icon, then privacy and terms without', () => {
  it.each(['he', 'en'] as const)('%s: the words, in the order they are read out and seen', (locale) => {
    const words = { he: ['עזרה', 'נגישות', 'צרו קשר', 'פרטיות', 'תנאים'], en: ['Help', 'Accessibility', 'Contact', 'Privacy', 'Terms'] };
    expect(helpRow(locale).map((l) => l.shown)).toEqual(words[locale]);
    expect(helpRow(locale).map((l) => l.icon)).toEqual([true, true, true, false, false]);
  });
});

describe('the help rows: the accessible name contains the visible word (WCAG 2.5.3)', () => {
  it.each(APP_LOCALES)('%s: every link', (locale) => {
    const links = helpRow(locale);
    expect(links).toHaveLength(SUPPORT_LINKS.length);
    expect(links.filter((l) => !words(l.name).includes(words(l.shown)))).toEqual([]);
  });

  it('the name says more than the word where it can', () => {
    expect(helpRow('he').map((l) => l.name)).toEqual(['עזרה', 'הצהרת נגישות', 'צרו קשר', 'מדיניות פרטיות', 'תנאים']);
    expect(helpRow('en').map((l) => l.name)).toEqual(['Help', 'Accessibility statement', 'Contact us', 'Privacy policy', 'Terms of use']);
  });

  it.each(RECEIVER_LOCALES)('%s: the translated name is still read out', (locale) => {
    const t = createTranslator(locale, nav);
    const links = helpRow(locale);
    SUPPORT_LINKS.forEach((l, i) => expect(words(links[i]!.name)).toContain(words(t(`shell.${l.key}`))));
  });
});
