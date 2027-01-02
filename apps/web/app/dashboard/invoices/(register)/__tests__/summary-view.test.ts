import { describe, expect, it } from 'vitest';
import type { Locale } from '@/lib/i18n/config';
import { stripIsolates } from '@/lib/i18n/translate';
import type { DecisionRecord, DetailLine, GapRole, Holding, InvoiceState, QueueRow } from '@/lib/invoices/types';
import { formatIls } from '@/lib/money';
import type { RegisterRow, RowContext, UnreadReason } from '../model';
import { shownGapId, storyOf, type Story, type StoryInput } from '../summary-view';
import {
  makeArrivalGap,
  makeDetail,
  makeDuplicateGap,
  makeFinding,
  makeGap,
  makeLine,
  makePriceGap,
  makeVatGap,
  NEVER_PRINTED,
  NO_PHRASE,
} from './make-gap';
import { agorot, context, daysAgo, makeDecision, makeOpenRow, makeRow, NOW } from './make-row';

/**
 * INV-02 · the story in the summary of a row (SPEC §3.7, §2.2 to §2.7): an open gap, what was
 * decided, what the invoice waits for, or that nothing is open. The clock is NOW, 31.12.2026 09:30 in
 * Israel; the open gap is `makeGap()`, billed 12 kg over 7 kg received at ₪20.00, ₪100.00 before VAT.
 */

const LOCALES = ['he', 'en'] as const satisfies readonly Locale[];
const UNREAD = ['loading', 'failed'] as const;
const ils = (shekels: number, locale: Locale = 'he') => formatIls(shekels, { maximumFractionDigits: 2, locale });
const beforeVat = (shekels: number) => `${ils(shekels)} לפני מע״מ`;
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

/** A story as these tests write it: a note is one string, its parts between " | ". */
type Told = Omit<Story, 'notes'> & { notes: string[] };
const NOTHING: Told = { line: null, about: null, figures: [], notes: [], action: null, missing: null };

/** Every text of a story, each part on its own. */
const textsOf = ({ line, about, figures, notes, action }: Story): string[] =>
  [line, about?.kind, about?.item, ...figures, ...notes.flatMap((note) => note.parts), action?.kind === 'theirs' ? action.text : action?.href].filter(
    (text) => text != null,
  );

const toldOf = (story: Story): Told => ({
  line: story.line && stripIsolates(story.line),
  about: story.about && { kind: stripIsolates(story.about.kind), item: story.about.item && stripIsolates(story.about.item) },
  figures: story.figures.map(stripIsolates),
  notes: story.notes.map(({ parts }) => stripIsolates(parts.join(' | '))),
  action: story.action?.kind === 'theirs' ? { kind: 'theirs', text: stripIsolates(story.action.text) } : story.action,
  missing: story.missing,
});

/** The detail of the open gap: its line was counted, 7 kg. */
const WITH_THE_GAP = makeDetail({ lines: [makeLine({ qtyReceived: 7, findings: [makeFinding()] })] });

interface Reads {
  queue?: StoryInput['queue'];
  detail?: StoryInput['detail'];
  ctx?: Partial<RowContext>;
  reading?: boolean;
}

/** The story of a row. Every case is read in both languages: no text may hold a ₪0 or an empty value. */
function tell(row: RegisterRow, { queue = [makeGap()], detail = WITH_THE_GAP, ctx = {}, reading }: Reads = {}): Told {
  const story = (over: Partial<RowContext>) => storyOf({ row, queue, detail, reading, ctx: context({ ...ctx, ...over }) });
  for (const text of LOCALES.flatMap((locale) => textsOf(story({ locale })))) expect(text).not.toMatch(NEVER_PRINTED);
  expect(story({}).notes.map((note) => note.parts)).not.toContainEqual([]);
  return toldOf(story({}));
}

// ── an open gap ──────────────────────────────────────────────────────────────

const openRow = (holding: Partial<Holding> = {}, over: Partial<RegisterRow> = {}) =>
  makeOpenRow({ reason: makeGap().reason, ...holding }, { id: 'invoice-1', ...over });

const toDesk = (gapId: string) => ({ kind: 'decide', href: `/dashboard/approvals?invoice=invoice-1&sel=${gapId}` }) as const;
const TO_PAGE = { kind: 'page', href: '/dashboard/inbox/compare?invoice=invoice-1' } as const;
const theirs = (text: string) => ({ kind: 'theirs', text }) as const;

const LINE = 'אצלכם 10 ימים, כי חיוב על יותר ממה שהתקבל חוסם תשלום.';
const ABOUT = { kind: 'חיוב על יותר ממה שהתקבל', item: 'מוצר א' };
const FIGURES = ['חויבו 12 ק״ג, התקבלו 7 ק״ג', `5 ק״ג × ${ils(20)} = ${beforeVat(100)}`];
const PRICE_FIGURES = [`${ils(55)} במקום ${ils(50)} לק״ג, 10% יותר`, `20 ק״ג × ${ils(5)} = ${beforeVat(100)}`];
/** The gap of `makeGap()`, told whole. */
const OPEN: Told = { ...NOTHING, line: LINE, about: ABOUT, figures: FIGURES, action: toDesk('gap-1') };

describe('an open gap', () => {
  it('says with whom it is and why, what it is and how much, and leads to its decision', () => {
    expect(tell(openRow())).toEqual(OPEN);
    expect(tell(openRow(), { ctx: { locale: 'en' } })).toEqual({
      ...NOTHING,
      line: 'With you for 10 days, because a bill for more than was received blocks payment.',
      about: { kind: 'Billed for more than received', item: 'Product A' },
      figures: ['12 kg billed, 7 kg received', `5 kg × ${ils(20, 'en')} = ${ils(100, 'en')} before VAT`],
      action: toDesk('gap-1'),
    });
  });

  it.each<[GapRole, GapRole, string, Told['action']]>([
    ['owner', 'owner', 'אצלכם 10 ימים.', toDesk('gap-1')],
    ['owner', 'manager', 'אצל הניהול 10 ימים.', toDesk('gap-1')],
    ['owner', 'bookkeeper', 'אצל הנהלת החשבונות 10 ימים.', toDesk('gap-1')],
    ['manager', 'manager', 'אצלכם 10 ימים.', toDesk('gap-1')],
    ['manager', 'owner', 'אצל הבעלים 10 ימים.', theirs('ההחלטה אצל הבעלים.')],
    ['manager', 'bookkeeper', 'אצל הנהלת החשבונות 10 ימים.', theirs('ההחלטה אצל הנהלת החשבונות.')],
    ['bookkeeper', 'bookkeeper', 'אצלכם 10 ימים.', toDesk('gap-1')],
    ['bookkeeper', 'owner', 'אצל הבעלים 10 ימים.', theirs('ההחלטה אצל הבעלים.')],
    ['bookkeeper', 'manager', 'אצל הניהול 10 ימים.', theirs('ההחלטה אצל הניהול.')],
  ])('for the %s, a gap of the %s: "%s", and a link only for who may decide', (viewer, role, line, action) => {
    const row = openRow({ role, reason: NO_PHRASE, mine: viewer === role, decideGapId: action?.kind === 'decide' ? 'gap-1' : null });
    const story = tell(row, { queue: [makeGap({ waitingOn: role, reason: NO_PHRASE })], ctx: { viewer } });
    expect(story).toMatchObject({ line, action });
  });

  it('says in English too who decides', () => {
    const row = openRow({ mine: false, decideGapId: null });
    expect(tell(row, { ctx: { viewer: 'manager', locale: 'en' } }).action).toEqual(theirs('The decision is with the owner.'));
  });

  it.each<[GapRole, string | null, string, Told['action']]>([
    ['owner', 'gap-1', 'אצלכם יומיים, כי הניהול העביר אחרי 3 ימים.', toDesk('gap-1')],
    ['manager', null, 'אצל הבעלים יומיים, כי הניהול העביר אחרי 3 ימים.', theirs('ההחלטה אצל הבעלים.')],
  ])('that the manager passed on to the owner, for the %s: since when, and who passed it on', (viewer, decideGapId, line, action) => {
    const passedOn = { byRole: 'manager', at: daysAgo(2), waitedDays: 3, carried: false } as const;
    const row = openRow({ passedOn, since: daysAgo(2), mine: viewer === 'owner', decideGapId });
    const story = tell(row, { queue: [makeGap({ passedOn, createdAt: daysAgo(5) })], ctx: { viewer } });
    expect(story).toMatchObject({ line, action });
  });

  it.each<[string, StoryInput['queue']]>([
    ['the queue', [makeGap({ createdAt: new Date('2026-12-30T22:30:00Z') })]],
    ['the row', 'loading'],
  ])('that came after midnight in Israel is of today, as %s tells it', (_who, queue) => {
    const row = openRow({ since: new Date('2026-12-30T22:30:00Z') });
    expect(tell(row, { queue }).line).toBe('אצלכם מהיום, כי חיוב על יותר ממה שהתקבל חוסם תשלום.');
  });

  it.each<InvoiceState>(['clean', 'claim_open', 'approved', 'paid', 'awaiting_count'])(
    'is told on an invoice in the state "%s" too, never only on a flagged one',
    (state) => {
      expect(tell(openRow({}, { state }))).toEqual(OPEN);
    },
  );

  it.each<[string, Partial<Holding>, QueueRow, string, string]>([
    ['its VAT does not match', { openAgorot: agorot({ vat: 1_700 }) }, makeVatGap(), 'אי-התאמת מע״מ', `פער של ${ils(17)} מע״מ`],
    [
      'a possible duplicate',
      { openAgorot: agorot({ incl: 118_000 }) },
      makeDuplicateGap(),
      'חשבונית כפולה',
      `פער של ${ils(1180)} כולל מע״מ`,
    ],
  ])('of the whole invoice has a kind and no item, and its own VAT basis: %s', (_what, open, gap, kind, figure) => {
    expect(tell(openRow(open), { queue: [gap] })).toMatchObject({ about: { kind, item: null }, figures: [figure] });
  });

  it('of a copy that is held is not named: the state above asks "כפולה אפשרית", and "חשבונית כפולה" would answer', () => {
    const open = { openAgorot: agorot({ incl: 118_000 }) };
    const copy = openRow(open, { state: 'held_duplicate', tab: 'held', gapAgorot: 118_000 });
    const story = tell(copy, { queue: [makeDuplicateGap()] });
    expect(story).toMatchObject({ line: 'אצלכם 10 ימים.', about: null, figures: [`פער של ${ils(1180)} כולל מע״מ`] });
    // Another gap of the same copy has its name.
    expect(tell(copy, { queue: [makeVatGap()] }).about?.kind).toBe('אי-התאמת מע״מ');
  });

  it("names the item in the invoice's own words when the catalog does not know it", () => {
    const queue = [makeGap({ productName: null, productNameEn: null, lineDescription: 'תיאור מהחשבונית', lineDescriptionEn: null })];
    expect(tell(openRow(), { queue }).about).toEqual({ ...ABOUT, item: 'תיאור מהחשבונית' });
  });
});

describe('an open gap while a page of its invoice waits in the inbox', () => {
  it.each<[string, boolean, StoryInput['queue']]>([
    ['the row says so', true, [makeGap()]],
    ['only the queue says so', false, [makeGap({ pageQuestion: true })]],
    ['the row says so before the queue is read', true, 'loading'],
  ])('%s: the action leads to the page, not to a decision that would be refused', (_who, pageQuestionOpen, queue) => {
    expect(tell(openRow({}, { pageQuestionOpen }), { queue }).action).toEqual(TO_PAGE);
  });

  it('gives a role that may not decide no link, only who decides', () => {
    const row = openRow({ mine: false, decideGapId: null }, { pageQuestionOpen: true });
    expect(tell(row, { ctx: { viewer: 'manager' } }).action).toEqual(theirs('ההחלטה אצל הבעלים.'));
  });
});

describe('an open gap when the queue does not tell it', () => {
  it.each(UNREAD)('%s: what the row knows is said, and that a part is missing', (queue) => {
    expect(tell(openRow(), { queue })).toEqual({ ...NOTHING, line: LINE, action: toDesk('gap-1'), missing: queue });
  });

  it('read, without the gap: what the row knows is said, and nothing of another gap', () => {
    const story = tell(openRow(), { queue: [makeGap({ id: 'gap-9' })] });
    expect(story).toMatchObject({ line: LINE, about: null, figures: [], action: toDesk('gap-1') });
  });

  it('read, without the gap: says that a part is missing, once the detail is read too', () => {
    expect(tell(openRow(), { queue: [] }).missing).toBe('failed');
    const decided = openRow({}, { gapAgorot: 13_000, lastDecision: makeDecision({ gapId: 'gap-2', amountAgorot: 3_000 }) });
    expect(tell(decided, { queue: [], detail: 'loading' }).missing).toBe('loading');
  });

  it('read, without the gap, while the list is read again: no failure yet, the row may be the older of the two', () => {
    expect(tell(openRow(), { queue: [], reading: true }).missing).toBe('loading');
    // What did fail is still said.
    expect(tell(openRow(), { queue: 'failed', reading: true }).missing).toBe('failed');
    expect(tell(openRow(), { queue: [makeGap()], reading: true }).missing).toBeNull();
  });

  it("not read, and the row's words are about another gap than the shown one: they are not said of it", () => {
    const row = openRow({ mine: false, decideGapId: 'gap-2', openCount: 2 });
    expect(tell(row, { queue: 'loading', ctx: { viewer: 'manager' } })).toEqual({
      ...NOTHING,
      action: toDesk('gap-2'),
      missing: 'loading',
    });
  });
});

describe('"received 0" needs the detail: was the line counted?', () => {
  it.each(UNREAD)('a line that was received in part says all it knows without it: %s', (detail) => {
    const { figures, missing } = tell(openRow(), { detail });
    expect(figures[0]).toBe('חויבו 12 ק״ג, התקבלו 7 ק״ג');
    expect([figures.length, missing]).toEqual([2, null]);
  });

  const row = openRow({ openAgorot: agorot({ excl: 24_000 }) });
  const queue = [makeGap({ expectedValue: '0.0000', qtyReceived: '0.000', deltaAmount: '240.00', claimAgorot: 24_000 })];
  const ofTheGap = (notCounted: boolean) => makeLine({ qtyReceived: 0, notCounted, findings: [makeFinding()] });
  const AMOUNT = `פער של ${beforeVat(240)}`;

  it.each<[string, DetailLine[], string[]]>([
    ['it was', [ofTheGap(false)], ['חויבו 12 ק״ג, התקבלו 0 ק״ג', `12 ק״ג × ${ils(20)} = ${beforeVat(240)}`]],
    ['it was not', [ofTheGap(true)], [AMOUNT]],
    [
      'another line with a gap was, this one was not',
      [makeLine({ id: 'line-2', findings: [makeFinding({ id: 'gap-9' })] }), ofTheGap(true)],
      [AMOUNT],
    ],
    ['the detail has no line with this gap', [makeLine()], [AMOUNT]],
  ])('%s', (_answer, lines, figures) => {
    expect(tell(row, { queue, detail: makeDetail({ lines }) })).toEqual({ ...OPEN, figures });
  });

  it('while the detail is read: no figure yet, and all the rest', () => {
    expect(tell(row, { queue, detail: 'loading' })).toEqual({ ...OPEN, figures: [], missing: 'loading' });
  });

  it('when the detail failed: the amount alone', () => {
    expect(tell(row, { queue, detail: 'failed' }).figures).toEqual([AMOUNT]);
  });

  it('when the detail failed: says that a part is missing', () => {
    expect(tell(row, { queue, detail: 'failed' }).missing).toBe('failed');
  });

  it.each<[string, QueueRow, string[]]>([
    ['a price gap', makePriceGap(), PRICE_FIGURES],
    ['more received than ordered', makeGap({ severity: 'warn', toleranceUsed: '±3%, ±1 units' }), [`פער של ${beforeVat(100)}`]],
  ])('%s does not need it: with the detail loading or failed, all is said and nothing is missing', (_what, gap, figures) => {
    expect(tell(openRow(), { queue: [gap], detail: 'loading' })).toMatchObject({ figures, missing: null });
    expect(tell(openRow(), { queue: [gap], detail: 'failed' })).toMatchObject({ figures, missing: null });
  });
});

describe('several open gaps', () => {
  /** The owner's gap leads; the manager's own one is ₪60.00 on another item. */
  const second = {
    id: 'gap-2',
    waitingOn: 'manager',
    productName: 'מוצר ב',
    qtyBilled: '12.000',
    deltaAmount: '60.00',
    claimAgorot: 6_000,
  } as const;
  const queue = [makeGap(), makePriceGap(second)];
  const held = { openCount: 2, openAgorot: agorot({ excl: 16_000 }) };
  const ALL = `2 פערים פתוחים · ${beforeVat(160)}`;

  it('the shown one is the gap the link opens, else the leading one', () => {
    expect(shownGapId({ decideGapId: 'gap-2', leadingGapId: 'gap-1' })).toBe('gap-2');
    expect(shownGapId({ decideGapId: null, leadingGapId: 'gap-1' })).toBe('gap-1');
  });

  it("tells the viewer's own gap when another one leads: words, figures and link of the same gap", () => {
    const row = openRow({ ...held, mine: false, decideGapId: 'gap-2' });
    expect(tell(row, { queue, ctx: { viewer: 'manager' } })).toEqual({
      ...NOTHING,
      line: 'אצלכם 10 ימים.',
      about: { kind: 'מחיר גבוה מהמצופה', item: 'מוצר ב' },
      figures: [PRICE_FIGURES[0], `12 ק״ג × ${ils(5)} = ${beforeVat(60)}`, ALL],
      action: toDesk('gap-2'),
    });
  });

  it('tells the leading gap to a role that may decide none of them', () => {
    const row = openRow({ ...held, mine: false, decideGapId: null });
    expect(tell(row, { queue, ctx: { viewer: 'bookkeeper' } })).toEqual({
      ...OPEN,
      line: 'אצל הבעלים 10 ימים, כי חיוב על יותר ממה שהתקבל חוסם תשלום.',
      figures: [...FIGURES, ALL],
      action: theirs('ההחלטה אצל הבעלים.'),
    });
  });

  it('says how many they are, in English too', () => {
    const row = openRow({ openCount: 3, openAgorot: agorot({ excl: 18_500 }) });
    expect(tell(row, { queue }).figures.at(-1)).toBe(`3 פערים פתוחים · ${beforeVat(185)}`);
    expect(tell(row, { queue, ctx: { locale: 'en' } }).figures.at(-1)).toBe(`3 open gaps · ${ils(185, 'en')} before VAT`);
  });

  it.each<[string, Partial<Holding>, Partial<QueueRow>, string]>([
    ['on two VAT bases', { openAgorot: agorot({ excl: 10_000, vat: 1_700 }) }, {}, `2 פערים פתוחים · ${beforeVat(100)} · ${ils(17)} מע״מ`],
    [
      'when the shown one already holds a claim',
      { openAgorot: agorot({ excl: 10_000 }) },
      { claimed: true },
      `2 פערים פתוחים · ${beforeVat(100)}`,
    ],
  ])('says their sum %s', (_when, open, over, all) => {
    expect(tell(openRow({ openCount: 2, ...open }), { queue: [makeGap(over)] }).figures.at(-1)).toBe(all);
  });

  it.each<[string, Partial<Holding>, Partial<QueueRow>, string[]]>([
    ['the shown gap is all of their ₪', {}, {}, FIGURES],
    ['the shown gap is all of their ₪, and these are VAT', { openAgorot: agorot({ vat: 1_700 }) }, makeVatGap(), [`פער של ${ils(17)} מע״מ`]],
    ['the row knows of no ₪ yet', { openAgorot: agorot() }, {}, FIGURES],
    ['none of them names ₪', { openAgorot: agorot() }, { claimable: false, claimAgorot: 0 }, FIGURES.slice(0, 1)],
  ])('says how many they are, with no sum, when %s', (_when, open, over, figures) => {
    expect(tell(openRow({ openCount: 2, ...open }), { queue: [makeGap(over)] }).figures).toEqual([...figures, '2 פערים פתוחים']);
  });

  it('says nothing of the kind when only one is open', () => {
    expect(tell(openRow({ openCount: 1, openAgorot: agorot({ excl: 12_000 }) }), { queue: [makeGap()] }).figures).toEqual(FIGURES);
  });
});

// ── decided ──────────────────────────────────────────────────────────────────

const CREDIT = 'נוסף לבקשת הזיכוי';
const AS_BILLED = 'הפער נסגר, שולם כפי שחויב';
const BY_OWNER = 'הוחלט היום | בעלים';

/** An invoice with no open gap: the row itself carries the last decision, and the whole gap in agorot. */
const decidedRow = (last: DecisionRecord, gapAgorot: number, over: Partial<RegisterRow> = {}) =>
  makeRow({ id: 'invoice-1', state: 'claim_open', gapAgorot, lastDecision: last, ...over });

const lineOf = (decision: DecisionRecord) => makeLine({ findings: [makeFinding({ id: decision.gapId, decision })] });
/** The detail with these decisions, each on a line of its own. */
const decidedDetail = (...decisions: DecisionRecord[]) => makeDetail({ lines: decisions.map(lineOf) });

describe('a decided gap', () => {
  it.each<[string, Partial<DecisionRecord>, number, string[], string[]]>([
    [
      'a credit: its ₪, when and by whom',
      {},
      10_000,
      [`${CREDIT} | ${beforeVat(100)}`, BY_OWNER],
      [`Added to credit request | ${ils(100, 'en')} before VAT`, 'Decided today | Owner'],
    ],
    [
      'paid as billed: "a gap of", never the amount alone, and the reason',
      { result: 'as_billed', amountAgorot: 4_000, inPlaceOf: 'manager', reasonCode: 'price_agreed' },
      4_000,
      [`${AS_BILLED} | פער של ${beforeVat(40)}`, 'הוחלט היום | בעלים, במקום הניהול | המחיר עודכן בהסכמה'],
      [
        `The gap was closed, paid as billed | A gap of ${ils(40, 'en')} before VAT`,
        'Decided today | Owner, in place of management | Price was updated by agreement',
      ],
    ],
    [
      'a held copy: its ₪ with VAT',
      { result: 'duplicate_held', amountAgorot: 118_000, basis: 'incl', role: 'bookkeeper' },
      118_000,
      [`העותק מוחזק · לא ישולם | ${ils(1180)} כולל מע״מ`, 'הוחלט היום | הנהלת חשבונות'],
      [`Copy held · not paid | ${ils(1180, 'en')} incl. VAT`, 'Decided today | Bookkeeping'],
    ],
    [
      'marked as checked: no ₪, and no reason that repeats the words',
      { result: 'reviewed', amountAgorot: 0, role: 'manager', reasonCode: 'reviewed' },
      0,
      ['סומן כנבדק', 'הוחלט היום | ניהול'],
      ['Marked as checked', 'Decided today | Management'],
    ],
    [
      "not a duplicate: no ₪, which would be the invoice's own total",
      { result: 'not_duplicate', amountAgorot: 118_000, basis: 'incl', role: 'bookkeeper', reasonCode: 'not_duplicate' },
      0,
      [AS_BILLED, 'הוחלט היום | הנהלת חשבונות | זו חשבונית אחרת, לא כפולה'],
      ['The gap was closed, paid as billed', 'Decided today | Bookkeeping | A different invoice, not a duplicate'],
    ],
  ])('%s', (_name, over, gapAgorot, he, en) => {
    const decision = makeDecision(over);
    const detail = decidedDetail(decision);
    expect(tell(decidedRow(decision, gapAgorot), { detail })).toEqual({ ...NOTHING, notes: he });
    expect(tell(decidedRow(decision, gapAgorot), { detail, ctx: { locale: 'en' } })).toEqual({ ...NOTHING, notes: en });
  });

  it.each<[string, Partial<DecisionRecord>, string[]]>([
    ['of VAT says "VAT", never "before VAT"', { basis: 'vat' }, [`${CREDIT} | ${ils(100)} מע״מ`, BY_OWNER]],
    ['added to a credit with no ₪ recorded prints no amount', { amountAgorot: 0 }, [CREDIT, BY_OWNER]],
    ['paid as billed with no ₪ recorded prints no amount', { result: 'as_billed', amountAgorot: 0 }, [AS_BILLED, BY_OWNER]],
    ['on an earlier day says the date', { at: daysAgo(3) }, [`${CREDIT} | ${beforeVat(100)}`, '28.12.2026 | בעלים']],
    ['after midnight in Israel is of today', { at: new Date('2026-12-30T22:30:00Z') }, [`${CREDIT} | ${beforeVat(100)}`, BY_OWNER]],
    ['by nobody recorded says only when', { at: daysAgo(3), role: null }, [`${CREDIT} | ${beforeVat(100)}`, '28.12.2026']],
    [
      "keeps a person's own words as one part, whatever is in them",
      { reasonCode: 'other', reasonText: 'agreed · by phone' },
      [`${CREDIT} | ${beforeVat(100)}`, `${BY_OWNER} | agreed · by phone`],
    ],
  ])('%s', (_name, over, notes) => {
    const decision = makeDecision(over);
    expect(tell(decidedRow(decision, decision.amountAgorot), { detail: decidedDetail(decision) }).notes).toEqual(notes);
  });

  it.each<InvoiceState>(['clean', 'awaiting_link', 'approved', 'paid', 'held_duplicate'])(
    'is all that an invoice in the state "%s" says: no word of matching or of linking',
    (state) => {
      const decision = makeDecision();
      const story = tell(decidedRow(decision, 10_000, { state }), { detail: decidedDetail(decision) });
      expect(story).toEqual({ ...NOTHING, notes: [`${CREDIT} | ${beforeVat(100)}`, BY_OWNER] });
    },
  );
});

/** The last decision of an invoice that has several: a credit of ₪30.00 by the owner, today. */
const LAST = makeDecision({ amountAgorot: 3_000 });
const LAST_TOLD = [`${CREDIT} | ${beforeVat(30)}`, BY_OWNER];

describe('several decided gaps', () => {
  const before = (over: Partial<DecisionRecord> = {}) => makeDecision({ gapId: 'gap-2', amountAgorot: 2_000, at: hoursAgo(2), ...over });

  it.each<[string, DecisionRecord, DecisionRecord, number, string]>([
    ['one line, their ₪ added up', LAST, before(), 5_000, `${CREDIT} | ${beforeVat(50)}`],
    [
      'added up on each VAT basis apart',
      LAST,
      before({ amountAgorot: 1_700, basis: 'vat' }),
      4_700,
      `${CREDIT} | ${beforeVat(30)} · ${ils(17)} מע״מ`,
    ],
    [
      '"gaps of" when they were paid as billed',
      { ...LAST, result: 'as_billed' },
      before({ result: 'as_billed' }),
      5_000,
      `${AS_BILLED} | פערים של ${beforeVat(50)}`,
    ],
  ])('of one result, day, role and reason are %s', (_how, first, other, gapAgorot, line) => {
    expect(tell(decidedRow(first, gapAgorot), { detail: decidedDetail(first, other) })).toEqual({ ...NOTHING, notes: [line, BY_OWNER] });
  });

  it.each<[string, Partial<DecisionRecord>, string[]]>([
    ['the result', { result: 'as_billed' }, [`${AS_BILLED} | פער של ${beforeVat(20)}`, BY_OWNER]],
    ['the day', { at: daysAgo(3) }, [`${CREDIT} | ${beforeVat(20)}`, '28.12.2026 | בעלים']],
    ['the role', { role: 'manager' }, [`${CREDIT} | ${beforeVat(20)}`, 'הוחלט היום | ניהול']],
    ['in whose place', { inPlaceOf: 'manager' }, [`${CREDIT} | ${beforeVat(20)}`, 'הוחלט היום | בעלים, במקום הניהול']],
    ['the reason', { reasonText: 'סוכם עם הספק' }, [`${CREDIT} | ${beforeVat(20)}`, `${BY_OWNER} | סוכם עם הספק`]],
  ])('that differ in %s are lines of their own', (_what, over, other) => {
    expect(tell(decidedRow(LAST, 5_000), { detail: decidedDetail(LAST, before(over)) }).notes).toEqual([...LAST_TOLD, ...other]);
  });

  it('start with the last one, wherever it is: on a line or on the whole invoice', () => {
    const lines = [lineOf(before({ at: daysAgo(5) })), lineOf(before({ at: daysAgo(3) }))];
    const detail = makeDetail({ lines, headerFindings: [makeFinding({ decision: LAST })] });
    const days = tell(decidedRow(LAST, 7_000), { detail }).notes.filter((note) => note.endsWith('בעלים'));
    expect(days).toEqual([BY_OWNER, '28.12.2026 | בעלים', '26.12.2026 | בעלים']);
  });
});

describe('a decided gap before the detail tells the others', () => {
  it.each(UNREAD)("%s: the row's own decision stands alone when it is the whole gap", (detail) => {
    expect(tell(decidedRow(LAST, 3_000), { detail })).toEqual({ ...NOTHING, notes: LAST_TOLD });
  });

  it('loading: "not a duplicate" stands too, its ₪ are not a gap', () => {
    const decision = makeDecision({ result: 'not_duplicate', amountAgorot: 118_000, basis: 'incl' });
    expect(tell(decidedRow(decision, 0), { detail: 'loading' })).toEqual({ ...NOTHING, notes: [AS_BILLED, BY_OWNER] });
  });

  // The row prints ₪50.00 of another decided gap: with that one unread, "not a duplicate" alone would not explain it.
  it('"not a duplicate" over another decided gap waits for it, and says when it could not be read', () => {
    const row = decidedRow(makeDecision({ result: 'not_duplicate', amountAgorot: 118_000, basis: 'incl' }), 5_000);
    expect(tell(row, { detail: 'loading' })).toEqual({ ...NOTHING, missing: 'loading' });
    expect(tell(row, { detail: 'failed' })).toEqual({ ...NOTHING, notes: [AS_BILLED, BY_OWNER], missing: 'failed' });
  });

  it.each([5_000, 2_000])('loading, and the gap of the row is another amount (%i agorot, not 3000): nothing is said yet', (gapAgorot) => {
    expect(tell(decidedRow(LAST, gapAgorot), { detail: 'loading' })).toEqual({ ...NOTHING, missing: 'loading' });
  });

  it('failed, and the gap is more than the last decision: the last one is said with its own ₪', () => {
    expect(tell(decidedRow(LAST, 5_000), { detail: 'failed' }).notes).toEqual(LAST_TOLD);
  });

  it('failed, and the gap is more than the last decision: says that a part is missing', () => {
    expect(tell(decidedRow(LAST, 5_000), { detail: 'failed' }).missing).toBe('failed');
  });

  it("read, with no decision in it: the row's own one stands", () => {
    expect(tell(decidedRow(LAST, 3_000), { detail: makeDetail() })).toEqual({ ...NOTHING, notes: LAST_TOLD });
  });
});

describe('an open gap beside a decided one', () => {
  const decision = makeDecision({ gapId: 'gap-2', amountAgorot: 3_000, role: 'manager' });
  const row = openRow({}, { gapAgorot: 13_000, lastDecision: decision });
  const detail = makeDetail({ lines: [...WITH_THE_GAP.lines, lineOf(decision)] });
  const DECIDED = [`${CREDIT} | ${beforeVat(30)}`, 'הוחלט היום | ניהול'];

  it('says both: the open gap, then what was decided', () => {
    expect(tell(row, { detail })).toEqual({ ...OPEN, notes: DECIDED });
  });

  it('marks the result of a decision, and no other line', () => {
    const waits = { ...row, state: 'awaiting_link', allocationMissing: true } as const;
    const waiting = { ...detail, payment: heldFor('pending_link').payment };
    const marksOf = (of: RegisterRow, from: StoryInput['detail']) =>
      storyOf({ row: of, ctx: context(), queue: [makeGap()], detail: from }).notes.map((note) => note.result ?? false);
    expect(marksOf(waits, waiting)).toEqual([false, true, false]);
    expect(marksOf({ ...waits, holding: null }, detail)).toEqual([true, false, false]);
    expect(marksOf(makeRow(), makeDetail())).toEqual([false]);
  });

  it.each(UNREAD)('while the detail is %s: only the open gap, and that a part is missing', (unread) => {
    expect(tell(row, { queue: [makePriceGap()], detail: unread })).toMatchObject({ figures: PRICE_FIGURES, notes: [], missing: unread });
    expect(tell(row, { queue: [], detail: unread })).toMatchObject({ line: LINE, notes: [], missing: unread });
  });

  it.each<[string, StoryInput['queue']]>([
    ['failed', 'failed'],
    ['does not hold the open gap', []],
  ])('the detail is read and the queue %s: what was decided is said all the same', (_how, queue) => {
    expect(tell(row, { queue, detail }).notes).toEqual(DECIDED);
  });
});

describe('the ₪ of the summary: what was decided and what is open add up to the gap the row prints', () => {
  /** The ₪ printed in English texts, in agorot; of a calculation only its result. */
  const agorotIn = (texts: readonly string[]) =>
    texts
      .flatMap((text) => [...text.slice(text.indexOf('=') + 1).matchAll(/₪([\d,]+\.\d\d)/g)])
      .reduce((sum, match) => sum + Math.round(Number(match[1]?.replaceAll(',', '')) * 100), 0);

  const billed = makeDecision({ gapId: 'gap-3', amountAgorot: 2_000, result: 'as_billed', at: hoursAgo(1) });
  const ofVat = makeDecision({ gapId: 'gap-4', amountAgorot: 1_700, basis: 'vat', at: hoursAgo(2) });
  const checked = makeDecision({ gapId: 'gap-5', amountAgorot: 0, result: 'reviewed', at: hoursAgo(3) });
  const older = makeDecision({ gapId: 'gap-6', amountAgorot: 2_500, at: daysAgo(3) });
  const partOpen = (gapAgorot: number, held: Partial<Holding> = {}) => openRow(held, { gapAgorot, lastDecision: LAST });

  it.each<[string, RegisterRow, DecisionRecord[]]>([
    ['one credit', decidedRow(LAST, 3_000), [LAST]],
    ['two credits of two days', decidedRow(LAST, 5_500), [older, LAST]],
    ['a credit and a gap paid as billed', decidedRow(LAST, 5_000), [LAST, billed]],
    ['two VAT bases', decidedRow(LAST, 4_700), [LAST, ofVat]],
    ['a gap marked as checked beside a credit', decidedRow(LAST, 3_000), [LAST, checked]],
    ['everything at once', decidedRow(LAST, 9_200), [older, LAST, checked, ofVat, billed]],
    ['one open, one decided', partOpen(13_000), [LAST]],
    ['two open, two decided', partOpen(21_000, { openCount: 2, openAgorot: agorot({ excl: 16_000 }) }), [LAST, billed]],
    [
      'two open on two VAT bases, one decided',
      partOpen(14_700, { openCount: 2, openAgorot: agorot({ excl: 10_000, vat: 1_700 }) }),
      [LAST],
    ],
  ])('%s', (_name, row, decisions) => {
    const { notes, figures } = tell(row, { detail: decidedDetail(...decisions), ctx: { locale: 'en' } });
    expect(agorotIn(notes) + agorotIn(figures.slice(-1))).toBe(row.gapAgorot);
  });
});

// ── waiting to be linked ─────────────────────────────────────────────────────

const WAIT_ORDER = 'החשבונית מחכה לשיוך להזמנה.';
const NOT_COUNTED = 'עד השיוך היא לא נספרת בדליפה או בהוצאה.';
const NOT_COUNTED_EN = 'Until it is linked, it is counted in neither the leak nor the spend.';
const TO_LINK = { id: 'invoice-1', state: 'awaiting_link', tab: 'awaiting', place: 'wait' } as const satisfies Partial<RegisterRow>;

type HoldReasons = NonNullable<ReturnType<typeof makeDetail>['payment']>['reasons'];
/** The detail of an invoice with no match, held for these reasons. */
const heldFor = (...reasons: HoldReasons) => makeDetail({ match: null, payment: { status: 'held', reasons, onlyOpenGap: false } });

describe('an invoice that waits to be linked', () => {
  const row = makeRow(TO_LINK);

  it.each<[string, boolean, string[], string[]]>([
    ['an order', false, [WAIT_ORDER, NOT_COUNTED], ['The invoice is waiting to be linked to an order.', NOT_COUNTED_EN]],
    [
      'delivery notes, a consolidated invoice',
      true,
      ['חשבונית מרכזת.', 'השיוך שלה לתעודות המשלוח עוד לא פעיל.', NOT_COUNTED],
      ['Consolidated invoice.', 'Linking it to its delivery notes is not active yet.', NOT_COUNTED_EN],
    ],
  ])('to %s: one sentence a line', (_what, consolidated, he, en) => {
    const detail = heldFor('pending_link');
    expect(tell({ ...row, consolidated }, { detail })).toEqual({ ...NOTHING, notes: he });
    expect(tell({ ...row, consolidated }, { detail, ctx: { locale: 'en' } })).toEqual({ ...NOTHING, notes: en });
  });

  it('a consolidated invoice where the restaurant releases them: who does, and where', () => {
    expect(tell({ ...row, consolidated: true }, { detail: heldFor('pending_link'), ctx: { releases: true } }).notes).toEqual([
      'חשבונית מרכזת.',
      'בעלים או ניהול משחררים אותה לתשלום במסך החשבונית.',
      NOT_COUNTED,
    ]);
  });

  it.each<[string, number]>([
    ['a gap', 2_000],
    ['a negative gap, as a waiting credit invoice has', -2_000],
  ])('with %s in the leak is not said to be out of it', (_what, gapAgorot) => {
    expect(tell({ ...row, gapAgorot }, { detail: heldFor('pending_link') }).notes).toEqual([WAIT_ORDER]);
  });

  it.each<[UnreadReason, string]>([
    ['ocr_failed', 'הקריאה נכשלה'],
    ['no_lines', 'נקראה בלי שורות'],
    ['held', 'ממתינה לבדיקה'],
  ])('and was not read (%s) says that at once, and not a word of linking', (reason, words) => {
    const ctx = { unread: { 'invoice-1': reason } };
    expect(tell(row, { detail: heldFor('pending_link'), ctx })).toEqual({ ...NOTHING, notes: [words] });
    expect(tell(row, { detail: 'loading', ctx }).notes).toEqual([words]);
  });

  it('keeps its sentences when another invoice was not read', () => {
    const ctx = { unread: { 'invoice-9': 'no_lines' } } as const;
    expect(tell(row, { detail: heldFor('pending_link'), ctx }).notes).toEqual([WAIT_ORDER, NOT_COUNTED]);
  });

  it.each<[string, StoryInput['detail']]>([
    ['an open product question', heldFor('awaiting_question')],
    ['nothing the server names', makeDetail({ match: null, payment: null })],
  ])('and is held for %s: no sentence of linking', (_what, detail) => {
    expect(tell(row, { detail })).toEqual(NOTHING);
  });

  it.each(UNREAD)('says no sentence while the detail is %s, only that a part is missing', (detail) => {
    expect(tell(row, { detail })).toEqual({ ...NOTHING, missing: detail });
  });
});

describe('an invoice that waits to be linked and has an open gap', () => {
  const row = openRow({ reason: NO_PHRASE, openAgorot: agorot() }, TO_LINK);
  const line = 'אצלכם 10 ימים.';

  it('the arrival itself: with whom it is and the waiting sentences, its kind would only repeat them', () => {
    const story = tell(row, { queue: [makeArrivalGap()], detail: heldFor('pending_link') });
    expect(story).toMatchObject({ line, about: null, figures: [], notes: [WAIT_ORDER, NOT_COUNTED], missing: null });
  });

  it.each<[string, StoryInput['detail'], Told['missing']]>([
    ['an open product question', heldFor('awaiting_question'), null],
    ['a detail that failed', 'failed', 'failed'],
  ])('the arrival itself with no waiting sentence (%s): its kind is said', (_why, detail, missing) => {
    const about = { kind: 'ממתינה לשיוך להזמנה', item: null };
    expect(tell(row, { queue: [makeArrivalGap()], detail })).toMatchObject({ line, about, notes: [], missing });
  });

  it('while the detail is read: neither the waiting sentence nor the kind it will replace, and that a part is missing', () => {
    expect(tell(row, { queue: [makeArrivalGap()], detail: 'loading' })).toMatchObject({ line, about: null, notes: [], missing: 'loading' });
  });

  it('a gap of ₪: the gap, and the waiting without "it is not counted"', () => {
    const vatRow = openRow({ reason: NO_PHRASE, openAgorot: agorot({ vat: 1_700 }) }, { ...TO_LINK, gapAgorot: 1_700 });
    const story = tell(vatRow, { queue: [makeVatGap()], detail: heldFor('pending_link') });
    expect(story).toMatchObject({
      line,
      about: { kind: 'אי-התאמת מע״מ' },
      figures: [`פער של ${ils(17)} מע״מ`],
      notes: [WAIT_ORDER],
      missing: null,
    });
  });

  it.each<[string, StoryInput['queue'], StoryInput['detail'], string[], Told['missing']]>([
    ['failed: the waiting sentences stand', 'failed', heldFor('pending_link'), [WAIT_ORDER, NOT_COUNTED], 'failed'],
    ['has no such gap and the detail failed: a part is missing', [], 'failed', [], 'failed'],
  ])('the queue %s', (_how, queue, detail, notes, missing) => {
    expect(tell(row, { queue, detail })).toMatchObject({ line, notes, missing });
  });

  it('what was decided on another gap comes after the waiting sentence', () => {
    const decision = makeDecision({ gapId: 'gap-2', amountAgorot: 1_700, basis: 'vat' });
    const detail = { ...heldFor('pending_link'), headerFindings: [makeFinding({ id: 'gap-2', decision })] };
    const story = tell({ ...row, gapAgorot: 1_700, lastDecision: decision }, { queue: [makeArrivalGap()], detail });
    expect(story.notes).toEqual([WAIT_ORDER, `${CREDIT} | ${ils(17)} מע״מ`, BY_OWNER]);
  });
});

describe('an open gap of an invoice without an order', () => {
  const noOrder = { reason: NO_PHRASE, openAgorot: agorot() } as const;
  /** Is it a duplicate? The bookkeeper decides. */
  const isItCopy = { ruleId: 'duplicate-invoice', kind: 'duplicate', blockPricePercent: null, bandAgorot: null } as const;
  /** A possible copy: the gap of the row is its own total, ₪1,180.00 with VAT. */
  const COPY = { state: 'held_duplicate', tab: 'held', gapAgorot: 118_000 } as const satisfies Partial<RegisterRow>;
  const waiting = openRow(noOrder, TO_LINK);
  const waitingWithVat = openRow({ ...noOrder, openCount: 2, openAgorot: agorot({ vat: 1_700 }) }, { ...TO_LINK, gapAgorot: 1_700 });
  const copy = openRow(noOrder, COPY);

  it.each<[string, RegisterRow, StoryInput['queue']]>([
    ['an invoice that waits for its order', waiting, [makeArrivalGap()]],
    ['the same before the queue is read', waiting, 'loading'],
    ['the same with ₪ in another gap of it', waitingWithVat, [makeArrivalGap()]],
  ])('%s: this is a decision, linked or paid as billed', (_what, row, queue) => {
    expect(tell(row, { queue }).action).toEqual(toDesk('gap-1'));
  });

  it.each<[string, RegisterRow, StoryInput['queue']]>([
    ['a held copy with no order', copy, [makeArrivalGap()]],
    ['the same before the queue is read', copy, 'loading'],
  ])('%s: to the same gap on the desk, with no word of a decision', (_what, row, queue) => {
    expect(tell(row, { queue }).action).toEqual({ kind: 'desk', href: '/dashboard/approvals?invoice=invoice-1&sel=gap-1' });
  });

  it('the held copy names its gap and says no sentence of waiting: those belong to an invoice that waits', () => {
    expect(tell(copy, { queue: [makeArrivalGap()], detail: heldFor('duplicate', 'pending_link') })).toEqual({
      ...NOTHING,
      line: 'אצלכם 10 ימים.',
      about: { kind: 'ממתינה לשיוך להזמנה', item: null },
      action: { kind: 'desk', href: '/dashboard/approvals?invoice=invoice-1&sel=gap-1' },
    });
  });

  it.each<[string, RegisterRow, QueueRow, GapRole]>([
    [
      'the same copy for the bookkeeper: is it a duplicate?',
      openRow({ role: 'bookkeeper', reason: isItCopy, openAgorot: agorot() }, COPY),
      makeDuplicateGap({ waitingOn: 'bookkeeper', reason: isItCopy, claimAgorot: 0 }),
      'bookkeeper',
    ],
    ['a held copy with a gap of ₪', openRow({ reason: NO_PHRASE, openAgorot: agorot({ vat: 1_700 }) }, COPY), makeVatGap(), 'owner'],
    ['a paid invoice with an open gap', openRow({}, { state: 'paid', tab: 'paid', place: 'paid' }), makeGap(), 'owner'],
  ])('%s: this is a decision', (_what, row, gap, viewer) => {
    expect(tell(row, { queue: [gap], ctx: { viewer } }).action).toEqual(toDesk('gap-1'));
  });

  it.each<[string, RegisterRow, QueueRow]>([
    ['a waiting invoice, as the row says', { ...waiting, pageQuestionOpen: true }, makeArrivalGap()],
    ['a waiting invoice, as only the queue says', waiting, makeArrivalGap({ pageQuestion: true })],
    ['a held copy, as the row says', { ...copy, pageQuestionOpen: true }, makeArrivalGap()],
    ['a held copy, as only the queue says', copy, makeArrivalGap({ pageQuestion: true })],
  ])('while a page waits in the inbox the page comes first: %s', (_what, row, gap) => {
    expect(tell(row, { queue: [gap] }).action).toEqual(TO_PAGE);
  });

  it.each<[string, Partial<RegisterRow>]>([
    ['a waiting invoice', TO_LINK],
    ['a held copy', COPY],
  ])('%s: a role that may not decide gets no link, only who decides', (_what, over) => {
    const row = openRow({ ...noOrder, mine: false, decideGapId: null }, over);
    expect(tell(row, { queue: [makeArrivalGap()], ctx: { viewer: 'bookkeeper' } }).action).toEqual(theirs('ההחלטה אצל הבעלים.'));
  });
});

// ── nothing open ─────────────────────────────────────────────────────────────

const MATCHED = 'הותאמה להזמנה ולקבלת הסחורה, בלי פער.';
const NO_GAP = 'בלי פער פתוח';
const NO_ALLOCATION = 'חסר מספר הקצאה';

describe('a clean invoice', () => {
  const run = {
    runAt: daysAgo(5),
    overallStatus: 'clean',
    poId: 'order-1',
    poRef: null,
    grId: 'receipt-1',
    grReceivedAt: daysAgo(6),
  } as const;

  it('that the detail proves matched, with its order and its counted receipt, says so', () => {
    expect(tell(makeRow(), { detail: makeDetail() })).toEqual({ ...NOTHING, notes: [MATCHED] });
    expect(tell(makeRow(), { detail: makeDetail(), ctx: { locale: 'en' } }).notes).toEqual([
      'Matched to the order and the goods receipt, with no gap.',
    ]);
  });

  it.each<[string, Parameters<typeof makeDetail>[0]]>([
    ['it was never matched', { match: null }],
    ['its last check was not clean', { match: { ...run, overallStatus: 'minor' } }],
    ['it has no order', { match: { ...run, poId: null } }],
    ['it has no receipt', { match: { ...run, grId: null } }],
    ['it has no lines', { lines: [] }],
    ['the quantity received on one line is not known', { lines: [makeLine(), makeLine({ id: 'line-2', qtyReceived: null })] }],
    ['nothing was received on one line', { lines: [makeLine(), makeLine({ id: 'line-2', qtyReceived: 0 })] }],
    ['one line was not counted', { lines: [makeLine({ notCounted: true }), makeLine({ id: 'line-2' })] }],
  ])('says only that nothing is open when %s', (_why, over) => {
    expect(tell(makeRow(), { detail: makeDetail(over) })).toEqual({ ...NOTHING, notes: [NO_GAP] });
  });

  it('says nothing yet while the detail is read', () => {
    expect(tell(makeRow(), { detail: 'loading' })).toEqual({ ...NOTHING, missing: 'loading' });
  });

  it('says only that nothing is open when the detail failed', () => {
    expect(tell(makeRow(), { detail: 'failed' }).notes).toEqual([NO_GAP]);
  });

  it('says that a part is missing when the detail failed', () => {
    expect(tell(makeRow(), { detail: 'failed' }).missing).toBe('failed');
  });
});

describe('a missing allocation number is added', () => {
  const missing = { id: 'invoice-1', allocationMissing: true, hasAllocation: false, allocationNumber: null } as const;
  const clean = makeRow({ ...missing, place: 'alloc' });

  it.each<[string, RegisterRow, StoryInput['detail'], string[]]>([
    ['after what a clean invoice says', clean, makeDetail(), [MATCHED, NO_ALLOCATION]],
    ['after what was decided', decidedRow(LAST, 3_000, missing), decidedDetail(LAST), [...LAST_TOLD, NO_ALLOCATION]],
    ['to an invoice whose state says all the rest', { ...clean, state: 'approved' }, makeDetail(), [NO_ALLOCATION]],
  ])('%s', (_where, row, detail, notes) => {
    expect(tell(row, { detail })).toEqual({ ...NOTHING, notes });
  });

  it.each<[string, RegisterRow]>([
    ['a clean invoice', clean],
    ['an invoice with several decisions', decidedRow(LAST, 5_000, missing)],
  ])('to %s even while the detail is read: the row itself knows it', (_what, row) => {
    expect(tell(row, { detail: 'loading' })).toEqual({ ...NOTHING, notes: [NO_ALLOCATION], missing: 'loading' });
  });

  it('in English too', () => {
    expect(tell(clean, { detail: makeDetail(), ctx: { locale: 'en' } }).notes.at(-1)).toBe('Missing allocation number');
  });

  it.each<[string, Partial<RegisterRow>]>([
    ['needs none', { hasAllocation: false, allocationNumber: null }],
    ['needs one and has it', { allocationRequired: true }],
  ])('but not when the invoice %s', (_when, over) => {
    expect(tell(makeRow(over), { detail: makeDetail() }).notes).toEqual([MATCHED]);
  });
});

describe('a state that says it all', () => {
  it.each<InvoiceState>(['in_ocr', 'awaiting_count', 'approved', 'paid', 'held_duplicate', 'claim_open'])(
    '"%s" with no gap and no decision adds nothing, and waits for nothing',
    (state) => {
      expect(tell(makeRow({ state }), { detail: makeDetail() })).toEqual(NOTHING);
      expect(tell(makeRow({ state }), { detail: 'loading' })).toEqual(NOTHING);
    },
  );
});
