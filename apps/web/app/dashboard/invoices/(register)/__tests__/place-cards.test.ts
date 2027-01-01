import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { classesOf, colouredMoney, ils, inside, lostSpaces, made, markupOf, nothing, one, only, parse, tagged, textIn, tidy, withAttr } from './markup';
import type { Locale } from '@/lib/i18n/config';
import type { ViewParam } from '@/lib/invoices/places';
import { PlaceCards, type PlaceCardsProps } from '../place-cards';
import type { CardId, PlaceCard } from '../places-view';

/**
 * INV-02 · the cards "where the month's money is" as they are drawn (SPEC §3.4): what each says to
 * the eye and to a screen reader, which is pressed, and the hooks by which other code finds them.
 */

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
  onPick: nothing,
  ...over,
});
const draw = (over: Partial<PlaceCardsProps> = {}, locale?: Locale) => parse(markupOf(createElement(PlaceCards, props(over)), locale));
const cardsIn = (over: Partial<PlaceCardsProps>) => tagged(draw(over), 'button');
const theCard = (over: Partial<PlaceCard> = {}, locale?: Locale) => one(tagged(draw({ cards: [card(over)] }, locale), 'button'));
/** What the one card that is drawn says. */
const said = (over: Partial<PlaceCard>, locale?: Locale) => tidy(textIn(theCard(over, locale)));

/* ── What a card says ─────────────────────────────────────────────────────────────────────────── */

describe('what a card says', () => {
  const own = { id: 'r-owner', name: 'אצלכם', dot: 'block', dotText: 'חוסם תשלום', note: 'שני פערים' } as const;

  it('reads as one text, with a space between its parts', () => {
    expect(said(own)).toBe(`חוסם תשלום אצלכם 2 ${ils(1180.5)} כולל מע״מ שני פערים`);
    expect(lostSpaces(createElement(PlaceCards, props({ cards: [card(own), card()] })))).toEqual([]);
  });

  it('reads so in English too', () => {
    const yours = { id: 'r-owner', name: 'With you', count: 1284, note: 'Two gaps' } as const;
    expect(said(yours, 'en')).toBe(`With you 1,284 ${ils(1180.5, 'en')} incl. VAT Two gaps`);
  });

  it('has no third line without a note, and no space in its place', () => {
    expect(said({})).toBe(`בלי פער פתוח 2 ${ils(1180.5)} כולל מע״מ`);
  });

  it('keeps the VAT basis of its third line on one line', () => {
    const note = textIn(theCard({ ...own, note: 'פערים של 143.50 לפני מע״מ' }));
    expect(note).toContain('פערים של 143.50 לפני\u00a0מע״מ');
  });

  it('prints nothing for a sum that is not known: no ₪0 and no basis', () => {
    const waiting = { id: 'wait', name: 'ממתינות לשיוך', totalAgorot: null, note: 'חשבוניות מרכזות' } as const;
    expect(said(waiting)).toBe('ממתינות לשיוך 2 חשבוניות מרכזות');
    expect(theCard(waiting).attrs).not.toHaveProperty('data-total');
  });

  it('prints the sum of a month with no invoices, which is known to be zero', () => {
    const none = { id: 'all', name: 'כל החודש', count: 0, totalAgorot: 0 } as const;
    expect(said(none)).toBe(`כל החודש 0 ${ils(0)} כולל מע״מ`);
    expect(theCard(none).attrs['data-total']).toBe('0');
  });
});

/* ── The dot ──────────────────────────────────────────────────────────────────────────────────── */

describe('the dot', () => {
  it.each([
    { dot: 'block', dotText: 'חוסם תשלום', tone: 'leak' },
    { dot: 'warn', dotText: 'אזהרה', tone: 'warn' },
  ] as const)('is drawn for "$dot" and said once in words', ({ dot, dotText, tone }) => {
    const own = theCard({ id: 'r-owner', name: 'אצלכם', dot, dotText });
    expect(own.attrs['data-dot']).toBe(dot);
    expect(one(withAttr(own, 'data-dot')).attrs).toMatchObject({ 'aria-hidden': 'true', 'data-dot': tone });
    expect(inside(own).filter((e) => classesOf(e).includes('sr-only')).map(textIn)).toEqual([`${dotText} `]);
    expect(textIn(own).split(dotText)).toHaveLength(2);
  });

  it('is not drawn for a place with nothing to mark', () => {
    const calm = theCard();
    expect(calm.attrs).not.toHaveProperty('data-dot');
    expect(withAttr(calm, 'data-dot')).toEqual([]);
    expect(inside(calm).filter((e) => classesOf(e).includes('sr-only'))).toEqual([]);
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
    const drawn = cardsIn({ cards: every, view });
    expect(drawn.filter((c) => c.attrs['aria-pressed'] === 'true').map((c) => c.attrs['data-place'])).toEqual(pressed);
    expect(drawn.filter((c) => c.attrs['aria-pressed'] === 'false')).toHaveLength(EVERY.length - pressed.length);
  });

  it('is told apart by more than its ground, which forced colours take away', () => {
    const month = [card({ id: 'all' })];
    expect(one(cardsIn({ cards: month })).attrs.class).toContain('forced-colors:outline');
    expect(one(cardsIn({ cards: month, view: 'paid' })).attrs.class).not.toContain('forced-colors:outline');
  });
});

/* ── The group, its hooks and a press ─────────────────────────────────────────────────────────── */

describe('the group of cards', () => {
  it.each<[Locale, string]>([
    ['he', 'איפה הכסף של החודש, הסכומים כוללים מע״מ'],
    ['en', "Where the month's money is, amounts include VAT"],
  ])('is one named group (%s)', (locale, name) => {
    expect(tagged(only(draw({ cards: every }, locale), 'role', 'group'), 'button')).toHaveLength(EVERY.length);
    expect(only(draw({}, locale), 'role', 'group').attrs['aria-label']).toBe(name);
  });

  it('draws the cards in the order they came, each with its hooks', () => {
    const drawn = cardsIn({ cards: every });
    expect(drawn.map((c) => c.attrs['data-place'])).toEqual(EVERY);
    for (const { attrs } of drawn) expect(attrs).toMatchObject({ type: 'button', 'data-count': '2', 'data-total': '118050', 'data-record': '' });
  });

  it('prints its sum in ink, whatever its dot: money never has the colour of a status', () => {
    for (const dot of ['block', 'warn', null] as const) {
      const cards = draw({ cards: [card({ dot, note: 'פערים של ₪143.50 לפני מע״מ' })] });
      expect(textIn(cards)).toContain('₪');
      expect(colouredMoney(cards)).toEqual([]);
    }
  });

  it('gives up the third line at a desk while a summary is open, where the table gives up its reasons; a phone and a wide desk keep it', () => {
    const drawn = (summaryOpen: boolean) => draw({ cards: [card({ note: 'שני פערים' })], summaryOpen });
    const note = (summaryOpen: boolean) => classesOf(one(tagged(drawn(summaryOpen), 'span').filter((e) => textIn(e) === 'שני פערים')));
    expect(note(true)).toEqual(expect.arrayContaining(['lg:hidden', 'lg:[@container(min-width:59.375rem)]:block']));
    expect(note(false)).not.toContain('lg:hidden');
    // By the width of the cards themselves.
    expect(classesOf(only(drawn(true), 'role', 'group'))).toContain('[container-type:inline-size]');
  });

  it('hands over the card that was pressed, a pressed one too', () => {
    const onPick = vi.fn();
    const cards = made(createElement(PlaceCards, props({ cards: every, view: 'paid', onPick }))).filter(({ type }) => type === 'button');
    cards.forEach((c) => c.props.onClick?.());
    expect(onPick.mock.calls).toEqual(EVERY.map((id) => [id]));
  });
});
