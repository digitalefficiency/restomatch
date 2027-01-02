// INV-05 · the rows the decide/ tests share: a queue row as `approvals.myQueue` returns it (every field, so the desk's
// own code can read it too) and a decided gap's record as `invoices.detail` returns it.
import type { DecisionRecord, QueueRow } from '@/lib/invoices/types';

export const INVOICE = '7c1d7f0e-1a1b-4c1d-8e1f-000000000001';
export const OTHER_INVOICE = '7c1d7f0e-1a1b-4c1d-8e1f-000000000002';
export const GAP = '7c1d7f0e-1a1b-4c1d-8e1f-0000000000aa';
export const OTHER_GAP = '7c1d7f0e-1a1b-4c1d-8e1f-0000000000bb';

/** The owner's gap: a price above the agreed one, claimable, ₪104.80 before VAT. */
const BASE: QueueRow = {
  id: GAP,
  type: 'PRICE_HIGHER',
  severity: 'warn',
  resolutionStatus: 'open',
  requiredRole: 'owner',
  deltaAmount: '104.80',
  expectedValue: '522.6000',
  actualValue: '575.0000',
  toleranceUsed: 'price: ±2% or ₪5',
  ruleName: null,
  ruleId: null,
  productName: 'בירה מהחבית',
  productNameEn: 'Draught beer',
  supplierName: 'משקאות שטיינברג',
  supplierNameEn: 'Steinberg Drinks',
  invoiceNumber: 'ST-24108',
  invoiceDueDate: null,
  invoiceStatus: 'matched',
  invoiceDate: null,
  hasScan: false,
  message: null,
  createdAt: new Date('2026-10-20T08:00:00.000Z'),
  matchRunId: 'mr-1',
  invoiceId: INVOICE,
  invoiceLineId: 'line-1',
  lineDescription: null,
  lineDescriptionEn: null,
  qtyBilled: '2.000',
  billedUnit: 'חבית',
  unitPriceBilled: '575.0000',
  lineTotal: '1150.00',
  qtyOrdered: '2.000',
  orderedUnit: 'חבית',
  unitPriceExpected: '522.6000',
  qtyReceived: null,
  poId: 'po-1',
  poRef: null,
  poDate: null,
  claimable: true,
  claimAgorot: 10480,
  claimed: false,
  pageQuestion: false,
  canAct: true,
  waitingOn: 'owner',
  reason: { ruleId: null, kind: 'other', blockPricePercent: null, bandAgorot: null },
  passedOn: null,
  routing: 'owner',
  shared: false,
  since: new Date('2026-10-20T08:00:00.000Z'),
  claimBasis: 'excl',
};

export const row = (over: Partial<QueueRow> = {}): QueueRow => ({ ...BASE, ...over });

/** The same gap routed to another role (`requiredRole`, whom it waits for, and the desk's group agree). */
export const routedTo = (role: 'owner' | 'manager' | 'bookkeeper', over: Partial<QueueRow> = {}): QueueRow =>
  row({ requiredRole: role, waitingOn: role, routing: role, ...over });

export const decided = (over: Partial<DecisionRecord> = {}): DecisionRecord => ({
  gapId: GAP,
  result: 'credit',
  at: new Date('2026-10-25T12:32:00.000Z'),
  role: 'owner',
  inPlaceOf: null,
  amountAgorot: 10480,
  basis: 'excl',
  reasonCode: null,
  reasonText: null,
  byYou: true,
  ...over,
});
