import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  auditLog,
  createDb,
  discrepancies,
  eq,
  goodsReceipts,
  grLines,
  invoices,
  matchRuns,
  memberships,
  notificationsOutbox,
  poLines,
  purchaseOrders,
  recoveryClaims,
  restaurants,
  suppliers,
  testDbUrl,
  users,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { deliveryNoteCoverage as ledgerCoverage } from '../ledger/coverage';
import { deliveryNoteCoverage as matchCoverage } from '../match/consolidated';
import { missingDocsEmail } from '../missingDocs/email';
import { missingDocsReport, missingDocsSupplierDraft, previousMonth } from '../missingDocs/report';
import { monthWindow } from '../routers/close';
import { resetDb, seedTenant, type Tenant } from './fixtures';

/**
 * AU-18 (A23) · "what is missing for last month": one restaurant, one Israel month, per supplier.
 * Fixed clock: 08.12.2026 08:00 in Israel, the month is November 2026. Nothing here is a leak.
 */

const db = createDb(testDbUrl());
const NOW = new Date('2026-12-08T08:00:00+02:00');
const MONTH = '2026-11';
let A: Tenant;
let B: Tenant;

function callerFor(t: Tenant, role: Session['role'] = 'bookkeeper') {
  const ctx: AppContext = { db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } };
  return appRouter.createCaller(ctx);
}

const features = (t: Tenant, f: Record<string, boolean>) =>
  db.update(restaurants).set({ settings: { features: f } as never }).where(eq(restaurants.id, t.restaurantId));

/** A delivery note on its own order, ₪8.50 a unit before VAT. */
async function note(t: Tenant, at: string, o: { qty?: string; number?: string; status?: 'completed' | 'partial' | 'pending'; supplierId?: string } = {}) {
  const when = new Date(at);
  const [po] = await db
    .insert(purchaseOrders)
    .values({ restaurantId: t.restaurantId, supplierId: o.supplierId ?? t.supplierId, expectedDeliveryAt: when, status: 'sent', source: 'manual' })
    .returning({ id: purchaseOrders.id });
  const [line] = await db
    .insert(poLines)
    .values({ poId: po!.id, rawDescription: 'עגבניות', qtyOrdered: o.qty ?? '4', unit: 'kg', unitPriceExpected: '8.5' })
    .returning({ id: poLines.id });
  const [gr] = await db
    .insert(goodsReceipts)
    .values({
      restaurantId: t.restaurantId,
      poId: po!.id,
      receivedBy: t.ownerUserId,
      status: o.status ?? 'completed',
      receivedAt: when,
      notes: o.number ? `ת.מ. ${o.number}` : null,
    })
    .returning({ id: goodsReceipts.id });
  await db.insert(grLines).values({ grId: gr!.id, poLineId: line!.id, qtyReceived: o.qty ?? '4', qtyRejected: '0' });
  return { poId: po!.id, grId: gr!.id };
}

async function invoice(
  t: Tenant,
  o: {
    day?: string;
    excl?: string;
    vat?: string;
    incl?: string;
    status?: 'parsed' | 'matched' | 'disputed' | 'approved' | 'paid';
    number?: string;
    raw?: Record<string, unknown>;
    allocation?: string;
    supplierId?: string;
  } = {},
) {
  const [row] = await db
    .insert(invoices)
    .values({
      restaurantId: t.restaurantId,
      supplierId: o.supplierId ?? t.supplierId,
      invoiceNumber: o.number ?? `N-${Math.random().toString(36).slice(2, 9)}`,
      invoiceDate: o.day ? new Date(`${o.day}T10:00:00+02:00`) : null,
      totalExclVat: o.excl ?? '100.00',
      vatAmount: o.vat ?? '18.00',
      totalInclVat: o.incl ?? '118.00',
      allocationNumber: o.allocation ?? null,
      status: o.status ?? 'matched',
      source: 'photo',
      ...(o.raw ? { ocrPayload: { raw: o.raw } as never } : {}),
    })
    .returning({ id: invoices.id });
  return row!.id;
}

async function run(t: Tenant, invoiceId: string, o: { poId?: string | null; grId?: string | null; at?: string; gaps?: Array<[string, string]> } = {}) {
  const [mr] = await db
    .insert(matchRuns)
    .values({
      restaurantId: t.restaurantId,
      invoiceId,
      poId: o.poId ?? null,
      grId: o.grId ?? null,
      runAt: new Date(o.at ?? '2026-12-01T10:00:00+02:00'),
      overallStatus: 'major',
      totalDiscrepancyAmount: '0.00',
    })
    .returning({ id: matchRuns.id });
  const ids: string[] = [];
  for (const [type, status] of o.gaps ?? []) {
    const [d] = await db
      .insert(discrepancies)
      .values({
        matchRunId: mr!.id,
        restaurantId: t.restaurantId,
        type: type as never,
        severity: 'warn',
        deltaAmount: '50.00',
        requiresRole: 'manager',
        resolutionStatus: status as never,
      })
      .returning({ id: discrepancies.id });
    ids.push(d!.id);
  }
  return ids;
}

async function claim(
  t: Tenant,
  o: { type?: string; status: string; amount: number; credited?: number; sentAt?: string | null; claimedAt?: string },
) {
  const inv = await invoice(t, { day: '2026-11-05', excl: '1000.00', vat: '180.00', incl: '1180.00' });
  const { poId, grId } = await note(t, '2026-11-05T08:00:00+02:00');
  const [d] = await run(t, inv, { poId, grId, gaps: [[o.type ?? 'PRICE_HIGHER', 'accepted']] });
  // The claim never asks for more than the gap itself (the invoice cap), so the gap carries the amount.
  await db.update(discrepancies).set({ deltaAmount: (o.amount / 100).toFixed(2) }).where(eq(discrepancies.id, d!));
  const [c] = await db
    .insert(recoveryClaims)
    .values({
      restaurantId: t.restaurantId,
      discrepancyId: d!,
      supplierId: t.supplierId,
      invoiceId: inv,
      status: o.status as never,
      amountAgorot: o.amount,
      creditedAgorot: o.credited ?? 0,
      claimedAt: new Date(o.claimedAt ?? '2026-11-20T10:00:00+02:00'),
      letterSentAt: o.sentAt === null ? null : new Date(o.sentAt ?? '2026-11-28T10:00:00+02:00'),
    })
    .returning({ id: recoveryClaims.id });
  return { claimId: c!.id, invoiceId: inv };
}

const report = (t: Tenant = A, month = MONTH) => missingDocsReport(db, t.restaurantId, month, NOW);

afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  // An e-mail provider exists (only looked at: nothing here dispatches).
  vi.stubEnv('RESEND_API_KEY', 'test-only');
  await resetDb(db);
  A = await seedTenant(db, 'A');
  B = await seedTenant(db, 'B');
  for (const t of [A, B]) await features(t, { supplierLedger: true, vatAtRisk: true, recovery: true });
});

afterAll(async () => {
  await (db as unknown as { $client?: { end?: () => Promise<void> } }).$client?.end?.();
});

describe('the two coverage functions on one seed (why the report takes match/consolidated.ts)', () => {
  const window = () => monthWindow(MONTH, 'Asia/Jerusalem');
  const states = async () => {
    const { start, end } = window();
    const [m, l] = await Promise.all([
      matchCoverage(db, A.restaurantId, A.supplierId, start, end),
      ledgerCoverage(db, A.restaurantId, A.supplierId, start, end),
    ]);
    const of = (rows: Array<{ grId: string; state: string }>) => Object.fromEntries(rows.map((r) => [r.grId, r.state]));
    return { match: of(m), ledger: of(l) };
  };

  it('agree on a plain unbilled note and on a note its invoice was checked against', async () => {
    const open = await note(A, '2026-11-03T08:00:00+02:00');
    const billed = await note(A, '2026-11-04T08:00:00+02:00');
    await run(A, await invoice(A, { day: '2026-11-04' }), billed);
    const s = await states();
    expect(s.match).toEqual({ [open.grId]: 'not_invoiced', [billed.grId]: 'covered' });
    expect(s.ledger).toEqual(s.match);
  });

  it('differ: an invoice checked against the order only, never against the note, hides the note in the ledger', async () => {
    const n = await note(A, '2026-11-03T08:00:00+02:00');
    await run(A, await invoice(A, { day: '2026-11-04' }), { poId: n.poId, grId: null });
    const s = await states();
    expect(s.match[n.grId]).toBe('not_invoiced');
    expect(s.ledger[n.grId]).toBe('covered');
  });

  it('differ: a number listed with leading zeros on a consolidated invoice is the same note only in match/', async () => {
    const n = await note(A, '2026-11-03T08:00:00+02:00', { number: '7702' });
    await invoice(A, {
      day: '2026-11-30',
      status: 'parsed',
      raw: { kind: 'consolidated', periodStart: '2026-11-01', periodEnd: '2026-11-30', deliveryNotes: [{ number: '007702', date: '2026-11-03' }] },
    });
    const s = await states();
    expect(s.match[n.grId]).toBe('in_consolidated');
    expect(s.ledger[n.grId]).toBe('not_invoiced');
  });

  it('the report and the month close show the same count and the same ₪', async () => {
    const other = (await db.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'מאפיית הצפון' }).returning({ id: suppliers.id }))[0]!.id;
    await note(A, '2026-11-03T08:00:00+02:00', { qty: '4' });
    await note(A, '2026-11-09T08:00:00+02:00', { qty: '3', supplierId: other });
    const poOnly = await note(A, '2026-11-10T08:00:00+02:00', { qty: '2' });
    await run(A, await invoice(A, { day: '2026-11-10' }), { poId: poOnly.poId });
    const billed = await note(A, '2026-11-11T08:00:00+02:00', { qty: '50' });
    await run(A, await invoice(A, { day: '2026-11-11' }), billed);
    await note(B, '2026-11-03T08:00:00+02:00', { qty: '90' });

    const close = await callerFor(A).close.checklist({ month: MONTH });
    const r = await report();
    expect(close.deliveryNotes).toEqual({ count: 3, amountIls: 76.5 });
    expect(r.totals.notes).toEqual({ count: 3, valueExclAgorot: 7_650 });
  });
});

describe('missingDocsReport', () => {
  it('delivery notes nobody billed: the number, the Israel day and the value before VAT, in agorot', async () => {
    const n = await note(A, '2026-11-03T08:00:00+02:00', { number: '4512' });
    const r = await report();
    expect(r.suppliers).toHaveLength(1);
    expect(r.suppliers[0]).toMatchObject({
      supplierId: A.supplierId,
      openItems: 1,
      notesWithoutInvoice: [{ grId: n.grId, poId: n.poId, number: '4512', day: '2026-11-03', valueExclAgorot: 3_400 }],
      invoicesWithoutNote: [],
      missingAllocation: [],
      creditsOwed: null,
    });
  });

  it('a note listed on a consolidated invoice that waits is not missing', async () => {
    await note(A, '2026-11-03T08:00:00+02:00', { number: '4512' });
    await invoice(A, {
      day: '2026-11-30',
      status: 'parsed',
      raw: { kind: 'consolidated', periodStart: '2026-11-01', periodEnd: '2026-11-30', deliveryNotes: [{ number: '4512', date: '2026-11-03' }] },
    });
    expect((await report()).totals.notes).toEqual({ count: 0, valueExclAgorot: 0 });
  });

  it('the month is the Israel month: 30.11 23:30 is November, 01.12 00:30 is December', async () => {
    const nov = await note(A, '2026-11-30T23:30:00+02:00');
    const dec = await note(A, '2026-12-01T00:30:00+02:00');
    expect((await report()).suppliers[0]!.notesWithoutInvoice.map((n) => n.grId)).toEqual([nov.grId]);
    expect((await report(A, '2026-12')).suppliers[0]!.notesWithoutInvoice.map((n) => n.grId)).toEqual([dec.grId]);
  });

  it('invoices without a delivery note: an arrival nobody ordered, and an order nobody received', async () => {
    const unordered = await invoice(A, { day: '2026-11-06', number: 'U-1', incl: '236.00' });
    await run(A, unordered, { gaps: [['UNORDERED_ARRIVAL', 'open']] });
    const pending = await note(A, '2026-11-07T08:00:00+02:00', { status: 'pending' });
    const ordered = await invoice(A, { day: '2026-11-07', number: 'O-1', incl: '118.10' });
    await run(A, ordered, { poId: pending.poId });
    const r = await report();
    expect(r.suppliers[0]!.invoicesWithoutNote).toEqual([
      { invoiceId: unordered, invoiceNumber: 'U-1', day: '2026-11-06', totalInclAgorot: 23_600 },
      { invoiceId: ordered, invoiceNumber: 'O-1', day: '2026-11-07', totalInclAgorot: 11_810 },
    ]);
    expect(r.totals.invoices).toEqual({ count: 2, totalInclAgorot: 35_410 });
  });

  it('an invoice is not listed when its note exists, when the arrival was decided, when it is consolidated, unchecked, a copy or part of another', async () => {
    const n = await note(A, '2026-11-07T08:00:00+02:00');
    await run(A, await invoice(A, { day: '2026-11-07' }), n); // has its note
    const poOnly = await note(A, '2026-11-08T08:00:00+02:00');
    await run(A, await invoice(A, { day: '2026-11-08' }), { poId: poOnly.poId }); // the order was received
    await run(A, await invoice(A, { day: '2026-11-09' }), { gaps: [['UNORDERED_ARRIVAL', 'accepted']] });
    await run(A, await invoice(A, { day: '2026-11-09' }), { gaps: [['MISSING_ON_INVOICE', 'open']] });
    await run(A, await invoice(A, { day: '2026-11-10', raw: { kind: 'consolidated' } }), { gaps: [['UNORDERED_ARRIVAL', 'open']] });
    await run(A, await invoice(A, { day: '2026-11-11', status: 'parsed' }), { gaps: [['UNORDERED_ARRIVAL', 'open']] });
    const first = await invoice(A, { day: '2026-11-12', number: 'D-1' });
    await run(A, first, { gaps: [['UNORDERED_ARRIVAL', 'open']] });
    await run(A, await invoice(A, { day: '2026-11-12', number: 'D-1b' }), { gaps: [['UNORDERED_ARRIVAL', 'open'], ['DUPLICATE_INVOICE', 'open']] });
    await run(A, await invoice(A, { day: '2026-11-12', raw: { paidWith: { invoiceId: first } } }), { gaps: [['UNORDERED_ARRIVAL', 'open']] });
    const r = await report();
    expect(r.suppliers[0]!.invoicesWithoutNote.map((i) => i.invoiceId)).toEqual([first]);
  });

  it('a copy a person confirmed (AU-10) is in no part, and hides no note', async () => {
    await note(A, '2026-11-03T08:00:00+02:00', { number: '4512' });
    const original = await invoice(A, { day: '2026-11-03', number: 'C-1', status: 'parsed' });
    const same = { duplicateOf: { invoiceId: original, invoiceNumber: 'C-1', basis: 'cross_channel' } };
    // Checked before a person answered: still an arrival without a note, and now a copy.
    await run(A, await invoice(A, { day: '2026-11-03', number: 'C-2', raw: same }), { gaps: [['UNORDERED_ARRIVAL', 'open']] });
    // Would need an allocation number on its own.
    await invoice(A, { day: '2026-11-04', number: 'C-3', excl: '6000.00', vat: '1080.00', incl: '7080.00', raw: same });
    // A consolidated copy lists the note: the copy is no bill, so the note is still missing one.
    await invoice(A, {
      day: '2026-11-30',
      number: 'C-4',
      status: 'parsed',
      raw: { kind: 'consolidated', periodStart: '2026-11-01', periodEnd: '2026-11-30', deliveryNotes: [{ number: '4512', date: '2026-11-03' }], ...same },
    });
    const { totals } = await report();
    expect(totals.notes?.count).toBe(1);
    expect(totals.invoices).toEqual({ count: 0, totalInclAgorot: 0 });
    expect(totals.allocation).toEqual({ count: 0, vatAgorot: 0 });
    expect(totals.credits?.count).toBe(0);
  });

  it('only the latest check counts', async () => {
    const inv = await invoice(A, { day: '2026-11-07' });
    const n = await note(A, '2026-11-07T08:00:00+02:00');
    await run(A, inv, { at: '2026-11-08T10:00:00+02:00', gaps: [['UNORDERED_ARRIVAL', 'open']] });
    await run(A, inv, { ...n, at: '2026-11-09T10:00:00+02:00' });
    expect((await report()).totals.invoices.count).toBe(0);
  });

  it('an invoice whose date was not read belongs to the month it came in, with no date shown', async () => {
    const inv = await invoice(A, {});
    await db.update(invoices).set({ createdAt: new Date('2026-11-15T10:00:00+02:00') }).where(eq(invoices.id, inv));
    await run(A, inv, { gaps: [['UNORDERED_ARRIVAL', 'open']] });
    expect((await report()).suppliers[0]!.invoicesWithoutNote).toMatchObject([{ invoiceId: inv, day: null }]);
  });

  it('allocation numbers: the month only, the VAT in its own field, 0% VAT and a valid number never appear', async () => {
    const n = await note(A, '2026-11-20T08:00:00+02:00');
    const missing = await invoice(A, { day: '2026-11-20', number: 'B-1', excl: '6000.00', vat: '1080.00', incl: '7080.00' });
    await run(A, missing, n);
    await invoice(A, { day: '2026-11-21', excl: '6000.00', vat: '1080.00', incl: '7080.00', allocation: '123456789' });
    await invoice(A, { day: '2026-11-22', excl: '4000.00', vat: '720.00', incl: '4720.00' });
    await invoice(A, { day: '2026-10-31', excl: '9000.00', vat: '1620.00', incl: '10620.00' });
    await invoice(A, { day: '2026-12-01', excl: '9000.00', vat: '1620.00', incl: '10620.00' });
    const produce = (
      await db.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ירקות השדה', vatRate: '0' }).returning({ id: suppliers.id })
    )[0]!.id;
    await invoice(A, { day: '2026-11-22', excl: '8000.00', vat: '0', incl: '8000.00', supplierId: produce });
    const r = await report();
    expect(r.totals.allocation).toEqual({ count: 1, vatAgorot: 108_000 });
    expect(r.suppliers).toHaveLength(1);
    expect(r.suppliers[0]!.missingAllocation).toEqual([
      { invoiceId: missing, invoiceNumber: 'B-1', day: '2026-11-20', vatAgorot: 108_000, stage: 'new', requestedAt: null, daysLeft: 163 },
    ]);
  });

  it('credits owed: asked and still open; never an unsent request, an undecided gap or a later letter', async () => {
    const sent = await claim(A, { status: 'letter_sent', amount: 5_000 });
    const partly = await claim(A, { status: 'credited', amount: 4_000, credited: 1_500, sentAt: '2026-11-18T10:00:00+02:00' });
    await claim(A, { status: 'claimed', amount: 9_000, sentAt: null });
    await claim(A, { status: 'letter_sent', amount: 9_000, sentAt: '2026-12-02T10:00:00+02:00' });
    await claim(A, { status: 'recovered', amount: 9_000, credited: 9_000 });
    await run(A, await invoice(A, { day: '2026-11-05' }), { gaps: [['PRICE_HIGHER', 'open']] });
    const r = await report();
    const owed = r.suppliers.find((s) => s.supplierId === A.supplierId)!.creditsOwed!;
    expect(owed).toMatchObject({ count: 2, owed: { excl: 7_500, incl: 0, vat: 0 }, oldestDays: 20 });
    expect(owed.claims.map((c) => [c.claimId, c.owedAgorot, c.basis, c.days])).toEqual([
      [partly.claimId, 2_500, 'excl', 20],
      [sent.claimId, 5_000, 'excl', 10],
    ]);
    expect(r.totals.credits).toEqual({ count: 2, owed: { excl: 7_500, incl: 0, vat: 0 } });
  });

  it('amounts on two VAT bases are never added', async () => {
    await claim(A, { status: 'letter_sent', amount: 5_000 });
    await claim(A, { status: 'letter_sent', amount: 1_800, type: 'VAT_MISMATCH' });
    expect((await report()).totals.credits).toEqual({ count: 2, owed: { excl: 5_000, incl: 0, vat: 1_800 } });
  });

  it('a part the restaurant does not have is null, never zero', async () => {
    await note(A, '2026-11-03T08:00:00+02:00');
    await features(A, {});
    const r = await report();
    expect(r.totals).toEqual({ notes: null, invoices: { count: 0, totalInclAgorot: 0 }, allocation: null, credits: null });
    expect(r.suppliers).toEqual([]);
    expect(r.openItems).toBe(0);
  });

  it('suppliers with more missing come first, and another restaurant never shows', async () => {
    const big = (await db.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ת' }).returning({ id: suppliers.id }))[0]!.id;
    await note(A, '2026-11-03T08:00:00+02:00');
    await note(A, '2026-11-04T08:00:00+02:00', { supplierId: big });
    await note(A, '2026-11-05T08:00:00+02:00', { supplierId: big });
    await note(B, '2026-11-05T08:00:00+02:00');
    const r = await report();
    expect(r.suppliers.map((s) => [s.supplierId, s.openItems])).toEqual([[big, 2], [A.supplierId, 1]]);
  });

  it('reads only: no business row, no audit row, no message', async () => {
    await note(A, '2026-11-03T08:00:00+02:00');
    const count = async () => [(await db.select().from(auditLog)).length, (await db.select().from(notificationsOutbox)).length, (await db.select().from(discrepancies)).length];
    const before = await count();
    await report();
    expect(await count()).toEqual(before);
  });
});

describe('previousMonth', () => {
  it('is the month before, on the Israel calendar', () => {
    expect(previousMonth(new Date('2026-12-08T06:00:00Z'), 'Asia/Jerusalem')).toBe('2026-11');
    // 31.12 23:00 UTC is already January in Israel.
    expect(previousMonth(new Date('2026-12-31T23:00:00Z'), 'Asia/Jerusalem')).toBe('2026-12');
    expect(previousMonth(new Date('2027-01-08T06:00:00Z'), 'Asia/Jerusalem')).toBe('2026-12');
  });
});

describe('the request to a supplier', () => {
  it('asks for the notes’ invoice and for allocation numbers, polite, no amounts, and opens the person’s own mail and WhatsApp', async () => {
    await db.update(suppliers).set({ contactEmail: 'office@supplier.test', contactWhatsapp: '054-1234567' }).where(eq(suppliers.id, A.supplierId));
    await note(A, '2026-11-03T08:00:00+02:00', { number: '4512' });
    await note(A, '2026-11-09T08:00:00+02:00');
    await invoice(A, { day: '2026-11-20', number: 'B-1', excl: '6000.00', vat: '1080.00', incl: '7080.00' });
    const d = (await missingDocsSupplierDraft(db, A.restaurantId, A.supplierId, MONTH, NOW))!;
    expect(d.text).toContain('חודש 11/2026');
    expect(d.text).toContain('תעודה 4512 מיום 03.11.2026');
    // A number that nobody recorded is not "no number": the supplier's paper has one.
    expect(d.text).toContain('• תעודה מיום 09.11.2026');
    expect(d.text).toContain('חשבונית מרכזת');
    expect(d.text).toContain('חשבונית B-1 מיום 20.11.2026');
    expect(d.text).not.toMatch(/₪|ריכוז|דרישה|תביעה|חוב/);
    expect(d.waHref).toMatch(/^https:\/\/wa\.me\/972541234567\?text=/);
    expect(d.mailtoHref).toMatch(/^mailto:office@supplier\.test\?subject=/);
  });

  it('no contact details: the text alone; nothing to ask: no text; unknown supplier: null', async () => {
    await note(A, '2026-11-03T08:00:00+02:00', { number: '4512' });
    expect(await missingDocsSupplierDraft(db, A.restaurantId, A.supplierId, MONTH, NOW)).toMatchObject({ waHref: null, mailtoHref: null });
    expect(await missingDocsSupplierDraft(db, A.restaurantId, A.supplierId, '2026-10', NOW)).toMatchObject({ text: '', waHref: null, mailtoHref: null });
    expect(await missingDocsSupplierDraft(db, A.restaurantId, B.supplierId, MONTH, NOW)).toBeNull();
  });
});

describe('the e-mail', () => {
  it('has one line per part with its VAT basis, one per supplier, and the link; nothing when nothing is missing', async () => {
    await note(A, '2026-11-03T08:00:00+02:00');
    await invoice(A, { day: '2026-11-20', excl: '6000.00', vat: '1080.00', incl: '7080.00' });
    const m = missingDocsEmail(await report(), { restaurantId: A.restaurantId, baseUrl: 'https://app.test', locale: 'he' })!;
    expect(m.subject).toBe('מה חסר לחודש 11/2026');
    expect(m.text).toContain('לפני מע״מ');
    expect(m.text).toMatch(/1,080/);
    expect(m.text).not.toMatch(/7,080|1,114/); // never a total, never two bases added
    expect(m.text).toContain('ספק A');
    expect(m.text).toContain(encodeURIComponent('/dashboard/close/missing-docs?month=2026-11'));
    expect(m.text).not.toMatch(/ריכוז|הפסד|דליפה|חריגה|הפרש|דרישה|תביעה/);
    expect(missingDocsEmail(await report(A, '2026-10'), { restaurantId: A.restaurantId, baseUrl: 'https://app.test', locale: 'he' })).toBeNull();
  });
});

describe('missingDocs router', () => {
  /** The router reads the real clock, so its rows go into the real previous month. */
  const last = () => previousMonth(new Date(), 'Asia/Jerusalem');
  const inLast = () => `${last()}-10T08:00:00+02:00`;
  /** Every row but the fixture's own two. */
  const sentRows = async () => (await db.select().from(notificationsOutbox)).filter((o) => !o.target.startsWith('ops-'));

  it('report: last month by default, this month marked open, a future or far month refused', async () => {
    await note(A, inLast());
    const r = await callerFor(A).missingDocs.report({});
    expect(r).toMatchObject({ month: last(), closed: true, openItems: 1, canSend: true });
    expect((await callerFor(A, 'manager').missingDocs.report({ month: last() })).canSend).toBe(false);
    const thisMonth = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' }).format(new Date());
    expect((await callerFor(A).missingDocs.report({ month: thisMonth })).closed).toBe(false);
    await expect(callerFor(A).missingDocs.report({ month: '2020-01' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(callerFor(A).missingDocs.report({ month: '2099-01' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  /** With a provider, reserved addresses such as @attack.test are dropped as undeliverable. */
  const reachable = (t: typeof A) => db.update(users).set({ email: 'au18-owner@example.com' }).where(eq(users.id, t.ownerUserId));

  it('sendNow: one message to the caller, once a month, with its audit row', async () => {
    await note(A, inLast());
    await reachable(A);
    const first = await callerFor(A).missingDocs.sendNow({ month: last() });
    expect(first).toMatchObject({ queued: true });
    const again = await callerFor(A).missingDocs.sendNow({ month: last() });
    expect(again).toMatchObject({ queued: false, reason: 'already_sent' });
    const rows = await sentRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: 'email', target: 'au18-owner@example.com' });
    expect(rows[0]!.dedupeKey).toBe(`au:A23:${last()}:${A.restaurantId}:${A.restaurantId}:${A.ownerUserId}:email`);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'missingDocs.sent'));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after).toMatchObject({ month: last(), automationId: 'A23', openItems: 1 });
  });

  it('sendNow: with no e-mail provider it says so, queues nothing, and the month stays open', async () => {
    await note(A, inLast());
    await reachable(A);
    vi.stubEnv('RESEND_API_KEY', '');
    expect(await callerFor(A).missingDocs.sendNow({ month: last() })).toEqual({ queued: false, scheduledAt: null, reason: 'not_connected' });
    expect(await sentRows()).toHaveLength(0);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'missingDocs.sent'))).toHaveLength(0);

    vi.stubEnv('RESEND_API_KEY', 'test-only');
    expect(await callerFor(A).missingDocs.sendNow({ month: last() })).toMatchObject({ queued: true });
    expect(await sentRows()).toHaveLength(1);
  });

  it('sendNow: nothing missing sends nothing', async () => {
    await features(A, {});
    await db.delete(matchRuns).where(eq(matchRuns.restaurantId, A.restaurantId));
    expect(await callerFor(A).missingDocs.sendNow({ month: last() })).toEqual({ queued: false, scheduledAt: null, reason: 'empty' });
    expect(await sentRows()).toHaveLength(0);
  });

  it('sendNow: a caller without an address is told so', async () => {
    await note(A, inLast());
    const [u] = await db.insert(users).values({ email: 'not-an-address', name: 'x' }).returning({ id: users.id });
    await db.insert(memberships).values({ userId: u!.id, restaurantId: A.restaurantId, role: 'bookkeeper' });
    const c = appRouter.createCaller({ db, session: { userId: u!.id, restaurantId: A.restaurantId, role: 'bookkeeper' } });
    expect(await c.missingDocs.sendNow({ month: last() })).toMatchObject({ queued: false, reason: 'no_address' });
  });

  it('requestDraft: returns the text, writes who opened it, sends nothing', async () => {
    await note(A, inLast(), { number: '77' });
    const d = await callerFor(A).missingDocs.requestDraft({ supplierId: A.supplierId, month: last() });
    expect(d.text).toContain('77');
    const [a] = await db.select().from(auditLog).where(eq(auditLog.action, 'missingDocs.request_opened'));
    expect(a).toMatchObject({ restaurantId: A.restaurantId, entityType: 'supplier', entityId: A.supplierId });
    expect(a!.after).toMatchObject({ month: last(), automationId: 'A23' });
    expect(await sentRows()).toHaveLength(0);
  });
});
