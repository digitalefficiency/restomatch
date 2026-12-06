import { describe, expect, it } from 'vitest';
import { buildPayRun, GROUP_ORDER, holdingChunks, PLACE_OF_REASON, placeOfRow, type Group } from '../model';
import { decisionHold, demo, entry, holding, row } from './fixtures';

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
    expect(m.sentence).toEqual({ gaps: 4, open: { excl: 29600, incl: 0, vat: 0 }, invoices: 4, invoiceAgorot: 1014893 });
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
    expect(forViewer('owner').sentence).toEqual({ gaps: 1, open: { excl: 0, incl: 117000, vat: 0 }, invoices: 1, invoiceAgorot: 117000 });
  });

  it('a held copy with nothing left to decide sits in the last group', () => {
    const dup = row({ number: 'DUP-2', total: 500, holds: [{ kind: 'duplicate', ils: 500 }] });
    const m = buildPayRun([dup], new Map([[dup.invoiceId, entry(dup, null)]]));
    expect(m.groups.map((g) => g.id)).toEqual(['other']);
    expect(m.sentence).toBeNull();
  });

  it('an open page sits in the last group even with a gap, and is summed in "בהשהיה"', () => {
    const pq = row({ number: 'PQ-1', total: 1000, holds: [{ kind: 'page_question' }, { kind: 'pending_link' }] });
    const h = holding({ role: 'owner', viewer: 'owner', since: '2026-10-20T08:00:00Z', excl: 5000 });
    const m = buildPayRun([pq], new Map([[pq.invoiceId, entry(pq, h, { pageQuestionOpen: true })]]));
    expect(m.groups.map((g) => [g.id, g.count, g.sumAgorot])).toEqual([['other', 1, 100000]]);
    expect(m.groups[0]!.rows[0]!.others.map((o) => o.kind)).toEqual(['pending_link']);
    expect(m.sentence).toBeNull();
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

  it('a decision whose holding could not be read goes to the last group, with no role', () => {
    const r = row({ number: 'NOH-1', total: 400, holds: [decisionHold(20, 400)] });
    const m = buildPayRun([r], new Map());
    expect(m.groups.map((g) => [g.id, g.role])).toEqual([['other', null]]);
    expect(m.sentence).toBeNull();
  });

  it('a decision with a missing number stays in its decision group and keeps the second reason', () => {
    const r = row({ number: 'DA-1', total: 900, holds: [decisionHold(30, 900), { kind: 'missing_allocation', vatIls: 137.29 }] });
    const m = buildPayRun([r], new Map([[r.invoiceId, entry(r, holding({ role: 'manager', viewer: 'manager', since: '2026-10-22T08:00:00Z', excl: 3000 }))]]));
    expect(m.groups.map((g) => g.id)).toEqual(['mine']);
    expect(m.groups[0]!.rows[0]!.others).toEqual([{ kind: 'missing_allocation', vatIls: 137.29 }]);
    expect(group(m, 'alloc')).toBeUndefined();
  });

  it('"להחלטה" never jumps to an invoice with a page open in the inbox', () => {
    const a = row({ number: 'A-1', total: 100, holds: [decisionHold()] });
    const b = row({ number: 'B-1', total: 100, holds: [decisionHold()] });
    const ha = holding({ role: 'owner', viewer: 'owner', since: '2026-10-10T08:00:00Z', excl: 100 });
    const hb = holding({ role: 'owner', viewer: 'owner', since: '2026-10-12T08:00:00Z', excl: 100 });
    const both = buildPayRun([a, b], new Map([[a.invoiceId, entry(a, ha, { pageQuestionOpen: true })], [b.invoiceId, entry(b, hb)]]));
    expect(both.groups[0]!.action).toMatchObject({ kind: 'decide', invoiceId: b.invoiceId, gapId: hb.decideGapId });
    const onlyPaged = buildPayRun([a], new Map([[a.invoiceId, entry(a, ha, { pageQuestionOpen: true })]]));
    expect(onlyPaged.groups[0]!.action).toEqual({ kind: 'none' });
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
});
