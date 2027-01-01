import { describe, expect, it } from 'vitest';
import { stripIsolates } from '@/lib/i18n/translate';
import type { GapRole, Holding, MonthOpenGaps } from '@/lib/invoices/types';
import { formatIls } from '@/lib/money';
import { earlierText, headlineAction, headlineOf } from '../headline';
import type { RegisterRow } from '../model';
import { agorot, daysAgo, makeOpen, makeOpenRow, makeRow } from './make-row';

/**
 * INV-02 · the sentence that opens the page and its one button (SPEC §3.3; WORKPLAN, slice 3 and
 * seam S8). Each form of the sentence is written out once in Hebrew and once in English.
 */

/** ₪ to the agora, as `formatIls` prints it (the Hebrew text carries direction marks). */
const he = (shekels: number) => formatIls(shekels, { maximumFractionDigits: 2, locale: 'he' });
const en = (shekels: number) => formatIls(shekels, { maximumFractionDigits: 2, locale: 'en' });

interface Sentence {
  when: string;
  /** The invoices of the month, where the sentence depends on them. */
  rows?: RegisterRow[];
  open: MonthOpenGaps;
  he: string;
  en: string;
}

/** An open gap that carries no ₪: an invoice that arrived with no order. */
const noAmount = (mine: boolean, over: Partial<RegisterRow> = {}) =>
  makeOpenRow({ role: mine ? 'owner' : 'manager', mine, openAgorot: agorot() }, over);

const SENTENCES: Sentence[] = [
  {
    when: 'no gap is open',
    open: makeOpen({}),
    he: 'אין פערים פתוחים החודש.',
    en: 'No open gaps this month.',
  },
  // Only the viewer has gaps.
  {
    when: 'one gap waits, and it is mine',
    open: makeOpen({ owner: { count: 1, agorot: { excl: 4_050 } } }),
    he: `פער של ${he(40.5)} לפני מע״מ מחכה לכם.`,
    en: `A gap of ${en(40.5)} before VAT is waiting for you.`,
  },
  {
    when: 'several gaps wait, all mine',
    open: makeOpen({ manager: { count: 3, agorot: { excl: 9_000 } } }, 'manager'),
    he: `פערים של ${he(90)} לפני מע״מ מחכים לכם.`,
    en: `Gaps of ${en(90)} before VAT are waiting for you.`,
  },
  {
    when: 'my one gap has no ₪',
    open: makeOpen({ owner: { count: 1 } }),
    he: 'פער אחד מחכה לכם.',
    en: '1 gap is waiting for you.',
  },
  {
    when: 'my several gaps have no ₪',
    open: makeOpen({ owner: { count: 6 } }),
    he: '6 פערים מחכים לכם.',
    en: '6 gaps are waiting for you.',
  },
  // The viewer and others.
  {
    when: 'several are mine, and one other role has some',
    open: makeOpen({ owner: { count: 2, agorot: { excl: 12_050 } }, manager: { count: 2, agorot: { excl: 8_000 } } }),
    he: `פערים של ${he(120.5)} לפני מע״מ מחכים לכם, ועוד ${he(80)} אצל הניהול.`,
    en: `Gaps of ${en(120.5)} before VAT are waiting for you, and ${en(80)} with management.`,
  },
  {
    when: 'one is mine, and two other roles have some',
    open: makeOpen({
      owner: { count: 1, agorot: { excl: 4_050 } },
      manager: { count: 1, agorot: { excl: 8_000 } },
      bookkeeper: { count: 1, agorot: { excl: 1_525 } },
    }),
    he: `פער של ${he(40.5)} לפני מע״מ מחכה לכם, ועוד ${he(95.25)} אצל אחרים.`,
    en: `A gap of ${en(40.5)} before VAT is waiting for you, and ${en(95.25)} with others.`,
  },
  {
    when: 'mine has ₪, and those of the other role have none',
    open: makeOpen({ owner: { count: 1, agorot: { excl: 4_050 } }, manager: { count: 2 } }),
    he: `פער של ${he(40.5)} לפני מע״מ מחכה לכם, ועוד 2 פערים אצל הניהול.`,
    en: `A gap of ${en(40.5)} before VAT is waiting for you, and 2 gaps with management.`,
  },
  {
    when: 'no gap has ₪, mine or theirs',
    open: makeOpen({ owner: { count: 2 }, manager: { count: 1 } }),
    he: '2 פערים מחכים לכם, ועוד פער אחד אצל הניהול.',
    en: '2 gaps are waiting for you, and 1 gap with management.',
  },
  // Mine have no ₪ (an arrival with no order, or a copy nothing can be claimed on yet): after a count, a count.
  {
    when: 'mine has no ₪, and the one gap of the other role has',
    open: makeOpen({ owner: { count: 1 }, manager: { count: 1, agorot: { excl: 8_000 } } }),
    he: 'פער אחד מחכה לכם, ועוד פער אחד אצל הניהול.',
    en: '1 gap is waiting for you, and 1 gap with management.',
  },
  {
    when: 'mine have no ₪, and those of two other roles have',
    open: makeOpen(
      { bookkeeper: { count: 2 }, owner: { count: 2, agorot: { excl: 12_050 } }, manager: { count: 1, agorot: { excl: 8_000 } } },
      'bookkeeper',
    ),
    he: '2 פערים מחכים לכם, ועוד 3 פערים אצל אחרים.',
    en: '2 gaps are waiting for you, and 3 gaps with others.',
  },
  // Nothing for the viewer.
  {
    when: 'none is mine, and one gap is with one other role',
    open: makeOpen({ owner: { count: 1, agorot: { excl: 4_050 } } }, 'manager'),
    he: `אין פער שמחכה לכם החודש, ופער של ${he(40.5)} לפני מע״מ אצל הבעלים.`,
    en: `No gap is waiting for you this month, and a gap of ${en(40.5)} before VAT is with the owner.`,
  },
  {
    when: 'none is mine although I may decide it: a possible duplicate, with the bookkeeper',
    open: makeOpen({ bookkeeper: { count: 1, agorot: { incl: 118_000 } } }, 'owner'),
    he: `אין פער שמחכה לכם החודש, ופער של ${he(1180)} כולל מע״מ אצל הנהלת החשבונות.`,
    en: `No gap is waiting for you this month, and a gap of ${en(1180)} incl. VAT is with bookkeeping.`,
  },
  {
    when: 'none is mine, and several are with two other roles',
    open: makeOpen({ owner: { count: 2, agorot: { excl: 12_050 } }, manager: { count: 1, agorot: { excl: 8_000 } } }, 'bookkeeper'),
    he: `אין פער שמחכה לכם החודש, ופערים של ${he(200.5)} לפני מע״מ אצל אחרים.`,
    en: `No gap is waiting for you this month, and gaps of ${en(200.5)} before VAT are with others.`,
  },
  {
    when: 'none is mine, and the one gap of another role has no ₪',
    open: makeOpen({ owner: { count: 1 } }, 'manager'),
    he: 'אין פער שמחכה לכם החודש, ופער אחד אצל הבעלים.',
    en: 'No gap is waiting for you this month, and 1 gap is with the owner.',
  },
  {
    when: 'none is mine, and the several gaps of two other roles have no ₪',
    open: makeOpen({ owner: { count: 2 }, manager: { count: 1 } }, 'bookkeeper'),
    he: 'אין פער שמחכה לכם החודש, ו־3 פערים אצל אחרים.',
    en: 'No gap is waiting for you this month, and 3 gaps are with others.',
  },
  // Only some of a side's gaps carry ₪: its number is said beside what they come to.
  {
    when: 'of my several gaps only one has ₪',
    rows: [noAmount(true), makeOpenRow()],
    open: makeOpen({ owner: { count: 37, agorot: { excl: 4_000 } } }),
    he: `37 פערים בסך ${he(40)} לפני מע״מ מחכים לכם.`,
    en: `37 gaps, ${en(40)} before VAT in total, are waiting for you.`,
  },
  {
    when: 'some of mine have no ₪, and those of the other role all have',
    rows: [noAmount(true), makeOpenRow({ mine: false })],
    open: makeOpen({ owner: { count: 3, agorot: { excl: 4_000 } }, manager: { count: 2, agorot: { excl: 8_000 } } }),
    he: `3 פערים בסך ${he(40)} לפני מע״מ מחכים לכם, ועוד ${he(80)} אצל הניהול.`,
    en: `3 gaps, ${en(40)} before VAT in total, are waiting for you, and ${en(80)} with management.`,
  },
  {
    when: 'mine all have ₪, and some of the other role’s have none',
    rows: [makeOpenRow(), noAmount(false)],
    open: makeOpen({ owner: { count: 2, agorot: { excl: 4_000 } }, manager: { count: 5, agorot: { excl: 8_000 } } }),
    he: `פערים של ${he(40)} לפני מע״מ מחכים לכם, ועוד 5 פערים אצל הניהול.`,
    en: `Gaps of ${en(40)} before VAT are waiting for you, and 5 gaps with management.`,
  },
  {
    when: 'none is mine, and some of the other role’s have no ₪',
    rows: [noAmount(false)],
    open: makeOpen({ manager: { count: 5, agorot: { excl: 8_000 } } }),
    he: `אין פער שמחכה לכם החודש, ו־5 פערים בסך ${he(80)} לפני מע״מ אצל הניהול.`,
    en: `No gap is waiting for you this month, and 5 gaps, ${en(80)} before VAT in total, are with management.`,
  },
  {
    when: 'the one with no ₪ is an invoice that is included in another one: it is in no count',
    rows: [noAmount(true, { place: null })],
    open: makeOpen({ owner: { count: 2, agorot: { excl: 4_000 } } }),
    he: `פערים של ${he(40)} לפני מע״מ מחכים לכם.`,
    en: `Gaps of ${en(40)} before VAT are waiting for you.`,
  },
  // The VAT basis: said once when the whole sentence is on one, else beside each amount. A side on two is counted.
  {
    when: 'mine are on two VAT bases',
    open: makeOpen({ owner: { count: 2, agorot: { excl: 5_000, vat: 1_700 } } }),
    he: '2 פערים מחכים לכם.',
    en: '2 gaps are waiting for you.',
  },
  {
    when: 'mine is before VAT, and theirs includes it',
    open: makeOpen({ owner: { count: 1, agorot: { excl: 5_000 } }, bookkeeper: { count: 1, agorot: { incl: 118_000 } } }),
    he: `פער של ${he(50)} לפני מע״מ מחכה לכם, ועוד ${he(1180)} כולל מע״מ אצל הנהלת החשבונות.`,
    en: `A gap of ${en(50)} before VAT is waiting for you, and ${en(1180)} incl. VAT with bookkeeping.`,
  },
  {
    when: 'mine and theirs both include VAT',
    open: makeOpen({ bookkeeper: { count: 1, agorot: { incl: 118_000 } }, owner: { count: 1, agorot: { incl: 59_000 } } }, 'bookkeeper'),
    he: `פער של ${he(1180)} כולל מע״מ מחכה לכם, ועוד ${he(590)} אצל הבעלים.`,
    en: `A gap of ${en(1180)} incl. VAT is waiting for you, and ${en(590)} with the owner.`,
  },
  {
    when: 'theirs are on two VAT bases, one of them mine',
    open: makeOpen({ owner: { count: 1, agorot: { excl: 5_000 } }, manager: { count: 2, agorot: { excl: 3_000, vat: 1_700 } } }),
    he: `פער של ${he(50)} לפני מע״מ מחכה לכם, ועוד 2 פערים אצל הניהול.`,
    en: `A gap of ${en(50)} before VAT is waiting for you, and 2 gaps with management.`,
  },
  {
    when: 'mine are on two VAT bases, one of them theirs',
    open: makeOpen({ owner: { count: 2, agorot: { excl: 5_000, vat: 1_700 } }, manager: { count: 1, agorot: { excl: 3_000 } } }),
    he: '2 פערים מחכים לכם, ועוד פער אחד אצל הניהול.',
    en: '2 gaps are waiting for you, and 1 gap with management.',
  },
  {
    when: 'both sides are the VAT itself',
    open: makeOpen({ owner: { count: 1, agorot: { vat: 1_700 } }, manager: { count: 1, agorot: { vat: 900 } } }),
    he: `פער של ${he(17)} מע״מ מחכה לכם, ועוד ${he(9)} אצל הניהול.`,
    en: `A gap of ${en(17)} VAT is waiting for you, and ${en(9)} with management.`,
  },
  {
    when: 'none is mine, and theirs are on two VAT bases',
    open: makeOpen({ owner: { count: 1, agorot: { excl: 5_000 } }, bookkeeper: { count: 1, agorot: { incl: 118_000 } } }, 'manager'),
    he: 'אין פער שמחכה לכם החודש, ו־2 פערים אצל אחרים.',
    en: 'No gap is waiting for you this month, and 2 gaps are with others.',
  },
];

/** The month on screen: the present one, and an earlier one. */
const PRESENT = { monthOffset: 0, monthLabel: 'דצמבר 2026' };
const OCTOBER = { monthOffset: -2, monthLabel: 'אוקטובר 2026' };

describe('the opening sentence', () => {
  const EACH = SENTENCES.map((s): [string, Sentence] => [s.when, s]);

  it.each(EACH)('in Hebrew, when %s', (_when, s) => {
    expect(stripIsolates(headlineOf(s.rows ?? [], s.open, PRESENT, 'he'))).toBe(s.he);
  });

  it.each(EACH)('in English, when %s', (_when, s) => {
    expect(stripIsolates(headlineOf(s.rows ?? [], s.open, PRESENT, 'en'))).toBe(s.en);
  });

  // "None" is true of one month only: the desk and the badge beside it count every month.
  it.each<[string, Pick<Sentence, 'rows' | 'open'>, string, string]>([
    ['no gap is open', { open: makeOpen({}) }, 'אין פערים פתוחים באוקטובר 2026.', 'No open gaps in October 2026.'],
    [
      'the gap is with another role',
      { open: makeOpen({ owner: { count: 1, agorot: { excl: 4_050 } } }, 'manager') },
      `אין פער שמחכה לכם באוקטובר 2026, ופער של ${he(40.5)} לפני מע״מ אצל הבעלים.`,
      `No gap is waiting for you in October 2026, and a gap of ${en(40.5)} before VAT is with the owner.`,
    ],
    [
      'the gaps of others have no ₪',
      { open: makeOpen({ owner: { count: 2 }, manager: { count: 1 } }, 'bookkeeper') },
      'אין פער שמחכה לכם באוקטובר 2026, ו־3 פערים אצל אחרים.',
      'No gap is waiting for you in October 2026, and 3 gaps are with others.',
    ],
    [
      'only some of the other role’s have ₪',
      { rows: [noAmount(false)], open: makeOpen({ manager: { count: 5, agorot: { excl: 8_000 } } }) },
      `אין פער שמחכה לכם באוקטובר 2026, ו־5 פערים בסך ${he(80)} לפני מע״מ אצל הניהול.`,
      `No gap is waiting for you in October 2026, and 5 gaps, ${en(80)} before VAT in total, are with management.`,
    ],
  ])('on an earlier month "none" names it, when %s', (_when, s, inHebrew, inEnglish) => {
    expect(stripIsolates(headlineOf(s.rows ?? [], s.open, OCTOBER, 'he'))).toBe(inHebrew);
    expect(stripIsolates(headlineOf(s.rows ?? [], s.open, { ...OCTOBER, monthLabel: 'October 2026' }, 'en'))).toBe(inEnglish);
  });

  it('gaps that wait for the viewer wait in every month: the sentence is the same', () => {
    const waiting = SENTENCES.filter((s) => s.open.byRouting.some((r) => r.mine));
    expect(waiting.length).toBeGreaterThan(10);
    for (const s of waiting) expect(stripIsolates(headlineOf(s.rows ?? [], s.open, OCTOBER, 'he')), s.when).toBe(s.he);
  });

  it('a role with no open gap is not one of the others', () => {
    const open = makeOpen({
      owner: { count: 1, agorot: { excl: 4_050 } },
      manager: { count: 1, agorot: { excl: 8_000 } },
      bookkeeper: { count: 0 },
    });
    expect(headlineOf([], open, PRESENT, 'he')).toMatch(/ אצל הניהול\.$/);
  });
});

describe('the line that leads to an earlier month', () => {
  const NEW_YEARS_DAY = new Date('2027-01-01T10:00:00Z');

  it.each([
    [{ monthOffset: -1, count: 7 }, 'מדצמבר מחכים לכם עוד 7 פערים.', '7 more gaps from December are waiting for you.'],
    [{ monthOffset: -1, count: 1 }, 'מדצמבר מחכה לכם עוד פער אחד.', '1 more gap from December is waiting for you.'],
    [{ monthOffset: -3, count: 2 }, 'מאוקטובר מחכים לכם עוד 2 פערים.', '2 more gaps from October are waiting for you.'],
    [{ monthOffset: -14, count: 37 }, 'מנובמבר 2025 מחכים לכם עוד 37 פערים.', '37 more gaps from November 2025 are waiting for you.'],
  ])('names the month and how many wait there, with no ₪ (%o)', (earlier, inHebrew, inEnglish) => {
    expect(stripIsolates(earlierText(earlier, NEW_YEARS_DAY, 'he'))).toBe(inHebrew);
    expect(stripIsolates(earlierText(earlier, NEW_YEARS_DAY, 'en'))).toBe(inEnglish);
  });
});

describe('the button after the sentence', () => {
  /** A month with an open gap: the button reads the rows, not these numbers. */
  const OPEN = makeOpen({ owner: { count: 1, agorot: { excl: 10_000 } } });
  const DESK = { kind: 'desk', href: '/dashboard/approvals' };

  /** An invoice whose id is `name`, with one open gap, `gap-<name>`, that the viewer may decide. */
  const gapRow = (name: string, holding: Partial<Holding> = {}, over: Partial<RegisterRow> = {}) =>
    makeOpenRow({ leadingGapId: `gap-${name}`, decideGapId: `gap-${name}`, ...holding }, { id: name, ...over });

  it('a month with no open gap has no button', () => {
    expect(headlineAction([makeRow()], makeOpen({}), 'owner')).toBeNull();
  });

  it('opens the desk on the gap the viewer may decide, not on the leading gap of the invoice', () => {
    const row = gapRow('a', { role: 'owner', mine: false, leadingGapId: 'gap-leading', decideGapId: 'gap-decide' });
    expect(headlineAction([row], OPEN, 'manager')).toEqual({ kind: 'decide', href: '/dashboard/approvals?invoice=a&sel=gap-decide' });
  });

  it("the viewer's own gap comes before a blocking gap of another role that has waited longer", () => {
    const rows = [
      gapRow('theirs', { role: 'manager', mine: false, severity: 'block', since: daysAgo(30) }),
      gapRow('mine', { severity: 'warn', since: daysAgo(1) }),
    ];
    expect(headlineAction(rows, OPEN, 'owner')).toEqual({ kind: 'decide', href: '/dashboard/approvals?invoice=mine&sel=gap-mine' });
  });

  it('a blocking gap comes before a warning that has waited longer', () => {
    const rows = [gapRow('warning', { severity: 'warn', since: daysAgo(20) }), gapRow('blocking', { since: daysAgo(3) })];
    expect(headlineAction(rows, OPEN, 'owner')?.href).toBe('/dashboard/approvals?invoice=blocking&sel=gap-blocking');
  });

  it('of two alike, the one that has waited longer comes first', () => {
    const rows = [gapRow('newer', { since: daysAgo(3) }), gapRow('older', { since: daysAgo(9) })];
    expect(headlineAction(rows, OPEN, 'owner')?.href).toBe('/dashboard/approvals?invoice=older&sel=gap-older');
  });

  it("with nothing of their own, the owner is led to the manager's gap", () => {
    const rows = [gapRow('of-manager', { role: 'manager', mine: false })];
    expect(headlineAction(rows, OPEN, 'owner')?.href).toBe('/dashboard/approvals?invoice=of-manager&sel=gap-of-manager');
  });

  it.each<[GapRole, string]>([
    ['owner', '/dashboard/approvals?invoice=of-owner&sel=gap-of-owner'],
    ['manager', '/dashboard/approvals?invoice=of-manager&sel=gap-of-manager'],
    ['bookkeeper', '/dashboard/approvals?invoice=of-bookkeeper&sel=gap-of-bookkeeper'],
  ])('the same month leads the %s to a gap of their own', (viewer, href) => {
    // As the server returns the month to each viewer: the owner may decide every gap, the others their own.
    const seenBy = (role: GapRole, days: number) =>
      gapRow(`of-${role}`, {
        role,
        mine: role === viewer,
        since: daysAgo(days),
        decideGapId: viewer === 'owner' || viewer === role ? `gap-of-${role}` : null,
      });
    const rows = [seenBy('bookkeeper', 9), seenBy('manager', 6), seenBy('owner', 3)];
    expect(headlineAction(rows, OPEN, viewer)).toEqual({ kind: 'decide', href });
  });

  /** A gap that comes first in every order, on an invoice the button may not lead to. */
  const SKIPPED: [string, RegisterRow][] = [
    ['waits for its count', gapRow('first', { since: daysAgo(40) }, { state: 'awaiting_count', tab: 'held', place: 'wait' })],
    ['is included in another', gapRow('first', { since: daysAgo(40) }, { state: 'included', tab: 'included', place: null })],
    ['has a page open in the inbox', gapRow('first', { since: daysAgo(40) }, { pageQuestionOpen: true })],
    // On the desk a gap with no order is linked, not decided; the duplicate itself is the bookkeeper's.
    [
      'is a held copy with no order',
      gapRow('first', { since: daysAgo(40), openAgorot: agorot() }, { state: 'held_duplicate', tab: 'held', gapAgorot: 118_000 }),
    ],
  ];

  it.each(SKIPPED)('skips an invoice that %s, for the next gap', (_why, first) => {
    const rows = [first, gapRow('next', { severity: 'warn', since: daysAgo(1) })];
    expect(headlineAction(rows, OPEN, 'owner')).toEqual({ kind: 'decide', href: '/dashboard/approvals?invoice=next&sel=gap-next' });
  });

  it.each(SKIPPED)('leads to the desk itself when the only gap is on an invoice that %s', (_why, only) => {
    expect(headlineAction([only], OPEN, 'owner')).toEqual(DESK);
  });

  it('leads to an invoice that came without an order: it can be paid as billed (owner 01.01.2027)', () => {
    const arrival = gapRow('first', { since: daysAgo(40) }, { state: 'awaiting_link', tab: 'awaiting', place: 'wait' });
    expect(headlineAction([arrival, gapRow('next', { severity: 'warn', since: daysAgo(1) })], OPEN, 'owner')).toEqual({
      kind: 'decide',
      href: '/dashboard/approvals?invoice=first&sel=gap-first',
    });
  });

  it('leads to the desk itself when the viewer may decide none of the open gaps', () => {
    const rows = [gapRow('of-owner', { role: 'owner', mine: false, decideGapId: null }), makeRow()];
    expect(headlineAction(rows, OPEN, 'bookkeeper')).toEqual(DESK);
  });

  it.each<[string, RegisterRow]>([
    [
      'a possible duplicate with the bookkeeper',
      gapRow('a', { role: 'bookkeeper', openAgorot: agorot({ incl: 118_000 }) }, { state: 'held_duplicate', tab: 'held' }),
    ],
    [
      'a possible duplicate nothing can be claimed on yet',
      gapRow(
        'a',
        {
          role: 'bookkeeper',
          openAgorot: agorot(),
          reason: { ruleId: 'duplicate-invoice', kind: 'duplicate', blockPricePercent: null, bandAgorot: null },
        },
        { state: 'held_duplicate', tab: 'held', gapAgorot: 118_000 },
      ),
    ],
    ['a gap with no ₪', gapRow('a', { openAgorot: agorot() }, { state: 'clean', tab: 'matched' })],
    ['a gap still open on a paid invoice', gapRow('a', {}, { state: 'paid', tab: 'paid', place: 'paid' })],
  ])('%s is a gap to decide like any other', (_what, row) => {
    const action = headlineAction([row], OPEN, row.holding?.role ?? 'owner');
    expect(action).toEqual({ kind: 'decide', href: '/dashboard/approvals?invoice=a&sel=gap-a' });
  });
});
