import type {
  AgorotByBasis,
  DecisionRecord,
  GapRole,
  Holding,
  InvoiceState,
  MonthOpenGaps,
  PlaceId,
  PlaceSummary,
} from '@/lib/invoices/types';
import type { RegisterRow, RowContext } from '../model';

/**
 * Builders for this folder's tests: whole server shapes with calm defaults, so a test writes only
 * what it is about. Every name and number is made up. `NOW` is the clock of every case.
 */

export const NOW = new Date('2026-12-31T07:30:00Z');
export const TIME_ZONE = 'Asia/Jerusalem';

/** `days` whole days before NOW, at the same hour. */
export const daysAgo = (days: number): Date => new Date(NOW.getTime() - days * 86_400_000);

export const agorot = (part: Partial<AgorotByBasis> = {}): AgorotByBasis => ({ excl: 0, incl: 0, vat: 0, ...part });

export function context(over: Partial<RowContext> = {}): RowContext {
  return { viewer: 'owner', now: NOW, timeZone: TIME_ZONE, locale: 'he', unread: {}, ...over };
}

/** An open gap of ₪100.00 before VAT with the owner, for the owner: blocking, ten days. */
export function makeHolding(over: Partial<Holding> = {}): Holding {
  const severity = over.severity ?? 'block';
  return {
    role: 'owner',
    shared: false,
    routed: true,
    mine: true,
    since: daysAgo(10),
    leadingGapId: 'gap-1',
    decideGapId: 'gap-1',
    severity,
    worstSeverity: severity,
    openCount: 1,
    openAgorot: agorot({ excl: 10_000 }),
    reason: { ruleId: 'severity-block', kind: 'blocking', blockPricePercent: null, bandAgorot: null },
    passedOn: null,
    ...over,
    canAct: over.canAct ?? (over.decideGapId === undefined || over.decideGapId !== null),
  };
}

/** "נוסף לבקשת הזיכוי", decided today by the owner. */
export function makeDecision(over: Partial<DecisionRecord> = {}): DecisionRecord {
  return {
    gapId: 'gap-1',
    result: 'credit',
    at: NOW,
    role: 'owner',
    inPlaceOf: null,
    amountAgorot: 10_000,
    basis: 'excl',
    reasonCode: null,
    reasonText: null,
    byYou: false,
    ...over,
  };
}

let serial = 0;

/** A clean invoice of ₪1,180.00 incl. VAT with no gap: "תקינה", in the place `ok`. */
export function makeRow(over: Partial<RegisterRow> = {}): RegisterRow {
  serial += 1;
  const id = over.id ?? `invoice-${serial}`;
  return {
    id,
    invoiceNumber: `T-${1000 + serial}`,
    invoiceDate: daysAgo(5),
    dueDate: null,
    supplierId: 'supplier-a',
    supplierName: 'ספק א',
    totalInclVatAgorot: 118_000,
    gapAgorot: 0,
    state: 'clean',
    tab: 'matched',
    hasAllocation: true,
    allocationNumber: '123456789',
    allocationRequired: false,
    consolidated: false,
    holding: null,
    lastDecision: null,
    place: 'ok',
    allocationMissing: false,
    allocationRequestedAt: null,
    payBy: null,
    pageQuestionOpen: false,
    confirmedCopy: false,
    notPurchase: false,
    creditNote: null,
    deliveryNoteRecorded: false,
    ...over,
  };
}

/** The same invoice with an open gap: "פער פתוח", in the place of the role that holds it. */
export function makeOpenRow(holding: Partial<Holding> = {}, over: Partial<RegisterRow> = {}): RegisterRow {
  const held = makeHolding(holding);
  const { excl, incl, vat } = held.openAgorot;
  return makeRow({
    state: 'flagged_open',
    tab: 'review',
    gapAgorot: excl + incl + vat,
    holding: held,
    place: `r-${held.role}`,
    ...over,
  });
}

const NO_STATES: Record<InvoiceState, number> = {
  in_ocr: 0,
  awaiting_count: 0,
  awaiting_link: 0,
  clean: 0,
  flagged_open: 0,
  claim_open: 0,
  held_duplicate: 0,
  included: 0,
  approved: 0,
  paid: 0,
};

/** A place of the month, empty unless said otherwise. */
export function makePlace(
  id: PlaceId,
  over: Partial<Omit<PlaceSummary, 'id' | 'byState'>> & { byState?: Partial<Record<InvoiceState, number>> } = {},
): PlaceSummary {
  const { byState, ...rest } = over;
  return {
    id,
    count: 0,
    openCount: 0,
    totalInclVatAgorot: 0,
    openAgorot: agorot(),
    worstSeverity: null,
    consolidatedCount: 0,
    allocationRequestedCount: 0,
    ...rest,
    byState: { ...NO_STATES, ...byState },
  };
}

const CAN_DECIDE: Readonly<Record<GapRole, readonly GapRole[]>> = {
  owner: ['owner', 'manager', 'bookkeeper'],
  manager: ['manager'],
  bookkeeper: ['bookkeeper'],
};

/** The month's open gaps by the role that decides them; the totals are the sums of the parts. */
export function makeOpen(
  parts: Partial<Record<GapRole, { count: number; agorot?: Partial<AgorotByBasis> }>>,
  viewer: GapRole = 'owner',
): MonthOpenGaps {
  const byRouting = (['owner', 'manager', 'bookkeeper'] as const).flatMap((role) => {
    const part = parts[role];
    if (!part) return [];
    return {
      role,
      count: part.count,
      unroutedCount: 0,
      openAgorot: agorot(part.agorot),
      mine: role === viewer,
      canAct: CAN_DECIDE[viewer].includes(role),
      actCount: CAN_DECIDE[viewer].includes(role) ? part.count : 0,
    };
  });
  const sum = (basis: keyof AgorotByBasis) => byRouting.reduce((n, r) => n + r.openAgorot[basis], 0);
  return {
    count: byRouting.reduce((n, r) => n + r.count, 0),
    openAgorot: { excl: sum('excl'), incl: sum('incl'), vat: sum('vat') },
    byRouting,
  };
}
