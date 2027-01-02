import type { GapRole, GapSeverity, Holding, InvoiceHoldingEntry } from '@/lib/invoices/types';
import type { HoldReason, PayRunRow } from '../model';

export type PayRunClaimLine = PayRunRow['claims'][number];

/** A claim line as `payRun.list` returns it (a credit when decided, pending while open or escalated). */
export function claim(p: Partial<PayRunClaimLine> & { amount: number; basis: PayRunClaimLine['basis'] }): PayRunClaimLine {
  return {
    discrepancyId: `d-${(seq += 1)}`,
    type: 'PRICE_HIGHER',
    resolutionStatus: 'accepted',
    productName: null,
    productNameEn: null,
    lineDescription: null,
    lineDescriptionEn: null,
    ...p,
  } as PayRunClaimLine;
}

/**
 * Typed builders for the pay run's unit tests: a `payRun.list` row and an `invoices.holding`
 * entry, with the demo restaurant's figures of 25.10.2026 (the reference, mock-up 4).
 */

export const DEMO_NOW = new Date('2026-10-25T09:00:00Z');
export const TZ = 'Asia/Jerusalem';

let seq = 0;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function row(p: Partial<PayRunRow> & { number: string; total: number; due?: string | null; holds?: HoldReason[] }): PayRunRow {
  seq += 1;
  const holds = p.holds ?? [];
  const { number, total, due, ...rest } = p;
  return {
    invoiceId: uuid(seq),
    invoiceNumber: number,
    invoiceDate: '2026-10-15T10:00:00.000Z',
    status: holds.length ? 'hold' : 'pay',
    pendingLink: holds.some((h) => h.kind === 'pending_link'),
    awaitingCount: false,
    awaitingQuestion: false,
    awaitingReview: false,
    duplicate: holds.some((h) => h.kind === 'duplicate'),
    openPageQuestion: holds.some((h) => h.kind === 'page_question'),
    paidWith: holds.find((h): h is Extract<HoldReason, { kind: 'included_in' }> => h.kind === 'included_in')?.invoiceId ?? null,
    duplicateIls: 0,
    totalInclVat: total,
    totalExclVat: Math.round((total / 1.18) * 100) / 100,
    pendingIls: 0,
    creditIls: 0,
    claims: [],
    invoiceStatus: 'matched',
    supplierKey: 's-1',
    supplierName: 'ספק',
    supplierNameEn: 'Supplier',
    dueDate: due === undefined ? '2026-11-20' : due,
    dueSource: due === null ? 'unknown' : 'agreed',
    bucket: due === null ? 'unknown' : 'later',
    daysToDue: due === null ? null : 26,
    exceedsLawLimit: false,
    termsCheck: { verdict: 'unknown', agreedDue: null, printedDue: null, printedSource: null },
    holds,
    selectable: holds.length === 0,
    ownerOnly: false,
    noAmount: false,
    canMark: holds.length === 0,
    ...rest,
  } as PayRunRow;
}

/** A decision hold as `payRun.list` returns it (its own role and days are never read). */
export const decisionHold = (dispute = 0, of = 0): HoldReason => ({
  kind: 'decision',
  waitingFor: 'manager',
  days: 99,
  disputeIls: dispute,
  ofIls: of,
  canAct: false,
});

export function holding(p: {
  role: GapRole;
  viewer: GapRole;
  since: string;
  severity?: GapSeverity;
  excl?: number;
  incl?: number;
  vat?: number;
  count?: number;
  /** The viewer may decide (owner: any gap; others: their own routing). Default by the role rule. */
  canAct?: boolean;
  kind?: Holding['reason']['kind'];
  /** The reason's proven numbers (the price phrase's percent, the medium band). */
  blockPricePercent?: number;
  bandAgorot?: { min: number; max: number };
  gapId?: string;
}): Holding {
  const canAct = p.canAct ?? (p.viewer === 'owner' || p.viewer === p.role);
  const gapId = p.gapId ?? uuid(9000 + (seq += 1));
  return {
    role: p.role,
    routed: true,
    mine: p.role === p.viewer,
    canAct,
    since: new Date(p.since),
    leadingGapId: gapId,
    decideGapId: canAct ? gapId : null,
    severity: p.severity ?? 'warn',
    worstSeverity: p.severity ?? 'warn',
    openCount: p.count ?? 1,
    openAgorot: { excl: p.excl ?? 0, incl: p.incl ?? 0, vat: p.vat ?? 0 },
    reason: { ruleId: null, kind: p.kind ?? 'other', blockPricePercent: p.blockPricePercent ?? null, bandAgorot: p.bandAgorot ?? null },
    passedOn: null,
  } as Holding;
}

export function entry(r: PayRunRow, h: Holding | null, p: Partial<InvoiceHoldingEntry> = {}): InvoiceHoldingEntry {
  return {
    invoiceId: r.invoiceId,
    holding: h,
    lastDecision: null,
    consolidated: false,
    timeZone: TZ,
    pageQuestionOpen: false,
    ...p,
  } as InvoiceHoldingEntry;
}

/**
 * The demo restaurant on 25.10.2026 as the reference draws it, for one viewer: 8 payable
 * (₪5,901.02), 7 held (₪21,115.45): the owner's two blocking gaps, the manager's two warnings,
 * two invoices waiting to be linked (one consolidated) and one missing its allocation number.
 */
export function demo(viewer: GapRole) {
  const sh24121 = row({ number: 'SH-24121', total: 833.58, due: '2026-11-14', holds: [decisionHold(38.7, 833.58)] });
  const st24108 = row({ number: 'ST-24108', total: 2787.92, due: '2026-11-20', holds: [decisionHold(104.8, 2787.92)] });
  const hk24108 = row({ number: 'HK-24108', total: 4513.15, due: '2026-11-18', holds: [decisionHold(100, 4513.15)] });
  const mf24108 = row({ number: 'MF-24108', total: 2014.28, due: '2026-11-19', holds: [decisionHold(52.5, 2014.28)] });
  const gdm = row({ number: 'GD-M-202609', total: 2340.18, due: '2026-10-31', holds: [{ kind: 'pending_link' }] });
  const brr = row({ number: 'BR-R-24123', total: 1263.14, due: '2026-11-23', holds: [{ kind: 'pending_link' }] });
  const mf24950 = row({ number: 'MF-24950', total: 7363.2, due: '2026-10-28', holds: [{ kind: 'missing_allocation', vatIls: 1123.2 }] });
  const payable = [
    row({ number: 'BR-24121', total: 596.18, due: '2026-11-14' }),
    row({ number: 'SH-24122', total: 855.06, due: '2026-11-17' }),
    row({ number: 'BR-24122', total: 602.15, due: '2026-11-17' }),
    row({ number: 'AC-24102', total: 253.15, due: '2026-11-18' }),
    row({ number: 'FS-24104', total: 1142.22, due: '2026-11-18' }),
    row({ number: 'SH-24123', total: 881.6, due: '2026-11-19' }),
    row({ number: 'QD-24104', total: 700.57, due: '2026-11-21' }),
    row({ number: 'SH-24124', total: 870.09, due: '2026-11-21' }),
  ];
  const rows = [mf24950, gdm, ...payable.slice(0, 1), sh24121, ...payable.slice(1, 3), hk24108, ...payable.slice(3, 6), mf24108, st24108, ...payable.slice(6), brr];
  const entries = new Map<string, InvoiceHoldingEntry>([
    [sh24121.invoiceId, entry(sh24121, holding({ role: 'owner', viewer, since: '2026-10-15T08:00:00Z', severity: 'block', excl: 3870, kind: 'billed_over_received' }))],
    [st24108.invoiceId, entry(st24108, holding({ role: 'owner', viewer, since: '2026-10-21T08:00:00Z', severity: 'block', excl: 10480, kind: 'price_rise', blockPricePercent: 0.1 }))],
    [hk24108.invoiceId, entry(hk24108, holding({ role: 'manager', viewer, since: '2026-10-19T08:00:00Z', excl: 10000, kind: 'medium', bandAgorot: { min: 5000, max: 30000 } }))],
    [mf24108.invoiceId, entry(mf24108, holding({ role: 'manager', viewer, since: '2026-10-20T08:00:00Z', excl: 5250, kind: 'medium', bandAgorot: { min: 5000, max: 30000 } }))],
    [gdm.invoiceId, entry(gdm, null, { consolidated: true })],
    [brr.invoiceId, entry(brr, null)],
    [mf24950.invoiceId, entry(mf24950, null)],
    ...payable.map((p) => [p.invoiceId, entry(p, null)] as const),
  ]);
  return { rows, entries, ids: { sh24121, st24108, hk24108, mf24108, gdm, brr, mf24950 }, payable };
}
