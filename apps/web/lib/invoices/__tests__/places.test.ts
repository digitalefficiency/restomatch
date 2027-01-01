import { describe, expect, it } from 'vitest';
import type { Locale } from '@/lib/i18n/config';
import {
  OLD_VIEWS,
  PLACE_IDS,
  PLACE_STATES,
  compareGaps,
  firstToDecide,
  inView,
  orderGaps,
  orderRows,
  parseView,
  placeDot,
  placeName,
  placeOrder,
  placesToDraw,
  roleOfPlace,
  rolePlace,
  viewPlaces,
  walk,
  type PlaceRowInput,
  type ViewParam,
} from '../places';
import type { GapRole, GapSeverity, Holding, InvoiceState, PlaceId, PlaceSummary, QueueRow } from '../types';

/**
 * INV-00 slice 4 · the places of the month, their order for the viewer, the old `?view=` ids,
 * the order of rows, the first gap to decide, and the list `[` and `]` walk. Pure.
 */

const ROLES = ['owner', 'manager', 'bookkeeper'] as const satisfies readonly GapRole[];
const LOCALES = ['he', 'en'] as const satisfies readonly Locale[];

// ───────────────────────────────────────────────────────────────────────────────
// A month with an invoice in every place (the place and the holding are the server's).
// ───────────────────────────────────────────────────────────────────────────────

interface Gap {
  role: GapRole;
  severity: GapSeverity;
  since: string;
}

/** `holding` of an invoice whose one open gap is `gap`, as the server returns it for `viewer`. */
function holdingOf(id: string, gap: Gap, viewer: GapRole): Holding {
  const canAct = viewer === 'owner' || viewer === gap.role;
  return {
    role: gap.role,
    routed: true,
    shared: false,
    mine: gap.role === viewer,
    canAct,
    since: new Date(gap.since),
    leadingGapId: `g${id}`,
    decideGapId: canAct ? `g${id}` : null,
    severity: gap.severity,
    worstSeverity: gap.severity,
    openCount: 1,
    openAgorot: { excl: 3_870, incl: 0, vat: 0 },
    reason: { ruleId: null, kind: 'other', blockPricePercent: null, bandAgorot: null },
    passedOn: null,
  };
}

interface Spec {
  id: string;
  place: PlaceId | null;
  state: InvoiceState;
  invoiceDate: string | null;
  hasAllocation: boolean;
  gap?: Gap;
}

const TAB: Record<InvoiceState, PlaceRowInput['tab']> = {
  flagged_open: 'review',
  awaiting_link: 'awaiting',
  in_ocr: 'awaiting',
  clean: 'matched',
  approved: 'matched',
  claim_open: 'matched',
  awaiting_count: 'held',
  held_duplicate: 'held',
  paid: 'paid',
  included: 'included',
};

const MONTH: readonly Spec[] = [
  { id: 'A', place: 'r-owner', state: 'flagged_open', invoiceDate: '2026-10-15', hasAllocation: true, gap: { role: 'owner', severity: 'block', since: '2026-10-15T04:50:00Z' } },
  { id: 'B', place: 'r-owner', state: 'flagged_open', invoiceDate: '2026-10-21', hasAllocation: true, gap: { role: 'owner', severity: 'block', since: '2026-10-21T08:50:00Z' } },
  { id: 'C', place: 'r-manager', state: 'flagged_open', invoiceDate: '2026-10-20', hasAllocation: true, gap: { role: 'manager', severity: 'warn', since: '2026-10-20T08:20:00Z' } },
  { id: 'D', place: 'r-manager', state: 'flagged_open', invoiceDate: '2026-10-19', hasAllocation: true, gap: { role: 'manager', severity: 'warn', since: '2026-10-19T06:50:00Z' } },
  // An undecided possible duplicate sits with the bookkeeper like any gap.
  { id: 'E', place: 'r-bookkeeper', state: 'held_duplicate', invoiceDate: '2026-10-22', hasAllocation: false, gap: { role: 'bookkeeper', severity: 'block', since: '2026-10-22T10:00:00Z' } },
  { id: 'F', place: 'wait', state: 'awaiting_link', invoiceDate: '2026-10-23', hasAllocation: false },
  { id: 'G', place: 'wait', state: 'in_ocr', invoiceDate: '2026-10-24', hasAllocation: false },
  { id: 'H', place: 'wait', state: 'awaiting_count', invoiceDate: '2026-10-18', hasAllocation: true },
  { id: 'I', place: 'dup', state: 'held_duplicate', invoiceDate: '2026-10-12', hasAllocation: false },
  { id: 'J', place: 'alloc', state: 'clean', invoiceDate: '2026-10-10', hasAllocation: false },
  { id: 'K', place: 'ok', state: 'clean', invoiceDate: '2026-10-11', hasAllocation: true },
  { id: 'L', place: 'ok', state: 'claim_open', invoiceDate: '2026-10-14', hasAllocation: false },
  { id: 'M', place: 'paid', state: 'paid', invoiceDate: '2026-10-02', hasAllocation: true },
  { id: 'N', place: 'ok', state: 'approved', invoiceDate: '2026-10-14', hasAllocation: true },
];

function monthFor(viewer: GapRole): PlaceRowInput[] {
  return MONTH.map((s) => ({
    id: s.id,
    place: s.place,
    tab: TAB[s.state],
    state: s.state,
    invoiceDate: s.invoiceDate ? new Date(`${s.invoiceDate}T00:00:00+03:00`) : null,
    holding: s.gap ? holdingOf(s.id, s.gap, viewer) : null,
    hasAllocation: s.hasAllocation,
    allocationMissing: s.place === 'alloc',
    pageQuestionOpen: false,
  }));
}
const ids = (rows: readonly { id: string }[]) => rows.map((r) => r.id);

describe('the fixture month', () => {
  it('has an invoice in every place, each in a state its place may hold', () => {
    expect(new Set(MONTH.map((s) => s.place))).toEqual(new Set(PLACE_IDS));
    for (const s of MONTH) expect(PLACE_STATES[s.place!], s.id).toContain(s.state);
  });

  it('no place holds a page included in another invoice (G-09: its place is open)', () => {
    for (const id of PLACE_IDS) expect(PLACE_STATES[id], id).not.toContain('included');
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// The places and their order.
// ───────────────────────────────────────────────────────────────────────────────

describe('places', () => {
  it('role places and their roles', () => {
    for (const r of ROLES) expect(roleOfPlace(rolePlace(r))).toBe(r);
    for (const id of ['wait', 'dup', 'alloc', 'ok', 'paid'] as const) expect(roleOfPlace(id)).toBeNull();
  });

  it('the viewer’s own first, then the other roles, waiting, the held duplicate, allocation, clear, paid', () => {
    expect(placeOrder('owner')).toEqual(['r-owner', 'r-manager', 'r-bookkeeper', 'wait', 'dup', 'alloc', 'ok', 'paid']);
    expect(placeOrder('manager')).toEqual(['r-manager', 'r-owner', 'r-bookkeeper', 'wait', 'dup', 'alloc', 'ok', 'paid']);
    expect(placeOrder('bookkeeper')).toEqual(['r-bookkeeper', 'r-owner', 'r-manager', 'wait', 'dup', 'alloc', 'ok', 'paid']);
    for (const r of ROLES) expect([...placeOrder(r)].sort()).toEqual([...PLACE_IDS].sort());
  });

  const summary = (id: PlaceId, count: number, worstSeverity: GapSeverity | null = null): PlaceSummary => ({
    id,
    count,
    openCount: worstSeverity ? count : 0,
    totalInclVatAgorot: count * 100_000,
    openAgorot: { excl: worstSeverity ? 3_870 : 0, incl: 0, vat: 0 },
    worstSeverity,
    consolidatedCount: 0,
    allocationRequestedCount: 0,
    byState: {
      in_ocr: 0,
      awaiting_count: 0,
      awaiting_link: 0,
      clean: 0,
      flagged_open: 0,
      claim_open: 0,
      held_duplicate: 0,
      approved: 0,
      paid: 0,
      included: 0,
    },
  });

  it('draws only a place that holds an invoice, in the viewer’s order ("שולמו" only with a paid invoice)', () => {
    const places = PLACE_IDS.map((id) => summary(id, id === 'dup' || id === 'paid' || id === 'r-bookkeeper' ? 0 : 2));
    expect(placesToDraw(places, 'owner').map((p) => p.id)).toEqual(['r-owner', 'r-manager', 'wait', 'alloc', 'ok']);
    expect(placesToDraw(places, 'manager').map((p) => p.id)).toEqual(['r-manager', 'r-owner', 'wait', 'alloc', 'ok']);
    const all = PLACE_IDS.map((id) => summary(id, 1));
    expect(placesToDraw(all, 'bookkeeper').map((p) => p.id)).toEqual(placeOrder('bookkeeper'));
    expect(placesToDraw([], 'owner')).toEqual([]);
  });

  const NAMES: Record<Locale, Record<Exclude<PlaceId, 'r-owner' | 'r-manager' | 'r-bookkeeper'>, string>> = {
    he: { wait: 'ממתינות לשיוך', dup: 'כפולה אפשרית', alloc: 'חסר מספר הקצאה', ok: 'בלי פער פתוח', paid: 'שולמו' },
    en: { wait: 'Awaiting link', dup: 'Possible duplicate', alloc: 'Missing allocation number', ok: 'No open gap', paid: 'Paid' },
  };
  const ROLE_NAMES: Record<Locale, Record<GapRole, string>> = {
    he: { owner: 'אצל הבעלים', manager: 'אצל הניהול', bookkeeper: 'אצל הנהלת החשבונות' },
    en: { owner: 'With the owner', manager: 'With management', bookkeeper: 'With bookkeeping' },
  };
  for (const viewer of ROLES) {
    it(`every place’s name for the ${viewer}`, () => {
      for (const locale of LOCALES) {
        for (const role of ROLES) {
          expect(placeName(rolePlace(role), viewer, locale)).toBe(role === viewer ? (locale === 'he' ? 'אצלכם' : 'With you') : ROLE_NAMES[locale][role]);
        }
        for (const id of ['wait', 'dup', 'alloc', 'ok', 'paid'] as const) expect(placeName(id, viewer, locale)).toBe(NAMES[locale][id]);
      }
    });
  }

  it('the dot: red or amber on a role’s place, amber on a missing allocation number, none elsewhere', () => {
    expect(placeDot(summary('r-owner', 2, 'block'))).toBe('block');
    expect(placeDot(summary('r-manager', 2, 'warn'))).toBe('warn');
    expect(placeDot(summary('r-bookkeeper', 1, 'info'))).toBe('warn');
    expect(placeDot(summary('alloc', 1))).toBe('warn');
    // Waiting for a document is never a warning, even when a gap of the invoice is open.
    expect(placeDot(summary('wait', 1, 'block'))).toBeNull();
    expect(placeDot(summary('dup', 1))).toBeNull();
    expect(placeDot(summary('ok', 3))).toBeNull();
    expect(placeDot(summary('paid', 1))).toBeNull();
    // An empty place has no dot.
    expect(placeDot(summary('r-owner', 0, 'block'))).toBeNull();
    expect(placeDot(summary('alloc', 0))).toBeNull();
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// `?view=`: a place id, or an old tab id that keeps its set.
// ───────────────────────────────────────────────────────────────────────────────

describe('views', () => {
  it('parses a place id or an old tab id; anything else is the whole month', () => {
    for (const v of [...PLACE_IDS, ...OLD_VIEWS]) expect(parseView(v)).toBe(v);
    for (const v of ['', null, undefined, 'all', 'R-OWNER', 'review ']) expect(parseView(v)).toBeNull();
  });

  const PRESSED: Record<ViewParam, PlaceId[]> = {
    'r-owner': ['r-owner'],
    'r-manager': ['r-manager'],
    'r-bookkeeper': ['r-bookkeeper'],
    wait: ['wait'],
    dup: ['dup'],
    alloc: ['alloc'],
    ok: ['ok'],
    paid: ['paid'],
    review: ['r-owner', 'r-manager', 'r-bookkeeper'],
    awaiting: ['wait'],
    matched: ['alloc', 'ok'],
    held: ['dup'],
    noAllocation: [],
    lines: [],
    intake: [],
  };

  it('the cards each view presses', () => {
    expect(viewPlaces(null)).toBeNull();
    for (const v of Object.keys(PRESSED) as ViewParam[]) expect(viewPlaces(v), v).toEqual(PRESSED[v]);
  });

  const IN_VIEW: Record<ViewParam, string[]> = {
    'r-owner': ['A', 'B'],
    'r-manager': ['C', 'D'],
    'r-bookkeeper': ['E'],
    wait: ['F', 'G', 'H'],
    dup: ['I'],
    alloc: ['J'],
    ok: ['K', 'L', 'N'],
    paid: ['M'],
    review: ['A', 'B', 'C', 'D', 'E'],
    awaiting: ['F', 'G', 'H'],
    matched: ['J', 'K', 'L', 'N'],
    held: ['I'],
    // Every invoice with no number that is not being read (the set `counts.noAllocation` counts).
    noAllocation: ['E', 'F', 'I', 'J', 'L'],
    lines: [],
    intake: [],
  };

  it('every view’s rows, for every viewer', () => {
    for (const viewer of ROLES) {
      const month = monthFor(viewer);
      expect(ids(month.filter((r) => inView(r, null)))).toEqual(ids(month));
      for (const v of Object.keys(IN_VIEW) as ViewParam[]) {
        expect(ids(month.filter((r) => inView(r, v))).sort(), `${viewer} ${v}`).toEqual(IN_VIEW[v]);
      }
    }
  });

  it('every old id and every place id is covered', () => {
    expect(Object.keys(IN_VIEW).sort()).toEqual([...new Set([...PLACE_IDS, ...OLD_VIEWS])].sort());
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// The order of rows, and the walk of `[` and `]`.
// ───────────────────────────────────────────────────────────────────────────────

describe('the order of rows', () => {
  it('the owner: own gaps, others’ (blocking first, the longest wait first), waiting, duplicate, allocation, clear, paid', () => {
    expect(ids(orderRows(monthFor('owner'), 'owner'))).toEqual(['A', 'B', 'E', 'D', 'C', 'G', 'F', 'H', 'I', 'J', 'L', 'N', 'K', 'M']);
  });

  it('the manager: its own warnings before the owner’s blocking gaps', () => {
    expect(ids(orderRows(monthFor('manager'), 'manager'))).toEqual(['D', 'C', 'A', 'B', 'E', 'G', 'F', 'H', 'I', 'J', 'L', 'N', 'K', 'M']);
  });

  it('the bookkeeper: the duplicate first, then blocking before warning', () => {
    expect(ids(orderRows(monthFor('bookkeeper'), 'bookkeeper'))).toEqual(['E', 'A', 'B', 'D', 'C', 'G', 'F', 'H', 'I', 'J', 'L', 'N', 'K', 'M']);
  });

  it('reads the leading gap’s own level, not the worst one', () => {
    // The manager's warning leads an invoice that also has the owner's blocking gap.
    const month = monthFor('manager');
    const x: PlaceRowInput = {
      ...month[2]!,
      id: 'X',
      holding: { ...month[2]!.holding!, since: new Date('2026-10-01T08:00:00Z'), severity: 'warn', worstSeverity: 'block' },
    };
    const y: PlaceRowInput = { ...month[3]!, id: 'Y', holding: { ...month[3]!.holding!, severity: 'block', worstSeverity: 'block' } };
    expect(ids(orderRows([x, y], 'manager'))).toEqual(['Y', 'X']);
  });

  it('newest first inside a group, an undated row last, then the id; the input is left as it was', () => {
    const month = monthFor('owner');
    const undated: PlaceRowInput = { ...month[10]!, id: 'Z', invoiceDate: null };
    const input = [undated, ...month];
    const before = ids(input);
    expect(ids(orderRows(input, 'owner')).slice(-5)).toEqual(['L', 'N', 'K', 'Z', 'M']);
    expect(ids(input)).toEqual(before);
  });
});

describe('the walk of [ and ]', () => {
  const month = monthFor('owner');
  const WHOLE = ['A', 'B', 'E', 'D', 'C', 'G', 'F', 'H', 'I', 'J', 'L', 'N', 'K', 'M'];

  it('the rows of the view the person came from, in the list’s order', () => {
    expect(walk(month, 'owner', 'r-manager', 'D')).toEqual({ index: 0, total: 2, prevId: null, nextId: 'C' });
    expect(walk(month, 'owner', 'review', 'C')).toEqual({ index: 4, total: 5, prevId: 'D', nextId: null });
    expect(walk(month, 'owner', 'noAllocation', 'F')).toEqual({ index: 1, total: 5, prevId: 'E', nextId: 'I' });
    expect(walk(month, 'owner', 'matched', 'L')).toEqual({ index: 1, total: 4, prevId: 'J', nextId: 'N' });
  });

  it('the whole month when the invoice is not in that view', () => {
    expect(walk(month, 'owner', 'wait', 'A')).toEqual({ index: 0, total: WHOLE.length, prevId: null, nextId: 'B' });
    expect(walk(month, 'owner', null, 'K')).toEqual({ index: 12, total: WHOLE.length, prevId: 'N', nextId: 'M' });
  });

  it('"lines" and "intake" match no row: the whole month', () => {
    expect(walk(month, 'owner', 'lines', 'J')).toEqual({ index: 9, total: WHOLE.length, prevId: 'I', nextId: 'L' });
    expect(walk(month, 'owner', 'intake', 'M')).toEqual({ index: 13, total: WHOLE.length, prevId: 'K', nextId: null });
  });

  it('an invoice that is not in the month stands nowhere', () => {
    expect(walk(month, 'owner', 'review', 'nope')).toEqual({ index: -1, total: WHOLE.length, prevId: null, nextId: null });
    expect(walk([], 'owner', null, 'A')).toEqual({ index: -1, total: 0, prevId: null, nextId: null });
  });
});

describe('a page included in another invoice (G-09): no place, drawn nowhere, never walked', () => {
  // The server sends `place: null` for it and counts it in no place (holding.ts PLACE_IDS).
  const included = (): PlaceRowInput => ({
    id: 'O',
    place: null,
    tab: 'included',
    state: 'included',
    invoiceDate: new Date('2026-10-25T00:00:00+03:00'),
    holding: null,
    hasAllocation: false,
    allocationMissing: false,
    pageQuestionOpen: false,
  });

  it('is in no view: not the whole month, no place id, no old tab id (not even "noAllocation")', () => {
    const row = included();
    expect(inView(row, null)).toBe(false);
    for (const id of PLACE_IDS) expect(inView(row, id), id).toBe(false);
    for (const v of OLD_VIEWS) expect(inView(row, v), v).toBe(false);
  });

  it('is never a stop of the walk and never counted in it, from any view; from it, there is nowhere to go', () => {
    const rows = [included(), ...monthFor('owner')];
    expect(walk(rows, 'owner', null, 'K')).toEqual(walk(monthFor('owner'), 'owner', null, 'K'));
    expect(walk(rows, 'owner', 'noAllocation', 'F')).toEqual({ index: 1, total: 5, prevId: 'E', nextId: 'I' });
    expect(walk(rows, 'owner', 'ok', 'O')).toEqual({ index: -1, total: 14, prevId: null, nextId: null });
  });

  it('but a recorded credit note is its own paper: the whole month lists it, no place or walk does', () => {
    const row = { ...included(), notPurchase: true, creditNote: 'recorded' } as const;
    expect(inView(row, null)).toBe(true);
    for (const v of [...PLACE_IDS, ...OLD_VIEWS]) expect(inView(row, v), v).toBe(false);
    expect(walk([row, ...monthFor('owner')], 'owner', null, 'K')).toEqual(walk(monthFor('owner'), 'owner', null, 'K'));
    // One that waits is in its place, and lacks no allocation number.
    const waiting = { ...row, place: 'wait', tab: 'awaiting', state: 'awaiting_link', creditNote: 'waiting' } as const;
    expect([null, 'awaiting', 'noAllocation'].map((v) => inView(waiting, v as never))).toEqual([true, true, false]);
  });

  it('comes last if a list orders it anyway; it has no place name and no dot', () => {
    for (const viewer of ROLES) {
      const rows = [included(), ...monthFor(viewer)];
      expect(ids(orderRows(rows, viewer)).at(-1), viewer).toBe('O');
      expect(ids(orderRows(rows, viewer)).slice(0, -1), viewer).toEqual(ids(orderRows(monthFor(viewer), viewer)));
      expect(placeName(null, viewer, 'he'), viewer).toBe('');
    }
    expect(roleOfPlace(null)).toBeNull();
    expect(placeDot({ id: null, count: 1, worstSeverity: 'block' })).toBeNull();
  });
});

// ───────────────────────────────────────────────────────────────────────────────
// The order of gaps (the server's `byUrgency`), and the first gap to decide.
// ───────────────────────────────────────────────────────────────────────────────

type GapRow = Pick<QueueRow, 'id' | 'severity' | 'since' | 'createdAt' | 'waitingOn'>;
const gapRow = (id: string, severity: GapRow['severity'], since: string, createdAt: string, waitingOn: GapRow['waitingOn'] = 'owner'): GapRow => ({
  id,
  severity,
  since: new Date(since),
  createdAt: new Date(createdAt),
  waitingOn,
});

describe('the order of gaps', () => {
  it('blocking before warning before info, then the longest wait, then the oldest row, then the id', () => {
    const rows = [
      gapRow('w1', 'warn', '2026-10-10T08:00:00Z', '2026-10-10T08:00:00Z'),
      gapRow('i1', 'info', '2026-10-01T08:00:00Z', '2026-10-01T08:00:00Z'),
      gapRow('b2', 'block', '2026-10-21T08:00:00Z', '2026-10-21T08:00:00Z'),
      gapRow('b1', 'block', '2026-10-15T08:00:00Z', '2026-10-15T08:00:00Z'),
      // Passed on later than b1 was created, from a row created earlier: the wait wins.
      gapRow('b3', 'block', '2026-10-18T08:00:00Z', '2026-10-05T08:00:00Z'),
      gapRow('b5', 'block', '2026-10-15T08:00:00Z', '2026-10-14T08:00:00Z'),
      gapRow('b4', 'block', '2026-10-15T08:00:00Z', '2026-10-14T08:00:00Z'),
    ];
    expect(ids([...rows].sort(compareGaps))).toEqual(['b4', 'b5', 'b1', 'b3', 'b2', 'w1', 'i1']);
    expect(compareGaps(rows[0]!, rows[0]!)).toBe(0);
  });

  it('the viewer’s own routing first; a row with no routed role is nobody’s own', () => {
    const rows = [
      gapRow('o1', 'block', '2026-10-15T08:00:00Z', '2026-10-15T08:00:00Z', 'owner'),
      gapRow('m2', 'warn', '2026-10-20T08:00:00Z', '2026-10-20T08:00:00Z', 'manager'),
      gapRow('u1', 'block', '2026-10-01T08:00:00Z', '2026-10-01T08:00:00Z', 'unrouted'),
      gapRow('m1', 'warn', '2026-10-19T08:00:00Z', '2026-10-19T08:00:00Z', 'manager'),
      gapRow('k1', 'block', '2026-10-22T08:00:00Z', '2026-10-22T08:00:00Z', 'bookkeeper'),
    ];
    expect(ids(orderGaps(rows, 'manager'))).toEqual(['m1', 'm2', 'u1', 'o1', 'k1']);
    expect(ids(orderGaps(rows, 'owner'))).toEqual(['o1', 'u1', 'k1', 'm1', 'm2']);
    expect(ids(orderGaps(rows, 'bookkeeper'))).toEqual(['k1', 'u1', 'o1', 'm1', 'm2']);
    expect(ids(rows)).toEqual(['o1', 'm2', 'u1', 'm1', 'k1']);
  });
});

describe('the first gap to decide (the list’s "להחלטה")', () => {
  it('own first, blocking before warning, the longest wait first', () => {
    expect(firstToDecide(monthFor('owner'), 'owner')).toEqual({ invoiceId: 'A', gapId: 'gA' });
    expect(firstToDecide(monthFor('manager'), 'manager')).toEqual({ invoiceId: 'D', gapId: 'gD' });
    expect(firstToDecide(monthFor('bookkeeper'), 'bookkeeper')).toEqual({ invoiceId: 'E', gapId: 'gE' });
  });

  it('the owner with no gap of its own decides another role’s, blocking first', () => {
    const month = monthFor('owner').filter((r) => r.place !== 'r-owner');
    expect(firstToDecide(month, 'owner')).toEqual({ invoiceId: 'E', gapId: 'gE' });
  });

  it('null when the viewer may decide none', () => {
    const month = monthFor('bookkeeper').filter((r) => r.id !== 'E');
    expect(firstToDecide(month, 'bookkeeper')).toBeNull();
    expect(firstToDecide([], 'owner')).toBeNull();
  });

  it('links to `decideGapId`, never to the leading gap', () => {
    // The manager on an invoice with a blocking gap at the owner and a warning of the manager's:
    // `mine` is true and `decideGapId` is the warning.
    const base = monthFor('manager')[0]!;
    const x: PlaceRowInput = {
      ...base,
      id: 'X',
      place: 'r-manager',
      holding: {
        ...base.holding!,
        role: 'manager',
        mine: true,
        canAct: true,
        severity: 'warn',
        worstSeverity: 'block',
        leadingGapId: 'gX-warn',
        decideGapId: 'gX-warn',
        openCount: 2,
      },
    };
    // An invoice whose leading gap is the owner's and whose decidable gap has no routed role.
    const z: PlaceRowInput = {
      ...base,
      id: 'Z',
      holding: { ...base.holding!, mine: false, canAct: true, leadingGapId: 'gZ-owner', decideGapId: 'gZ-unrouted', openCount: 2 },
    };
    expect(firstToDecide([z, x], 'manager')).toEqual({ invoiceId: 'X', gapId: 'gX-warn' });
    expect(firstToDecide([z], 'manager')).toEqual({ invoiceId: 'Z', gapId: 'gZ-unrouted' });
  });

  it('a row that says it may act with no gap to link to is skipped', () => {
    const base = monthFor('owner')[0]!;
    const broken: PlaceRowInput = { ...base, id: 'Q', holding: { ...base.holding!, canAct: true, decideGapId: null } };
    expect(firstToDecide([broken], 'owner')).toBeNull();
  });

  it('an invoice with a page waiting in the inbox is skipped (G-09: the server refuses its decisions), the next one is first', () => {
    const month = monthFor('owner');
    const held = month.map((r) => (r.id === 'A' ? { ...r, pageQuestionOpen: true } : r));
    // A stays the owner's and may still be passed on (`canAct` is the role's), but "להחלטה" goes to B.
    expect(held.find((r) => r.id === 'A')!.holding).toMatchObject({ canAct: true, decideGapId: 'gA' });
    expect(firstToDecide(held, 'owner')).toEqual({ invoiceId: 'B', gapId: 'gB' });
    expect(firstToDecide(held.filter((r) => r.id === 'A'), 'owner')).toBeNull();
  });
});
