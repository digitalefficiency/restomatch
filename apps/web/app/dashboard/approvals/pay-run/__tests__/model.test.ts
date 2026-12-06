import { describe, expect, it } from 'vitest';
import type { GapRole, InvoiceHoldingEntry } from '@/lib/invoices/types';
import { agorotOf, buildPayRun, creditByBasis, GROUP_ORDER, holdingChunks, PLACE_OF_REASON, placeOfRow, type Group, type HoldReason, type PayRunRow } from '../model';
import { claim, decisionHold, demo, entry, holding, row } from './fixtures';

const ids = (g: Group | undefined) => (g ? g.rows.map((r) => r.row.invoiceNumber) : []);
const group = (m: ReturnType<typeof buildPayRun>, id: Group['id']) => m.groups.find((g) => g.id === id);

describe('reason → group: one typed table of the ten hold reasons', () => {
  it('maps every reason the server returns, in its order', () => {
    expect(Object.keys(PLACE_OF_REASON)).toEqual([
      'included_in',
      'page_question',
      'duplicate',
      'pending_link',
      'awaiting_count',
      'awaiting_question',
      'awaiting_review',
      'note_billed_twice',
      'decision',
      'missing_allocation',
    ]);
  });

  it('a decision and a duplicate go to the holding role while a gap waits, else to the last group', () => {
    const h = holding({ role: 'bookkeeper', viewer: 'owner', since: '2026-10-20T08:00:00Z', incl: 117000 });
    expect(placeOfRow({ kind: 'duplicate', ils: 1170 }, h)).toBe('bookkeeper');
    expect(placeOfRow({ kind: 'duplicate', ils: 1170 }, null)).toBe('other');
    expect(placeOfRow(decisionHold(), null)).toBe('other');
    expect(placeOfRow(decisionHold(), { ...h, mine: true })).toBe('mine');
    expect(placeOfRow({ kind: 'page_question' }, h)).toBe('other');
    expect(placeOfRow({ kind: 'pending_link' }, h)).toBe('link');
    expect(placeOfRow({ kind: 'missing_allocation', vatIls: 10 }, null)).toBe('alloc');
    expect(placeOfRow({ kind: 'included_in', invoiceId: 'x' }, null)).toBe('included');
  });

  it('the group order is fixed: own decisions, owner, manager, bookkeeper, link, allocation, the rest', () => {
    expect(GROUP_ORDER).toEqual(['mine', 'owner', 'manager', 'bookkeeper', 'link', 'alloc', 'other']);
  });
});

describe('the demo restaurant on 25.10.2026 (the reference figures)', () => {
  it('owner: own group first with the only filled "להחלטה"; the manager\'s secondary; sums to the agora', () => {
    const d = demo('owner');
    const m = buildPayRun(d.rows, d.entries);
    expect(m.groups.map((g) => g.id)).toEqual(['mine', 'manager', 'link', 'alloc']);
    expect(ids(group(m, 'mine'))).toEqual(['SH-24121', 'ST-24108']); // the longest wait first
    expect(ids(group(m, 'manager'))).toEqual(['HK-24108', 'MF-24108']);
    expect(ids(group(m, 'link'))).toEqual(['GD-M-202609', 'BR-R-24123']); // by due date
    expect(ids(group(m, 'alloc'))).toEqual(['MF-24950']);
    expect(m.groups.map((g) => g.sumAgorot)).toEqual([362150, 652743, 360332, 736320]);
    expect(m.heldAgorot).toBe(2111545);
    expect(m.heldCount).toBe(7);
    expect(m.payableAgorot).toBe(590102);
    expect(m.payable).toHaveLength(8);
    const mine = group(m, 'mine')!;
    expect(mine.action).toEqual({ kind: 'decide', invoiceId: d.ids.sh24121.invoiceId, gapId: expect.any(String), filled: true });
    expect(mine.action).toMatchObject({ gapId: d.entries.get(d.ids.sh24121.invoiceId)!.holding!.decideGapId });
    expect(group(m, 'manager')!.action).toMatchObject({ kind: 'decide', filled: false, invoiceId: d.ids.hk24108.invoiceId });
    expect(mine.dot).toBe('block');
    expect(group(m, 'manager')!.dot).toBe('warn');
    expect(group(m, 'link')!.dot).toBe('neutral');
    expect(group(m, 'alloc')!.dot).toBe('warn');
    expect(group(m, 'link')!.action).toBeNull();
    // The sentence: ₪296.00 before VAT holds ₪10,148.93 including VAT.
    expect(m.sentence).toEqual({ kind: 'sum', gaps: 4, open: { excl: 29600, incl: 0, vat: 0 }, invoices: 4, invoiceAgorot: 1014893, unknownInvoices: 0 });
  });

  it('manager: own group first and filled; the owner\'s group reads "לקריאה בלבד"', () => {
    const d = demo('manager');
    const m = buildPayRun(d.rows, d.entries);
    expect(m.groups.map((g) => g.id)).toEqual(['mine', 'owner', 'link', 'alloc']);
    expect(ids(group(m, 'mine'))).toEqual(['HK-24108', 'MF-24108']);
    expect(group(m, 'mine')!.action).toMatchObject({ kind: 'decide', filled: true });
    expect(group(m, 'owner')!.action).toEqual({ kind: 'readOnly' });
  });

  it('bookkeeper: every decision group reads "לקריאה בלבד" and nothing is filled', () => {
    const d = demo('bookkeeper');
    const m = buildPayRun(d.rows, d.entries);
    expect(m.groups.map((g) => g.id)).toEqual(['owner', 'manager', 'link', 'alloc']);
    expect(m.groups.filter((g) => g.kind === 'decision').map((g) => g.action)).toEqual([{ kind: 'readOnly' }, { kind: 'readOnly' }]);
    expect(m.groups.some((g) => g.action?.kind === 'decide')).toBe(false);
  });

  it('every held invoice is in exactly one group; the payable keep the server\'s order', () => {
    const d = demo('owner');
    const m = buildPayRun(d.rows, d.entries);
    const placed = m.groups.flatMap((g) => g.rows.map((r) => r.row.invoiceId));
    expect(new Set(placed).size).toBe(placed.length);
    expect(placed.sort()).toEqual(d.rows.filter((r) => !r.selectable).map((r) => r.invoiceId).sort());
    expect(m.payable.map((p) => p.row.invoiceNumber)).toEqual(d.payable.map((p) => p.invoiceNumber));
  });
});

describe('the cases the mock-up does not draw', () => {
  it('an undecided duplicate sits in the bookkeeper\'s group, with the filled button only for the bookkeeper', () => {
    const dup = row({ number: 'DUP-1', total: 1170, holds: [{ kind: 'duplicate', ils: 1170 }] });
    const forViewer = (viewer: 'owner' | 'manager' | 'bookkeeper') =>
      buildPayRun([dup], new Map([[dup.invoiceId, entry(dup, holding({ role: 'bookkeeper', viewer, since: '2026-10-20T08:00:00Z', incl: 117000, kind: 'duplicate', severity: 'block' }))]]));
    expect(forViewer('bookkeeper').groups.map((g) => [g.id, g.action])).toEqual([['mine', expect.objectContaining({ kind: 'decide', filled: true })]]);
    expect(forViewer('owner').groups.map((g) => [g.id, g.action])).toEqual([['bookkeeper', expect.objectContaining({ kind: 'decide', filled: true })]]);
    expect(forViewer('manager').groups.map((g) => [g.id, g.action])).toEqual([['bookkeeper', { kind: 'readOnly' }]]);
    // Its open ₪ is on the basis the server returns (a duplicate's includes VAT).
    expect(forViewer('owner').sentence).toEqual({ kind: 'sum', gaps: 1, open: { excl: 0, incl: 117000, vat: 0 }, invoices: 1, invoiceAgorot: 117000, unknownInvoices: 0 });
  });

  it('a held copy with nothing left to decide sits in the last group', () => {
    const dup = row({ number: 'DUP-2', total: 500, holds: [{ kind: 'duplicate', ils: 500 }] });
    const m = buildPayRun([dup], new Map([[dup.invoiceId, entry(dup, null)]]));
    expect(m.groups.map((g) => g.id)).toEqual(['other']);
    expect(m.sentence).toEqual({ kind: 'none' });
  });

  it('an open page sits in the last group even with a gap, and is summed in "בהשהיה"', () => {
    const pq = row({ number: 'PQ-1', total: 1000, holds: [{ kind: 'page_question' }, { kind: 'pending_link' }] });
    const h = holding({ role: 'owner', viewer: 'owner', since: '2026-10-20T08:00:00Z', excl: 5000 });
    const m = buildPayRun([pq], new Map([[pq.invoiceId, entry(pq, h, { pageQuestionOpen: true })]]));
    expect(m.groups.map((g) => [g.id, g.count, g.sumAgorot])).toEqual([['other', 1, 100000]]);
    expect(m.groups[0]!.rows[0]!.others.map((o) => o.kind)).toEqual(['pending_link']);
    expect(m.sentence).toEqual({ kind: 'none' });
  });

  it('an invoice included in another stands at the end of the last group, in no count and no sum', () => {
    const carrier = row({ number: 'CAR-1', total: 2000 });
    const page = row({ number: 'PAGE-2', total: 800, holds: [{ kind: 'included_in', invoiceId: carrier.invoiceId }] });
    const cnt = row({ number: 'CNT-1', total: 300, holds: [{ kind: 'awaiting_count' }] });
    const m = buildPayRun([page, cnt, carrier], new Map([[page.invoiceId, entry(page, null)]]));
    const other = group(m, 'other')!;
    expect(ids(other)).toEqual(['CNT-1']);
    expect(other.included.map((r) => r.row.invoiceNumber)).toEqual(['PAGE-2']);
    expect([other.count, other.sumAgorot]).toEqual([1, 30000]);
    expect([m.heldCount, m.heldAgorot, m.payableAgorot]).toEqual([1, 30000, 200000]);
  });

  it('a last group of included invoices only has no held count and no sum', () => {
    const page = row({ number: 'PAGE-3', total: 800, holds: [{ kind: 'included_in', invoiceId: 'c' }] });
    const m = buildPayRun([page], new Map());
    expect(m.groups.map((g) => [g.id, g.count, g.sumAgorot, g.included.length])).toEqual([['other', 0, 0, 1]]);
  });

  it('a decision whose holding could not be read goes to the last group, with no role, and the sentence prints no sum', () => {
    const r = row({ number: 'NOH-1', total: 400, holds: [decisionHold(20, 400)] });
    const m = buildPayRun([r], new Map());
    expect(m.groups.map((g) => [g.id, g.role])).toEqual([['other', null]]);
    // Never "אין פער שמחזיק חשבונית." while payRun.list holds an invoice for a decision (decision 6).
    expect(m.sentence).toEqual({ kind: 'unknown', unread: 1 });
  });

  it('every holding call failed: the groups still add up to the tile, and the sentence is unknown', () => {
    const d = demo('owner');
    const m = buildPayRun(d.rows, new Map());
    expect(m.groups.map((g) => g.id)).toEqual(['link', 'alloc', 'other']);
    expect([m.heldAgorot, m.heldCount]).toEqual([2111545, 7]);
    expect(m.sentence).toEqual({ kind: 'unknown', unread: 4 });
  });

  it('some holding calls failed: no short sum is printed', () => {
    const d = demo('owner');
    const some = new Map(d.entries);
    some.delete(d.ids.st24108.invoiceId);
    const m = buildPayRun(d.rows, some);
    expect(m.sentence).toEqual({ kind: 'unknown', unread: 1 });
    expect(ids(group(m, 'mine'))).toEqual(['SH-24121']);
    expect(ids(group(m, 'other'))).toEqual(['ST-24108']);
    expect([m.heldAgorot, m.heldCount]).toEqual([2111545, 7]);
  });

  it('a decision decided between the two reads (an entry with no holding) sits in the last group and is not unknown', () => {
    const r = row({ number: 'DEC-1', total: 400, holds: [decisionHold(20, 400)] });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, null)]]));
    expect(m.groups.map((g) => g.id)).toEqual(['other']);
    expect(m.sentence).toEqual({ kind: 'none' });
  });

  it('timeZone is null when no entry came back', () => {
    expect(buildPayRun(demo('owner').rows, new Map()).timeZone).toBeNull();
  });

  it('a decision with a missing number stays in its decision group and keeps the second reason', () => {
    const r = row({ number: 'DA-1', total: 900, holds: [decisionHold(30, 900), { kind: 'missing_allocation', vatIls: 137.29 }] });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, holding({ role: 'manager', viewer: 'manager', since: '2026-10-22T08:00:00Z', excl: 3000 }))]]));
    expect(m.groups.map((g) => g.id)).toEqual(['mine']);
    expect(m.groups[0]!.rows[0]!.others).toEqual([{ kind: 'missing_allocation', vatIls: 137.29 }]);
    expect(group(m, 'alloc')).toBeUndefined();
  });

  it('a decision row without a total is counted in the sentence, never summed as a known ₪0', () => {
    const a = row({ number: 'U-1', total: 0, holds: [decisionHold()] });
    const b = row({ number: 'K-1', total: 250, holds: [decisionHold()] });
    const ha = holding({ role: 'owner', viewer: 'owner', since: '2026-10-10T08:00:00Z', excl: 100 });
    const hb = holding({ role: 'owner', viewer: 'owner', since: '2026-10-12T08:00:00Z', excl: 100 });
    const m = buildPayRun([a, b], new Map([[a.invoiceId, entry(a, ha)], [b.invoiceId, entry(b, hb)]]));
    expect(m.sentence).toMatchObject({ kind: 'sum', invoices: 2, invoiceAgorot: 25000, unknownInvoices: 1 });
    // The group's sum still adds up to the held tile (the server's own total counts the unknown as 0).
    expect(m.groups[0]!.sumAgorot).toBe(25000);
  });

  it('"להחלטה" never jumps to an invoice with a page open in the inbox', () => {
    const a = row({ number: 'A-1', total: 100, holds: [decisionHold()] });
    const b = row({ number: 'B-1', total: 100, holds: [decisionHold()] });
    const ha = holding({ role: 'owner', viewer: 'owner', since: '2026-10-10T08:00:00Z', excl: 100 });
    const hb = holding({ role: 'owner', viewer: 'owner', since: '2026-10-12T08:00:00Z', excl: 100 });
    const both = buildPayRun([a, b], new Map([[a.invoiceId, entry(a, ha, { pageQuestionOpen: true })], [b.invoiceId, entry(b, hb)]]));
    expect(both.groups[0]!.action).toMatchObject({ kind: 'decide', invoiceId: b.invoiceId, gapId: hb.decideGapId });
    // Every invoice the viewer may decide waits for its page: "להחלטה על העמוד", to that page.
    const onlyPaged = buildPayRun([a], new Map([[a.invoiceId, entry(a, ha, { pageQuestionOpen: true })]]));
    expect(onlyPaged.groups[0]!.action).toEqual({ kind: 'page', invoiceId: a.invoiceId });
  });

  it('"להחלטה" skips the longest-waiting invoice when the viewer may not decide it', () => {
    const a = row({ number: 'A-2', total: 100, holds: [decisionHold()] });
    const b = row({ number: 'B-2', total: 100, holds: [decisionHold()] });
    const ha = holding({ role: 'manager', viewer: 'manager', since: '2026-10-10T08:00:00Z', excl: 100, canAct: false });
    const hb = holding({ role: 'manager', viewer: 'manager', since: '2026-10-12T08:00:00Z', excl: 100 });
    const m = buildPayRun([b, a], new Map([[a.invoiceId, entry(a, ha)], [b.invoiceId, entry(b, hb)]]));
    expect(ids(m.groups[0])).toEqual(['A-2', 'B-2']); // the longest wait first, decidable or not
    expect(m.groups[0]!.action).toMatchObject({ kind: 'decide', invoiceId: b.invoiceId, gapId: hb.decideGapId, filled: true });
  });

  it('"להחלטה" opens the gap the viewer may decide, which can differ from the leading one', () => {
    const a = row({ number: 'A-3', total: 100, holds: [decisionHold()] });
    const h = { ...holding({ role: 'owner', viewer: 'owner', since: '2026-10-10T08:00:00Z', excl: 100 }), leadingGapId: 'lead', decideGapId: 'mine-to-decide' };
    const m = buildPayRun([a], new Map([[a.invoiceId, entry(a, h)]]));
    expect(m.groups[0]!.action).toMatchObject({ kind: 'decide', gapId: 'mine-to-decide' });
  });

  it('two invoices waiting since the same instant: blocking first, then the due date', () => {
    const a = row({ number: 'A-4', total: 100, due: '2026-11-20', holds: [decisionHold()] });
    const b = row({ number: 'B-4', total: 100, due: '2026-11-01', holds: [decisionHold()] });
    const c = row({ number: 'C-4', total: 100, due: '2026-11-25', holds: [decisionHold()] });
    const at = '2026-10-10T08:00:00Z';
    const m = buildPayRun(
      [a, b, c],
      new Map([
        [a.invoiceId, entry(a, holding({ role: 'owner', viewer: 'owner', since: at, severity: 'warn', excl: 1 }))],
        [b.invoiceId, entry(b, holding({ role: 'owner', viewer: 'owner', since: at, severity: 'warn', excl: 1 }))],
        [c.invoiceId, entry(c, holding({ role: 'owner', viewer: 'owner', since: at, severity: 'block', excl: 1 }))],
      ]),
    );
    expect(ids(m.groups[0])).toEqual(['C-4', 'B-4', 'A-4']);
    expect(m.groups[0]!.action).toMatchObject({ invoiceId: c.invoiceId });
  });

  it('an unreadable "since" sorts last and never breaks the order', () => {
    const a = row({ number: 'A-5', total: 100, holds: [decisionHold()] });
    const b = row({ number: 'B-5', total: 100, holds: [decisionHold()] });
    const c = row({ number: 'C-5', total: 100, holds: [decisionHold()] });
    const bad = { ...holding({ role: 'owner', viewer: 'owner', since: '2026-10-10T08:00:00Z', excl: 1 }), since: new Date('not a date') };
    const m = buildPayRun(
      [a, b, c],
      new Map([
        [a.invoiceId, entry(a, bad)],
        [b.invoiceId, entry(b, holding({ role: 'owner', viewer: 'owner', since: '2026-10-12T08:00:00Z', excl: 1 }))],
        [c.invoiceId, entry(c, holding({ role: 'owner', viewer: 'owner', since: '2026-10-11T08:00:00Z', excl: 1 }))],
      ]),
    );
    expect(ids(m.groups[0])).toEqual(['C-5', 'B-5', 'A-5']);
  });

  it('an unrouted gap reads as the manager\'s, is nobody\'s own, and a manager with no own group gets it filled (INV-00\'s default)', () => {
    const r = row({ number: 'U-1', total: 300, holds: [decisionHold()] });
    const h = { ...holding({ role: 'manager', viewer: 'manager', since: '2026-10-20T08:00:00Z', excl: 900 }), routed: false, mine: false };
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, h)]]));
    expect(m.groups.map((g) => [g.id, g.role])).toEqual([['manager', 'manager']]);
    expect(m.groups[0]!.action).toMatchObject({ kind: 'decide', filled: true });
  });

  it('an owner-led invoice with an unrouted second gap, seen by the manager: the owner\'s group, deciding the gap INV-00 names (decideGapId), filled as the first', () => {
    const r = row({ number: 'UR-1', total: 640, holds: [decisionHold()] });
    // INV-00: the leading gap is the owner's; the unrouted one reads as the manager's, so the manager may decide it.
    const h = { ...holding({ role: 'owner', viewer: 'manager', since: '2026-10-18T08:00:00Z', excl: 2500, count: 2, canAct: true }), mine: false, leadingGapId: 'owner-gap', decideGapId: 'unrouted-gap' };
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, h)]]));
    expect(m.groups.map((g) => g.id)).toEqual(['owner']);
    expect(m.groups[0]!.action).toEqual({ kind: 'decide', invoiceId: r.invoiceId, gapId: 'unrouted-gap', filled: true });
  });

  it('an owner whose only decision group is the manager\'s gets that group\'s "להחלטה" filled', () => {
    const r = row({ number: 'MO-1', total: 300, holds: [decisionHold()] });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, holding({ role: 'manager', viewer: 'owner', since: '2026-10-20T08:00:00Z', excl: 900 }))]]));
    expect(m.groups.map((g) => [g.id, g.action?.kind, g.action?.kind === 'decide' && g.action.filled])).toEqual([['manager', 'decide', true]]);
  });

  it('an invoice with gaps at two roles sits where invoices.holding puts it (its leading role, or the viewer\'s own)', () => {
    const r = row({ number: 'TWO-1', total: 500, holds: [decisionHold()] });
    const forViewer = (viewer: GapRole, role: GapRole, mine: boolean) =>
      buildPayRun([r], new Map([[r.invoiceId, entry(r, { ...holding({ role, viewer, since: '2026-10-20T08:00:00Z', excl: 100, count: 2 }), mine })]])).groups.map((g) => g.id);
    expect(forViewer('owner', 'owner', true)).toEqual(['mine']);
    expect(forViewer('manager', 'manager', true)).toEqual(['mine']);
    expect(forViewer('bookkeeper', 'owner', false)).toEqual(['owner']);
  });

  it('a held copy that also has another open gap sits with that gap\'s role', () => {
    const r = row({ number: 'DUP-3', total: 900, holds: [{ kind: 'duplicate', ils: 900 }] });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, holding({ role: 'owner', viewer: 'manager', since: '2026-10-20T08:00:00Z', excl: 4000 }))]]));
    expect(m.groups.map((g) => g.id)).toEqual(['owner']);
  });

  it('a pending link with a routed gap stays with the link group (its row says with whom)', () => {
    const r = row({ number: 'L-1', total: 700, holds: [{ kind: 'pending_link' }] });
    const h = holding({ role: 'owner', viewer: 'manager', since: '2026-10-20T08:00:00Z', excl: 4000 });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, h)]]));
    expect(m.groups.map((g) => g.id)).toEqual(['link']);
    expect(m.groups[0]!.rows[0]!.holding).toBe(h);
  });
});

describe('invoices.holding is asked in calls of at most 200 ids, the held rows first', () => {
  it('chunks 450 ids as 200 · 200 · 50 with every held id before the payable', () => {
    const rows = Array.from({ length: 450 }, (_, i) =>
      row({ number: `N-${i}`, total: 1, holds: i % 3 === 0 ? [{ kind: 'pending_link' }] : [] }),
    );
    const chunks = holdingChunks(rows, 200);
    expect(chunks.map((c) => c.length)).toEqual([200, 200, 50]);
    const flat = chunks.flat();
    const heldIds = rows.filter((r) => !r.selectable).map((r) => r.invoiceId);
    expect(flat.slice(0, heldIds.length)).toEqual(heldIds);
    expect(new Set(flat).size).toBe(450);
  });

  it('asks nothing for an empty run', () => {
    expect(holdingChunks([], 200)).toEqual([]);
  });

  it('200 ids are one call, 201 are two; a repeated id is asked once; a bad size never loops', () => {
    const rows = Array.from({ length: 201 }, (_, i) => row({ number: `M-${i}`, total: 1 }));
    expect(holdingChunks(rows.slice(0, 200), 200).map((c) => c.length)).toEqual([200]);
    expect(holdingChunks(rows, 200).map((c) => c.length)).toEqual([200, 1]);
    expect(holdingChunks([rows[0]!, rows[0]!, rows[1]!], 200)).toEqual([[rows[0]!.invoiceId, rows[1]!.invoiceId]]);
    expect(holdingChunks(rows.slice(0, 3), 0).map((c) => c.length)).toEqual([1, 1, 1]);
  });
});

describe('the credit by VAT basis (the credit line and the payable notes)', () => {
  it('the decided claim lines, by basis, when they add up to creditIls', () => {
    const r = row({
      number: 'CR-1',
      total: 1000,
      creditIls: 137,
      claims: [claim({ amount: 120, basis: 'excl' }), claim({ amount: 17, basis: 'vat', type: 'VAT_MISMATCH' }), claim({ amount: 50, basis: 'excl', resolutionStatus: 'open' })],
    });
    expect(creditByBasis(r)).toEqual({ excl: 12000, incl: 0, vat: 1700 });
  });

  it('a duplicate copy\'s line is never a credit', () => {
    const r = row({ number: 'CR-2', total: 1000, creditIls: 20, claims: [claim({ amount: 20, basis: 'excl' }), claim({ amount: 1000, basis: 'incl', type: 'DUPLICATE_INVOICE' })] });
    expect(creditByBasis(r)).toEqual({ excl: 2000, incl: 0, vat: 0 });
  });

  it('lines that do not add up on one basis: the whole credit is on it', () => {
    // A live claim on a line whose status reads open: the split is not provable, the basis is.
    const r = row({ number: 'CR-3', total: 1000, creditIls: 30, claims: [claim({ amount: 30, basis: 'excl', resolutionStatus: 'open' })] });
    expect(creditByBasis(r)).toEqual({ excl: 3000, incl: 0, vat: 0 });
  });

  it('lines that do not add up on several bases: no basis is guessed', () => {
    const r = row({ number: 'CR-4', total: 1000, creditIls: 30, claims: [claim({ amount: 30, basis: 'excl', resolutionStatus: 'open' }), claim({ amount: 5, basis: 'vat' })] });
    expect(creditByBasis(r)).toBeNull();
  });

  it('the page\'s credit adds every row\'s, included rows among them (the server\'s own sum)', () => {
    const a = row({ number: 'CR-5', total: 1000, creditIls: 10, claims: [claim({ amount: 10, basis: 'excl' })] });
    const inc = row({ number: 'CR-6', total: 500, creditIls: 5, claims: [claim({ amount: 5, basis: 'vat' })], holds: [{ kind: 'included_in', invoiceId: a.invoiceId }] });
    expect(buildPayRun([a, inc], new Map()).credit).toEqual({ agorot: 1500, byBasis: { excl: 1000, incl: 0, vat: 500 } });
    const bad = row({ number: 'CR-7', total: 1000, creditIls: 30, claims: [claim({ amount: 30, basis: 'excl', resolutionStatus: 'open' }), claim({ amount: 5, basis: 'vat' })] });
    expect(buildPayRun([a, bad], new Map()).credit).toEqual({ agorot: 4000, byBasis: null });
    expect(buildPayRun([], new Map()).credit).toEqual({ agorot: 0, byBasis: { excl: 0, incl: 0, vat: 0 } });
  });
});

describe('invariants over random runs', () => {
  // A small seeded generator: the same runs every time.
  function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const ROLES: GapRole[] = ['owner', 'manager', 'bookkeeper'];

  function randomRun(seed: number) {
    const r = rng(seed);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
    const viewer = pick(ROLES);
    const rows: PayRunRow[] = [];
    const entries = new Map<string, InvoiceHoldingEntry>();
    for (let i = 0; i < 40; i++) {
      const total = Math.round(r() * 1e7) / 100; // numeric(12,2)
      const kind = pick(['none', 'none', 'decision', 'duplicate', 'page_question', 'pending_link', 'missing_allocation', 'awaiting_count', 'included_in'] as const);
      const holds: HoldReason[] =
        kind === 'none'
          ? []
          : kind === 'decision'
            ? [decisionHold()]
            : kind === 'duplicate'
              ? [{ kind: 'duplicate', ils: total }]
              : kind === 'missing_allocation'
                ? [{ kind, vatIls: 10 }]
                : kind === 'included_in'
                  ? [{ kind, invoiceId: 'carrier' }]
                  : [{ kind }];
      const x = row({ number: `R-${seed}-${i}`, total, holds });
      rows.push(x);
      if (r() < 0.1) continue; // its call failed
      const role = pick(ROLES);
      const withGap = kind === 'decision' || (kind !== 'included_in' && r() < 0.5);
      const h = withGap
        ? { ...holding({ role, viewer, since: new Date(Date.UTC(2026, 9, 1 + Math.floor(r() * 20))).toISOString(), excl: Math.floor(r() * 10000), canAct: r() < 0.6 }), mine: role === viewer }
        : null;
      entries.set(x.invoiceId, entry(x, h, { pageQuestionOpen: kind === 'page_question' || r() < 0.1 }));
    }
    return { rows, entries };
  }

  /** The server's own sums (`payRun.list`, routers/payRun.ts): included rows in neither. */
  function serverSums(rows: readonly PayRunRow[]) {
    let held = 0;
    let heldCount = 0;
    let payable = 0;
    let payableCount = 0;
    for (const x of rows) {
      if (x.paidWith) continue;
      if (x.selectable) {
        payable += agorotOf(x.totalInclVat);
        payableCount += 1;
      } else {
        held += agorotOf(x.totalInclVat);
        heldCount += 1;
      }
    }
    return { held, heldCount, payable, payableCount };
  }

  it('the groups add up to the server\'s held figure and count to the agora; at most one "להחלטה" is filled, on the first group with one', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { rows, entries } = randomRun(seed);
      const m = buildPayRun(rows, entries);
      const sv = serverSums(rows);
      expect([m.heldAgorot, m.heldCount, m.payableAgorot, m.payable.length]).toEqual([sv.held, sv.heldCount, sv.payable, sv.payableCount]);
      expect(m.groups.reduce((s, g) => s + g.sumAgorot, 0)).toBe(sv.held);
      const decides = m.groups.filter((g) => g.action?.kind === 'decide');
      const filled = decides.filter((g) => g.action?.kind === 'decide' && g.action.filled);
      expect(filled.length).toBe(decides.length > 0 ? 1 : 0);
      if (decides.length > 0) expect(filled[0]).toBe(decides[0]);
      // Every listed row is in exactly one place.
      const placed = [...m.groups.flatMap((g) => [...g.rows, ...g.included].map((h) => h.row.invoiceId)), ...m.payable.map((p) => p.row.invoiceId)];
      expect(placed.sort()).toEqual(rows.map((x) => x.invoiceId).sort());
    }
  });
});
