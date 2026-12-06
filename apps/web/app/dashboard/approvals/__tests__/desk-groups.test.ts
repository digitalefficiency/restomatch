// INV-04 slice 2 · the desk's rows by who decides (desk-groups.ts) and the selectors that read its order
// (desk-state.ts: rowsView, resolveCurrent, stepOpen, positionOf), and byRouting moving with a decision.
import { describe, expect, it } from 'vitest';
import { adjustSummary, deskReducer, initDeskState, positionOf, resolveCurrent, rowsView, stepOpen, type DeskState } from '../desk-state';
import { groupsOf, nextAfterDecision, orderedRows, roleOrder, serverOpenTotal } from '../desk-groups';
import type { QueueItem, QueueSummary } from '../desk-types';

const at = (iso: string) => new Date(iso);

const BASE: QueueItem = {
  id: 'g',
  type: 'PRICE_HIGHER',
  severity: 'warn',
  resolutionStatus: 'open',
  requiredRole: 'owner',
  deltaAmount: '10.00',
  expectedValue: '1.0000',
  actualValue: '2.0000',
  toleranceUsed: null,
  ruleName: null,
  ruleId: null,
  productName: 'מוצר',
  productNameEn: 'Product',
  supplierName: 'ספק',
  supplierNameEn: 'Supplier',
  invoiceNumber: 'N-1',
  invoiceDueDate: null,
  invoiceStatus: 'matched',
  invoiceDate: null,
  hasScan: false,
  message: null,
  createdAt: at('2026-10-20T08:00:00.000Z'),
  matchRunId: 'mr',
  invoiceId: 'inv',
  invoiceLineId: null,
  lineDescription: null,
  lineDescriptionEn: null,
  qtyBilled: null,
  billedUnit: null,
  unitPriceBilled: null,
  lineTotal: null,
  qtyOrdered: null,
  orderedUnit: null,
  unitPriceExpected: null,
  qtyReceived: null,
  poId: null,
  poRef: null,
  poDate: null,
  claimable: true,
  claimAgorot: 1000,
  claimed: false,
  pageQuestion: false,
  canAct: true,
  waitingOn: 'owner',
  reason: { ruleId: null, kind: 'other', blockPricePercent: null, bandAgorot: null },
  passedOn: null,
  routing: 'owner',
  since: at('2026-10-20T08:00:00.000Z'),
  claimBasis: 'excl',
};

/** A row routed to `role` (waitingOn the same, unless unrouted), decidable per `canAct`. */
function row(id: string, role: 'owner' | 'manager' | 'bookkeeper' | 'unrouted', o: Partial<QueueItem> = {}): QueueItem {
  const routing = role === 'unrouted' ? 'manager' : role;
  return { ...BASE, id, requiredRole: role === 'unrouted' ? null : role, waitingOn: role, routing, ...o };
}

function entry(role: 'owner' | 'manager' | 'bookkeeper', count: number, o: Partial<QueueSummary['byRouting'][number]> = {}) {
  return { role, count, unroutedCount: 0, openAgorot: { excl: count * 1000, incl: 0, vat: 0 }, mine: false, canAct: true, ...o };
}

const SUMMARY: QueueSummary = {
  count: 0,
  blockers: 0,
  oldestAt: null,
  claimableIls: 0,
  duplicateIls: 0,
  vatIls: 0,
  toDecide: { count: 0, amountIls: 0 },
  toReview: { count: 0 },
  pageHeld: { count: 0 },
  others: { count: 0, amountIls: 0, byRole: [] },
  byRouting: [],
  invoices: { count: 0, totalInclVatAgorot: 0 },
  timeZone: 'Asia/Jerusalem',
};

function state(rows: QueueItem[], byRouting: QueueSummary['byRouting'] = []): DeskState {
  return initDeskState({ initial: rows, initialSummary: { ...SUMMARY, count: rows.length, byRouting } });
}

describe('roleOrder: the viewer\'s own role first, then the others in the places\' order', () => {
  it('owner, manager, bookkeeper; any other viewer reads the owner\'s order', () => {
    expect(roleOrder('owner')).toEqual(['owner', 'manager', 'bookkeeper']);
    expect(roleOrder('manager')).toEqual(['manager', 'owner', 'bookkeeper']);
    expect(roleOrder('bookkeeper')).toEqual(['bookkeeper', 'owner', 'manager']);
    expect(roleOrder('chef')).toEqual(['owner', 'manager', 'bookkeeper']);
    expect(roleOrder(null)).toEqual(['owner', 'manager', 'bookkeeper']);
  });
});

describe('groupsOf: the groups, their rows and the server\'s counts', () => {
  const rows = [
    row('o-warn-new', 'owner', { since: at('2026-10-22T08:00:00Z') }),
    row('m-1', 'manager', { canAct: false }),
    row('o-block', 'owner', { severity: 'block', since: at('2026-10-23T08:00:00Z') }),
    row('k-1', 'bookkeeper', { canAct: false }),
    row('u-1', 'unrouted', { canAct: false }),
    row('o-warn-old', 'owner', { since: at('2026-10-21T08:00:00Z') }),
  ];

  it('the viewer\'s own group first; inside a group blocking first, then the longest wait; unrouted rows with the manager\'s', () => {
    const s = state(rows, [entry('owner', 3, { mine: true }), entry('manager', 2, { unroutedCount: 1, canAct: false }), entry('bookkeeper', 1, { canAct: false })]);
    const owner = groupsOf(s, 'owner');
    expect(owner.map((g) => g.role)).toEqual(['owner', 'manager', 'bookkeeper']);
    expect(owner[0]!.rows.map((x) => x.id)).toEqual(['o-block', 'o-warn-old', 'o-warn-new']);
    expect(owner[1]!.rows.map((x) => x.id).sort()).toEqual(['m-1', 'u-1']);
    expect(groupsOf(s, 'manager').map((g) => g.role)).toEqual(['manager', 'owner', 'bookkeeper']);
    expect(groupsOf(s, 'bookkeeper').map((g) => g.role)).toEqual(['bookkeeper', 'owner', 'manager']);
  });

  it('counts and ₪ are the server\'s, never a sum of the loaded rows; mine and canAct are the server\'s', () => {
    const s = state(rows, [entry('owner', 40, { mine: true }), entry('manager', 7, { unroutedCount: 2, canAct: false }), entry('bookkeeper', 1, { canAct: false })]);
    const [own, manager] = groupsOf(s, 'owner');
    expect(own).toMatchObject({ count: 40, mine: true, canAct: true, openAgorot: { excl: 40_000, incl: 0, vat: 0 } });
    expect(own!.rows).toHaveLength(3);
    expect(manager).toMatchObject({ count: 7, unroutedCount: 2, mine: false, canAct: false });
  });

  it('the own group is always there, empty too; another role\'s only with gaps counted or rows loaded', () => {
    const s = state([row('o-1', 'owner', { canAct: false })], [entry('owner', 1)]);
    const manager = groupsOf(s, 'manager');
    expect(manager.map((g) => [g.role, g.count, g.rows.length])).toEqual([
      ['manager', 0, 0],
      ['owner', 1, 1],
    ]);
    expect(groupsOf(state([], []), 'bookkeeper').map((g) => g.role)).toEqual(['bookkeeper']);
  });

  it('decided here and settled (hidden) leaves its group; decided here in its window, or elsewhere, stays in place', () => {
    let s = state([row('a', 'owner'), row('b', 'owner'), row('c', 'owner')], [entry('owner', 3)]);
    s = deskReducer(s, { type: 'decide/start', ids: ['a'], how: 'key', result: 'x' });
    s = deskReducer(s, { type: 'decide/fail', ids: ['b'], outcome: { kind: 'elsewhere', text: 't', result: 'r' } });
    expect(groupsOf(s, 'owner')[0]!.rows.map((x) => x.id)).toEqual(['a', 'b', 'c']);
    s = deskReducer(s, { type: 'elsewhere/hide', id: 'b' });
    expect(groupsOf(s, 'owner')[0]!.rows.map((x) => x.id)).toEqual(['a', 'c']);
  });

  it('orderedRows is the groups\' rows in order; serverOpenTotal sums every routing', () => {
    const s = state(rows, [entry('owner', 3), entry('manager', 2), entry('bookkeeper', 1)]);
    expect(orderedRows(s, 'manager').map((x) => x.id)).toEqual(['m-1', 'u-1', 'o-block', 'o-warn-old', 'o-warn-new', 'k-1']);
    expect(serverOpenTotal(s.summary)).toBe(6);
  });
});

describe('the next gap after a decision: the first the viewer may decide (S9, nextToDecide)', () => {
  it('own routing first, blocking first, the longest wait; never a read-only row, a page question or an excluded id', () => {
    const rows = [
      row('o-old', 'owner', { since: at('2026-10-01T08:00:00Z') }),
      row('m-block', 'manager', { severity: 'block', canAct: true }),
      row('m-question', 'manager', { severity: 'block', pageQuestion: true }),
      row('k-ro', 'bookkeeper', { canAct: false }),
    ];
    const s = state(rows);
    expect(nextAfterDecision(s, 'manager')).toBe('m-block');
    expect(nextAfterDecision(s, 'manager', ['m-block'])).toBe('o-old');
    expect(nextAfterDecision(s, 'owner')).toBe('o-old');
    expect(nextAfterDecision(s, 'owner', ['o-old', 'm-block'])).toBeNull();
    expect(nextAfterDecision(s, 'chef')).toBeNull();
  });
});

describe('the selectors in the desk\'s order (default: the server\'s, unchanged)', () => {
  const rows = [row('k-1', 'bookkeeper', { canAct: false }), row('o-1', 'owner'), row('m-1', 'manager', { canAct: false }), row('o-2', 'owner', { severity: 'block' })];
  const s = state(rows, [entry('owner', 2), entry('manager', 5), entry('bookkeeper', 1)]);
  const order = orderedRows(s, 'owner');

  it('the default current row is the first open row of the order, which may be one the viewer only reads', () => {
    expect(order.map((x) => x.id)).toEqual(['o-2', 'o-1', 'm-1', 'k-1']);
    expect(resolveCurrent(s, null, order)?.id).toBe('o-2');
    expect(resolveCurrent(s, null)?.id).toBe('k-1'); // the server's order, as before
    const asManager = orderedRows(s, 'manager');
    expect(resolveCurrent(s, null, asManager)?.id).toBe('m-1'); // read-only for the manager here, and still current
    expect(resolveCurrent(s, 'k-1', order)?.id).toBe('k-1'); // ?sel= picks any open gap, another role's too
  });

  it('J/K step in the order, done and elsewhere skipped, no wrap; rowsView lists the order with one roving row', () => {
    expect(stepOpen(s, 'o-1', 1, order)).toBe('m-1');
    expect(stepOpen(s, 'k-1', 1, order)).toBeNull();
    expect(stepOpen(s, null, -1, order)).toBe('k-1');
    const view = rowsView(s, 'm-1', order);
    expect(view.map((v) => v.row.id)).toEqual(['o-2', 'o-1', 'm-1', 'k-1']);
    expect(view.filter((v) => v.roving).map((v) => v.row.id)).toEqual(['m-1']);
  });

  it('"N מתוך M": the place in the order and the server\'s total over every routing', () => {
    expect(positionOf(s, 'm-1', order, serverOpenTotal(s.summary))).toEqual({ index: 3, total: 8 });
    expect(positionOf(s, 'o-2', order, 1)).toEqual({ index: 1, total: 4 }); // never below the rows loaded
  });
});

describe('byRouting moves with a decision and back with its rollback', () => {
  it('the row\'s routing: count, unrouted count and its claim in its VAT basis; an entry stays at 0', () => {
    const summary = { ...SUMMARY, count: 2, byRouting: [entry('manager', 2, { unroutedCount: 1, openAgorot: { excl: 2000, incl: 500, vat: 0 } })] };
    const unrouted = row('u', 'unrouted', { claimAgorot: 1000 });
    const down = adjustSummary(summary, unrouted, -1);
    expect(down.byRouting[0]).toMatchObject({ count: 1, unroutedCount: 0, openAgorot: { excl: 1000, incl: 500, vat: 0 } });
    expect(adjustSummary(down, unrouted, 1).byRouting).toEqual(summary.byRouting);
    const dup = row('d', 'manager', { type: 'DUPLICATE_INVOICE', claimBasis: 'incl', claimAgorot: 500 });
    expect(adjustSummary(down, dup, -1).byRouting[0]).toMatchObject({ count: 0, openAgorot: { excl: 1000, incl: 0, vat: 0 } });
    expect(adjustSummary(adjustSummary(down, dup, -1), dup, -1).byRouting[0]!.count).toBe(0);
  });

  it('decide/start takes it, decide/fail gives it back exactly; a row of another routing touches nothing', () => {
    const s0 = state([row('o', 'owner'), row('m', 'manager')], [entry('owner', 1), entry('manager', 1)]);
    const s1 = deskReducer(s0, { type: 'decide/start', ids: ['o'], how: 'key', result: 'x' });
    expect(s1.summary.byRouting.map((e) => [e.role, e.count])).toEqual([
      ['owner', 0],
      ['manager', 1],
    ]);
    const s2 = deskReducer(s1, { type: 'decide/fail', ids: ['o'], outcome: { kind: 'error' } });
    expect(s2.summary.byRouting).toEqual(s0.summary.byRouting);
  });
});

describe('INV-04 slice 2 follow-up: one order for the rows and the next gap', () => {
  it('inside the manager\'s group the gaps routed to it come before the unrouted ones, then blocking, then the wait', () => {
    const s = state([
      row('u-block', 'unrouted', { severity: 'block', since: at('2026-10-01T08:00:00Z') }),
      row('m-warn', 'manager', { severity: 'warn', since: at('2026-10-10T08:00:00Z') }),
      row('m-block', 'manager', { severity: 'block', since: at('2026-10-12T08:00:00Z') }),
    ]);
    expect(groupsOf(s, 'manager').find((g) => g.role === 'manager')!.rows.map((x) => x.id)).toEqual(['m-block', 'm-warn', 'u-block']);
    expect(nextAfterDecision(s, 'manager')).toBe('m-block');
    expect(nextAfterDecision(s, 'manager', ['m-block', 'm-warn'])).toBe('u-block');
  });

  it('the owner: after the own group, the next gap is the manager\'s before bookkeeping\'s, as the groups are drawn', () => {
    const s = state([
      row('k-block', 'bookkeeper', { severity: 'block', since: at('2026-09-01T08:00:00Z') }),
      row('m-warn', 'manager', { severity: 'warn', since: at('2026-10-10T08:00:00Z') }),
    ]);
    expect(orderedRows(s, 'owner').map((x) => x.id)).toEqual(['m-warn', 'k-block']);
    expect(nextAfterDecision(s, 'owner')).toBe('m-warn');
  });
});

describe('INV-04 slice 2 follow-up: the review\'s test gaps', () => {
  it('another role\'s group shows on either side alone: counted by the server with no row loaded, or rows loaded with no count', () => {
    const counted = groupsOf(state([], [entry('owner', 2)]), 'manager');
    expect(counted.map((g) => [g.role, g.count, g.rows.length])).toEqual([
      ['manager', 0, 0],
      ['owner', 2, 0],
    ]);
    const loaded = groupsOf(state([row('k-1', 'bookkeeper', { canAct: false })], []), 'manager');
    expect(loaded.map((g) => [g.role, g.count, g.rows.length])).toEqual([
      ['manager', 0, 0],
      ['bookkeeper', 0, 1],
    ]);
    expect(groupsOf(state([], []), 'manager').map((g) => g.role)).toEqual(['manager']);
  });

  it('the next gap skips a gap decided here (in its window) and one decided elsewhere', () => {
    let s = state([row('a', 'owner'), row('b', 'owner'), row('c', 'owner')], [entry('owner', 3)]);
    expect(nextAfterDecision(s, 'owner')).toBe('a');
    s = deskReducer(s, { type: 'decide/start', ids: ['a'], how: 'key', result: 'x' });
    expect(nextAfterDecision(s, 'owner')).toBe('b');
    s = deskReducer(s, { type: 'decide/fail', ids: ['b'], outcome: { kind: 'elsewhere', text: 't', result: 'r' } });
    expect(nextAfterDecision(s, 'owner')).toBe('c');
    expect(nextAfterDecision(s, 'owner', ['c'])).toBeNull();
  });
});
