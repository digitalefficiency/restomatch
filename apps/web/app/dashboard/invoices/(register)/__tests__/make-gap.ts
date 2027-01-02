import type { DetailFinding, DetailLine, InvoiceDetail, QueueRow } from '@/lib/invoices/types';
import { daysAgo } from './make-row';

/**
 * Builders of what a row's summary reads beside the row itself: one gap of the approvals queue
 * (`approvals.myQueue`) and `invoices.detail`. Whole server shapes with calm defaults; every name
 * and number is made up. The ids agree with `make-row.ts`: the gap of `makeHolding()` is `gap-1`.
 */

/** What no text of a summary may be or hold: empty, a dash, a ₪0, a value that is not there, an unfilled placeholder. */
export const NEVER_PRINTED = /^\s*$|undefined|\bnull\b|NaN|[—{}]|(?<![\d.,])0(?:\.0+)?[\s\u200f]*₪|₪0(?:\.0+)?(?![\d.])/;

/** Billed 12 kg, received 7 kg, ₪20.00 each: a blocking gap of ₪100.00 before VAT, ten days with the owner. */
export function makeGap(over: Partial<QueueRow> = {}): QueueRow {
  const waitingOn = over.waitingOn ?? 'owner';
  const createdAt = over.createdAt ?? daysAgo(10);
  return {
    id: 'gap-1',
    type: 'QTY_OVER',
    severity: 'block',
    resolutionStatus: 'open',
    requiredRole: waitingOn === 'unrouted' ? null : waitingOn,
    deltaAmount: '100.00',
    expectedValue: '7.0000',
    actualValue: '12.0000',
    toleranceUsed: 'billed quantity exceeds received quantity',
    ruleName: null,
    ruleId: 'severity-block',
    productName: 'מוצר א',
    productNameEn: 'Product A',
    supplierName: 'ספק א',
    supplierNameEn: 'Supplier A',
    invoiceNumber: 'T-1001',
    invoiceDueDate: null,
    invoiceStatus: 'matched',
    invoiceDate: daysAgo(12),
    hasScan: false,
    message: null,
    createdAt,
    matchRunId: 'run-1',
    invoiceId: 'invoice-1',
    invoiceLineId: 'line-1',
    lineDescription: 'מוצר א',
    lineDescriptionEn: 'Product A',
    qtyBilled: '12.000',
    billedUnit: 'ק״ג',
    unitPriceBilled: '20.0000',
    lineTotal: '240.00',
    qtyOrdered: '12.000',
    orderedUnit: 'ק״ג',
    unitPriceExpected: '20.0000',
    qtyReceived: '7.000',
    poId: 'order-1',
    poRef: null,
    pageQuestion: false,
    poDate: daysAgo(14),
    claimable: true,
    claimAgorot: 10_000,
    claimed: false,
    canAct: true,
    waitingOn,
    reason: { ruleId: 'severity-block', kind: 'billed_over_received', blockPricePercent: null, bandAgorot: null },
    passedOn: null,
    routing: waitingOn === 'owner' || waitingOn === 'bookkeeper' ? waitingOn : 'manager',
    shared: false,
    since: over.passedOn?.at ?? createdAt,
    claimBasis: 'excl',
    ...over,
  };
}

/** A rule with no approved phrase: the line says with whom and how long, and no "because". */
export const NO_PHRASE: QueueRow['reason'] = { ruleId: 'severity-block', kind: 'blocking', blockPricePercent: null, bandAgorot: null };

/** ₪55.00 in place of ₪50.00 for a kilogram, on 20 kg: a gap of ₪100.00 before VAT, with no worded reason. */
export function makePriceGap(over: Partial<QueueRow> = {}): QueueRow {
  return makeGap({
    type: 'PRICE_HIGHER',
    expectedValue: '50.0000',
    actualValue: '55.0000',
    toleranceUsed: '±2%, ±₪5',
    qtyBilled: '20.000',
    unitPriceBilled: '55.0000',
    lineTotal: '1100.00',
    qtyOrdered: '20.000',
    unitPriceExpected: '50.0000',
    qtyReceived: '20.000',
    reason: NO_PHRASE,
    ...over,
  });
}

/** A gap of the whole invoice sits on no line and no item, and compares with no order. */
export const NO_LINE = {
  invoiceLineId: null,
  productName: null,
  productNameEn: null,
  lineDescription: null,
  lineDescriptionEn: null,
  qtyBilled: null,
  billedUnit: null,
  unitPriceBilled: null,
  lineTotal: null,
  poId: null,
  poDate: null,
  qtyOrdered: null,
  orderedUnit: null,
  unitPriceExpected: null,
  qtyReceived: null,
} as const satisfies Partial<QueueRow>;

/** The VAT of the invoice does not match: ₪17.00 of VAT, on no line. */
export function makeVatGap(over: Partial<QueueRow> = {}): QueueRow {
  return makeGap({
    ...NO_LINE,
    type: 'VAT_MISMATCH',
    expectedValue: '180.0000',
    actualValue: '197.0000',
    toleranceUsed: null,
    deltaAmount: '17.00',
    claimAgorot: 1_700,
    claimBasis: 'vat',
    reason: NO_PHRASE,
    ...over,
  });
}

/** A possible duplicate: its ₪ are the invoice's own total, ₪1,180.00 with VAT. */
export function makeDuplicateGap(over: Partial<QueueRow> = {}): QueueRow {
  return makeGap({
    ...NO_LINE,
    type: 'DUPLICATE_INVOICE',
    expectedValue: null,
    actualValue: null,
    toleranceUsed: null,
    deltaAmount: '1180.00',
    claimAgorot: 118_000,
    claimBasis: 'incl',
    reason: NO_PHRASE,
    ...over,
  });
}

/** An invoice with no order: ₪1,180.00 with VAT, and nothing of it can be claimed. */
export function makeArrivalGap(over: Partial<QueueRow> = {}): QueueRow {
  return makeDuplicateGap({ type: 'UNORDERED_ARRIVAL', claimable: false, claimAgorot: 0, ...over });
}

/** The same gap (`gap-1`) as the invoice's detail lists it, still open. */
export function makeFinding(over: Partial<DetailFinding> = {}): DetailFinding {
  return {
    id: 'gap-1',
    type: 'QTY_OVER',
    severity: 'block',
    resolutionStatus: 'open',
    productName: 'מוצר א',
    orderedUnit: 'ק״ג',
    expected: 7,
    actual: 12,
    expectedSource: 'receipt',
    expectedAt: daysAgo(10),
    deltaAgorot: 10_000,
    basis: 'excl',
    toleranceUsed: 'billed quantity exceeds received quantity',
    routing: 'owner',
    routed: true,
    shared: false,
    reason: { ruleId: 'severity-block', kind: 'billed_over_received', blockPricePercent: null, bandAgorot: null },
    since: daysAgo(10),
    passedOn: null,
    decision: null,
    ...over,
  };
}

/** A line ordered, billed and received alike: 12 kg at ₪20.00, counted, with nothing found on it. */
export function makeLine(over: Partial<DetailLine> = {}): DetailLine {
  return {
    id: 'line-1',
    productId: 'product-a',
    name: 'מוצר א',
    rawDescription: 'מוצר א',
    qtyBilled: 12,
    unit: 'ק״ג',
    unitPriceBilled: 20,
    lineTotalAgorot: 24_000,
    ocrConfidenceLine: null,
    qtyOrdered: 12,
    qtyReceived: 12,
    notCounted: false,
    expectedPrice: 20,
    expectedPriceSource: 'po_price',
    expectedPriceAt: daysAgo(14),
    findings: [],
    ...over,
  };
}

/** An invoice matched with its order and a counted receipt, with nothing found on it and nothing holding it. */
export function makeDetail(over: Partial<InvoiceDetail> = {}): InvoiceDetail {
  return {
    id: 'invoice-1',
    invoiceNumber: 'T-1001',
    invoiceDate: daysAgo(12),
    dueDate: null,
    supplierId: 'supplier-a',
    supplierName: 'ספק א',
    supplierNameEn: 'Supplier A',
    state: 'clean',
    consolidated: false,
    duplicateOf: null,
    hasAllocation: true,
    hasImage: false,
    ocrConfidence: null,
    totalExclVatAgorot: 100_000,
    vatAgorot: 18_000,
    totalInclVatAgorot: 118_000,
    gapAgorot: 0,
    vatRate: 0.18,
    reconciliation: { linesMatchSubtotal: true, vatMatches: true },
    match: {
      runAt: daysAgo(10),
      overallStatus: 'clean',
      poId: 'order-1',
      poRef: null,
      grId: 'receipt-1',
      grReceivedAt: daysAgo(11),
    },
    lines: [makeLine()],
    headerFindings: [],
    openCount: 0,
    openGapAgorot: 0,
    holding: null,
    lastDecision: null,
    queueOpenCount: 0,
    paymentRecord: null,
    payment: { status: 'payable', reasons: [], onlyOpenGap: false },
    allocation: null,
    payBy: null,
    orderSentAt: daysAgo(14),
    timeZone: 'Asia/Jerusalem',
    includedIn: null,
    pageQuestionOpen: false,
    confirmedCopy: false,
    notPurchase: false,
    creditNote: null,
    deliveryNote: null,
    ...over,
  };
}
