import React, { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Locale } from '@/lib/i18n/config';
import { stripIsolates } from '@/lib/i18n/translate';
import type { ViewParam } from '@/lib/invoices/places';
import { formatIls } from '@/lib/money';
import type { PlaceCardsProps } from '../place-cards';
import type { CardId, PlaceCard } from '../places-view';

// The JSX compiles to React.createElement (classic runtime in vitest): set React first, then import what draws.
(globalThis as unknown as { React?: typeof React }).React = React;
const { PlaceCards } = await import('../place-cards');
const { I18nProvider } = await import('@/lib/i18n/client');

/**
 * INV-02 · the cards "where the month's money is" as they are drawn (SPEC §3.4): what each says to
 * the eye and to a screen reader, which is pressed, and the hooks by which other code finds them.
 */

/* ── Drawing, and reading the markup (there is no DOM here) ───────────────────────────────────── */

const card = (over: Partial<PlaceCard> = {}): PlaceCard => ({
  id: 'ok',
  name: 'בלי פער פתוח',
  dot: null,
  dotText: null,
  count: 2,
  totalAgorot: 118_050,
  note: null,
  ...over,
});

const props = (over: Partial<PlaceCardsProps>): PlaceCardsProps => ({
  cards: [card()],
  view: null,
  summaryOpen: false,
  onPick: () => undefined,
  ...over,
});
const markupOf = (part: ReactElement, locale: Locale = 'he') =>
  renderToStaticMarkup(createElement(I18nProvider, { locale } as Parameters<typeof I18nProvider>[0], part));
const draw = (over: Partial<PlaceCardsProps> = {}, locale?: Locale) => markupOf(createElement(PlaceCards, props(over)), locale);

/** Each card: its opening tag and what is in it. */
const buttons = (html: string) => [...html.matchAll(/(<button [^<>]*>)(.*?)<\/button>/gs)].map(([, tag = '', inside = '']) => ({ tag, inside }));
const attr = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1] ?? null;
/** The words of a markup in one line, as a screen reader joins them: no direction marks, and a no-break space is a space. */
const wordsOf = (html: string) => stripIsolates(html.replace(/<[^<>]*>/g, '')).replace(/\u00a0/g, ' ');
const ils = (shekels: number, locale: Locale = 'he') => wordsOf(formatIls(shekels, { maximumFractionDigits: 2, locale }));

/** The words of the one card that is drawn. */
const said = (over: Partial<PlaceCard>, locale?: Locale) => {
  const [only, ...more] = buttons(draw({ cards: [card(over)] }, locale));
  if (!only || more.length > 0) throw new Error('not one card');
  return wordsOf(only.inside);
};

/* ── What a card says ─────────────────────────────────────────────────────────────────────────── */

describe('what a card says', () => {
  it('reads as one text, with a space between its parts', () => {
    const own = { id: 'r-owner', name: 'אצלכם', dot: 'block', dotText: 'חוסם תשלום', note: 'שני פערים' } as const;
    expect(said(own)).toBe(`חוסם תשלום אצלכם 2 ${ils(1180.5)} כולל מע״מ שני פערים`);
  });

  it('reads so in English too', () => {
    const own = { id: 'r-owner', name: 'With you', count: 1284, note: 'Two gaps' } as const;
    expect(said(own, 'en')).toBe(`With you 1,284 ${ils(1180.5, 'en')} incl. VAT Two gaps`);
  });

  it('has no third line without a note, and no space in its place', () => {
    expect(said({})).toBe(`בלי פער פתוח 2 ${ils(1180.5)} כולל מע״מ`);
  });

  it('prints nothing for a sum that is not known: no ₪0 and no basis', () => {
    const html = draw({ cards: [card({ id: 'wait', name: 'ממתינות לשיוך', totalAgorot: null, note: 'חשבוניות מרכזות' })] });
    expect(wordsOf(html)).toBe('ממתינות לשיוך 2 חשבוניות מרכזות');
    expect(attr(buttons(html)[0]?.tag ?? '', 'data-total')).toBe('0');
  });

  it('prints the sum of a month with no invoices, which is known to be zero', () => {
    expect(said({ id: 'all', name: 'כל החודש', count: 0, totalAgorot: 0 })).toBe(`כל החודש 0 ${ils(0)} כולל מע״מ`);
  });
});

/* ── The dot ──────────────────────────────────────────────────────────────────────────────────── */

describe('the dot', () => {
  it.each([
    { dot: 'block', dotText: 'חוסם תשלום', tone: 'leak' },
    { dot: 'warn', dotText: 'אזהרה', tone: 'warn' },
  ] as const)('is drawn for "$dot" and said once in words', ({ dot, dotText, tone }) => {
    const [own] = buttons(draw({ cards: [card({ id: 'r-owner', name: 'אצלכם', dot, dotText })] }));
    expect(attr(own?.tag ?? '', 'data-dot')).toBe(dot);
    expect(own?.inside.match(/<span aria-hidden="true" data-dot="(\w+)"/)?.[1]).toBe(tone);
    expect(own?.inside.split(dotText)).toHaveLength(2);
    expect(own?.inside).toContain(`<span class="sr-only">${dotText} </span>`);
  });

  it('is not drawn for a place with nothing to mark', () => {
    const [calm] = buttons(draw());
    expect(attr(calm?.tag ?? '', 'data-dot')).toBeNull();
    expect(calm?.inside).not.toMatch(/data-dot|sr-only/);
  });
});

/* ── Which card is pressed ────────────────────────────────────────────────────────────────────── */

const EVERY: CardId[] = ['r-owner', 'r-manager', 'r-bookkeeper', 'wait', 'dup', 'alloc', 'ok', 'paid', 'all'];
const every = EVERY.map((id) => card({ id, name: id }));

describe('the pressed card', () => {
  it.each<[string, ViewParam | null, CardId[]]>([
    ['the whole month at rest', null, ['all']],
    ['the place of the address', 'paid', ['paid']],
    ['every place that an old address covered', 'review', ['r-owner', 'r-manager', 'r-bookkeeper']],
    ['none under a view that is not a place', 'noAllocation', []],
  ])('is %s', (_, view, pressed) => {
    const drawn = buttons(draw({ cards: every, view }));
    expect(drawn.filter(({ tag }) => attr(tag, 'aria-pressed') === 'true').map(({ tag }) => attr(tag, 'data-place'))).toEqual(pressed);
    expect(drawn.filter(({ tag }) => attr(tag, 'aria-pressed') === 'false')).toHaveLength(EVERY.length - pressed.length);
  });

  it('is told apart by more than its ground, which forced colours take away', () => {
    const [whole] = buttons(draw({ cards: [card({ id: 'all' })] }));
    const [rest] = buttons(draw({ cards: [card({ id: 'all' })], view: 'paid' }));
    expect(attr(whole?.tag ?? '', 'class')).toContain('forced-colors:outline');
    expect(attr(rest?.tag ?? '', 'class')).not.toContain('forced-colors:outline');
  });
});

/* ── The group, its hooks and a press ─────────────────────────────────────────────────────────── */

describe('the group of cards', () => {
  it.each<[Locale, string]>([
    ['he', 'איפה הכסף של החודש, הסכומים כוללים מע״מ'],
    ['en', 'Where the month&#x27;s money is, amounts include VAT'],
  ])('is one named group (%s)', (locale, name) => {
    expect(draw({}, locale)).toMatch(new RegExp(`^<div role="group" aria-label="${name}"`));
  });

  it('draws the cards in the order they came, each with its hooks', () => {
    const drawn = buttons(draw({ cards: every }));
    expect(drawn.map(({ tag }) => attr(tag, 'data-place'))).toEqual(EVERY);
    for (const { tag } of drawn) {
      expect(attr(tag, 'type')).toBe('button');
      expect(attr(tag, 'data-count')).toBe('2');
      expect(attr(tag, 'data-total')).toBe('118050');
      expect(tag).toContain(' data-record="');
    }
  });

  it('gives up the third line at a desk while a summary is open, and keeps it on a phone', () => {
    const note = (summaryOpen: boolean) => /<span class="([^"]*)">שני פערים</.exec(draw({ cards: [card({ note: 'שני פערים' })], summaryOpen }))?.[1]?.split(' ');
    expect(note(true)).toContain('lg:hidden');
    expect(note(false)).not.toContain('lg:hidden');
  });

  it('hands over the card that was pressed, a pressed one too', () => {
    const onPick = vi.fn();
    const pressed: Array<() => void> = [];
    const walk = (node: ReactNode): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!isValidElement<{ onClick?: () => void; children?: ReactNode }>(node)) return;
      if (node.type === 'button' && node.props.onClick) pressed.push(node.props.onClick);
      else walk(node.props.children);
    };
    // Called inside a render, where hooks work: a static markup has no handlers.
    function Walk() {
      walk(PlaceCards(props({ cards: every, view: 'paid', onPick })));
      return null;
    }
    markupOf(createElement(Walk));
    pressed.forEach((press) => press());
    expect(onPick.mock.calls).toEqual(EVERY.map((id) => [id]));
  });
});
