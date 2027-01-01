import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildRules, DEFAULT_APPROVAL_THRESHOLDS } from '@restomatch/api';
import { describe, expect, it } from 'vitest';
import type { Locale } from '@/lib/i18n/config';
import { gapEn, gapHe } from '@/lib/i18n/messages/invoices/gap';
import type { MessageTree } from '@/lib/i18n/translate';
import { formatIls } from '@/lib/money';
import type {
  DecisionRecord,
  DecisionResult,
  GapReason,
  GapRole,
  HistoryActor,
  Holding,
  InvoiceListRow,
  PassedOn,
  QueueRow,
  ReasonKind,
  WaiveReasonCode,
} from '../types';
import {
  AREA_TIME_ZONE,
  actorText,
  amountText,
  awaitingLinkText,
  basisText,
  countGapsText,
  countInvoicesText,
  decidedByText,
  decidedWhenText,
  decisionLine,
  decisionReasonText,
  gapLine,
  gapOfQueueRow,
  gapResultText,
  gapsOfText,
  levelText,
  mayDecideTooText,
  notYoursText,
  openAmountText,
  payByDaysLeft,
  payByRemainderText,
  readOnlyText,
  reasonText,
  resultText,
  roleWord,
  waitDays,
  waitText,
  withWhom,
  youDecidedInPlaceOf,
  type GapLineInput,
} from '../words';

/**
 * INV-00 slice 4 · the words every screen of the invoices area shares. Pure: every wait and
 * every "today" is counted on the calendar of the zone passed in, never the machine's.
 */

const TZ = 'Asia/Jerusalem';
/** The demo's "today" (data.json `today`: 25.10.2026), the day Israel leaves summer time. */
const NOW = new Date('2026-10-25T12:00:00+03:00');
const ROLES = ['owner', 'manager', 'bookkeeper'] as const satisfies readonly GapRole[];
const LOCALES = ['he', 'en'] as const satisfies readonly Locale[];

/** The Hebrew ₪ is the shared money format's (its sign after the digits, with direction marks). */
const ilsHe = (shekels: number, digits = 2) => formatIls(shekels, { locale: 'he', maximumFractionDigits: digits });

const NO_REASON: GapReason = { ruleId: null, kind: 'other', blockPricePercent: null, bandAgorot: null };
const reason = (kind: ReasonKind, extra: Partial<GapReason> = {}): GapReason => ({ ...NO_REASON, kind, ...extra });
/** The engine's default band, as the demo restaurant has it: ₪50 to ₪300 before VAT. */
const DEMO_BAND = { min: 5000, max: 30000 };

// ───────────────────────────────────────────────────────────────────────────────
// The demo's four open invoices (reference/src/data.json), as `invoices.list` rows.
// ───────────────────────────────────────────────────────────────────────────────

interface DemoGap {
  n: string;
  supplier: string;
  invoiceDate: string;
  totalAgorot: number;
  gapAgorot: number;
  payBy: string;
  role: GapRole;
  severity: 'block' | 'warn';
  reason: GapReason;
  /** The gap row's creation: the receipt's time (data.json `gr`). */
  since: string;
}

const DEMO: readonly DemoGap[] = [
  {
    n: 'ST-24108',
    supplier: 'משקאות שטיינברג',
    invoiceDate: '2026-10-21',
    totalAgorot: 278_792,
    gapAgorot: 10_480,
    payBy: '2026-11-20',
    role: 'owner',
    severity: 'block',
    reason: { ruleId: 'severity-block', kind: 'price_rise', blockPricePercent: 0.1, bandAgorot: null },
    since: '2026-10-21T08:50:00Z',
  },
  {
    n: 'MF-24108',
    supplier: 'דגי הים התיכון',
    invoiceDate: '2026-10-20',
    totalAgorot: 201_428,
    gapAgorot: 5_250,
    payBy: '2026-11-19',
    role: 'manager',
    severity: 'warn',
    reason: { ruleId: 'cumulative-medium', kind: 'medium', blockPricePercent: null, bandAgorot: DEMO_BAND },
    since: '2026-10-20T08:20:00Z',
  },
  {
    n: 'HK-24108',
    supplier: 'קצביית הכרם',
    invoiceDate: '2026-10-19',
    totalAgorot: 451_315,
    gapAgorot: 10_000,
    payBy: '2026-11-18',
    role: 'manager',
    severity: 'warn',
    reason: { ruleId: 'cumulative-medium', kind: 'medium', blockPricePercent: null, bandAgorot: DEMO_BAND },
    since: '2026-10-19T06:50:00Z',
  },
  {
    n: 'SH-24121',
    supplier: 'ירקות השרון',
    invoiceDate: '2026-10-15',
    totalAgorot: 83_358,
    gapAgorot: 3_870,
    payBy: '2026-11-14',
    role: 'owner',
    severity: 'block',
    reason: { ruleId: 'severity-block', kind: 'billed_over_received', blockPricePercent: null, bandAgorot: null },
    since: '2026-10-15T04:50:00Z',
  },
];

/** `canActOn` for a routed gap (lib/roles ACT_ON): the owner decides any, the others their own. */
const mayDecide = (viewer: GapRole, routed: GapRole) => viewer === 'owner' || viewer === routed;

/** The list row of one demo invoice for `viewer`: its one gap is the leading gap, passed on by nobody. */
function demoRow(g: DemoGap, viewer: GapRole): InvoiceListRow {
  const canAct = mayDecide(viewer, g.role);
  const gapId = `gap-${g.n}`;
  const holding: Holding = {
    role: g.role,
    routed: true,
    shared: false,
    mine: g.role === viewer,
    canAct,
    since: new Date(g.since),
    leadingGapId: gapId,
    decideGapId: canAct ? gapId : null,
    severity: g.severity,
    worstSeverity: g.severity,
    openCount: 1,
    openAgorot: { excl: g.gapAgorot, incl: 0, vat: 0 },
    reason: g.reason,
    passedOn: null,
  };
  return {
    id: `inv-${g.n}`,
    invoiceNumber: g.n,
    invoiceDate: new Date(`${g.invoiceDate}T00:00:00+03:00`),
    dueDate: null,
    supplierId: `sup-${g.n}`,
    supplierName: g.supplier,
    totalInclVatAgorot: g.totalAgorot,
    gapAgorot: g.gapAgorot,
    state: 'flagged_open',
    tab: 'review',
    hasAllocation: false,
    allocationNumber: null,
    allocationRequired: false,
    consolidated: false,
    holding,
    lastDecision: null,
    place: `r-${g.role}`,
    allocationMissing: false,
    allocationRequestedAt: null,
    payBy: { date: g.payBy, source: 'agreed', late: false },
    pageQuestionOpen: false,
    confirmedCopy: false,
    notPurchase: false,
    creditNote: null,
    deliveryNoteRecorded: false,
  };
}

const band = (locale: Locale) =>
  locale === 'he' ? `בין ${ilsHe(50, 0)} ל־${ilsHe(300, 0)}` : 'between ₪50 and ₪300';

/** The reference's own four lines (inv-core.js INV.line over data.json), with the product's ₪. */
const DEMO_LINES: Record<'owner' | 'manager', Record<Locale, readonly string[]>> = {
  owner: {
    he: [
      'אצלכם 4 ימים, כי עליית מחיר של 10% ומעלה חוסמת תשלום.',
      `אצל הניהול 5 ימים, כי הפערים בחשבונית ${band('he')} לפני מע״מ.`,
      `אצל הניהול 6 ימים, כי הפערים בחשבונית ${band('he')} לפני מע״מ.`,
      'אצלכם 10 ימים, כי חיוב על יותר ממה שהתקבל חוסם תשלום.',
    ],
    en: [
      'With you for 4 days, because a price rise of 10% or more blocks payment.',
      `With management for 5 days, because the invoice's gaps are ${band('en')} before VAT.`,
      `With management for 6 days, because the invoice's gaps are ${band('en')} before VAT.`,
      'With you for 10 days, because a bill for more than was received blocks payment.',
    ],
  },
  manager: {
    he: [
      'אצל הבעלים 4 ימים, כי עליית מחיר של 10% ומעלה חוסמת תשלום.',
      `אצלכם 5 ימים, כי הפערים בחשבונית ${band('he')} לפני מע״מ.`,
      `אצלכם 6 ימים, כי הפערים בחשבונית ${band('he')} לפני מע״מ.`,
      'אצל הבעלים 10 ימים, כי חיוב על יותר ממה שהתקבל חוסם תשלום.',
    ],
    en: [
      'With the owner for 4 days, because a price rise of 10% or more blocks payment.',
      `With you for 5 days, because the invoice's gaps are ${band('en')} before VAT.`,
      `With you for 6 days, because the invoice's gaps are ${band('en')} before VAT.`,
      'With the owner for 10 days, because a bill for more than was received blocks payment.',
    ],
  },
};

describe('the demo on 25.10.2026: the reference’s own lines for its four open invoices', () => {
  it('the fixture’s band is the engine’s default one (the demo restaurant changed no threshold)', () => {
    expect(DEMO_BAND).toEqual({
      min: DEFAULT_APPROVAL_THRESHOLDS.cumulativeMediumAmountMin * 100,
      max: DEFAULT_APPROVAL_THRESHOLDS.cumulativeLargeAmount * 100,
    });
  });

  for (const viewer of ['owner', 'manager'] as const) {
    for (const locale of LOCALES) {
      it(`${viewer} · ${locale}: ST-24108, MF-24108, HK-24108, SH-24121`, () => {
        const lines = DEMO.map((g) => gapLine(demoRow(g, viewer).holding!, NOW, locale, TZ));
        expect(lines).toEqual(DEMO_LINES[viewer][locale]);
      });
    }
  }

  it('the waits are 4, 5, 6 and 10 days on the restaurant’s calendar', () => {
    expect(DEMO.map((g) => waitDays(new Date(g.since), NOW, TZ))).toEqual([4, 5, 6, 10]);
    expect(DEMO.map((g) => waitText(new Date(g.since), NOW, 'he', TZ))).toEqual(['4 ימים', '5 ימים', '6 ימים', '10 ימים']);
    expect(DEMO.map((g) => waitText(new Date(g.since), NOW, 'en', TZ))).toEqual(['4 days', '5 days', '6 days', '10 days']);
  });

  it('the due dates leave 26, 25, 24 and 20 days (data.json `left`)', () => {
    const rows = DEMO.map((g) => demoRow(g, 'owner'));
    expect(rows.map((r) => payByDaysLeft(r.payBy!, NOW, TZ))).toEqual([26, 25, 24, 20]);
    expect(rows.map((r) => payByRemainderText(r.payBy, NOW, 'he', TZ))).toEqual([
      'נותרו 26 ימים',
      'נותרו 25 ימים',
      'נותרו 24 ימים',
      'נותרו 20 ימים',
    ]);
  });

  it('the manager reads the owner’s gaps as not theirs to decide', () => {
    const st = demoRow(DEMO[0]!, 'manager').holding!;
    expect(st.canAct).toBe(false);
    expect(notYoursText(st.role, 'full', 'he')).toBe('ההחלטה אצל הבעלים, ואין צורך בפעולה מצדכם.');
    expect(notYoursText(st.role, 'short', 'he')).toBe('ההחלטה אצל הבעלים.');
    // An invoice without an order under the owner's limit: both roles.
    expect(notYoursText('owner', 'short', 'he', true)).toBe('ההחלטה אצל הבעלים או הניהול.');
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// Role words and "with whom".
// ───────────────────────────────────────────────────────────────────────────────

describe('role words and with whom', () => {
  it('three forms each, the contract’s words', () => {
    expect(ROLES.map((r) => [roleWord(r, 'bare', 'he'), roleWord(r, 'the', 'he'), roleWord(r, 'to', 'he')])).toEqual([
      ['בעלים', 'הבעלים', 'לבעלים'],
      ['ניהול', 'הניהול', 'לניהול'],
      ['הנהלת חשבונות', 'הנהלת החשבונות', 'להנהלת החשבונות'],
    ]);
    expect(ROLES.map((r) => [roleWord(r, 'bare', 'en'), roleWord(r, 'the', 'en'), roleWord(r, 'to', 'en')])).toEqual([
      ['Owner', 'the owner', 'to the owner'],
      ['Management', 'management', 'to management'],
      ['Bookkeeping', 'bookkeeping', 'to bookkeeping'],
    ]);
  });

  const WHO: Record<Locale, Record<GapRole, string> & { mine: string }> = {
    he: { mine: 'אצלכם', owner: 'אצל הבעלים', manager: 'אצל הניהול', bookkeeper: 'אצל הנהלת החשבונות' },
    en: { mine: 'With you', owner: 'With the owner', manager: 'With management', bookkeeper: 'With bookkeeping' },
  };
  for (const viewer of ROLES) {
    for (const role of ROLES) {
      it(`a ${role} gap seen by the ${viewer}`, () => {
        for (const locale of LOCALES) {
          // "אצלכם" means routed to the viewer, not merely decidable: the owner reads "אצל הניהול".
          expect(withWhom({ role, mine: role === viewer }, locale)).toBe(role === viewer ? WHO[locale].mine : WHO[locale][role]);
        }
      });
    }
  }

  it('a queue row with no routed role reads as the manager’s and is nobody’s own', () => {
    const row = {
      waitingOn: 'unrouted',
      routing: 'manager',
      createdAt: new Date('2026-10-20T08:20:00Z'),
      passedOn: null,
      reason: NO_REASON,
    } as Pick<QueueRow, 'waitingOn' | 'routing' | 'createdAt' | 'passedOn' | 'reason'> as QueueRow;
    for (const viewer of ROLES) {
      const gap = gapOfQueueRow(row, viewer);
      expect(gap).toEqual({ role: 'manager', mine: false, since: row.createdAt, reason: NO_REASON, passedOn: null });
      expect(withWhom(gap, 'he')).toBe('אצל הניהול');
    }
    // With no manager in the restaurant the server answers with the owner, and the line names no one else.
    expect(withWhom(gapOfQueueRow({ ...row, routing: 'owner' }, 'bookkeeper'), 'he')).toBe('אצל הבעלים');
  });

  it('a gap of a role nobody holds is the owner’s own, whatever role the rule stored on it', () => {
    for (const requiredRole of ['manager', 'bookkeeper'] as const) {
      const row = {
        requiredRole,
        waitingOn: 'owner',
        routing: 'owner',
        createdAt: new Date('2026-10-20T08:20:00Z'),
        passedOn: null,
        reason: NO_REASON,
      } as Pick<QueueRow, 'requiredRole' | 'waitingOn' | 'routing' | 'createdAt' | 'passedOn' | 'reason'> as QueueRow;
      expect(withWhom(gapOfQueueRow(row, 'owner'), 'he')).toBe('אצלכם');
      expect(withWhom(gapOfQueueRow(row, 'manager'), 'he')).toBe('אצל הבעלים');
    }
  });

  it('a passed-on queue row waits from its pass-on', () => {
    const at = new Date('2026-10-25T07:00:00Z');
    const passedOn: PassedOn = { byRole: 'manager', at, waitedDays: 6, carried: false };
    const row = { waitingOn: 'owner', routing: 'owner', createdAt: new Date('2026-10-19T06:50:00Z'), passedOn, reason: NO_REASON } as Pick<
      QueueRow,
      'waitingOn' | 'routing' | 'createdAt' | 'passedOn' | 'reason'
    > as QueueRow;
    expect(gapOfQueueRow(row, 'owner')).toMatchObject({ role: 'owner', mine: true, since: at });
    expect(gapOfQueueRow(row, 'manager')).toMatchObject({ role: 'owner', mine: false });
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// How long: whole days on the restaurant's calendar.
// ───────────────────────────────────────────────────────────────────────────────

describe('how long: 0, 1, 2 and many days', () => {
  const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
  it.each([
    [0, 'מהיום', 'Since today'],
    [1, 'יום אחד', '1 day'],
    [2, 'יומיים', '2 days'],
    [3, '3 ימים', '3 days'],
    [11, '11 ימים', '11 days'],
    [120, '120 ימים', '120 days'],
  ] as const)('%i days', (n, he, en) => {
    expect(waitDays(daysAgo(n), NOW, TZ)).toBe(n);
    expect(waitText(daysAgo(n), NOW, 'he', TZ)).toBe(he);
    expect(waitText(daysAgo(n), NOW, 'en', TZ)).toBe(en);
  });

  it('the full line in each form, with and without a phrase', () => {
    const gap = (days: number, kind: ReasonKind): GapLineInput => ({
      role: 'owner',
      mine: true,
      since: daysAgo(days),
      reason: reason(kind),
      passedOn: null,
    });
    expect(gapLine(gap(0, 'billed_over_received'), NOW, 'he', TZ)).toBe('אצלכם מהיום, כי חיוב על יותר ממה שהתקבל חוסם תשלום.');
    expect(gapLine(gap(1, 'billed_over_received'), NOW, 'he', TZ)).toBe('אצלכם יום אחד, כי חיוב על יותר ממה שהתקבל חוסם תשלום.');
    expect(gapLine(gap(2, 'billed_over_received'), NOW, 'he', TZ)).toBe('אצלכם יומיים, כי חיוב על יותר ממה שהתקבל חוסם תשלום.');
    expect(gapLine(gap(0, 'duplicate'), NOW, 'he', TZ)).toBe('אצלכם מהיום.');
    // The owner's and management's alike: both are named, for whoever reads it.
    for (const mine of [true, false]) expect(gapLine({ ...gap(0, 'blocking'), mine, shared: true }, NOW, 'he', TZ)).toBe('אצל הבעלים או הניהול מהיום.');
    expect(gapLine(gap(1, 'duplicate'), NOW, 'he', TZ)).toBe('אצלכם יום אחד.');
    expect(gapLine(gap(2, 'duplicate'), NOW, 'he', TZ)).toBe('אצלכם יומיים.');
    expect(gapLine(gap(4, 'duplicate'), NOW, 'he', TZ)).toBe('אצלכם 4 ימים.');
    expect(gapLine(gap(0, 'billed_over_received'), NOW, 'en', TZ)).toBe(
      'With you since today, because a bill for more than was received blocks payment.',
    );
    expect(gapLine(gap(1, 'billed_over_received'), NOW, 'en', TZ)).toBe(
      'With you for 1 day, because a bill for more than was received blocks payment.',
    );
    expect(gapLine(gap(0, 'duplicate'), NOW, 'en', TZ)).toBe('With you since today.');
    expect(gapLine(gap(4, 'duplicate'), NOW, 'en', TZ)).toBe('With you for 4 days.');
  });

  it('a start after "now" has waited no day yet', () => {
    expect(waitDays(new Date(NOW.getTime() + 3 * 86_400_000), NOW, TZ)).toBe(0);
    expect(waitText(new Date(NOW.getTime() + 3 * 86_400_000), NOW, 'he', TZ)).toBe('מהיום');
  });
});

describe('across the day Israel leaves summer time (25.10.2026 has 25 hours)', () => {
  // At 23:00Z on 24.10, 02:00 summer time (UTC+3) becomes 01:00 winter time (UTC+2).
  it('the same calendar day is "today", even 24 hours apart', () => {
    const since = new Date('2026-10-24T21:30:00Z'); // 25.10 00:30, summer time
    const now = new Date('2026-10-25T21:30:00Z'); // 25.10 23:30, winter time
    expect(waitDays(since, now, TZ)).toBe(0);
    expect(waitText(since, now, 'he', TZ)).toBe('מהיום');
    // In UTC the same two instants are a day apart: the zone passed in is the one counted.
    expect(waitDays(since, now, 'UTC')).toBe(1);
  });

  it('an hour across midnight is one day', () => {
    const since = new Date('2026-10-24T20:30:00Z'); // 24.10 23:30
    const now = new Date('2026-10-24T21:30:00Z'); // 25.10 00:30
    expect(waitDays(since, now, TZ)).toBe(1);
    expect(waitText(since, now, 'he', TZ)).toBe('יום אחד');
    expect(waitDays(since, now, 'UTC')).toBe(0);
  });

  it('the long day ends at 22:00Z: midnight of 26.10 in winter time', () => {
    const since = new Date('2026-10-24T21:30:00Z'); // 25.10 00:30
    expect(waitDays(since, new Date('2026-10-25T21:59:00Z'), TZ)).toBe(0); // 25.10 23:59
    expect(waitDays(since, new Date('2026-10-25T22:00:00Z'), TZ)).toBe(1); // 26.10 00:00
  });

  it('every function that words a day takes the zone it is given (no fallback to the area zone)', () => {
    const since = new Date('2026-10-24T21:30:00Z');
    const now = new Date('2026-10-25T21:30:00Z');
    const gap: GapLineInput = { role: 'owner', mine: true, since, reason: reason('billed_over_received'), passedOn: null };
    expect(gapLine(gap, now, 'he', TZ)).toBe('אצלכם מהיום, כי חיוב על יותר ממה שהתקבל חוסם תשלום.');
    expect(gapLine(gap, now, 'he', 'UTC')).toBe('אצלכם יום אחד, כי חיוב על יותר ממה שהתקבל חוסם תשלום.');
    expect(AREA_TIME_ZONE).toBe(TZ);
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// Why: one phrase per routing rule the owner read, and no "כי" for any other.
// ───────────────────────────────────────────────────────────────────────────────

/** Every reason kind of the contract; the compile-time check below fails on a new one. */
const REASON_KINDS = [
  'duplicate',
  'large_without_order',
  'unordered_item',
  'billed_over_received',
  'price_rise',
  'blocking',
  'large',
  'medium',
  'fallback',
  'other',
] as const satisfies readonly ReasonKind[];
type MissingKind = Exclude<ReasonKind, (typeof REASON_KINDS)[number]>;
const kindsComplete: MissingKind extends never ? true : never = true;

/** The phrase of each kind with its numbers proven (null: no phrase the owner read). */
const PHRASE: Record<ReasonKind, Record<Locale, string> | null> = {
  duplicate: null,
  large_without_order: null,
  unordered_item: null,
  billed_over_received: {
    he: 'חיוב על יותר ממה שהתקבל חוסם תשלום',
    en: 'a bill for more than was received blocks payment',
  },
  price_rise: { he: 'עליית מחיר של 10% ומעלה חוסמת תשלום', en: 'a price rise of 10% or more blocks payment' },
  blocking: null,
  large: null,
  medium: {
    he: `הפערים בחשבונית ${band('he')} לפני מע״מ`,
    en: `the invoice's gaps are ${band('en')} before VAT`,
  },
  fallback: null,
  other: null,
};

/** The numbers a kind may carry, set as the server sets them when they are proven. */
const proven = (kind: ReasonKind): GapReason =>
  reason(kind, kind === 'price_rise' ? { blockPricePercent: 0.1 } : kind === 'medium' ? { bandAgorot: DEMO_BAND } : {});

describe('why: every reason kind', () => {
  it('the list covers the contract', () => {
    expect(kindsComplete).toBe(true);
    expect(new Set(REASON_KINDS).size).toBe(REASON_KINDS.length);
  });

  for (const kind of REASON_KINDS) {
    it(`${kind}: ${PHRASE[kind] ? 'the approved phrase' : 'no "כי"'}`, () => {
      for (const locale of LOCALES) {
        const r = proven(kind);
        expect(reasonText({ reason: r, passedOn: null }, locale)).toBe(PHRASE[kind]?.[locale] ?? null);
        const line = gapLine({ role: 'manager', mine: false, since: new Date('2026-10-21T08:50:00Z'), reason: r, passedOn: null }, NOW, locale, TZ);
        if (PHRASE[kind]) expect(line).toContain(locale === 'he' ? ', כי ' : ', because ');
        else expect(line).toBe(locale === 'he' ? 'אצל הניהול 4 ימים.' : 'With management for 4 days.');
      }
    });
  }

  it('a price rise or the medium band whose numbers are not proven prints no reason', () => {
    for (const locale of LOCALES) {
      expect(reasonText({ reason: reason('price_rise'), passedOn: null }, locale)).toBeNull();
      expect(reasonText({ reason: reason('medium'), passedOn: null }, locale)).toBeNull();
      expect(reasonText({ reason: reason('price_rise', { blockPricePercent: Number.NaN }), passedOn: null }, locale)).toBeNull();
    }
    const line = gapLine({ role: 'owner', mine: false, since: new Date('2026-10-21T08:50:00Z'), reason: reason('price_rise'), passedOn: null }, NOW, 'he', TZ);
    expect(line).toBe('אצל הבעלים 4 ימים.');
    expect(line).not.toContain('כי');
  });

  it('the percent is the restaurant’s own setting, never a literal 10', () => {
    expect(reasonText({ reason: reason('price_rise', { blockPricePercent: 0.15 }), passedOn: null }, 'he')).toBe(
      'עליית מחיר של 15% ומעלה חוסמת תשלום',
    );
    expect(reasonText({ reason: reason('price_rise', { blockPricePercent: 0.075 }), passedOn: null }, 'en')).toBe(
      'a price rise of 7.5% or more blocks payment',
    );
  });

  it('the band is the restaurant’s own amounts, through the shared ₪ format', () => {
    expect(reasonText({ reason: reason('medium', { bandAgorot: { min: 10_000, max: 75_050 } }), passedOn: null }, 'he')).toBe(
      `הפערים בחשבונית בין ${ilsHe(100, 0)} ל־${ilsHe(750.5)} לפני מע״מ`,
    );
    expect(reasonText({ reason: reason('medium', { bandAgorot: { min: 10_000, max: 75_050 } }), passedOn: null }, 'en')).toBe(
      "the invoice's gaps are between ₪100 and ₪750.50 before VAT",
    );
  });

  // The rule ids come from the engine itself (`buildRules()`), not from literals: a new rule
  // fails here until the words say what it prints.
  const KINDS_OF_RULE: Record<string, readonly ReasonKind[]> = {
    'duplicate-invoice': ['duplicate'],
    'large-invoice-without-po': ['large_without_order'],
    'unordered-item-significant': ['unordered_item'],
    'severity-block': ['billed_over_received', 'price_rise', 'blocking'],
    'non-leak-acknowledge': ['other'],
    'cumulative-large': ['large'],
    'cumulative-medium': ['medium'],
    'minor-info': ['other'],
    fallback: ['fallback'],
  };
  const ruleIds = [...buildRules().map((r) => r.id), 'fallback'];

  it('every rule id of the engine is worded by its kind, and only by its kind', () => {
    expect(Object.keys(KINDS_OF_RULE).sort()).toEqual([...ruleIds].sort());
    for (const ruleId of ruleIds) {
      for (const kind of KINDS_OF_RULE[ruleId]!) {
        for (const locale of LOCALES) {
          const r = { ...proven(kind), ruleId };
          expect(reasonText({ reason: r, passedOn: null }, locale)).toBe(PHRASE[kind]?.[locale] ?? null);
          // The stored rule id never changes the words: the same kind with no rule id reads the same.
          expect(reasonText({ reason: r, passedOn: null }, locale)).toBe(reasonText({ reason: { ...r, ruleId: null }, passedOn: null }, locale));
        }
      }
    }
  });

  it('no stored rule name is ever printed (they hold the retired word)', () => {
    const names = buildRules().map((r) => r.name);
    for (const kind of REASON_KINDS) {
      const words = reasonText({ reason: proven(kind), passedOn: null }, 'he') ?? '';
      for (const name of names) expect(words).not.toContain(name);
      expect(words).not.toContain('הפרש');
    }
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// Passed on.
// ───────────────────────────────────────────────────────────────────────────────

describe('passed on', () => {
  const createdAt = new Date('2026-10-19T06:50:00Z'); // 19.10 09:50
  const passed = (p: Partial<PassedOn>): PassedOn => ({ byRole: 'manager', at: NOW, waitedDays: 6, carried: false, ...p });
  const gap = (p: PassedOn, since: Date, kind: ReasonKind = 'medium'): GapLineInput => ({
    role: 'owner',
    mine: true,
    since,
    reason: proven(kind),
    passedOn: p,
  });

  it('by the manager, with the days it waited before: the approved phrase', () => {
    expect(reasonText({ reason: proven('medium'), passedOn: passed({}) }, 'he')).toBe('הניהול העביר אחרי 6 ימים');
    expect(reasonText({ reason: proven('medium'), passedOn: passed({ waitedDays: 1 }) }, 'he')).toBe('הניהול העביר אחרי יום אחד');
    expect(reasonText({ reason: proven('medium'), passedOn: passed({ waitedDays: 2 }) }, 'he')).toBe('הניהול העביר אחרי יומיים');
    expect(reasonText({ reason: proven('medium'), passedOn: passed({}) }, 'en')).toBe('management passed it on after 6 days');
    expect(reasonText({ reason: proven('medium'), passedOn: passed({ waitedDays: 1 }) }, 'en')).toBe('management passed it on after 1 day');
  });

  it('the wait counts from the pass-on: "מהיום" on its day, whole days after', () => {
    const at = new Date('2026-10-25T07:00:00Z');
    expect(gapLine(gap(passed({ at }), at), NOW, 'he', TZ)).toBe('אצלכם מהיום, כי הניהול העביר אחרי 6 ימים.');
    expect(gapLine(gap(passed({ at }), at), NOW, 'en', TZ)).toBe('With you since today, because management passed it on after 6 days.');
    const nextDay = new Date('2026-10-26T09:00:00Z');
    expect(gapLine(gap(passed({ at }), at), nextDay, 'he', TZ)).toBe('אצלכם יום אחד, כי הניהול העביר אחרי 6 ימים.');
    // The manager, who passed it, reads it with the owner.
    expect(gapLine({ ...gap(passed({ at }), at), mine: false }, NOW, 'he', TZ)).toBe('אצל הבעלים מהיום, כי הניהול העביר אחרי 6 ימים.');
  });

  it('by the manager on the gap’s first day: no "כי" (never "אחרי 0 ימים")', () => {
    const at = new Date('2026-10-25T07:00:00Z');
    expect(reasonText({ reason: proven('medium'), passedOn: passed({ at, waitedDays: 0 }) }, 'he')).toBeNull();
    expect(gapLine(gap(passed({ at, waitedDays: 0 }), at), NOW, 'he', TZ)).toBe('אצלכם מהיום.');
  });

  it('by the bookkeeper: with whom and how long, no "כי", and never the rule’s phrase', () => {
    const at = new Date('2026-10-23T07:00:00Z');
    const p = passed({ byRole: 'bookkeeper', at, waitedDays: 3 });
    expect(reasonText({ reason: proven('billed_over_received'), passedOn: p }, 'he')).toBeNull();
    expect(gapLine(gap(p, at, 'billed_over_received'), NOW, 'he', TZ)).toBe('אצלכם יומיים.');
    expect(gapLine(gap(p, at, 'billed_over_received'), NOW, 'en', TZ)).toBe('With you for 2 days.');
  });

  it('carried through a re-match: no time, no days, no phrase; the wait counts from the gap row', () => {
    const p = passed({ at: null, waitedDays: null, carried: true });
    expect(reasonText({ reason: proven('medium'), passedOn: p }, 'he')).toBeNull();
    expect(gapLine(gap(p, createdAt), NOW, 'he', TZ)).toBe('אצלכם 6 ימים.');
    // A carried row that still says "manager" prints nothing either.
    expect(reasonText({ reason: proven('medium'), passedOn: passed({ carried: true }) }, 'he')).toBeNull();
  });

  it('a pass-on with no recorded role prints no phrase', () => {
    expect(reasonText({ reason: proven('medium'), passedOn: passed({ byRole: null }) }, 'he')).toBeNull();
    expect(reasonText({ reason: proven('medium'), passedOn: passed({ byRole: 'owner' }) }, 'he')).toBeNull();
  });
});

describe('levels', () => {
  it('"חוסם תשלום", "אזהרה", and "מידע"', () => {
    expect([levelText('block', 'he'), levelText('warn', 'he'), levelText('info', 'he')]).toEqual(['חוסם תשלום', 'אזהרה', 'מידע']);
    expect([levelText('block', 'en'), levelText('warn', 'en'), levelText('info', 'en')]).toEqual(['Blocks payment', 'Warning', 'Info']);
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// What was decided, when, by which role, in whose place, and why.
// ───────────────────────────────────────────────────────────────────────────────

const decision = (d: Partial<DecisionRecord> = {}): DecisionRecord => ({
  gapId: 'gap-SH-24121',
  result: 'credit',
  at: new Date('2026-10-25T11:32:00Z'), // 25.10 13:32
  role: 'owner',
  inPlaceOf: null,
  amountAgorot: 3_870,
  basis: 'excl',
  reasonCode: null,
  reasonText: null,
  byYou: true,
  ...d,
});

describe('decided', () => {
  const RESULTS: Record<DecisionResult, Record<Locale, string>> = {
    credit: { he: 'נוסף לבקשת הזיכוי', en: 'Added to credit request' },
    as_billed: { he: 'שולם כפי שחויב', en: 'Paid as billed' },
    duplicate_held: { he: 'העותק מוחזק · לא ישולם', en: 'Copy held · not paid' },
    not_duplicate: { he: 'שולם כפי שחויב', en: 'Paid as billed' },
    reviewed: { he: 'סומן כנבדק', en: 'Marked as checked' },
  };
  const results = Object.keys(RESULTS) as DecisionResult[];

  it('each result in the desk’s own words', () => {
    for (const r of results) for (const locale of LOCALES) expect(resultText(r, locale)).toBe(RESULTS[r][locale]);
  });

  it('beside the gap’s amount: "הפער: …"', () => {
    expect(gapResultText('as_billed', 'he')).toBe('הפער: שולם כפי שחויב');
    expect(gapResultText('credit', 'he')).toBe('הפער: נוסף לבקשת הזיכוי');
    expect(gapResultText('as_billed', 'en')).toBe('The gap: Paid as billed');
    for (const r of results) {
      const prefixed = r === 'credit' || r === 'as_billed' || r === 'not_duplicate';
      expect(gapResultText(r, 'he')).toBe(prefixed ? `הפער: ${RESULTS[r].he}` : RESULTS[r].he);
    }
  });

  it('reads a Date that came back from JSON as an ISO string the same way (the cockpit round trip)', () => {
    const now = new Date('2026-10-25T12:00:00+03:00');
    const since = new Date('2026-10-15T04:50:00Z');
    const asJson = since.toISOString() as unknown as Date;
    expect(waitDays(asJson, now, 'Asia/Jerusalem')).toBe(waitDays(since, now, 'Asia/Jerusalem'));
    expect(waitDays(asJson, now, 'Asia/Jerusalem')).toBe(10);
  });

  it('as a history line, with the amount and its basis', () => {
    const he38 = `${ilsHe(38.7)} לפני מע״מ`;
    expect(decisionLine(decision(), 'he')).toBe(`נוסף לבקשת הזיכוי, ${he38}`);
    expect(decisionLine(decision({ result: 'as_billed' }), 'he')).toBe(`הפער של ${he38} נסגר, שולם כפי שחויב`);
    expect(decisionLine(decision(), 'en')).toBe('Added to credit request, ₪38.70 before VAT');
    expect(decisionLine(decision({ result: 'as_billed' }), 'en')).toBe('The gap of ₪38.70 before VAT was closed, paid as billed');
    // A waived duplicate is paid as billed, its amount including VAT.
    expect(decisionLine(decision({ result: 'not_duplicate', amountAgorot: 117_000, basis: 'incl' }), 'he')).toBe(
      `הפער של ${ilsHe(1170)} כולל מע״מ נסגר, שולם כפי שחויב`,
    );
    expect(decisionLine(decision({ result: 'duplicate_held', amountAgorot: 117_000, basis: 'incl' }), 'he')).toBe('העותק מוחזק · לא ישולם');
    expect(decisionLine(decision({ result: 'reviewed', amountAgorot: 0 }), 'he')).toBe('סומן כנבדק');
  });

  it('no amount is printed for a decision with no ₪ (never "₪0")', () => {
    expect(decisionLine(decision({ amountAgorot: 0 }), 'he')).toBe('נוסף לבקשת הזיכוי');
    expect(decisionLine(decision({ result: 'as_billed', amountAgorot: 0 }), 'en')).toBe('Paid as billed');
  });

  it('by which role, and in whose place', () => {
    expect(decidedByText(decision(), 'he')).toBe('בעלים');
    expect(decidedByText(decision({ inPlaceOf: 'manager' }), 'he')).toBe('בעלים, במקום הניהול');
    expect(decidedByText(decision({ inPlaceOf: 'bookkeeper' }), 'he')).toBe('בעלים, במקום הנהלת החשבונות');
    expect(decidedByText(decision({ role: 'manager' }), 'he')).toBe('ניהול');
    expect(decidedByText(decision({ role: 'bookkeeper' }), 'he')).toBe('הנהלת חשבונות');
    expect(decidedByText(decision({ inPlaceOf: 'manager' }), 'en')).toBe('Owner, in place of management');
    expect(decidedByText(decision({ role: null }), 'he')).toBeNull();
  });

  it('"הוחלט היום" on the restaurant’s day, the date on another day', () => {
    expect(decidedWhenText(decision(), NOW, 'he', TZ)).toBe('הוחלט היום');
    expect(decidedWhenText(decision(), NOW, 'en', TZ)).toBe('Decided today');
    expect(decidedWhenText(decision({ at: new Date('2026-10-20T08:00:00Z') }), NOW, 'he', TZ)).toBe('20.10.2026');
    expect(decidedWhenText(decision({ at: new Date('2026-10-20T08:00:00Z') }), NOW, 'en', TZ)).toBe('20.10.2026');
    // 25.10 00:30 in Israel is 24.10 in UTC: the zone passed in decides the day.
    const justAfterMidnight = decision({ at: new Date('2026-10-24T21:30:00Z') });
    expect(decidedWhenText(justAfterMidnight, NOW, 'he', TZ)).toBe('הוחלט היום');
    expect(decidedWhenText(justAfterMidnight, NOW, 'he', 'UTC')).toBe('24.10.2026');
    // 24.10 23:30 in Israel is the day before.
    expect(decidedWhenText(decision({ at: new Date('2026-10-24T20:30:00Z') }), NOW, 'he', TZ)).toBe('24.10.2026');
  });

  it('the reason: the words typed first, else the desk’s label of the code', () => {
    expect(decisionReasonText(decision({ result: 'as_billed', reasonCode: 'other', reasonText: '  הספק יזכה בחשבונית הבאה ' }), 'he')).toBe(
      'הספק יזכה בחשבונית הבאה',
    );
    expect(decisionReasonText(decision({ result: 'as_billed', reasonCode: 'negligible', reasonText: 'סכום קטן' }), 'he')).toBe('סכום קטן');
    expect(decisionReasonText(decision({ result: 'as_billed', reasonCode: 'price_agreed' }), 'he')).toBe('המחיר עודכן בהסכמה');
    expect(decisionReasonText(decision({ result: 'as_billed', reasonCode: 'price_agreed' }), 'en')).toBe('Price was updated by agreement');
    expect(decisionReasonText(decision({ result: 'reviewed', reasonCode: 'reviewed', amountAgorot: 0 }), 'he')).toBe('סומן כנבדק');
    expect(decisionReasonText(decision({ result: 'reviewed', reasonCode: 'reviewed', amountAgorot: 0 }), 'en')).toBe('Marked as checked');
    expect(decisionReasonText(decision({ result: 'as_billed', reasonCode: 'negligible', reasonText: '   ' }), 'he')).toBe('סכום זניח');
    expect(decisionReasonText(decision(), 'he')).toBeNull();
  });

  it('every waive reason code has the desk’s label', () => {
    const LABELS: Record<WaiveReasonCode, string> = {
      price_agreed: 'המחיר עודכן בהסכמה',
      promo_missing: 'מבצע או הנחה שלא נכללו בהזמנה',
      received_actual: 'הגיע בפועל, הקבלה שגויה',
      arrives_later: 'יגיע במשלוח הבא',
      credited_elsewhere: 'הספק כבר זיכה',
      not_duplicate: 'זו חשבונית אחרת, לא כפולה',
      negligible: 'סכום זניח',
      rule_wrong: 'הכלל או הסף שגויים',
      ordered_by_phone: 'הוזמן בטלפון',
      standing_service: 'שירות קבוע בלי הזמנה',
      reviewed: 'סומן כנבדק',
      other: 'אחר',
    };
    for (const [code, label] of Object.entries(LABELS) as Array<[WaiveReasonCode, string]>) {
      expect(decisionReasonText(decision({ result: 'as_billed', reasonCode: code }), 'he')).toBe(label);
      expect(decisionReasonText(decision({ result: 'as_billed', reasonCode: code }), 'en')).toMatch(/^[A-Z]/);
    }
  });
});

describe('who may decide', () => {
  it('the owner on another role’s gap: "גם אתם רשאים להחליט", then "החלטתם במקום הניהול"', () => {
    expect(mayDecideTooText('he')).toBe('גם אתם רשאים להחליט');
    expect(mayDecideTooText('en')).toBe('You may decide too');
    expect(ROLES.map((r) => youDecidedInPlaceOf(r, 'he'))).toEqual([
      'החלטתם במקום הבעלים',
      'החלטתם במקום הניהול',
      'החלטתם במקום הנהלת החשבונות',
    ]);
    expect(youDecidedInPlaceOf('manager', 'en')).toBe('You decided in place of management');
  });

  it('read only: "לקריאה בלבד"', () => {
    expect(readOnlyText('he')).toBe('לקריאה בלבד');
    expect(readOnlyText('en')).toBe('Read only');
  });

  const NOT_YOURS: Record<GapRole, Record<Locale, { full: string; short: string }>> = {
    owner: {
      he: { full: 'ההחלטה אצל הבעלים, ואין צורך בפעולה מצדכם.', short: 'ההחלטה אצל הבעלים.' },
      en: { full: 'The decision is with the owner, and nothing is needed from you.', short: 'The decision is with the owner.' },
    },
    manager: {
      he: { full: 'ההחלטה אצל הניהול, ואין צורך בפעולה מצדכם.', short: 'ההחלטה אצל הניהול.' },
      en: { full: 'The decision is with management, and nothing is needed from you.', short: 'The decision is with management.' },
    },
    bookkeeper: {
      he: { full: 'ההחלטה אצל הנהלת החשבונות, ואין צורך בפעולה מצדכם.', short: 'ההחלטה אצל הנהלת החשבונות.' },
      en: { full: 'The decision is with bookkeeping, and nothing is needed from you.', short: 'The decision is with bookkeeping.' },
    },
  };
  // The sentence names the role the gap is with; the viewer never changes its words. It is
  // shown where the viewer may not decide: the manager and the bookkeeper on another role's gap.
  const SHOWN = ['manager→owner', 'manager→bookkeeper', 'bookkeeper→owner', 'bookkeeper→manager'];
  it('it is shown exactly where the viewer may not decide', () => {
    const shown = ROLES.flatMap((viewer) => ROLES.filter((role) => !mayDecide(viewer, role)).map((role) => `${viewer}→${role}`));
    expect(shown).toEqual(SHOWN);
  });
  for (const viewer of ROLES) {
    for (const role of ROLES) {
      it(`the ${viewer} on a ${role} gap: "${NOT_YOURS[role].he.short}"`, () => {
        for (const locale of LOCALES) {
          expect(notYoursText(role, 'full', locale)).toBe(NOT_YOURS[role][locale].full);
          expect(notYoursText(role, 'short', locale)).toBe(NOT_YOURS[role][locale].short);
        }
      });
    }
  }
});

describe('waiting to be linked', () => {
  it('to an order, or to delivery notes for a consolidated invoice (no full stop)', () => {
    expect(awaitingLinkText(false, 'he')).toBe('מחכה לשיוך להזמנה');
    expect(awaitingLinkText(true, 'he')).toBe('השיוך לתעודות המשלוח עוד לא פעיל');
    expect(awaitingLinkText(false, 'en')).toBe('Waiting to be linked to an order');
    expect(awaitingLinkText(true, 'en')).toBe('Linking to delivery notes is not active yet');
  });

  it('a consolidated invoice waits for its release where a restaurant has one; an order is an order either way', () => {
    expect(awaitingLinkText(true, 'he', true)).toBe('מחכה לשחרור לתשלום');
    expect(awaitingLinkText(true, 'en', true)).toBe('Waiting to be released for payment');
    expect(awaitingLinkText(false, 'he', true)).toBe('מחכה לשיוך להזמנה');
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// By when.
// ───────────────────────────────────────────────────────────────────────────────

describe('pay by: the quiet remainder', () => {
  const payBy = (date: string, late = false) => ({ date, source: 'agreed' as const, late });
  it.each([
    ['2026-10-25', 0, 'היום האחרון', 'Last day'],
    ['2026-10-26', 1, 'נותר יום אחד', '1 day left'],
    ['2026-10-27', 2, 'נותרו יומיים', '2 days left'],
    ['2026-11-14', 20, 'נותרו 20 ימים', '20 days left'],
  ] as const)('%s: %i days', (date, days, he, en) => {
    expect(payByDaysLeft(payBy(date), NOW, TZ)).toBe(days);
    expect(payByRemainderText(payBy(date), NOW, 'he', TZ)).toBe(he);
    expect(payByRemainderText(payBy(date), NOW, 'en', TZ)).toBe(en);
  });

  it('a late one is "באיחור", without counting the days, and the server says which is late', () => {
    for (const date of ['2026-10-24', '2026-07-01']) {
      expect(payByRemainderText(payBy(date, true), NOW, 'he', TZ)).toBe('באיחור');
      expect(payByRemainderText(payBy(date, true), NOW, 'en', TZ)).toBe('Overdue');
    }
    // A page open since the last day: its day has passed here, and the server was not asked again yet.
    expect(payByDaysLeft(payBy('2026-10-24'), NOW, TZ)).toBe(-1);
    expect(payByRemainderText(payBy('2026-10-24'), NOW, 'he', TZ)).toBeNull();
    // Another zone's clock does not turn the server's word into "the last day".
    expect(payByRemainderText(payBy('2026-10-25', true), NOW, 'he', TZ)).toBe('באיחור');
  });

  it('no date, no words', () => {
    expect(payByRemainderText(null, NOW, 'he', TZ)).toBeNull();
    expect(payByRemainderText(payBy('not a date'), NOW, 'he', TZ)).toBeNull();
  });

  it('days on the restaurant’s calendar: 26.10 00:30 is already the last day', () => {
    const now = new Date('2026-10-25T22:30:00Z'); // 26.10 00:30 in Israel, 25.10 in UTC
    expect(payByDaysLeft(payBy('2026-10-26'), now, TZ)).toBe(0);
    expect(payByRemainderText(payBy('2026-10-26'), now, 'he', TZ)).toBe('היום האחרון');
    expect(payByDaysLeft(payBy('2026-10-26'), now, 'UTC')).toBe(1);
    expect(payByRemainderText(payBy('2026-10-26'), now, 'he', 'UTC')).toBe('נותר יום אחד');
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// Who did it, counts, ₪.
// ───────────────────────────────────────────────────────────────────────────────

describe('the role beside an act of the story', () => {
  it.each([
    ['owner', 'בעלים', 'Owner'],
    ['manager', 'ניהול', 'Management'],
    ['bookkeeper', 'הנהלת חשבונות', 'Bookkeeping'],
    ['receiver', 'קבלת סחורה', 'Receiving'],
    ['chef', 'מטבח', 'Kitchen'],
    ['system', 'המערכת', 'System'],
    [null, null, null],
  ] as const satisfies ReadonlyArray<readonly [HistoryActor, string | null, string | null]>)('%s', (by, he, en) => {
    expect(actorText(by, 'he')).toBe(he);
    expect(actorText(by, 'en')).toBe(en);
  });
});

describe('counts', () => {
  it('"פער אחד" / "N פערים", "חשבונית אחת" / "N חשבוניות"', () => {
    expect([1, 2, 5].map((n) => countGapsText(n, 'he'))).toEqual(['פער אחד', '2 פערים', '5 פערים']);
    expect([1, 2, 37].map((n) => countInvoicesText(n, 'he'))).toEqual(['חשבונית אחת', '2 חשבוניות', '37 חשבוניות']);
    expect([1, 2].map((n) => countGapsText(n, 'en'))).toEqual(['1 gap', '2 gaps']);
    expect([1, 37].map((n) => countInvoicesText(n, 'en'))).toEqual(['1 invoice', '37 invoices']);
  });
});

describe('₪ with its VAT basis', () => {
  it('the three bases', () => {
    expect([basisText('excl', 'he'), basisText('incl', 'he'), basisText('vat', 'he')]).toEqual(['לפני מע״מ', 'כולל מע״מ', 'מע״מ']);
    expect([basisText('excl', 'en'), basisText('incl', 'en'), basisText('vat', 'en')]).toEqual(['before VAT', 'incl. VAT', 'VAT']);
  });

  it('an amount from integer agorot, to the agora, through formatIls()', () => {
    expect(amountText(3_870, 'excl', 'he')).toBe(`${ilsHe(38.7)} לפני מע״מ`);
    expect(amountText(29_600, 'excl', 'en')).toBe('₪296.00 before VAT');
    expect(amountText(117_000, 'incl', 'en')).toBe('₪1,170.00 incl. VAT');
    expect(amountText(1_234, 'vat', 'en')).toBe('₪12.34 VAT');
  });

  it('open ₪ on all its bases: zero parts dropped, before VAT first, never "₪0"', () => {
    expect(openAmountText({ excl: 14_350, incl: 0, vat: 0 }, 'en')).toBe('₪143.50 before VAT');
    expect(openAmountText({ excl: 14_350, incl: 117_000, vat: 0 }, 'en')).toBe('₪143.50 before VAT · ₪1,170.00 incl. VAT');
    expect(openAmountText({ excl: 0, incl: 117_000, vat: 1_800 }, 'en')).toBe('₪1,170.00 incl. VAT · ₪18.00 VAT');
    expect(openAmountText({ excl: 0, incl: 0, vat: 1_800 }, 'he')).toBe(`${ilsHe(18)} מע״מ`);
    expect(openAmountText({ excl: 14_350, incl: 117_000, vat: 0 }, 'he')).toBe(`${ilsHe(143.5)} לפני מע״מ · ${ilsHe(1170)} כולל מע״מ`);
    expect(openAmountText({ excl: 0, incl: 0, vat: 0 }, 'he')).toBeNull();
  });

  it('"פער של …" / "פערים של …", null with no ₪', () => {
    expect(gapsOfText(1, { excl: 3_870, incl: 0, vat: 0 }, 'he')).toBe(`פער של ${ilsHe(38.7)} לפני מע״מ`);
    expect(gapsOfText(2, { excl: 14_350, incl: 0, vat: 0 }, 'he')).toBe(`פערים של ${ilsHe(143.5)} לפני מע״מ`);
    expect(gapsOfText(3, { excl: 14_350, incl: 117_000, vat: 0 }, 'he')).toBe(
      `פערים של ${ilsHe(143.5)} לפני מע״מ · ${ilsHe(1170)} כולל מע״מ`,
    );
    expect(gapsOfText(1, { excl: 3_870, incl: 0, vat: 0 }, 'en')).toBe('A gap of ₪38.70 before VAT');
    expect(gapsOfText(2, { excl: 0, incl: 117_000, vat: 1_800 }, 'en')).toBe('Gaps of ₪1,170.00 incl. VAT · ₪18.00 VAT');
    expect(gapsOfText(2, { excl: 0, incl: 0, vat: 0 }, 'he')).toBeNull();
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// The messages themselves.
// ───────────────────────────────────────────────────────────────────────────────

function leaves(tree: MessageTree, prefix = ''): Array<[string, string]> {
  return Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [[`${prefix}${k}`, v] as [string, string]] : leaves(v, `${prefix}${k}.`)));
}

describe('messages/invoices/gap.ts', () => {
  const he = leaves(gapHe);
  const en = leaves(gapEn as MessageTree);

  it('no Hebrew value holds the retired role word or the retired word for a gap, in any form', () => {
    for (const [key, text] of he) {
      expect(text, key).not.toMatch(/מנהל/);
      expect(text, key).not.toMatch(/הפרש/);
    }
  });

  it('nor does the file itself, comments included', () => {
    const src = readFileSync(fileURLToPath(new URL('../../i18n/messages/invoices/gap.ts', import.meta.url)), 'utf8');
    expect(src).not.toMatch(/מנהל/);
    expect(src).not.toMatch(/הפרש/);
  });

  it('no ₪ or % sign inside a message: amounts and percents arrive formatted', () => {
    for (const [key, text] of [...he, ...en]) {
      expect(text, key).not.toContain('₪');
      expect(text, key).not.toContain('%');
    }
  });

  it('the role words and "with whom" are the contract’s, unchanged', () => {
    expect(gapHe.role).toEqual({
      owner: { bare: 'בעלים', the: 'הבעלים', to: 'לבעלים' },
      manager: { bare: 'ניהול', the: 'הניהול', to: 'לניהול' },
      bookkeeper: { bare: 'הנהלת חשבונות', the: 'הנהלת החשבונות', to: 'להנהלת החשבונות' },
    });
    expect(gapHe.who).toEqual({ mine: 'אצלכם', owner: 'אצל הבעלים', manager: 'אצל הניהול', bookkeeper: 'אצל הנהלת החשבונות' });
    expect(gapEn.who).toEqual({ mine: 'With you', owner: 'With the owner', manager: 'With management', bookkeeper: 'With bookkeeping' });
  });

  it('English has every Hebrew key', () => {
    expect(en.map(([k]) => k).sort()).toEqual(he.map(([k]) => k).sort());
  });
});
