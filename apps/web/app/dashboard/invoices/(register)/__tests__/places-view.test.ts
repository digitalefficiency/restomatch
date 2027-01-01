import { describe, expect, it } from 'vitest';
import type { Locale } from '@/lib/i18n/config';
import { stripIsolates } from '@/lib/i18n/translate';
import { parseView, type ViewParam } from '@/lib/invoices/places';
import type { GapRole, MonthOpenGaps, PlaceId, PlaceSummary } from '@/lib/invoices/types';
import { formatIls } from '@/lib/money';
import type { ListData, RegisterRow } from '../model';
import { cardPressed, placeCards, type CardId, type PlaceCard } from '../places-view';
import { agorot, makeOpen, makeOpenRow, makePlace, makeRow } from './make-row';

/**
 * INV-02 · the cards "where the month's money is" (SPEC §3.4): which places are drawn and in what
 * order, the server's counts and sums, the third line, the dot with its word, the pressed card.
 */

const PLACES: PlaceId[] = ['r-owner', 'r-manager', 'r-bookkeeper', 'wait', 'dup', 'alloc', 'ok', 'paid'];

const ils = (shekels: number, locale: Locale = 'he') => formatIls(shekels, { maximumFractionDigits: 2, locale });

interface Month {
  rows?: RegisterRow[];
  open?: MonthOpenGaps;
  totalInclVatAgorot?: number;
  viewer?: GapRole;
  locale?: Locale;
}

/** The cards of a month that holds these places, for the owner and in Hebrew unless said otherwise. */
function cardsOf(places: PlaceSummary[], month: Month = {}): PlaceCard[] {
  const { rows = [], open = makeOpen({}), totalInclVatAgorot = 0, viewer = 'owner', locale = 'he' } = month;
  return placeCards({ rows, places, open, earlier: null, totalInclVatAgorot }, viewer, locale);
}

/** One of those cards. A card that is not drawn fails the test instead of reading as "no line". */
function cardOf(id: CardId, places: PlaceSummary[], month: Month = {}): PlaceCard {
  const card = cardsOf(places, month).find((c) => c.id === id);
  if (!card) throw new Error(`the card "${id}" is not drawn`);
  return card;
}

const plain = (text: string | null) => (text == null ? null : stripIsolates(text));

/** The third line of a place's own card. */
const noteOf = (place: PlaceSummary, locale: Locale = 'he') => plain(cardOf(place.id, [place], { locale }).note);

/** A month with an invoice in every place, sent in no particular order. */
const EVERY_PLACE: PlaceSummary[] = [
  makePlace('paid', { count: 5, totalInclVatAgorot: 500_000 }),
  makePlace('ok', { count: 4, totalInclVatAgorot: 410_000 }),
  makePlace('r-bookkeeper', { count: 1, openCount: 1, totalInclVatAgorot: 118_000 }),
  makePlace('alloc', { count: 1, totalInclVatAgorot: 1_300_050 }),
  makePlace('r-manager', { count: 3, openCount: 3, totalInclVatAgorot: 320_010 }),
  makePlace('dup', { count: 1, totalInclVatAgorot: 90_000 }),
  makePlace('wait', { count: 2, totalInclVatAgorot: 215_000 }),
  makePlace('r-owner', { count: 2, openCount: 2, totalInclVatAgorot: 236_000 }),
];

describe('which cards are drawn', () => {
  it.each<[GapRole, CardId[]]>([
    ['owner', ['r-owner', 'r-manager', 'r-bookkeeper', 'wait', 'dup', 'alloc', 'ok', 'paid', 'all']],
    ['manager', ['r-manager', 'r-owner', 'r-bookkeeper', 'wait', 'dup', 'alloc', 'ok', 'paid', 'all']],
    ['bookkeeper', ['r-bookkeeper', 'r-owner', 'r-manager', 'wait', 'dup', 'alloc', 'ok', 'paid', 'all']],
  ])('for the %s: the own role, then the other roles, then the rest, and the whole month last', (viewer, ids) => {
    expect(cardsOf(EVERY_PLACE, { viewer }).map((c) => c.id)).toEqual(ids);
  });

  it.each<[GapRole, string[]]>([
    ['owner', ['אצלכם', 'אצל הניהול', 'אצל הנהלת החשבונות']],
    ['manager', ['אצלכם', 'אצל הבעלים', 'אצל הנהלת החשבונות']],
    ['bookkeeper', ['אצלכם', 'אצל הבעלים', 'אצל הניהול']],
  ])('the %s reads "אצלכם" on the own role and the role’s word on the others', (viewer, names) => {
    const roleCards = cardsOf(EVERY_PLACE, { viewer }).slice(0, 3);
    expect(roleCards.map((c) => c.name)).toEqual(names);
  });

  it.each<[Locale, string[]]>([
    ['he', ['ממתינות לשיוך', 'כפולה אפשרית', 'חסר מספר הקצאה', 'בלי פער פתוח', 'שולמו', 'כל החודש']],
    ['en', ['Awaiting link', 'Possible duplicate', 'Missing allocation number', 'No open gap', 'Paid', 'The whole month']],
  ])('the places that are no role’s are named in the language of the screen (%s)', (locale, names) => {
    const otherCards = cardsOf(EVERY_PLACE, { locale }).slice(3);
    expect(otherCards.map((c) => c.name)).toEqual(names);
  });

  it.each(PLACES)('"%s" is drawn only when it holds an invoice', (id) => {
    expect(cardsOf([makePlace(id)]).map((c) => c.id)).toEqual(['all']);
    expect(cardsOf([makePlace(id, { count: 1 })]).map((c) => c.id)).toEqual([id, 'all']);
  });

  it('the whole month is drawn in an empty month too', () => {
    const cards = cardsOf(PLACES.map((id) => makePlace(id)));
    expect(cards.map((c) => [c.id, c.count, c.note])).toEqual([['all', 0, 'אין פערים פתוחים']]);
  });
});

describe('the count and the sum', () => {
  it('each card carries its place’s own, and the whole month’s are those of all the places', () => {
    const cards = cardsOf(EVERY_PLACE, { totalInclVatAgorot: 3_189_060 });
    expect(cards.map((c) => [c.id, c.count, c.totalAgorot])).toEqual([
      ['r-owner', 2, 236_000],
      ['r-manager', 3, 320_010],
      ['r-bookkeeper', 1, 118_000],
      ['wait', 2, 215_000],
      ['dup', 1, 90_000],
      ['alloc', 1, 1_300_050],
      ['ok', 4, 410_000],
      ['paid', 5, 500_000],
      ['all', 19, 3_189_060],
    ]);
  });

  it('the whole month’s sum is the one the server sent, never added up here', () => {
    const places = [makePlace('ok', { count: 1, totalInclVatAgorot: 118_000 })];
    expect(cardOf('all', places, { totalInclVatAgorot: 120_000 }).totalAgorot).toBe(120_000);
  });

  it('an invoice included in another one is counted and summed in no card, nor in the whole month', () => {
    const month: ListData = {
      rows: [
        makeOpenRow({ role: 'owner' }, { totalInclVatAgorot: 118_001 }),
        makeRow({ totalInclVatAgorot: 236_002 }),
        makeRow({ totalInclVatAgorot: 4_999 }),
        makeRow({ totalInclVatAgorot: 70_000, state: 'included', tab: 'included', place: null }),
      ],
      places: [
        makePlace('r-owner', { count: 1, openCount: 1, totalInclVatAgorot: 118_001 }),
        makePlace('ok', { count: 2, totalInclVatAgorot: 241_001 }),
      ],
      open: makeOpen({ owner: { count: 1 } }),
      earlier: null,
      totalInclVatAgorot: 359_002,
    };
    expect(placeCards(month, 'owner', 'he').map((c) => [c.id, c.count, c.totalAgorot])).toEqual([
      ['r-owner', 1, 118_001],
      ['ok', 2, 241_001],
      ['all', 3, 359_002],
    ]);
  });

  // An unread invoice adds 0 to the server's sum. "₪0.00" on a card that holds invoices would be a lie.
  it('a sum of invoices whose totals were not read is unknown, never ₪0', () => {
    for (const count of [1, 2]) {
      const unread = makePlace('wait', { count, totalInclVatAgorot: 0 });
      expect(cardOf('wait', [unread])).toMatchObject({ count, totalAgorot: null });
      expect(cardOf('all', [unread], { totalInclVatAgorot: 0 })).toMatchObject({ count, totalAgorot: null });
    }
  });

  it('a month with no invoice has the sum 0, and a credit note’s negative sum is known', () => {
    expect(cardOf('all', [], { totalInclVatAgorot: 0 })).toMatchObject({ count: 0, totalAgorot: 0 });
    const credit = makePlace('ok', { count: 1, totalInclVatAgorot: -35_400 });
    expect(cardOf('ok', [credit])).toMatchObject({ count: 1, totalAgorot: -35_400 });
  });
});

describe('the third line of a role’s card', () => {
  it.each<[string, PlaceSummary, string, string]>([
    [
      'one gap: "a gap of" its ₪ before VAT',
      makePlace('r-owner', { count: 1, openCount: 1, openAgorot: agorot({ excl: 4_250 }) }),
      `פער של ${ils(42.5)} לפני מע״מ`,
      `A gap of ${ils(42.5, 'en')} before VAT`,
    ],
    [
      'several gaps: "gaps of" their ₪, also when one invoice holds them all',
      makePlace('r-manager', { count: 1, openCount: 2, openAgorot: agorot({ excl: 12_345 }) }),
      `פערים של ${ils(123.45)} לפני מע״מ`,
      `Gaps of ${ils(123.45, 'en')} before VAT`,
    ],
    [
      'a possible duplicate: its ₪ includes VAT, and the line says so',
      makePlace('r-bookkeeper', { count: 1, openCount: 1, openAgorot: agorot({ incl: 118_000 }) }),
      `פער של ${ils(1180)} כולל מע״מ`,
      `A gap of ${ils(1180, 'en')} incl. VAT`,
    ],
    [
      'gaps on several VAT bases: each amount keeps its own basis',
      makePlace('r-owner', { count: 3, openCount: 3, openAgorot: agorot({ excl: 12_345, incl: 118_000, vat: 900 }) }),
      `פערים של ${ils(123.45)} לפני מע״מ · ${ils(1180)} כולל מע״מ · ${ils(9)} מע״מ`,
      `Gaps of ${ils(123.45, 'en')} before VAT · ${ils(1180, 'en')} incl. VAT · ${ils(9, 'en')} VAT`,
    ],
    [
      'one gap with no ₪: counted, never "₪0"',
      makePlace('r-manager', { count: 1, openCount: 1 }),
      'פער אחד',
      '1 gap',
    ],
    [
      'several gaps with no ₪: counted, never "₪0"',
      makePlace('r-manager', { count: 2, openCount: 3 }),
      '3 פערים',
      '3 gaps',
    ],
  ])('%s', (_rule, place, he, en) => {
    expect(noteOf(place, 'he')).toBe(he);
    expect(noteOf(place, 'en')).toBe(en);
  });

  it('there is none when no gap is open, never "0 gaps"', () => {
    expect(noteOf(makePlace('r-owner', { count: 1 }))).toBeNull();
  });
});

describe('gaps of which only some carry ₪', () => {
  const owners = makePlace('r-owner', { count: 2, openCount: 3, openAgorot: agorot({ excl: 4_000 }) });
  const paid = makePlace('paid', { count: 2, openCount: 2, openAgorot: agorot({ excl: 4_500 }) });
  const open = makeOpen({ owner: { count: 5, agorot: { excl: 8_500 } } });
  const priced = makeOpenRow({}, { place: 'r-owner' });
  const unpriced = (over: Partial<RegisterRow> = {}) => makeOpenRow({ openAgorot: agorot() }, over);

  it.each<[string, RegisterRow[], string[]]>([
    [
      'all of them: the ₪ alone',
      [priced],
      [`פערים של ${ils(40)} לפני מע״מ`, `פערים של ${ils(45)} לפני מע״מ`, `פערים פתוחים של ${ils(85)} לפני מע״מ`],
    ],
    [
      'an invoice of the first place has none: how many there are is said there, and over the whole month',
      [priced, unpriced()],
      [`3 פערים · ${ils(40)} לפני מע״מ`, `פערים של ${ils(45)} לפני מע״מ`, `5 פערים פתוחים · ${ils(85)} לפני מע״מ`],
    ],
    [
      'a paid invoice has none',
      [unpriced({ state: 'paid', place: 'paid' })],
      [`פערים של ${ils(40)} לפני מע״מ`, `2 פערים · ${ils(45)} לפני מע״מ`, `5 פערים פתוחים · ${ils(85)} לפני מע״מ`],
    ],
    [
      'the one that has none is included in another invoice: it is in no count',
      [priced, unpriced({ place: null })],
      [`פערים של ${ils(40)} לפני מע״מ`, `פערים של ${ils(45)} לפני מע״מ`, `פערים פתוחים של ${ils(85)} לפני מע״מ`],
    ],
  ])('%s', (_what, rows, notes) => {
    expect(cardsOf([owners, paid], { rows, open }).map((c) => plain(c.note))).toEqual(notes);
  });

  it('says it in English too', () => {
    const cards = cardsOf([owners], { rows: [unpriced()], open, locale: 'en' });
    expect(cards.map((c) => plain(c.note))).toEqual([`3 gaps · ${ils(40, 'en')} before VAT`, `5 open gaps · ${ils(85, 'en')} before VAT`]);
  });
});

describe('the third line of the other places', () => {
  it.each<[string, PlaceSummary, string, string]>([
    [
      'waiting: "consolidated invoices" when every one of them is',
      makePlace('wait', { count: 2, consolidatedCount: 2 }),
      'חשבוניות מרכזות',
      'Consolidated invoices',
    ],
    [
      'waiting: the singular for a place with one consolidated invoice',
      makePlace('wait', { count: 1, consolidatedCount: 1 }),
      'חשבונית מרכזת',
      'Consolidated invoice',
    ],
    [
      'paid: a gap that is still open, which the line of the whole month counts too',
      makePlace('paid', { count: 2, openCount: 1, openAgorot: agorot({ excl: 4_250 }), byState: { paid: 2 } }),
      `פער של ${ils(42.5)} לפני מע״מ`,
      `A gap of ${ils(42.5, 'en')} before VAT`,
    ],
    [
      'missing a number: the supplier has to be asked while one of them was not asked for yet',
      makePlace('alloc', { count: 3, allocationRequestedCount: 2 }),
      'צריך לבקש מהספק',
      'Ask the supplier for it',
    ],
    [
      'no open gap: all are clear',
      makePlace('ok', { count: 4, byState: { clean: 4 } }),
      'כולן תקינות',
      'All clean',
    ],
    [
      'no open gap: the singular for a place with one clear invoice',
      makePlace('ok', { count: 1, byState: { clean: 1 } }),
      'תקינה',
      'All clean',
    ],
    [
      'no open gap: one of them is in a credit request',
      makePlace('ok', { count: 3, byState: { clean: 2, claim_open: 1 } }),
      'אחת מהן בבקשת זיכוי',
      'One of them in a credit request',
    ],
    [
      'no open gap: how many of them are in a credit request, also beside an approved one',
      makePlace('ok', { count: 5, byState: { clean: 1, approved: 2, claim_open: 2 } }),
      '2 מהן בבקשת זיכוי',
      '2 of them in a credit request',
    ],
    [
      'no open gap: every one of them is in a credit request',
      makePlace('ok', { count: 2, byState: { claim_open: 2 } }),
      'כולן בבקשת זיכוי',
      'All in a credit request',
    ],
    [
      'no open gap: the singular for a place with one invoice, in a credit request',
      makePlace('ok', { count: 1, byState: { claim_open: 1 } }),
      'בבקשת זיכוי',
      'In a credit request',
    ],
  ])('%s', (_rule, place, he, en) => {
    expect(noteOf(place, 'he')).toBe(he);
    expect(noteOf(place, 'en')).toBe(en);
  });

  it.each<[string, PlaceSummary]>([
    ['waiting invoices of which one is not consolidated', makePlace('wait', { count: 2, consolidatedCount: 1 })],
    [
      'a waiting invoice, although it has an open gap too',
      makePlace('wait', { count: 1, openCount: 1, openAgorot: agorot({ excl: 4_250 }), worstSeverity: 'block' }),
    ],
    ['numbers that were all asked of the supplier', makePlace('alloc', { count: 2, allocationRequestedCount: 2 })],
    ['copies held as duplicates', makePlace('dup', { count: 2, byState: { held_duplicate: 2 } })],
    ['paid invoices with nothing open', makePlace('paid', { count: 2, byState: { paid: 2 } })],
    // Not every one of them is "תקינה": the line says nothing rather than "כולן תקינות".
    ['clear invoices beside an approved one', makePlace('ok', { count: 3, byState: { clean: 2, approved: 1 } })],
  ])('there is none for %s', (_case, place) => {
    expect(noteOf(place)).toBeNull();
  });
});

describe('the third line of the whole month', () => {
  it.each<[string, MonthOpenGaps, string, string]>([
    [
      'one open gap, with its ₪',
      makeOpen({ owner: { count: 1, agorot: { excl: 4_250 } } }),
      `פער פתוח של ${ils(42.5)} לפני מע״מ`,
      `An open gap of ${ils(42.5, 'en')} before VAT`,
    ],
    [
      'the open gaps of every role together',
      makeOpen({ owner: { count: 2, agorot: { excl: 12_345 } }, manager: { count: 1, agorot: { excl: 4_250 } } }),
      `פערים פתוחים של ${ils(165.95)} לפני מע״מ`,
      `Open gaps of ${ils(165.95, 'en')} before VAT`,
    ],
    [
      'open gaps on two VAT bases, each with its own',
      makeOpen({ owner: { count: 1, agorot: { excl: 4_250 } }, bookkeeper: { count: 1, agorot: { incl: 118_000 } } }),
      `פערים פתוחים של ${ils(42.5)} לפני מע״מ · ${ils(1180)} כולל מע״מ`,
      `Open gaps of ${ils(42.5, 'en')} before VAT · ${ils(1180, 'en')} incl. VAT`,
    ],
    ['one open gap with no ₪: counted, never "₪0"', makeOpen({ manager: { count: 1 } }), 'פער פתוח אחד', '1 open gap'],
    ['several with no ₪: counted, never "₪0"', makeOpen({ manager: { count: 3 } }), '3 פערים פתוחים', '3 open gaps'],
    ['no open gap', makeOpen({}), 'אין פערים פתוחים', 'No open gaps'],
  ])('%s', (_rule, open, he, en) => {
    expect(plain(cardOf('all', EVERY_PLACE, { open, locale: 'he' }).note)).toBe(he);
    expect(plain(cardOf('all', EVERY_PLACE, { open, locale: 'en' }).note)).toBe(en);
  });
});

describe('the dot and its word', () => {
  it.each<[string, PlaceSummary, PlaceCard['dot'], string, string]>([
    [
      'red on a role’s place when one of its gaps blocks payment',
      makePlace('r-manager', { count: 2, openCount: 2, worstSeverity: 'block' }),
      'block',
      'חוסם תשלום',
      'Blocks payment',
    ],
    [
      'amber on a role’s place whose gaps are all warnings',
      makePlace('r-owner', { count: 2, openCount: 2, worstSeverity: 'warn' }),
      'warn',
      'אזהרה',
      'Warning',
    ],
    ['amber on a missing allocation number: it waits for a person', makePlace('alloc', { count: 1 }), 'warn', 'אזהרה', 'Warning'],
  ])('%s', (_rule, place, dot, he, en) => {
    expect(cardOf(place.id, [place], { locale: 'he' })).toMatchObject({ dot, dotText: he });
    expect(cardOf(place.id, [place], { locale: 'en' })).toMatchObject({ dot, dotText: en });
  });

  it.each<[string, PlaceSummary]>([
    ['waiting invoices, even with a gap that blocks payment', makePlace('wait', { count: 1, openCount: 1, worstSeverity: 'block' })],
    ['copies held as duplicates', makePlace('dup', { count: 1 })],
    ['invoices with no open gap', makePlace('ok', { count: 1 })],
    ['paid invoices', makePlace('paid', { count: 1, openCount: 1, worstSeverity: 'warn' })],
  ])('there is none on %s', (_case, place) => {
    expect(cardOf(place.id, [place])).toMatchObject({ dot: null, dotText: null });
  });

  it('there is none on the whole month, also while gaps are open', () => {
    const open = makeOpen({ owner: { count: 1, agorot: { excl: 4_250 } } });
    expect(cardOf('all', EVERY_PLACE, { open })).toMatchObject({ dot: null, dotText: null });
  });
});

describe('the pressed card', () => {
  const CARDS: CardId[] = [...PLACES, 'all'];
  const pressed = (view: ViewParam | null) => CARDS.filter((id) => cardPressed(id, view));

  it('with no view in the address it is the whole month', () => {
    expect(pressed(null)).toEqual(['all']);
  });

  it.each(PLACES)('with "%s" in the address it is that place alone', (id) => {
    expect(pressed(id)).toEqual([id]);
  });

  // The old value "paid" is a place's id too: the case above.
  it.each<[ViewParam, CardId[]]>([
    ['review', ['r-owner', 'r-manager', 'r-bookkeeper']],
    ['awaiting', ['wait']],
    ['matched', ['alloc', 'ok']],
    ['held', ['dup']],
  ])('the old view "%s" presses every place its tab covered', (view, ids) => {
    expect(pressed(view)).toEqual(ids);
  });

  it.each<ViewParam>(['noAllocation', 'lines', 'intake'])('"%s" is a list and no place: no card is pressed', (view) => {
    expect(pressed(view)).toEqual([]);
  });

  it('a value the address cannot hold reads as the whole month', () => {
    expect(pressed(parseView('something-else'))).toEqual(['all']);
  });
});
