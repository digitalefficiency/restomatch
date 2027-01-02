import type { Locale } from '@/lib/i18n/config';
import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator, type Translator } from '@/lib/i18n/translate';
import type { GapRole, GapSeverity, InvoiceListRow, InvoiceState, PlaceId, PlaceSummary, QueueRow } from './types';
import { withWhom } from './words';

/**
 * INV-00 · the places of an invoice in the month (SPEC §3.4), their order for the viewer, the
 * aliases of the old `view` tab ids, the order of rows, and the list the keys `[` and `]`
 * walk. One module, used by the invoices list and by the invoice screen. The place of each
 * row and the sums of each place come from the server (`invoices.list` rows' `place`, its
 * `places[]`); this module only orders and resolves them. Pure.
 */

/** Every place id, in the server's order (`packages/api/src/invoices/holding.ts` PLACE_IDS). */
export const PLACE_IDS = [
  'r-owner',
  'r-manager',
  'r-bookkeeper',
  'wait',
  'dup',
  'alloc',
  'ok',
  'paid',
] as const satisfies ReadonlyArray<PlaceId>;
// Compile-time parity with the server's union: a new place id fails here until it is listed.
type MissingPlace = Exclude<PlaceId, (typeof PLACE_IDS)[number]>;
const placesComplete: MissingPlace extends never ? true : never = true;
void placesComplete;

/** Today's register tab ids, still accepted in `?view=` (old links keep working). */
export const OLD_VIEWS = ['review', 'lines', 'awaiting', 'matched', 'held', 'paid', 'noAllocation', 'intake'] as const;
export type OldView = (typeof OLD_VIEWS)[number];

/** What `?view=` may hold: a place id or an old tab id. */
export type ViewParam = PlaceId | OldView;

/** The role place of a role: 'r-owner', 'r-manager', 'r-bookkeeper'. */
export function rolePlace(role: GapRole): PlaceId {
  return `r-${role}`;
}

/** The role of a role place, or null for any other place or for no place (an `included` page). */
export function roleOfPlace(id: PlaceId | null): GapRole | null {
  return id === 'r-owner' ? 'owner' : id === 'r-manager' ? 'manager' : id === 'r-bookkeeper' ? 'bookkeeper' : null;
}

const OTHER_ROLES: Readonly<Record<GapRole, readonly GapRole[]>> = {
  owner: ['manager', 'bookkeeper'],
  manager: ['owner', 'bookkeeper'],
  bookkeeper: ['owner', 'manager'],
};

/**
 * The order of the places for the viewer: the viewer's own ("אצלכם"); the other roles'
 * (owner, manager, bookkeeper); waiting; the held duplicate's; missing an allocation number;
 * no open gap; paid.
 */
export function placeOrder(viewer: GapRole): PlaceId[] {
  return [
    rolePlace(viewer),
    ...OTHER_ROLES[viewer].map(rolePlace),
    'wait',
    'dup',
    'alloc',
    'ok',
    'paid',
  ];
}

/**
 * The places a screen draws, in the viewer's order: only a place that holds an invoice (SPEC
 * §3.4: a role's card, "כפולה אפשרית", "חסר מספר הקצאה", and "שולמו" only when the month has a
 * paid invoice). "כל החודש" is the screen's own card, always drawn.
 */
export function placesToDraw(places: readonly PlaceSummary[], viewer: GapRole): PlaceSummary[] {
  const byId = new Map(places.map((p) => [p.id, p]));
  return placeOrder(viewer)
    .map((id) => byId.get(id))
    .filter((p): p is PlaceSummary => p !== undefined && p.count > 0);
}

type InvoicesT = Translator<(typeof invoices)['he']>;
const translators = new Map<Locale, InvoicesT>();
function tr(locale: Locale): InvoicesT {
  let t = translators.get(locale);
  if (!t) {
    t = createTranslator(locale, invoices);
    translators.set(locale, t);
  }
  return t;
}

/**
 * A place's name (SPEC §3.4): a role place through `withWhom` ("אצלכם" for the viewer's own,
 * "אצל הבעלים", …), the others "ממתינות לשיוך", "כפולה אפשרית" (the frozen
 * `state.held_duplicate`), "חסר מספר הקצאה", "בלי פער פתוח", "שולמו"; '' for no place.
 */
export function placeName(id: PlaceId | null, viewer: GapRole, locale: Locale): string {
  const who = (role: GapRole) => withWhom({ role, mine: role === viewer }, locale);
  // No place (an `included` page, G-09): no name; the screens draw it in no place.
  if (id == null) return '';
  switch (id) {
    case 'r-owner':
      return who('owner');
    case 'r-manager':
      return who('manager');
    case 'r-bookkeeper':
      return who('bookkeeper');
    case 'wait':
      return tr(locale)('gap.place.wait');
    case 'dup':
      return tr(locale)('state.held_duplicate');
    case 'alloc':
      return tr(locale)('gap.place.alloc');
    case 'ok':
      return tr(locale)('gap.place.ok');
    case 'paid':
      return tr(locale)('gap.place.paid');
    default: {
      const unnamed: never = id;
      void unnamed;
      return '';
    }
  }
}

/** The dot before a place's name: red when one of its gaps blocks payment, amber when it waits for a person, else none. */
export function placeDot(
  place: Pick<PlaceSummary, 'worstSeverity' | 'count'> & { id: PlaceId | null },
): Exclude<GapSeverity, 'info'> | null {
  if (place.id == null || !(place.count > 0)) return null;
  switch (place.id) {
    case 'r-owner':
    case 'r-manager':
    case 'r-bookkeeper':
      // A role's place holds open gaps: it waits for a person.
      return place.worstSeverity === 'block' ? 'block' : 'warn';
    case 'alloc':
      // It waits for an action: asking the supplier for the number.
      return 'warn';
    case 'wait':
    case 'dup':
    case 'ok':
    case 'paid':
      // Waiting for a document is never a warning; a held copy, a clear and a paid invoice wait for nobody.
      return null;
    default: {
      const undotted: never = place.id;
      void undotted;
      return null;
    }
  }
}

/** `?view=` as a place id or an old tab id; anything else is null (the whole month). */
export function parseView(view: string | null | undefined): ViewParam | null {
  if (!view) return null;
  return (PLACE_IDS as readonly string[]).includes(view) || (OLD_VIEWS as readonly string[]).includes(view)
    ? (view as ViewParam)
    : null;
}

const isPlaceId = (view: ViewParam): view is PlaceId => (PLACE_IDS as readonly string[]).includes(view);

/** The places each old tab id covered (its pressed cards); `noAllocation`, `lines` and `intake` press none. */
const OLD_VIEW_PLACES: Readonly<Record<OldView, readonly PlaceId[]>> = {
  review: ['r-owner', 'r-manager', 'r-bookkeeper'],
  awaiting: ['wait'],
  matched: ['alloc', 'ok'],
  held: ['dup'],
  paid: ['paid'],
  noAllocation: [],
  lines: [],
  intake: [],
};

/**
 * The place cards a view stands for (the pressed cards); null = the whole month. An old tab id
 * resolves to the places it covered (`review` → the role places, `awaiting` → `wait`,
 * `matched` → `ok` and `alloc`, `held` → `dup`, `paid` → `paid`); `noAllocation`, `lines` and
 * `intake` stand for no card (see `inView`).
 */
export function viewPlaces(view: ViewParam | null): PlaceId[] | null {
  if (view == null) return null;
  if (isPlaceId(view)) return [view];
  return [...OLD_VIEW_PLACES[view]];
}

/** What a row needs for the views and the order. */
export type PlaceRowInput = Pick<
  InvoiceListRow,
  'id' | 'place' | 'tab' | 'state' | 'invoiceDate' | 'holding' | 'hasAllocation' | 'allocationMissing' | 'pageQuestionOpen'
> &
  Partial<Pick<InvoiceListRow, 'notPurchase' | 'creditNote' | 'deliveryNoteRecorded'>>;

/**
 * Is the row in the view? A row with no place (an `included` page, G-09: its ₪ is its carrier's)
 * is in none, the whole month included, as main's register draws it in no tab (the lead's
 * decision of 06.12.2026). Otherwise the whole month (null) holds every row; a place id matches
 * its place; an old tab id keeps the set it had: `review`, `awaiting`, `matched`, `held` and
 * `paid` their places (`viewPlaces`); `noAllocation` its old set, every invoice with no number
 * that is not being read (`!hasAllocation && state !== 'in_ocr'`, the set `counts.noAllocation`
 * counts, which leaves an included page out too); `lines` and `intake` match no list row, so
 * `walk` falls back to the whole month. A credit note whose credit is recorded, and a delivery note recorded on its receipt, have no place either, but
 * nobody else carries its paper: the whole month lists it, so it can be opened.
 */
export function inView(row: PlaceRowInput, view: ViewParam | null): boolean {
  if (row.place == null) return view == null && (row.creditNote === 'recorded' || row.deliveryNoteRecorded === true);
  if (view == null) return true;
  if (isPlaceId(view)) return row.place === view;
  switch (view) {
    case 'noAllocation':
      return !row.hasAllocation && row.state !== 'in_ocr' && !row.notPurchase;
    case 'lines':
    case 'intake':
      return false;
    default:
      return OLD_VIEW_PLACES[view].includes(row.place);
  }
}

/** block < warn < info, as the server's `byUrgency` (`invoices/holding.ts`); anything else last. */
const SEVERITY_RANK: Readonly<Record<string, number>> = { block: 0, warn: 1, info: 2 };
const sevRank = (s: string | null | undefined): number => (s != null ? (SEVERITY_RANK[s] ?? 3) : 3);

const ms = (d: Date | string | null | undefined): number | null => {
  if (d == null) return null;
  const t = (d instanceof Date ? d : new Date(d)).getTime();
  return Number.isFinite(t) ? t : null;
};
/** Earlier first; a missing time last. */
const earlierFirst = (a: Date | string | null | undefined, b: Date | string | null | undefined): number => {
  const x = ms(a);
  const y = ms(b);
  if (x === y) return 0;
  if (x == null) return 1;
  if (y == null) return -1;
  return x - y;
};
/** Newest first; a missing time last. */
const newestFirst = (a: Date | string | null | undefined, b: Date | string | null | undefined): number => {
  const x = ms(a);
  const y = ms(b);
  if (x === y) return 0;
  if (x == null) return 1;
  if (y == null) return -1;
  return y - x;
};
const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The group of a row in the list's order for `viewer` (0 = the viewer's own gaps). A row with no
 * place (an `included` page, G-09) comes last; the views and the walk never show it anyway.
 */
function rowGroup(row: PlaceRowInput, viewer: GapRole): number {
  if (row.place == null) return 7;
  const role = roleOfPlace(row.place);
  if (role) return role === viewer ? 0 : 1;
  switch (row.place) {
    case 'wait':
      return 2;
    case 'dup':
      return 3;
    case 'alloc':
      return 4;
    case 'ok':
      return 5;
    case 'paid':
      return 6;
    default:
      return 7;
  }
}

/**
 * The order of rows (not a sort the person picks): the viewer's gaps, then others' (blocking
 * before warning, the longest wait first); then waiting; then a copy held as a duplicate; then
 * missing an allocation number; then no open gap; then paid; then a row with no place yet (an
 * `included` page); newest first inside each.
 */
export function orderRows<R extends PlaceRowInput>(rows: readonly R[], viewer: GapRole): R[] {
  return [...rows].sort((a, b) => {
    const ga = rowGroup(a, viewer);
    const gb = rowGroup(b, viewer);
    if (ga !== gb) return ga - gb;
    if (ga <= 1) {
      // The leading gap's own level and wait (`holding.severity`, `holding.since`).
      const s = sevRank(a.holding?.severity) - sevRank(b.holding?.severity);
      if (s !== 0) return s;
      const w = earlierFirst(a.holding?.since, b.holding?.since);
      if (w !== 0) return w;
    }
    return newestFirst(a.invoiceDate, b.invoiceDate) || byId(a.id, b.id);
  });
}

/**
 * The order of gaps (the invoice screen's cards, the desk's rows inside a group): the viewer's
 * own routing first (`waitingOn` equal to the viewer's role), then blocking before warning,
 * then the longest wait (`since`), then the oldest row, then the id: the server's `byUrgency`
 * (`packages/api/src/invoices/holding.ts`), so the first card is the server's leading gap.
 */
export function compareGaps(
  a: Pick<QueueRow, 'id' | 'severity' | 'since' | 'createdAt'>,
  b: Pick<QueueRow, 'id' | 'severity' | 'since' | 'createdAt'>,
): number {
  return (
    sevRank(a.severity) - sevRank(b.severity) ||
    earlierFirst(a.since, b.since) ||
    earlierFirst(a.createdAt, b.createdAt) ||
    byId(a.id, b.id)
  );
}

/** Gaps in the shared order for `viewer` (own routing first, then `compareGaps`). */
export function orderGaps<R extends Pick<QueueRow, 'id' | 'severity' | 'since' | 'createdAt' | 'waitingOn'>>(
  rows: readonly R[],
  viewer: GapRole,
): R[] {
  const own = (r: R) => (r.waitingOn === viewer ? 0 : 1);
  return [...rows].sort((a, b) => own(a) - own(b) || compareGaps(a, b));
}

/**
 * The first gap the viewer may decide across the given rows (the list's "להחלטה"): rows whose
 * `holding.canAct`, own routing first, then the leading gap's level and wait; its
 * `holding.decideGapId`. An invoice with a page waiting in the inbox (`pageQuestionOpen`, G-09)
 * is skipped: the server refuses its decisions until the page is answered. Null when the viewer
 * may decide none.
 */
export function firstToDecide(rows: readonly PlaceRowInput[], viewer: GapRole): { invoiceId: string; gapId: string } | null {
  // Each row's `holding` is already the viewer's (`mine`, `canAct` and `decideGapId` are the
  // server's, computed for the caller), so `viewer` adds nothing the rows do not say.
  void viewer;
  const candidates = rows.flatMap((row) => {
    const h = row.holding;
    return h && h.canAct && h.decideGapId != null && !row.pageQuestionOpen ? [{ invoiceId: row.id, gapId: h.decideGapId, h }] : [];
  });
  candidates.sort(
    (a, b) =>
      Number(b.h.mine) - Number(a.h.mine) ||
      sevRank(a.h.severity) - sevRank(b.h.severity) ||
      earlierFirst(a.h.since, b.h.since) ||
      byId(a.gapId, b.gapId) ||
      byId(a.invoiceId, b.invoiceId),
  );
  const first = candidates[0];
  return first ? { invoiceId: first.invoiceId, gapId: first.gapId } : null;
}

/** Where an invoice stands among the rows the keys walk, and its neighbours. */
export interface WalkPosition {
  /** 0-based index of the current invoice in the walked list, or -1. */
  index: number;
  /** How many invoices the keys walk. */
  total: number;
  prevId: string | null;
  nextId: string | null;
}

/**
 * The list `[` and `]` walk on the invoice screen: the rows of the view the person came from,
 * in the list's order; the whole month when the current invoice is not in that view. A row with
 * no place (an `included` page) is never a stop and never counted.
 */
export function walk(rows: readonly PlaceRowInput[], viewer: GapRole, view: ViewParam | null, currentId: string): WalkPosition {
  const placed = rows.filter((r) => r.place != null);
  const inThisView = orderRows(
    placed.filter((r) => inView(r, view)),
    viewer,
  );
  const list = inThisView.some((r) => r.id === currentId) ? inThisView : orderRows(placed, viewer);
  const index = list.findIndex((r) => r.id === currentId);
  return {
    index,
    total: list.length,
    prevId: index > 0 ? (list[index - 1]?.id ?? null) : null,
    nextId: index >= 0 ? (list[index + 1]?.id ?? null) : null,
  };
}

/**
 * The states a place can hold (documentation, and a check in the tests). A role place holds any
 * state but paid and the waiting ones: an open gap of the desk's row set stays with its role
 * even when the canonical state does not count it as a leak. No place holds `included` (G-09):
 * it has no place (the row's `place` is null), by the lead's decision of 06.12.2026.
 */
export const PLACE_STATES: Readonly<Record<PlaceId, readonly InvoiceState[]>> = {
  'r-owner': ['flagged_open', 'held_duplicate', 'clean', 'claim_open', 'approved'],
  'r-manager': ['flagged_open', 'held_duplicate', 'clean', 'claim_open', 'approved'],
  'r-bookkeeper': ['flagged_open', 'held_duplicate', 'clean', 'claim_open', 'approved'],
  wait: ['in_ocr', 'awaiting_count', 'awaiting_link'],
  dup: ['held_duplicate'],
  alloc: ['clean', 'claim_open', 'approved'],
  ok: ['clean', 'claim_open', 'approved'],
  paid: ['paid'],
};
