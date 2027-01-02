// INV-04 slice 2 · the desk's rows by who decides (desk-groups.ts) and the selectors that read its order
// (desk-state.ts: rowsView, resolveCurrent, stepOpen, positionOf), and byRouting moving with a decision.
import { describe, expect, it } from 'vitest';
import { adjustSummary, deskReducer, initDeskState, positionOf, resolveCurrent, rowsView, stepOpen, type DeskState } from '../desk-state';
import {
  decidedGroupOf,
  groupsOf,
  jumpTarget,
  nextAfterDecision,
  orderedRows,
  placeOf,
  roleOrder,
  serverOpenTotal,
  stepPickable,
} from '../desk-groups';
import type { DecidedItem, DecidedList, QueueItem, QueueSummary } from '../desk-types';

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
  shared: false,
  since: at('2026-10-20T08:00:00.000Z'),
  claimBasis: 'excl',
};

/** A row routed to `role` (waitingOn the same, unless unrouted), decidable per `canAct`. */
function row(id: string, role: 'owner' | 'manager' | 'bookkeeper' | 'unrouted', o: Partial<QueueItem> = {}): QueueItem {
  const routing = role === 'unrouted' ? 'manager' : role;
  return { ...BASE, id, requiredRole: role === 'unrouted' ? null : role, waitingOn: role, routing, ...o };
}

function entry(role: 'owner' | 'manager' | 'bookkeeper', count: number, o: Partial<QueueSummary['byRouting'][number]> = {}) {
  return { role, count, unroutedCount: 0, openAgorot: { excl: count * 1000, incl: 0, vat: 0 }, mine: false, canAct: true, actCount: count, ...o };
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
  supplierChecks: null,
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

  it('a restaurant with no manager and no bookkeeper: one group, the owner\'s, with every gap in it', () => {
    const alone = [row('m', 'manager', { waitingOn: 'owner', routing: 'owner' }), row('k', 'bookkeeper', { waitingOn: 'owner', routing: 'owner' }), row('o', 'owner')];
    const groups = groupsOf(state(alone, [entry('owner', 3, { mine: true })]), 'owner');
    expect(groups.map((g) => [g.role, g.count, g.mine, g.rows.length])).toEqual([['owner', 3, true, 3]]);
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

// ── INV-04 slice 7 · "הוחלט היום" ───────────────────────────────────────────────────────────────────────────────
describe('INV-04 slice 7 · "הוחלט היום": the group, the steps over every group, the place', () => {
  const undo = (ids: string[]) => ({ text: 'x', sentAt: 1, capAt: 13_000, instant: true, failed: false, busy: false, ids, bulk: false });
  function decidedRow(id: string, o: Partial<DecidedItem['decision']> = {}): DecidedItem {
    return {
      ...BASE,
      id,
      resolutionStatus: 'accepted',
      canAct: false,
      decision: {
        gapId: id,
        result: 'credit',
        at: at('2026-10-25T11:32:00Z'),
        role: 'owner',
        inPlaceOf: null,
        amountAgorot: 1000,
        basis: 'excl',
        reasonCode: null,
        reasonText: null,
        byYou: true,
        ...o,
      },
    };
  }
  function list(rows: DecidedItem[], o: Partial<DecidedList> = {}): DecidedList {
    const amountAgorot = { excl: 0, incl: 0, vat: 0 };
    for (const r of rows) amountAgorot[r.decision.basis] += r.decision.amountAgorot;
    return { rows, count: rows.length, amountAgorot, ...o };
  }

  it('the server\'s rows, newest first; a gap decided here stays in place while its undo lives, out of the count and ₪', () => {
    let s = state([row('a', 'owner'), row('b', 'owner')], [entry('owner', 2, { mine: true })]);
    s = deskReducer(s, { type: 'decide/start', ids: ['a'], how: 'key', result: 'x' });
    s = deskReducer(s, { type: 'decide/ok', ids: ['a'], undo: undo(['a']) });
    const read = list([decidedRow('a', { amountAgorot: 1000 }), decidedRow('d', { amountAgorot: 500, basis: 'incl' })]);
    // a's done row is still drawn (DS3-04 Q4): no gap twice, and a leaves the group's figures until it settles.
    expect(decidedGroupOf(s, read)).toEqual({
      kind: 'decided',
      count: 1,
      placeCount: 2,
      amountAgorot: { excl: 0, incl: 500, vat: 0 },
      rows: [read.rows[1]],
    });
    s = deskReducer(s, { type: 'undo/expire' });
    expect(decidedGroupOf(s, read)?.rows.map((r) => r.id)).toEqual(['a', 'd']);
    expect(decidedGroupOf(s, read)).toMatchObject({ count: 2, amountAgorot: { excl: 1000, incl: 500, vat: 0 } });
  });

  it('a gap decided elsewhere stays in place until it is put aside; the server\'s count beyond its rows; no read, no group', () => {
    let s = state([row('b', 'owner')], [entry('owner', 1, { mine: true })]);
    s = deskReducer(s, { type: 'decide/fail', ids: ['b'], outcome: { kind: 'elsewhere', text: 't', result: 'r' } });
    const read = list([decidedRow('b'), decidedRow('c')], { count: 1500 });
    expect(decidedGroupOf(s, read)).toMatchObject({ count: 1499, rows: [read.rows[1]] });
    s = deskReducer(s, { type: 'elsewhere/hide', id: 'b' });
    expect(decidedGroupOf(s, read)).toMatchObject({ count: 1500, rows: read.rows });
    expect(decidedGroupOf(s, null)).toBeNull();
    expect(decidedGroupOf(s, undefined)).toBeNull();
  });

  it('J/K over every group: the open rows in the desk\'s order, then the decided ones; a decided-here row passed over; no wrap', () => {
    const s0 = state([row('o1', 'owner'), row('m1', 'manager', { canAct: false })], [entry('owner', 1, { mine: true }), entry('manager', 1, { canAct: false })]);
    const ord = orderedRows(s0, 'owner');
    const ids = ['d1', 'd2'];
    expect(stepPickable(s0, 'm1', 1, ord, ids)).toBe('d1');
    expect(stepPickable(s0, 'd1', 1, ord, ids)).toBe('d2');
    expect(stepPickable(s0, 'd2', 1, ord, ids)).toBeNull();
    expect(stepPickable(s0, 'd1', -1, ord, ids)).toBe('m1');
    expect(stepPickable(s0, 'o1', -1, ord, ids)).toBeNull();
    expect(stepPickable(s0, null, 1, ord, ids)).toBe('o1');
    expect(stepPickable(s0, null, -1, ord, ids)).toBe('d2');
    const s1 = deskReducer(s0, { type: 'decide/start', ids: ['o1'], how: 'key', result: 'x' });
    const ord1 = orderedRows(s1, 'owner');
    expect(stepPickable(s1, 'o1', 1, ord1, ids)).toBe('m1');
    expect(stepPickable(s1, 'm1', -1, ord1, ids)).toBeNull();
    // With no decided rows it is DS3-04's step.
    expect(stepPickable(s0, 'm1', 1, ord, [])).toBe(stepOpen(s0, 'm1', 1, ord));
    expect(stepPickable(s0, 'o1', 1, ord, [])).toBe(stepOpen(s0, 'o1', 1, ord));
  });

  it('while the server holds more open gaps, a step forward from an open row never lands on a decided one', () => {
    const s = { ...state([row('o1', 'owner')], [entry('owner', 60, { mine: true })]), hasMore: true };
    const ord = orderedRows(s, 'owner');
    expect(stepPickable(s, 'o1', 1, ord, ['d1'])).toBeNull(); // the next page comes first
    expect(stepPickable(s, null, 1, ord, ['d1'])).toBe('o1');
    expect(stepPickable(s, 'd1', -1, ord, ['d1'])).toBe('o1'); // back to the open rows
    expect(stepPickable(s, 'd1', 1, ord, ['d1', 'd2'])).toBe('d2'); // and along the decided ones
  });

  it('"N מתוך M" over every group: a decided gap\'s place comes after every open gap the server counts', () => {
    const s = state([row('o1', 'owner'), row('o2', 'owner', { since: at('2026-10-21T08:00:00Z') })], [entry('owner', 5, { mine: true })]);
    const ord = orderedRows(s, 'owner');
    const g = { placeCount: 3, rows: [decidedRow('d1'), decidedRow('d2')] };
    const o2 = ord.findIndex((x) => x.id === 'o2') + 1;
    expect(placeOf(s, 'o2', ord, g)).toEqual({ index: o2, total: 8 }); // 5 open + 3 decided
    expect(placeOf(s, 'd1', ord, g)).toEqual({ index: 6, total: 8 }); // after the 5 open, 3 of them not loaded
    expect(placeOf(s, 'd2', ord, g)).toEqual({ index: 7, total: 8 });
    expect(placeOf(s, null, ord, g)).toBeNull();
    // No group: DS3-04's place over the open rows.
    expect(placeOf(s, 'o2', ord, null)).toEqual(positionOf(s, 'o2', ord, serverOpenTotal(s.summary)));
    // A gap decided here, drawn in place, has no place (the evidence says "הוחלט").
    const s1 = deskReducer(s, { type: 'decide/start', ids: ['o1'], how: 'key', result: 'x' });
    expect(placeOf(s1, 'o1', orderedRows(s1, 'owner'), g)).toBeNull();
  });

  it('M holds through a decision and its undo: a gap decided here is counted once, before and after the server reads it', () => {
    const s = state([row('o1', 'owner'), row('o2', 'owner', { since: at('2026-10-21T08:00:00Z') })], [entry('owner', 5, { mine: true })]);
    const read = list([decidedRow('d1'), decidedRow('d2')], { count: 3 });
    const total = (st: typeof s, r: DecidedList, id = 'o2') => placeOf(st, id, orderedRows(st, 'owner'), decidedGroupOf(st, r))?.total;
    expect(total(s, read)).toBe(8); // 5 open + 3 decided
    // o1 decided here: out of the open count at once (4), not yet in the server's read: counted with the decisions.
    const s1 = deskReducer(s, { type: 'decide/start', ids: ['o1'], how: 'key', result: 'x' });
    expect(decidedGroupOf(s1, read)?.placeCount).toBe(4);
    expect(total(s1, read)).toBe(8);
    // The server's read holds it now (newest first): still once, its row still in place for the undo.
    const s2 = deskReducer(s1, { type: 'decide/ok', ids: ['o1'], undo: undo(['o1']) });
    const read2 = list([decidedRow('o1'), decidedRow('d1'), decidedRow('d2')], { count: 4 });
    expect(decidedGroupOf(s2, read2)).toMatchObject({ count: 3, placeCount: 4 });
    expect(total(s2, read2)).toBe(8);
    // The undo ends: the row settles under "הוחלט היום", M unchanged, its place after every open gap.
    const s3 = deskReducer(s2, { type: 'undo/expire' });
    expect(total(s3, read2)).toBe(8);
    expect(placeOf(s3, 'o1', orderedRows(s3, 'owner'), decidedGroupOf(s3, read2))).toEqual({ index: 5, total: 8 });
  });

  it('M holds when the decision is taken back: the reopened gap is the open count\'s alone, while the read is stale and after', () => {
    const s = state([row('o1', 'owner'), row('o2', 'owner', { since: at('2026-10-21T08:00:00Z') })], [entry('owner', 5, { mine: true })]);
    const total = (st: DeskState, r: DecidedList, id = 'o2') => placeOf(st, id, orderedRows(st, 'owner'), decidedGroupOf(st, r))?.total;
    let st = deskReducer(s, { type: 'decide/start', ids: ['o1'], how: 'key', result: 'x' });
    st = deskReducer(st, { type: 'decide/ok', ids: ['o1'], undo: undo(['o1']) });
    const read = list([decidedRow('o1'), decidedRow('d1'), decidedRow('d2')], { count: 4 });
    expect(total(st, read)).toBe(8);
    // Z: open again (the owner's count back at 5); the read still lists it until it is read again.
    st = deskReducer(st, { type: 'undo/ok', ids: ['o1'], sentAt: 1, how: 'key' });
    expect(decidedGroupOf(st, read)).toMatchObject({ count: 3, placeCount: 3 });
    expect(total(st, read)).toBe(8);
    expect(placeOf(st, 'o1', orderedRows(st, 'owner'), decidedGroupOf(st, read))?.total).toBe(8);
    // Read again (an undone decision leaves the list): the same M.
    expect(total(st, list([decidedRow('d1'), decidedRow('d2')], { count: 3 }))).toBe(8);
    // A batch of three, decided and taken back: M never moves.
    const ids = ['b1', 'b2', 'b3'];
    const b0 = state([...ids.map((id) => row(id, 'owner')), row('b4', 'owner')], [entry('owner', 8, { mine: true })]);
    const read0 = list([decidedRow('d1'), decidedRow('d2'), decidedRow('d3')], { count: 3 });
    const tb = (st2: DeskState, r: DecidedList) => placeOf(st2, 'b4', orderedRows(st2, 'owner'), decidedGroupOf(st2, r))?.total;
    expect(tb(b0, read0)).toBe(11);
    let b = deskReducer(b0, { type: 'decide/start', ids, how: 'key', result: 'x' });
    expect(tb(b, read0)).toBe(11);
    b = deskReducer(b, { type: 'decide/ok', ids, undo: undo(ids) });
    const read1 = list([...ids.map((id) => decidedRow(id)), ...read0.rows], { count: 6 });
    expect(tb(b, read1)).toBe(11);
    b = deskReducer(b, { type: 'undo/ok', ids, sentAt: 1, how: 'key' });
    expect(tb(b, read1)).toBe(11);
  });
});

describe('INV-04 slice 2 review: another role\'s group, one side at a time; the next gap past decided rows', () => {
  it('another role\'s group shows for the server\'s count alone, for loaded rows alone, and not for neither', () => {
    const countOnly = state([], [entry('owner', 2)]);
    expect(groupsOf(countOnly, 'manager').map((g) => [g.role, g.count, g.rows.length])).toEqual([
      ['manager', 0, 0],
      ['owner', 2, 0],
    ]);
    // The server dropped the routing (its last gap decided) while the decided row is still drawn in place.
    let rowsOnly = state([row('o-1', 'owner')], []);
    rowsOnly = deskReducer(rowsOnly, { type: 'decide/start', ids: ['o-1'], how: 'key', result: 'x' });
    expect(groupsOf(rowsOnly, 'manager').map((g) => [g.role, g.count, g.rows.map((x) => x.id)])).toEqual([
      ['manager', 0, []],
      ['owner', 0, ['o-1']],
    ]);
    expect(groupsOf(state([], []), 'manager').map((g) => g.role)).toEqual(['manager']);
  });

  it('the next gap skips a gap decided here (its undo live) and one decided elsewhere', () => {
    let s = state([row('a', 'owner'), row('b', 'owner', { since: at('2026-10-19T08:00:00Z') }), row('c', 'owner', { since: at('2026-10-18T08:00:00Z') })], [entry('owner', 3, { mine: true })]);
    expect(nextAfterDecision(s, 'owner')).toBe('c'); // the longest wait first
    s = deskReducer(s, { type: 'decide/start', ids: ['c'], how: 'key', result: 'x' });
    expect(nextAfterDecision(s, 'owner')).toBe('b');
    s = deskReducer(s, { type: 'decide/fail', ids: ['b'], outcome: { kind: 'elsewhere', text: 't', result: 'r' } });
    expect(nextAfterDecision(s, 'owner')).toBe('a');
    expect(nextAfterDecision(s, 'owner', ['a'])).toBeNull();
  });
});

describe('INV-04 slice 10 review · jumpTarget: Home / End / PageUp / PageDown over the rows J/K walk', () => {
  const ids = ['o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7'];
  const base = () => state(ids.map((id) => row(id, 'owner')), [entry('owner', ids.length, { mine: true })]);

  it('the edges; three gaps down and up, clamped; from no row, from the edge; the target may be the row itself', () => {
    const s = base();
    const ord = orderedRows(s, 'owner');
    expect(ord.map((x) => x.id)).toEqual(ids); // one level, one wait: the ids order them
    expect(jumpTarget(s, 'o4', 'first', ord, [])).toBe('o1');
    expect(jumpTarget(s, 'o4', 'last', ord, [])).toBe('o7');
    expect(jumpTarget(s, 'o1', 'pageDown', ord, [])).toBe('o4');
    expect(jumpTarget(s, 'o6', 'pageDown', ord, [])).toBe('o7');
    expect(jumpTarget(s, 'o5', 'pageUp', ord, [])).toBe('o2');
    expect(jumpTarget(s, 'o2', 'pageUp', ord, [])).toBe('o1');
    expect(jumpTarget(s, null, 'pageDown', ord, [])).toBe('o3');
    expect(jumpTarget(s, null, 'pageUp', ord, [])).toBe('o5');
    // Home from the first row: the row itself (the desk then moves the focus to it).
    expect(jumpTarget(s, 'o1', 'first', ord, [])).toBe('o1');
    expect(jumpTarget(state([]), null, 'last', [], [])).toBeNull();
  });

  it('from a row decided here, drawn in place for its undo: PageUp and PageDown count from its place, never an edge', () => {
    const s = deskReducer(base(), { type: 'decide/start', ids: ['o4'], how: 'key', result: 'x' });
    const ord = orderedRows(s, 'owner');
    expect(ord.map((x) => x.id)).toContain('o4');
    expect(jumpTarget(s, 'o4', 'pageDown', ord, [])).toBe('o7'); // o5, o6, o7: three on
    expect(jumpTarget(s, 'o4', 'pageUp', ord, [])).toBe('o1'); // o3, o2, o1: three back
    expect(jumpTarget(s, 'o4', 'last', ord, [])).toBe('o7');
  });

  it('from such a row at an end, the key that points past it goes nowhere (as J and K), never the other way', () => {
    const last = deskReducer(base(), { type: 'decide/start', ids: ['o7'], how: 'key', result: 'x' });
    const ordL = orderedRows(last, 'owner');
    expect(jumpTarget(last, 'o7', 'pageDown', ordL, [])).toBeNull();
    expect(stepPickable(last, 'o7', 1, ordL, [])).toBeNull();
    expect(jumpTarget(last, 'o7', 'pageUp', ordL, [])).toBe('o4');
    // With "הוחלט היום" after the open rows, PageDown goes on into it.
    expect(jumpTarget(last, 'o7', 'pageDown', ordL, ['d1', 'd2', 'd3'])).toBe('d3');
    // The server holds more: the decided rows wait, and PageDown does not load the next page.
    expect(jumpTarget({ ...last, hasMore: true }, 'o7', 'pageDown', ordL, ['d1'])).toBeNull();
    const first = deskReducer(base(), { type: 'decide/start', ids: ['o1'], how: 'key', result: 'x' });
    const ordF = orderedRows(first, 'owner');
    expect(jumpTarget(first, 'o1', 'pageUp', ordF, [])).toBeNull();
    expect(stepPickable(first, 'o1', -1, ordF, [])).toBeNull();
    expect(jumpTarget(first, 'o1', 'pageDown', ordF, [])).toBe('o4');
  });

  it('then "הוחלט היום"; while the server holds more, End is the last loaded open row; from a decided row, along them', () => {
    const s = base();
    const ord = orderedRows(s, 'owner');
    expect(jumpTarget(s, 'o6', 'pageDown', ord, ['d1', 'd2'])).toBe('d2');
    expect(jumpTarget(s, 'o1', 'last', ord, ['d1', 'd2'])).toBe('d2');
    const more = { ...s, hasMore: true };
    expect(jumpTarget(more, 'o1', 'last', ord, ['d1', 'd2'])).toBe('o7');
    expect(jumpTarget(more, 'o6', 'pageDown', ord, ['d1', 'd2'])).toBe('o7');
    expect(jumpTarget(more, 'd1', 'last', ord, ['d1', 'd2'])).toBe('d2');
    expect(jumpTarget(more, 'd2', 'pageUp', ord, ['d1', 'd2'])).toBe('o6');
  });
});
