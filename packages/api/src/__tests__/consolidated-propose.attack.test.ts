import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  and,
  applyAuditImmutableRls,
  applyAuthCredentialTables,
  applyCoreTenantRls,
  asc,
  auditLog,
  createDb,
  ensureRlsAppRole,
  eq,
  goodsReceipts,
  grLines,
  inArray,
  invoiceLines,
  invoices,
  matchRuns,
  poLines,
  products,
  purchaseOrders,
  restaurants,
  sql,
  suppliers,
  testDbUrl,
  users,
  type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { consolidatedProposal } from '../match/consolidated';
import { chooseSet, latestSetChoice, undoSetChoice } from '../match/consolidatedChoice';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/**
 * AU-09 on the RLS-enforced app role: `consolidated.proposeSet` / `chooseSet` / `undoSet`.
 * Fixed dates (October 2026, stated period), so no case depends on the day it runs.
 */
const TEST_DB_URL = testDbUrl();
const ownerDb = createDb(TEST_DB_URL);
let appDb: Database;
let A: Tenant;
let B: Tenant;
let otherSupplierId: string;
let otherSupplierGr: string;
let bInvoice: string;
let bGr: string;
/** Another member of A. */
let otherUser: string;
let salt: string;

const caller = (t: Tenant, role: Session['role'] = 'bookkeeper', userId = t.ownerUserId) =>
  appRouter.createCaller({ db: appDb, session: { userId, restaurantId: t.restaurantId, role } } satisfies AppContext).consolidated;

/** 23:30 in Israel on 31.10.2026: still October there (and the clocks went back on the 25th). */
const at = (day: number, utc = '06:00') => new Date(`2026-10-${String(day).padStart(2, '0')}T${utc}:00Z`);

async function note(t: Tenant, qty: number, when: Date, o: { price?: number; supplierId?: string; number?: string; status?: 'completed' | 'pending'; salt?: number } = {}) {
  const supplierId = o.supplierId ?? t.supplierId;
  const [po] = await ownerDb.insert(purchaseOrders).values({ restaurantId: t.restaurantId, supplierId, expectedDeliveryAt: when, status: 'closed', source: 'manual' }).returning();
  const [pl] = await ownerDb.insert(poLines).values({ poId: po!.id, productId: t.productId, qtyOrdered: String(qty), unit: 'kg', unitPriceExpected: String(o.price ?? 8.5) }).returning();
  const [gr] = await ownerDb
    .insert(goodsReceipts)
    .values({ restaurantId: t.restaurantId, poId: po!.id, receivedAt: when, status: o.status ?? 'completed', notes: o.number ? `ת.מ. ${o.number}` : null })
    .returning();
  await ownerDb.insert(grLines).values({ grId: gr!.id, poLineId: pl!.id, productId: t.productId, qtyReceived: String(qty), qtyRejected: '0' });
  if (o.salt) {
    const [sl] = await ownerDb.insert(poLines).values({ poId: po!.id, productId: salt, qtyOrdered: String(o.salt), unit: 'kg', unitPriceExpected: '4' }).returning();
    await ownerDb.insert(grLines).values({ grId: gr!.id, poLineId: sl!.id, productId: salt, qtyReceived: String(o.salt), qtyRejected: '0' });
  }
  return gr!.id;
}
type Line = { qty: number; price: number; text?: string; product?: boolean | string; unit?: string };
async function invoice(t: Tenant, lines: Line[], listed: string[] = []) {
  const total = lines.reduce((s, l) => s + l.qty * l.price, 0);
  const [inv] = await ownerDb
    .insert(invoices)
    .values({
      restaurantId: t.restaurantId, supplierId: t.supplierId, invoiceNumber: `M-${randomUUID().slice(0, 8)}`, invoiceDate: at(31),
      totalExclVat: total.toFixed(2), vatAmount: (total * 0.18).toFixed(2), totalInclVat: (total * 1.18).toFixed(2), status: 'parsed', source: 'email',
      ocrPayload: { provider: 'reconciled', raw: { kind: 'consolidated', periodStart: '2026-10-01', periodEnd: '2026-10-31', deliveryNotes: listed.map((number) => ({ number })) } } as never,
    })
    .returning();
  await ownerDb.insert(invoiceLines).values(
    lines.map((l) => ({ invoiceId: inv!.id, productId: typeof l.product === 'string' ? l.product : l.product === false ? null : t.productId, rawDescription: l.text ?? 'חודש', qtyBilled: String(l.qty), unit: l.unit ?? 'kg', unitPriceBilled: String(l.price), lineTotal: (l.qty * l.price).toFixed(2) })),
  );
  return inv!.id;
}
const records = (invoiceId: string) =>
  ownerDb
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.entityId, invoiceId), inArray(auditLog.action, ['consolidated.set_chosen', 'consolidated.set_undone'])))
    .orderBy(asc(auditLog.at));
const press = async (t: Tenant, invoiceId: string, grIds: string[], seen = 'x'.repeat(64), role: Session['role'] = 'bookkeeper') =>
  caller(t, role).chooseSet({ invoiceId, grIds, seen, clientMutationId: randomUUID() });
/** Press "נבדק" on what the screen shows. */
async function check(invoiceId: string) {
  const p = (await caller(A).proposeSet({ invoiceId }))!;
  return press(A, invoiceId, p.shown.grIds, p.shown.seen);
}
/** Every row of every table but the audit log and the replay keys, as one digest per table. */
async function everything() {
  const tables = (await ownerDb.execute(sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`)) as unknown as Array<{ tablename: string }>;
  const out: Record<string, string> = {};
  for (const { tablename } of tables) {
    if (['audit_log', 'idempotency_keys'].includes(tablename)) continue;
    const rows = (await ownerDb.execute(sql`SELECT to_jsonb(t)::text AS r FROM ${sql.identifier(tablename)} t ORDER BY 1`)) as unknown as Array<{ r: string }>;
    out[tablename] = `${rows.length}:${createHash('sha256').update(rows.map((x) => x.r).join('\n')).digest('hex')}`;
  }
  return out;
}

const flag = (t: Tenant, on: boolean) =>
  ownerDb.update(restaurants).set({ settings: (on ? { features: { consolidatedMatch: true } } : {}) as never }).where(eq(restaurants.id, t.restaurantId));

beforeAll(async () => {
  await applyCoreTenantRls(TEST_DB_URL);
  await applyAuditImmutableRls(TEST_DB_URL);
  await applyAuthCredentialTables(TEST_DB_URL);
  appDb = createDb(await ensureRlsAppRole(TEST_DB_URL));
});
beforeEach(async () => {
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedTenant(ownerDb, 'A');
  B = await seedTenant(ownerDb, 'B');
  await flag(A, true);
  await flag(B, true);
  salt = (await ownerDb.insert(products).values({ restaurantId: A.restaurantId, canonicalName: 'מלח', category: 'יבש', defaultUnit: 'kg' } as never).returning())[0]!.id;
  const [s] = await ownerDb.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ספק אחר' }).returning();
  otherSupplierId = s!.id;
  otherSupplierGr = await note(A, 4, at(8), { supplierId: otherSupplierId });
  bGr = await note(B, 4, at(8));
  otherUser = (await ownerDb.insert(users).values({ email: `${randomUUID()}@example.com` } as never).returning())[0]!.id;
  bInvoice = await invoice(B, [{ qty: 4, price: 8.5 }]);
});
afterAll(() => resetDb(ownerDb));

describe('consolidated.proposeSet', () => {
  it('one set fits the quantities: the note nobody billed is left out, and the gap is the price', async () => {
    const a = await note(A, 10, at(5));
    const b = await note(A, 6, at(12));
    const c = await note(A, 7, at(20));
    const id = await invoice(A, [{ qty: 16, price: 9 }]);
    const p = (await caller(A).proposeSet({ invoiceId: id }))!;
    expect(p).toMatchObject({ mode: 'search', result: 'exact', more: false, choice: null, flags: { otherMonth: [], billedTwice: [], notInSystem: 0 } });
    expect(p.shown.grIds).toEqual([a, b]);
    expect(p.shown.residual.gapAgorot).toBe(800);
    expect(p.shown.residual.parts.price.agorot).toBe(800);
    expect(p.chosen.deliveryNotes.map((n) => n.grId)).toEqual([a, b]);
    // The same notes through today's read: the same money, line for line (acceptance 3).
    expect(p.chosen).toEqual(await consolidatedProposal(ownerDb, A.restaurantId, id, { grIds: [b, a] }));
    // Without the override the read is as it was: every open note of the period.
    const today = (await caller(A).proposal({ invoiceId: id }))!;
    expect(today.deliveryNotes.map((n) => n.grId)).toEqual([a, b, c]);
    expect(JSON.stringify(p)).not.toContain(bGr);
    expect(JSON.stringify(p)).not.toContain(otherSupplierGr);
  });

  it('two sets fit: both are returned, and the screen compares with every open note until a person chooses', async () => {
    const a = await note(A, 10, at(5));
    const b = await note(A, 6, at(12));
    const c = await note(A, 6, at(20));
    const id = await invoice(A, [{ qty: 16, price: 8.5 }]);
    const p = (await caller(A).proposeSet({ invoiceId: id }))!;
    expect(p.result).toBe('ambiguous');
    expect(p.sets.map((s) => s.grIds)).toEqual([[a, b], [a, c]]);
    expect(p.shown.grIds).toEqual([a, b, c]);
    const r = await press(A, id, p.sets[1]!.grIds, p.sets[1]!.seen);
    expect(r).toMatchObject({ role: 'bookkeeper', upToDate: true, recorded: true });
    const after = (await caller(A).proposeSet({ invoiceId: id }))!;
    expect(after.shown.grIds).toEqual([a, c]);
    expect(after.choice).toEqual({ choiceId: r.choiceId, role: 'bookkeeper', at: r.at, upToDate: true });
    const [row] = await records(id);
    expect(row!.after).toMatchObject({ automationId: 'A14', proposed: 'ambiguous', result: 'option', clean: false, grIds: [a, c].sort() });
  });

  it('none fits: every open note, as today', async () => {
    const a = await note(A, 10, at(5));
    const id = await invoice(A, [{ qty: 16, price: 8.5 }]);
    const p = (await caller(A).proposeSet({ invoiceId: id }))!;
    expect(p).toMatchObject({ result: 'none', sets: [] });
    expect(p.shown.grIds).toEqual([a]);
    expect(p.chosen).toEqual(await caller(A).proposal({ invoiceId: id }));
    expect(p.shown.residual.parts.quantity.agorot).toBe(5100);
  });

  it('a list: exactly the listed notes, and the one that is not in the system is counted', async () => {
    const a = await note(A, 4, at(5), { number: '9001' });
    await note(A, 4, at(6), { number: '9009' });
    await note(B, 4, at(6), { number: '9002' });
    const id = await invoice(A, [{ qty: 4, price: 8.5, text: 'ת.מ. 9001' }, { qty: 3, price: 8.5, text: 'ת.מ. 9002' }], ['9001', '9002']);
    const p = (await caller(A).proposeSet({ invoiceId: id }))!;
    expect(p).toMatchObject({ mode: 'listed', result: 'none', flags: { notInSystem: 1 } });
    expect(p.shown.grIds).toEqual([a]);
    expect(p.shown.residual.parts.unexplained.agorot).toBe(2550);
  });

  it('a line of a note billed on another invoice, and of a note of another month, are their own causes', async () => {
    const a = await note(A, 10, at(5));
    const billed = await note(A, 2, at(6), { number: '9100' });
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: A.invoiceId, grId: billed, overallStatus: 'major' } as never);
    await note(A, 3, new Date('2026-09-20T06:00:00Z'), { number: '9050' });
    const id = await invoice(A, [{ qty: 10, price: 8.5 }, { qty: 2, price: 8.5, text: 'ת.מ. 9100' }, { qty: 3, price: 8.5, text: 'ת.מ. 9050' }]);
    const p = (await caller(A).proposeSet({ invoiceId: id }))!;
    expect(p.shown.grIds).toEqual([a]);
    const { billedTwice, otherMonth, unexplained, quantity } = p.shown.residual.parts;
    expect([billedTwice.agorot, otherMonth.agorot, quantity.agorot, unexplained.agorot]).toEqual([1700, 2550, 0, 0]);
  });

  it('the month is the restaurant’s: 31.10 at 23:30 is October, 01.11 at 00:30 is not', async () => {
    const oct = await note(A, 5, at(31, '21:30'));
    await note(A, 5, at(31, '22:30'));
    const id = await invoice(A, [{ qty: 5, price: 8.5 }]);
    const p = (await caller(A).proposeSet({ invoiceId: id }))!;
    expect(p).toMatchObject({ result: 'exact' });
    expect(p.shown.grIds).toEqual([oct]);
  });

  it('flag off → null; an ordinary invoice → null', async () => {
    const id = await invoice(A, [{ qty: 4, price: 8.5 }]);
    expect(await caller(A).proposeSet({ invoiceId: A.invoiceId })).toBeNull();
    await flag(A, false);
    expect(await caller(A).proposeSet({ invoiceId: id })).toBeNull();
    await expect(press(A, id, [otherSupplierGr])).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('attack', () => {
  it("B's invoice is NOT_FOUND in all three, and a foreign note is NOT_FOUND alone or mixed", async () => {
    const mine = await note(A, 4, at(5));
    const id = await invoice(A, [{ qty: 4, price: 8.5 }]);
    const p = (await caller(A).proposeSet({ invoiceId: id }))!;
    await expect(caller(A).proposeSet({ invoiceId: bInvoice })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(press(A, bInvoice, [mine])).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(caller(A).undoSet({ invoiceId: bInvoice, choiceId: randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const grIds of [[bGr], [mine, bGr], [randomUUID()]]) await expect(press(A, id, grIds, p.shown.seen)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const grIds of [[otherSupplierGr], [mine, otherSupplierGr]]) await expect(press(A, id, grIds, p.shown.seen)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect([...(await records(id)), ...(await records(bInvoice))]).toEqual([]);
  });

  it('the receiver and the chef are refused in all three; owner, manager and bookkeeper are not', async () => {
    const mine = await note(A, 4, at(5));
    const id = await invoice(A, [{ qty: 4, price: 8.5 }]);
    for (const role of ['receiver', 'chef'] as const) {
      await expect(caller(A, role).proposeSet({ invoiceId: id })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(press(A, id, [mine], undefined, role)).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(caller(A, role).undoSet({ invoiceId: id, choiceId: randomUUID() })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    for (const role of ['owner', 'manager', 'bookkeeper'] as const) expect((await caller(A, role).proposeSet({ invoiceId: id }))!.result).toBe('exact');
  });

  it("B cannot take A's check back; any role of A that may check can, and the receiver and the chef cannot", async () => {
    await note(A, 4, at(5));
    const id = await invoice(A, [{ qty: 4, price: 8.5 }]);
    const { choiceId } = await check(id);
    await expect(caller(B).undoSet({ invoiceId: id, choiceId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const role of ['receiver', 'chef'] as const) await expect(caller(A, role).undoSet({ invoiceId: id, choiceId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await latestSetChoice(ownerDb, A.restaurantId, id))!.upToDate).toBe(true);
    expect(await latestSetChoice(ownerDb, B.restaurantId, id)).toBeNull();
    expect(await caller(A, 'manager', otherUser).undoSet({ invoiceId: id, choiceId })).toEqual({ undone: true });
    expect((await records(id)).map((x) => [x.action, x.userId, (x.after as { role: string }).role])).toEqual([
      ['consolidated.set_chosen', A.ownerUserId, 'bookkeeper'],
      ['consolidated.set_undone', otherUser, 'manager'],
    ]);
  });

  it('a check and its undo change no row of any table but the audit log, and make no match run', async () => {
    await note(A, 4, at(5));
    const id = await invoice(A, [{ qty: 4, price: 9 }]);
    const before = await everything();
    const { choiceId } = await check(id);
    expect(await everything()).toEqual(before);
    await caller(A).undoSet({ invoiceId: id, choiceId });
    expect(await everything()).toEqual(before);
    expect(await ownerDb.select().from(matchRuns).where(eq(matchRuns.invoiceId, id))).toEqual([]);
  });
});

describe('the record', () => {
  let id: string;
  let grId: string;
  beforeEach(async () => {
    grId = await note(A, 10, at(5));
    id = await invoice(A, [{ qty: 10, price: 9 }]);
  });
  const today = () => latestSetChoice(ownerDb, A.restaurantId, id);

  it('one audit row, with what was checked and what the product had proposed', async () => {
    expect(await today()).toBeNull();
    const r = await check(id);
    const rows = await records(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toMatchObject({
      automationId: 'A14', mode: 'search', result: 'exact', matchedProposal: true, role: 'bookkeeper', grIds: [grId], subtotalAgorot: 9000, gapAgorot: 500,
      residual: { gapAgorot: 500, notInSystem: 0, parts: { price: 500, quantity: 0, discount: 0, otherMonth: 0, billedTwice: 0, unexplained: 0 } },
    });
    expect(await today()).toMatchObject({ choiceId: r.choiceId, chosenBy: A.ownerUserId, chosenByRole: 'bookkeeper', result: 'exact', grIds: [grId], upToDate: true });
    // Screens get the role, never who.
    expect(JSON.stringify(await caller(A).proposeSet({ invoiceId: id }))).not.toContain(A.ownerUserId);
  });

  it('the same press sent again is the same answer; a second press of the same check adds no row', async () => {
    const p = (await caller(A).proposeSet({ invoiceId: id }))!;
    const call = { invoiceId: id, grIds: p.shown.grIds, seen: p.shown.seen, clientMutationId: randomUUID() };
    const first = await caller(A).chooseSet(call);
    expect(await caller(A).chooseSet(call)).toEqual(first);
    expect(await press(A, id, p.shown.grIds, p.shown.seen)).toEqual({ ...first, recorded: false });
    expect(await records(id)).toHaveLength(1);
    await expect(caller(A).chooseSet({ ...call, seen: 'y'.repeat(64) })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('what changed since the screen was read is not recorded as checked', async () => {
    const p = (await caller(A).proposeSet({ invoiceId: id }))!;
    await ownerDb.update(grLines).set({ qtyReceived: '9' }).where(eq(grLines.grId, grId));
    await expect(press(A, id, p.shown.grIds, p.shown.seen)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await records(id)).toEqual([]);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['a line of the scan was edited', () => ownerDb.update(invoiceLines).set({ unitPriceBilled: '9.10', lineTotal: '91.00' }).where(eq(invoiceLines.invoiceId, id))],
    ['the subtotal was edited', () => ownerDb.update(invoices).set({ totalExclVat: '95.00' }).where(eq(invoices.id, id))],
    ['the receipt was counted again', () => ownerDb.update(grLines).set({ qtyReceived: '9' }).where(eq(grLines.grId, grId))],
    ['the order price changed', () => ownerDb.update(poLines).set({ unitPriceExpected: '8.00' }).where(inArray(poLines.id, ownerDb.select({ id: grLines.poLineId }).from(grLines).where(eq(grLines.grId, grId)) as never))],
    ['the note was billed elsewhere', () => ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: A.invoiceId, grId, overallStatus: 'major' } as never)],
    ['the invoice is another supplier’s', () => ownerDb.update(invoices).set({ supplierId: otherSupplierId }).where(eq(invoices.id, id))],
  ])('out of date: %s', async (_name, change) => {
    await check(id);
    await change();
    expect((await today())!.upToDate).toBe(false);
    expect((await caller(A).proposeSet({ invoiceId: id }))!.choice).toMatchObject({ upToDate: false });
  });

  it('a listed invoice: a note billed elsewhere since, and a listed note that arrived since, make it out of date', async () => {
    const n1 = await note(A, 4, at(5), { number: '7001' });
    const listed = await invoice(A, [{ qty: 8, price: 8.5 }], ['7001', '7002']);
    await check(listed);
    expect((await latestSetChoice(ownerDb, A.restaurantId, listed))!.upToDate).toBe(true);
    await note(A, 4, at(6), { number: '7002' });
    expect((await latestSetChoice(ownerDb, A.restaurantId, listed))!.upToDate).toBe(false);
    await check(listed);
    expect((await latestSetChoice(ownerDb, A.restaurantId, listed))!.upToDate).toBe(true);
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: A.invoiceId, grId: n1, overallStatus: 'major' } as never);
    expect((await latestSetChoice(ownerDb, A.restaurantId, listed))!.upToDate).toBe(false);
  });

  it('still up to date when the same lines were written again with new ids', async () => {
    await check(id);
    const rows = await ownerDb.delete(invoiceLines).where(eq(invoiceLines.invoiceId, id)).returning();
    await ownerDb.insert(invoiceLines).values(rows.map(({ id: _id, ...r }) => r));
    expect((await today())!.upToDate).toBe(true);
  });

  it('taken back: a compensating row, nothing is checked, and it can be checked again', async () => {
    const { choiceId } = await check(id);
    expect(await caller(A).undoSet({ invoiceId: id, choiceId })).toEqual({ undone: true });
    expect(await caller(A).undoSet({ invoiceId: id, choiceId })).toEqual({ undone: true });
    expect((await records(id)).map((r) => r.action)).toEqual(['consolidated.set_chosen', 'consolidated.set_undone']);
    expect(await today()).toBeNull();
    expect((await caller(A).proposeSet({ invoiceId: id }))!.choice).toBeNull();
    const again = await check(id);
    expect(again.recorded).toBe(true);
    await expect(caller(A).undoSet({ invoiceId: id, choiceId })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('long after the press it can still be taken back: the screen is as before the check, and the story says so', async () => {
    const before = await caller(A).proposeSet({ invoiceId: id });
    expect(before!.canUndo).toBe(false);
    await check(id);
    const after = (await records(id))[0]!.after as object;
    const late = await invoice(A, [{ qty: 10, price: 9 }]);
    const choiceId = randomUUID();
    await ownerDb.insert(auditLog).values({
      restaurantId: A.restaurantId, userId: A.ownerUserId, action: 'consolidated.set_chosen', entityType: 'invoice', entityId: late,
      after: { ...after, choiceId } as never, at: new Date(Date.now() - 86_400_000),
    });
    await ownerDb.delete(invoices).where(eq(invoices.id, id));
    expect((await caller(A).proposeSet({ invoiceId: late }))!.canUndo).toBe(true);
    await caller(A, 'owner').undoSet({ invoiceId: late, choiceId });
    const now = (await caller(A).proposeSet({ invoiceId: late }))!;
    expect({ ...now, chosen: null }).toEqual({ ...before!, chosen: null });
    const story = await appRouter.createCaller({ db: appDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } }).invoices.history({ invoiceId: late });
    const undone = story.events[0];
    expect([undone, story.events.find((e) => e.kind === 'set_checked')]).toMatchObject([{ kind: 'set_undone', by: 'owner', byYou: true }, { kind: 'set_checked', by: 'bookkeeper', byYou: true }]);
    expect(JSON.stringify(story)).not.toContain(A.ownerUserId);
  });

  it.each(['matched', 'approved', 'paid'])('once the invoice is %s it cannot be taken back', async (status) => {
    const { choiceId } = await check(id);
    await ownerDb.update(invoices).set({ status: status as never }).where(eq(invoices.id, id));
    expect((await caller(A).proposeSet({ invoiceId: id }))!.canUndo).toBe(false);
    await expect(caller(A).undoSet({ invoiceId: id, choiceId })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await records(id)).toHaveLength(1);
  });
});

const propose = async (invoiceId: string) => (await caller(A).proposeSet({ invoiceId }))!;
const stands = (invoiceId: string) => latestSetChoice(ownerDb, A.restaurantId, invoiceId);
const mark = (invoiceId: string, raw: Record<string, unknown>) =>
  ownerDb.update(invoices).set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw}', (${invoices.ocrPayload} -> 'raw') || ${JSON.stringify(raw)}::jsonb)` }).where(eq(invoices.id, invoiceId));
const billedBy = (grId: string) => ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: A.invoiceId, grId, overallStatus: 'major' } as never);

describe('one delivery on two invoices', () => {
  let n1: string;
  let n2: string;
  let one: string;
  beforeEach(async () => {
    n1 = await note(A, 10, at(5), { number: '9001' });
    n2 = await note(A, 6, at(12), { number: '9002' });
    one = await invoice(A, [{ qty: 16, price: 8.5 }]);
  });

  it('notes of a standing check are out of the search of another invoice, and come back when it is taken back', async () => {
    const two = await invoice(A, [{ qty: 10, price: 8.5 }, { qty: 6, price: 8.5 }]);
    const before = await propose(two);
    expect(before.result).toBe('exact');
    const { choiceId } = await check(one);
    const after = await propose(two);
    expect(after).toMatchObject({ result: 'none', sets: [], canCheck: false, flags: { checkedElsewhere: 2 } });
    expect(after.shown.grIds).toEqual([]);
    await expect(press(A, two, [n1, n2], before.shown.seen)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(press(A, two, [n1], before.shown.seen)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await records(two)).toEqual([]);
    // Today's read is not the record's business: what it says of the second invoice is as it was.
    expect(after.chosen).toEqual(before.chosen);
    expect(await caller(A).proposal({ invoiceId: two })).toEqual(before.chosen);
    await caller(A).undoSet({ invoiceId: one, choiceId });
    expect((await propose(two)).result).toBe('exact');
  });

  it.each([['a line', 5400], ['a list', 5100]] as const)('%s that names it: "billed twice", naming the other invoice, never exact', async (how, amount) => {
    await check(one);
    const [{ number }] = (await ownerDb.select({ number: invoices.invoiceNumber }).from(invoices).where(eq(invoices.id, one))) as [{ number: string }];
    const n3 = await note(A, 4, at(14), { number: '9003' });
    const id =
      how === 'a line'
        ? await invoice(A, [{ qty: 4, price: 8.5, text: 'ת.מ. 9003' }, { qty: 6, price: 9, text: 'ת.מ. 9002' }])
        : await invoice(A, [{ qty: 10, price: 8.5 }], ['9003', '9002']);
    const p = await propose(id);
    expect(p.result).toBe('none');
    expect(p.shown.grIds).toEqual([n3]);
    expect(p.shown.residual.gapAgorot).toBe(amount);
    expect(p.shown.residual.parts.billedTwice).toMatchObject({ agorot: amount, lines: [{ noteNumber: '9002', agorot: amount }] });
    expect(p.flags.billedTwice).toMatchObject([{ noteNumber: '9002', amountIls: amount / 100, otherInvoice: { invoiceId: one, invoiceNumber: number } }]);
    await expect(press(A, id, [n3, n2], p.shown.seen)).rejects.toMatchObject({ code: 'CONFLICT' });
    await check(id);
    expect(await stands(id)).toMatchObject({ grIds: [n3], result: 'none', clean: false, upToDate: true, review: { billedTwice: ['9002'] } });
  });

  it('a listed note that an ordinary invoice billed is flagged, though a month-total line bills it', async () => {
    await billedBy(n2);
    const id = await invoice(A, [{ qty: 16, price: 8.5 }], ['9001', '9002']);
    const p = await propose(id);
    expect(p.result).toBe('none');
    // The second is the month-total line that `one` bills too, as today.
    expect(p.flags.billedTwice).toMatchObject([{ noteNumber: '9002', otherInvoice: { invoiceId: A.invoiceId } }, { noteNumber: null, otherInvoice: { invoiceId: one } }]);
    expect(p.shown.residual.parts.billedTwice.agorot).toBe(5100);
    // The panel under it compares as today: a note billed twice is a question there, never a claim.
    expect(p.chosen).toEqual(await caller(A).proposal({ invoiceId: id }));
  });

  it('two presses at once on two invoices: one is recorded, the other refused', async () => {
    const two = await invoice(A, [{ qty: 16, price: 8.5 }]);
    const [p1, p2] = [await propose(one), await propose(two)];
    const r = await Promise.allSettled([press(A, one, p1.shown.grIds, p1.shown.seen), press(A, two, p2.shown.grIds, p2.shown.seen)]);
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'CONFLICT' });
    expect([...(await records(one)), ...(await records(two))]).toHaveLength(1);
  });

  it('two records that hold one note: neither is up to date', async () => {
    await check(one);
    await mark(one, { duplicateOf: { invoiceId: randomUUID() } });
    const two = await invoice(A, [{ qty: 16, price: 8.5 }]);
    await check(two);
    expect((await stands(two))!.upToDate).toBe(true);
    await mark(one, { duplicateOf: null });
    expect([(await stands(one))!.upToDate, (await stands(two))!.upToDate]).toEqual([false, false]);
  });
});

describe('a check covers everything that decides what is paid', () => {
  it.each<[string, (id: string) => Promise<unknown>]>([
    ['the total incl. VAT', (id) => appRouter.createCaller({ db: appDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'manager' } }).receiving.updateInvoiceHeader({ invoiceId: id, patch: { totalInclVat: 1604.8 } })],
    ['the VAT alone', (id) => ownerDb.update(invoices).set({ vatAmount: '99.00' }).where(eq(invoices.id, id))],
    ['a charge line', (id) => ownerDb.update(invoiceLines).set({ unitPriceBilled: '500', lineTotal: '500.00' }).where(and(eq(invoiceLines.invoiceId, id), eq(invoiceLines.rawDescription, 'משלוח')))],
    ['a line marked not a product', (id) => ownerDb.update(invoices).set({ ocrPayload: sql`${invoices.ocrPayload} || '{"chargeLineIds": []}'::jsonb` }).where(eq(invoices.id, id))],
  ])('out of date: %s', async (_name, change) => {
    await note(A, 10, at(5));
    const id = await invoice(A, [{ qty: 10, price: 8.5 }, { qty: 1, price: 50, text: 'משלוח', product: false }]);
    const [fee] = await ownerDb.select().from(invoiceLines).where(and(eq(invoiceLines.invoiceId, id), eq(invoiceLines.rawDescription, 'משלוח')));
    await ownerDb.update(invoices).set({ ocrPayload: sql`${invoices.ocrPayload} || ${JSON.stringify({ chargeLineIds: [fee!.id] })}::jsonb` }).where(eq(invoices.id, id));
    await check(id);
    expect(await stands(id)).toMatchObject({ upToDate: true, result: 'exact' });
    await change(id);
    expect((await stands(id))!.upToDate).toBe(false);
  });
});

describe('which invoices take a check', () => {
  let id: string;
  beforeEach(async () => {
    await note(A, 10, at(5));
    id = await invoice(A, [{ qty: 10, price: 8.5 }]);
  });
  const status = (v: string) => ownerDb.update(invoices).set({ status: v as never }).where(eq(invoices.id, id));
  const away: Array<[string, () => Promise<unknown>]> = [
    ['disputed', () => status('disputed')],
    ['a duplicate', () => mark(id, { duplicateOf: { invoiceId: randomUUID() } })],
    ['superseded', () => mark(id, { supersededBy: { invoiceId: randomUUID() } })],
    ['credited', () => mark(id, { credited: true })],
  ];
  const settled: typeof away = [['matched', () => status('matched')], ['approved', () => status('approved')], ['paid', () => status('paid')]];

  it.each([...away, ...settled])('%s: the server refuses, and the screen offers nothing', async (_n, change) => {
    const p = await propose(id);
    expect(p.canCheck).toBe(true);
    await change();
    await expect(press(A, id, p.shown.grIds, p.shown.seen)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await propose(id)).canCheck).toBe(false);
    expect(await records(id)).toEqual([]);
  });
  it.each(away)('%s after the check: out of date', async (_n, change) => {
    await check(id);
    await change();
    expect((await stands(id))!.upToDate).toBe(false);
  });
  it.each(settled)('%s after the check: it stands, and lets nothing out', async (_n, change) => {
    await check(id);
    expect((await stands(id))!.clean).toBe(true);
    await change();
    expect(await stands(id)).toMatchObject({ upToDate: true, clean: false });
  });
});

describe('what was checked is decided by the server', () => {
  it('the one exact set with no gap is clean; the second best, and a pick of a person, say so', async () => {
    const a = await note(A, 10, at(5));
    const b = await note(A, 6, at(12));
    const c = await note(A, 6.05, at(20));
    const id = await invoice(A, [{ qty: 16, price: 8.5 }]);
    const p = await propose(id);
    expect(p.result).toBe('exact');
    await check(id);
    expect(await stands(id)).toMatchObject({ grIds: [a, b].sort(), result: 'exact', clean: true, review: { billedTwice: [], otherMonth: [], notInSystem: [], cut: false } });
    const second = p.sets.find((s) => s.grIds.includes(c))!;
    await press(A, id, second.grIds, second.seen);
    expect(await stands(id)).toMatchObject({ grIds: [a, c].sort(), result: 'option', clean: false });
    // Any notes, with a `seen` the client worked out by itself: recorded for what they are.
    const grIds = [a];
    const { seen } = (await caller(A).proposeSet({ invoiceId: await invoice(A, [{ qty: 16, price: 8.5 }]) }))!.shown;
    await expect(press(A, id, grIds, seen)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('a gap, and a note of another month, are not clean', async () => {
    await note(A, 10, at(5));
    const dear = await invoice(A, [{ qty: 10, price: 9 }]);
    await check(dear);
    expect(await stands(dear)).toMatchObject({ result: 'exact', clean: false });
    await note(A, 3, new Date('2026-09-28T06:00:00Z'), { number: '9050' });
    const listed = await invoice(A, [{ qty: 3, price: 8.5 }], ['9050']);
    await check(listed);
    expect(await stands(listed)).toMatchObject({ result: 'exact', clean: false, review: { otherMonth: ['9050'] } });
  });

  it('a total that does not add up is not clean, though the notes fit', async () => {
    await note(A, 10, at(5));
    const id = await invoice(A, [{ qty: 10, price: 8.5 }]);
    await ownerDb.update(invoices).set({ totalInclVat: '1003.00' }).where(eq(invoices.id, id));
    await check(id);
    expect(await stands(id)).toMatchObject({ result: 'exact', clean: false });
  });

  it('a cut search: an option to choose, recorded as such', async () => {
    const qty = [11, 12, 19, 10, 9, 15, 7, 11, 13, 14, 10, 10, 19, 12, 7, 14, 5, 5, 16, 5, 10, 14, 10, 5, 18];
    for (const [i, q] of qty.entries()) await note(A, q, at(i + 1));
    const id = await invoice(A, [{ qty: 253, price: 8.5 }]);
    const p = await propose(id);
    expect(p).toMatchObject({ result: 'ambiguous', more: true });
    await press(A, id, p.sets[0]!.grIds, p.sets[0]!.seen);
    expect(await stands(id)).toMatchObject({ result: 'option', clean: false, review: { cut: true } });
  });
});

describe('a line that names its note', () => {
  it('the named note is in, whatever else it holds: its other goods are a gap', async () => {
    const named = await note(A, 5, at(5), { number: '9001', salt: 2 });
    await note(A, 5, at(6), { number: '9100' });
    const p = await propose(await invoice(A, [{ qty: 5, price: 8.5, text: '5 kg ת.מ. 9001' }]));
    expect(p.result).toBe('exact');
    expect(p.shown.grIds).toEqual([named]);
    expect(p.shown.residual.parts.quantity.agorot).toBe(-800);
  });

  it.each<[string, () => Promise<unknown>, string]>([
    ['billed elsewhere', async () => billedBy(await note(A, 5, at(6), { number: '9002' })), 'billedTwice'],
    ['of another month', () => note(A, 5, new Date('2026-09-20T06:00:00Z'), { number: '9002' }), 'otherMonth'],
    ['still being counted', () => note(A, 5, at(6), { number: '9002', status: 'pending' }), 'unexplained'],
    ['not in the system', async () => undefined, 'unexplained'],
  ])('a named note %s is never replaced by another note, and the set is never exact', async (_n, make, cause) => {
    const named = await note(A, 10, at(5), { number: '9001' });
    await make();
    await note(A, 5, at(7), { number: '9100' });
    const id = await invoice(A, [{ qty: 10, price: 8.5, text: 'ת.מ. 9001' }, { qty: 5, price: 8.5, text: 'ת.מ. 9002' }]);
    const p = await propose(id);
    expect(p.result).toBe('none');
    expect(p.shown.grIds).toEqual([named]);
    expect(p.shown.residual.parts[cause as 'otherMonth'].agorot).toBe(4250);
    // The letter to the supplier never asks for more than today's read does: the goods did arrive.
    expect(p.chosen.claim).toEqual((await caller(A).proposal({ invoiceId: id }))!.claim);
    expect(p.shown.residual.gapAgorot).toBe(4250);
    await check(id);
    expect(await stands(id)).toMatchObject({ result: 'none', clean: false });
  });

  it('less received on it than billed is its gap, not another note', async () => {
    const named = await note(A, 8, at(5), { number: '9001' });
    await note(A, 2, at(6), { number: '9100' });
    const p = await propose(await invoice(A, [{ qty: 10, price: 8.5, text: 'ת.מ. 9001' }]));
    expect(p.shown.grIds).toEqual([named]);
    expect(p.shown.residual.parts.quantity).toMatchObject({ agorot: 1700, lines: [{ noteNumber: '9001', qtyBilled: 10, qtyReceived: 8 }] });
  });

  it('the lines that name no note are searched beside it', async () => {
    const named = await note(A, 10, at(5), { number: '9001' });
    const other = await note(A, 4, at(6));
    await note(A, 7, at(7));
    const p = await propose(await invoice(A, [{ qty: 10, price: 8.5, text: 'ת.מ. 9001' }, { qty: 4, price: 8.5 }]));
    expect(p.result).toBe('exact');
    expect(p.shown.grIds).toEqual([named, other]);
    expect(p.shown.residual.gapAgorot).toBe(0);
  });
});

describe('two people at once', () => {
  it('a check that began first and was recorded second has its own time, and can be taken back', async () => {
    const a = await note(A, 10, at(5));
    await note(A, 6, at(12));
    await note(A, 6, at(20));
    const id = await invoice(A, [{ qty: 16, price: 8.5 }]);
    const { sets } = await propose(id);
    const actor = { restaurantId: A.restaurantId, userId: A.ownerUserId, role: 'owner' as const };
    const late = await ownerDb.transaction(async (tx) => {
      await tx.execute(sql`select now()`);
      const early = await press(A, id, sets[0]!.grIds, sets[0]!.seen);
      const mine = await chooseSet(tx as unknown as Database, actor, { invoiceId: id, grIds: sets[1]!.grIds, seen: sets[1]!.seen });
      expect(mine.recorded).toBe(true);
      expect(mine.choiceId).not.toBe(early.choiceId);
      expect(Date.parse(mine.at)).toBeGreaterThan(Date.parse(early.at));
      return mine;
    });
    expect(await stands(id)).toMatchObject({ choiceId: late.choiceId, chosenAt: new Date(late.at), upToDate: true });
    expect((await stands(id))!.grIds).toContain(a);
    expect(await undoSetChoice(ownerDb, actor, { invoiceId: id, choiceId: late.choiceId })).toEqual({ undone: true });
  });
});

describe('goods that arrived on a note that is not this invoice’s', () => {
  it.each<[string, () => Promise<unknown>, string]>([
    ['billed elsewhere', async () => billedBy(await note(A, 5, at(6), { number: '9002' })), 'note_billed_twice'],
    ['of another month', () => note(A, 5, new Date('2026-09-20T06:00:00Z'), { number: '9002' }), 'note_other_month'],
  ])('%s: a review item with its sum, never a leak and never in the letter', async (_n, make, flagName) => {
    await note(A, 10, at(5), { number: '9001' });
    await make();
    const id = await invoice(A, [{ qty: 10, price: 8.5, text: 'ת.מ. 9001' }, { qty: 5, price: 8.5, text: 'ת.מ. 9002' }]);
    const p = (await caller(A).proposal({ invoiceId: id }))!;
    expect(p.claim).toEqual({ exclIls: 0, inclIls: 0 });
    expect(p.totals.leakIls).toBe(0);
    expect(p.findings.filter((f) => f.countsAsLeak)).toEqual([]);
    expect(p.reviewItems).toMatchObject([{ flag: flagName, noteNumber: '9002', amountIls: 42.5, blocksMatched: true }]);
    expect(p.status).toBe('differences');
    // The product table does not say "not received" of goods that arrived.
    expect(p.products).toMatchObject([{ qtyReceived: 10, qtyBilled: 10, status: 'ok' }]);
  });
});

/**
 * `clean` lets nothing out: it says that the system has nothing left to ask, and has to be true. One setup: the note 9001, 10 kg at ₪10
 * received on 05.10, and a checked month invoice that bills exactly those. Whatever makes it payable
 * twice, or hides something, must leave it not clean, whether it was there before the check or came after.
 */
describe('clean is asked now, never read from the row', () => {
  let gr: string;
  let y: string;
  /** Another invoice of the supplier, paid. `month`: a consolidated one; else an ordinary one. */
  async function x(o: { lines?: Line[]; month?: boolean; listed?: string[]; raw?: Record<string, unknown>; status?: string; number?: string; createdAt?: Date; date?: Date } = {}) {
    const id = await invoice(A, o.lines ?? [{ qty: 10, price: 10 }], o.listed ?? []);
    await ownerDb
      .update(invoices)
      .set({
        status: (o.status ?? 'paid') as never, invoiceDate: o.date ?? at(6), ...(o.number ? { invoiceNumber: o.number } : {}), ...(o.createdAt ? { createdAt: o.createdAt } : {}),
        ocrPayload: { provider: 'reconciled', raw: { ...(o.month ? { kind: 'consolidated', periodStart: '2026-10-01', periodEnd: '2026-10-31' } : {}), deliveryNotes: (o.listed ?? []).map((number) => ({ number })), ...o.raw } } as never,
      })
      .where(eq(invoices.id, id));
    return id;
  }
  const numberOf = async (id: string) => (await ownerDb.select({ n: invoices.invoiceNumber }).from(invoices).where(eq(invoices.id, id)))[0]!.n!;
  const poOf = async (grId: string) => (await ownerDb.select({ po: goodsReceipts.poId }).from(goodsReceipts).where(eq(goodsReceipts.id, grId)))[0]!.po!;
  const runOf = (invoiceId: string, on: { grId?: string; poId?: string }) => ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId, ...on, overallStatus: 'major' } as never);
  const is = async (clean: boolean, id = y) => expect(await stands(id)).toMatchObject({ clean });
  const set = (v: Partial<typeof invoices.$inferInsert>, id = y) => ownerDb.update(invoices).set(v).where(eq(invoices.id, id));
  const lineText = (rawDescription: string, id = y) => ownerDb.update(invoiceLines).set({ rawDescription }).where(eq(invoiceLines.invoiceId, id));
  const cucumber = async () => (await ownerDb.insert(products).values({ restaurantId: A.restaurantId, canonicalName: 'מלפפון', category: 'ירקות', defaultUnit: 'kg' } as never).returning())[0]!.id;

  beforeEach(async () => {
    // The seeded tenant's own invoice is of this supplier too; it bills nothing of October.
    gr = await note(A, 10, at(5), { number: '9001', price: 10 });
    y = await invoice(A, [{ qty: 10, price: 10 }]);
    await check(y);
    expect(await stands(y)).toMatchObject({ clean: true, upToDate: true, result: 'exact' });
  });

  describe('the invoice and its notes as they are', () => {
    it.each(['matched', 'approved', 'paid', 'ocr_pending'])('%s after the check', async (status) => {
      await set({ status: status as never });
      await is(false);
      await set({ status: 'parsed' });
      await is(true);
    });
    it.each(['before', 'after'])('its number is corrected to one that a paid invoice has, read in %s it', async (when) => {
      await x({ number: 'INV-0100', lines: [{ qty: 1, price: 3, product: salt }], ...(when === 'before' ? { createdAt: new Date('2026-10-02T00:00:00Z') } : {}) });
      await is(true);
      await set({ invoiceNumber: 'inv 100' });
      await is(false);
    });
    it('a paid invoice of the same month, line and sum, read in later and created earlier', async () => {
      await x({ month: true, createdAt: new Date('2026-10-02T00:00:00Z') });
      await is(false);
    });
    it('a second note of 10 kg arrives: a tie, and the other way when it is gone', async () => {
      const second = await note(A, 10, at(9), { price: 10 });
      await is(false);
      const id = await invoice(A, [{ qty: 10, price: 10 }]);
      await caller(A).undoSet({ invoiceId: y, choiceId: (await stands(y))!.choiceId });
      await ownerDb.delete(invoices).where(eq(invoices.id, y));
      const p = await propose(id);
      expect(p.result).toBe('ambiguous');
      const s = p.sets.find((o) => o.grIds[0] === gr)!;
      await press(A, id, s.grIds, s.seen);
      await is(false, id);
      await ownerDb.delete(goodsReceipts).where(eq(goodsReceipts.id, second));
      await is(true, id);
    });
    it('it lists the note and its period is corrected', async () => {
      const raw = { kind: 'consolidated', periodStart: '2026-10-01', periodEnd: '2026-10-31', deliveryNotes: [{ number: '9001' }] };
      await mark(y, raw);
      await is(true);
      await mark(y, { periodStart: '2026-10-08' });
      await is(false);
    });
  });

  describe('another invoice bills the note: a review item with its number', () => {
    const flagged = async (other: string) => {
      await is(false);
      const p = await propose(y);
      expect(p.flags.billedTwice).toContainEqual(expect.objectContaining({ flag: 'note_billed_twice', noteNumber: '9001', otherInvoice: { invoiceId: other, invoiceNumber: await numberOf(other) } }));
      // Today's comparison is as it was: nothing of this enters a leak or a letter.
      expect(p.chosen.claim).toEqual({ exclIls: 0, inclIls: 0 });
    };
    it.each(['no note', 'a line', 'a list'])('a line of it names the note, and this one has %s', async (how) => {
      if (how === 'a line') await lineText('עגבניה ת.מ. 9001');
      if (how === 'a list') await mark(y, { deliveryNotes: [{ number: '9001' }] });
      await flagged(await x({ lines: [{ qty: 10, price: 10, text: 'עגבניה ת.מ. 9001' }] }));
    });
    it.each(['תעודה 9001', 'תעודת משלוח מס׳ 9001', 'ת.מ. 8999, 9001', 'ת.מ. 8999-9003'])('"%s"', async (text) => flagged(await x({ lines: [{ qty: 1, price: 10, text }] })));
    it('it lists the note, was created later, and this one lists it too', async () => {
      await mark(y, { deliveryNotes: [{ number: '9001' }] });
      await flagged(await x({ month: true, listed: ['9001'] }));
    });
    it('disputed: the supplier still asks for the money', async () => flagged(await x({ month: true, listed: ['9001'], status: 'disputed' })));
    it('a run on the receipt: one linked cucumber line does not hide an unlinked tomato line', async () => {
      const c = await cucumber();
      const id = await x({ lines: [{ qty: 3, price: 5, product: c }] });
      await runOf(id, { grId: gr });
      await is(true);
      await ownerDb.insert(invoiceLines).values({ invoiceId: id, rawDescription: 'עגבניה', qtyBilled: '10', unit: 'kg', unitPriceBilled: '10', lineTotal: '100.00' });
      await flagged(id);
    });
    it('a run on the order, made before the goods came', async () => {
      const id = await x({ status: 'approved' });
      await runOf(id, { poId: await poOf(gr) });
      await flagged(id);
    });
    it('it was scanned on the receipt', async () => flagged(await x({ raw: { scanGrId: gr } })));
    it('a standing check of a disputed invoice', async () => {
      const id = await invoice(A, [{ qty: 10, price: 10, text: 'ת.מ. 9001' }]);
      await caller(A).undoSet({ invoiceId: y, choiceId: (await stands(y))!.choiceId });
      await check(id);
      await lineText('חודש', id);
      await set({ status: 'disputed' }, id);
      await check(y);
      await flagged(id);
    });
    it.each<[string, Parameters<typeof x>[0]]>([
      ['superseded', { raw: { supersededBy: { invoiceId: randomUUID() } } }],
      ['credited', { raw: { credited: true } }],
      ['a held duplicate', { raw: { duplicateOf: { invoiceId: randomUUID() } } }],
      ['of another year (numbers come round again)', { date: new Date('2025-10-06T06:00:00Z') }],
    ])('not when it is %s', async (_n, o) => {
      await x({ lines: [{ qty: 10, price: 10, text: 'ת.מ. 9001' }], ...o });
      await is(true);
    });
    it('not when it is another page of this very document', async () => {
      const id = await x({ lines: [{ qty: 10, price: 10, text: 'ת.מ. 9001' }] });
      await mark(id, { paidWith: { invoiceId: y } });
      await is(true);
    });
    it('another supplier’s, and another restaurant’s, invoice with the number says nothing here', async () => {
      const [other, foreign] = [await x({ lines: [{ qty: 1, price: 10, text: 'ת.מ. 9001' }] }), await invoice(B, [{ qty: 1, price: 10, text: 'ת.מ. 9001' }], ['9001'])];
      await set({ supplierId: otherSupplierId }, other);
      await is(true);
      expect(JSON.stringify(await propose(y))).not.toContain(foreign);
    });
  });

  describe('another month invoice whose notes nobody knows', () => {
    const unstated = { periodStart: null, periodEnd: null };
    const on = (day: string) => new Date(`${day}T06:00:00Z`);
    it.each<[string, Parameters<typeof x>[0]]>([
      ['created later', {}],
      ['dated 31.10 with no stated period', { raw: unstated, date: at(31) }],
      ['dated 10.11 with no stated period: it bills October', { raw: unstated, date: on('2026-11-10') }],
      ['of other quantities and sums', { lines: [{ qty: 26.5, price: 9 }] }],
      ['in two lines', { lines: [{ qty: 4, price: 10 }, { qty: 6, price: 10 }] }],
      ['disputed', { status: 'disputed' }],
      ['that lists a note nobody received', { listed: ['7001'] }],
      ['that bills more than the note it lists', { listed: ['7002'] }],
      ['one line of which names a note', { lines: [{ qty: 3, price: 10, text: 'ת.מ. 7002' }, { qty: 7, price: 10 }] }],
    ])('%s', async (_n, o) => {
      await note(A, 3, at(7), { number: '7002', price: 10 });
      const id = await x({ month: true, ...o });
      await is(false);
      expect((await propose(y)).flags.sameMonth).toEqual([{ invoiceId: id, invoiceNumber: await numberOf(id) }]);
    });
    it.each<[string, () => Promise<unknown>]>([
      ['the note it lists comes to its sum', () => x({ month: true, listed: ['7002'], lines: [{ qty: 3, price: 10 }] })],
      ['the notes its lines name come to its sum', () => x({ month: true, lines: [{ qty: 3, price: 10, text: 'תעודה 7002' }] })],
      ['it is of November', () => x({ month: true, raw: { periodStart: '2026-11-01', periodEnd: '2026-11-30' } })],
      ['dated 30.11 with no period', () => x({ month: true, raw: unstated, date: on('2026-11-30') })],
      ['dated 10.10 with no period: it bills September', () => x({ month: true, raw: unstated, date: on('2026-10-10') })],
      ['dated 4.10 with no period', () => x({ month: true, raw: unstated, date: on('2026-10-04') })],
    ])('not when %s', async (_n, make) => {
      await note(A, 3, at(7), { number: '7002', price: 10 });
      await make();
      expect((await propose(y)).flags.sameMonth).toEqual([]);
    });
    it.each([['2026-10-01', '2026-11-01'], ['2026-10-04', '2026-11-04']])('two invoices with no period, dated %s and %s, bill two months', async (one, two) => {
      await x({ month: true, raw: unstated, date: on(one) });
      await mark(y, unstated);
      await set({ invoiceDate: on(two) });
      expect((await propose(y)).flags.sameMonth).toEqual([]);
    });
    it('not when a person checked which notes it covers', async () => {
      const n2 = await note(A, 3, at(20), { price: 10 });
      const id = await invoice(A, [{ qty: 3, price: 10 }]);
      await is(false);
      const p = await propose(id);
      expect(p.shown.grIds).toEqual([n2]);
      await check(id);
      await is(true);
      await is(true, id);
    });
  });

  it('400 invoices of the supplier, read fast', async () => {
    await ownerDb.execute(sql`
      with made as (
        insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source, ocr_payload)
        select ${A.restaurantId}, ${A.supplierId}, 'S-' || n, timestamptz '2026-10-31 06:00Z' - (n % 90) * interval '1 day', 50, 9, 59, 'paid', 'email',
               jsonb_build_object('provider', 'reconciled', 'text', repeat('טקסט הסריקה ', 400), 'raw', case when n % 4 = 0
                 then jsonb_build_object('kind', 'consolidated', 'deliveryNotes', jsonb_build_array(jsonb_build_object('number', (20000 + n)::text))) else '{}'::jsonb end)
          from generate_series(1, 400) n returning id)
      insert into invoice_lines (invoice_id, raw_description, qty_billed, unit, unit_price_billed, line_total)
      select id, 'ת.מ. ' || (30000 + row_number() over ()), 1, 'kg', 50, 50 from made`);
    await ownerDb.execute(sql`analyze invoices`);
    const times: number[] = [];
    for (let i = 0; i < 7; i++) {
      const t = performance.now();
      await propose(y);
      times.push(performance.now() - t);
    }
    const median = times.sort((a, b) => a - b)[3]!;
    if (process.env.AU09_TIMES) console.log(`400 invoices: ${median.toFixed(0)} ms`);
    // Under 100 ms on a quiet machine; the room is for a busy one.
    expect(median).toBeLessThan(300);
  });

  describe('what is not goods, or cannot be read', () => {
    type Fee = { text: string; total: number; qty?: number };
    const fee = async (...args: Array<Fee | { clean: true }>) => {
      const fees = args.filter((a): a is Fee => 'text' in a);
      const rows = await ownerDb
        .insert(invoiceLines)
        .values(fees.map((f) => ({ invoiceId: y, rawDescription: f.text, qtyBilled: String(f.qty ?? 1), unit: 'kg', unitPriceBilled: String(Math.abs(f.total) / (f.qty ?? 1)), lineTotal: f.total.toFixed(2) })))
        .returning();
      const total = 100 + fees.reduce((s, f) => s + f.total, 0);
      await set({ totalExclVat: total.toFixed(2), vatAmount: (total * 0.18).toFixed(2), totalInclVat: (total * 1.18).toFixed(2), ocrPayload: sql`${invoices.ocrPayload} || ${JSON.stringify({ chargeLineIds: rows.map((r) => r.id) })}::jsonb` as never });
      await check(y);
      await is(fees.length < args.length);
      return (await propose(y)).flags.notGoods;
    };
    it('a delivery fee', async () => expect(await fee({ text: 'משלוח', total: 500 })).toEqual({ plusAgorot: 50000, minusAgorot: 0 }));
    const order = async (...lines: Array<{ text: string; price: number; qty?: number }>) =>
      ownerDb.insert(poLines).values(await Promise.all(lines.map(async (l) => ({ poId: await poOf(gr), rawDescription: l.text, qtyOrdered: String(l.qty ?? 1), unit: 'יח', unitPriceExpected: String(l.price) }))));
    it('the orders of these notes carry the same fee with the same sum: nothing to ask', async () => {
      await order({ text: 'משלוח', price: 30 }, { text: 'פיקדון', price: 1.2, qty: 10 });
      expect(await fee({ clean: true }, { text: 'משלוח', total: 30 }, { text: 'פיקדון', total: 12 })).toBeNull();
    });
    it.each<[string, number, string]>([['another sum', 31, 'משלוח'], ['another fee', 30, 'הובלה']])('the order has %s', async (_n, price, text) => {
      await order({ text, price });
      expect(await fee({ text: 'משלוח', total: 30 })).toEqual({ plusAgorot: 3000, minusAgorot: 0 });
    });
    it('24 kg that never came', async () => expect(await fee({ text: 'מלפפון', total: 240, qty: 24 })).toEqual({ plusAgorot: 24000, minusAgorot: 0 }));
    it('+40 and −40', async () => expect(await fee({ text: 'פיקדון', total: 40 }, { text: 'החזר', total: -40 })).toEqual({ plusAgorot: 4000, minusAgorot: -4000 }));
    it('a fee of ₪0 is nothing to ask about', async () => {
      await ownerDb.insert(invoiceLines).values({ invoiceId: y, rawDescription: 'משלוח', qtyBilled: '1', unit: 'kg', unitPriceBilled: '0', lineTotal: '0.00' });
      const [l] = await ownerDb.select().from(invoiceLines).where(and(eq(invoiceLines.invoiceId, y), eq(invoiceLines.rawDescription, 'משלוח')));
      await set({ ocrPayload: sql`${invoices.ocrPayload} || ${JSON.stringify({ chargeLineIds: [l!.id] })}::jsonb` as never });
      await check(y);
      await is(true);
      expect((await propose(y)).flags.notGoods).toBeNull();
    });
    it('a number in the list that is not digits only', async () => {
      await mark(y, { deliveryNotes: [{ number: '9001' }, { number: 'A-77' }] });
      await check(y);
      await is(false);
      expect((await propose(y)).flags.notInSystem).toBe(1);
      expect((await stands(y))!.review.notInSystem).toEqual(['A77']);
    });
    it.each(['ת.מ. 9001, 9077', 'תעודה 9077', 'ת.מ. 9001/9077', 'ת.מ. 9001 ו-9077'])('"%s" names a note that is not in the system', async (text) => {
      await lineText(text);
      const today = await caller(A).proposal({ invoiceId: y });
      await check(y);
      await is(false);
      const p = await propose(y);
      expect(p.flags.notInSystem).toBe(1);
      expect(p.result).toBe('none');
      // For the check only: today's comparison reads the line as it did.
      expect(today!.reviewItems).toEqual([]);
    });
    it('two numbers, both here and both in the set, are clean', async () => {
      await note(A, 4, at(9), { number: '9077', price: 10 });
      await ownerDb.update(invoiceLines).set({ rawDescription: 'ת.מ. 9001, 9077', qtyBilled: '14', lineTotal: '140.00' }).where(eq(invoiceLines.invoiceId, y));
      await set({ totalExclVat: '140.00', vatAmount: '25.20', totalInclVat: '165.20' });
      await check(y);
      await is(true);
      expect((await stands(y))!.grIds).toHaveLength(2);
    });
  });

  it('rounding: a warning of one agora does not block when the whole gap is rounding too; six do', async () => {
    await ownerDb.delete(goodsReceipts).where(eq(goodsReceipts.id, gr));
    await ownerDb.delete(invoices).where(eq(invoices.id, y));
    await note(A, 10.1, at(5), { price: 7.35 });
    await note(A, 10.1, at(12), { price: 7.35 });
    const bill = async (total: number) => {
      const id = await invoice(A, [{ qty: 20.2, price: 7.35 }]);
      await ownerDb.update(invoiceLines).set({ lineTotal: total.toFixed(2) }).where(eq(invoiceLines.invoiceId, id));
      await set({ totalExclVat: total.toFixed(2), vatAmount: (total * 0.18).toFixed(2), totalInclVat: (total * 1.18).toFixed(2) }, id);
      const c = await check(id);
      const clean = (await stands(id))!.clean;
      await caller(A).undoSet({ invoiceId: id, choiceId: c.choiceId });
      await ownerDb.delete(invoices).where(eq(invoices.id, id));
      return clean;
    };
    expect(await bill(148.48)).toBe(true);
    expect(await bill(148.52)).toBe(true);
    expect(await bill(148.53)).toBe(false); // the finding is six: the order prices, before each note is rounded, come to 148.47
  });
});
