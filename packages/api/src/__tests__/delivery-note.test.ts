import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, asc, auditLog, createDb, eq, goodsReceipts, grLines, invoiceLines, invoices, matchRuns, poLines, purchaseOrders, restaurants, testDbUrl, sql } from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { deliveryNoteCoverage } from '../ledger/coverage';
import { deliveryNoteAccruals } from '../inventory/data';
import { notesWithNumber, readableNoteNumber, settleDeliveryNotePaper } from '../receiving/deliveryNote';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

vi.mock('@restomatch/queue', async (orig) => ({
  ...(await orig<typeof import('@restomatch/queue')>()),
  enqueueOcrInvoice: async () => true,
  enqueueMatchInvoice: async () => true,
}));

/** The delivery note's number: typed, read, and written from the month invoice that lists it. Fixed dates (October 2026). */
const db = createDb(testDbUrl());
let A: Tenant;
let B: Tenant;
const at = (day: number) => new Date(`2026-10-${String(day).padStart(2, '0')}T06:00:00Z`);
const as = (role: Session['role'] = 'owner', t: Tenant = A) =>
  appRouter.createCaller({ db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } } as AppContext);
const scan = (n: string) => `https://example.com/scans/${n}.jpg`;

/** A delivery of the supplier, as the product saves it: no number. */
async function delivery(day: number, received = 10, o: { status?: 'completed' | 'pending'; t?: Tenant; notes?: string } = {}) {
  const t = o.t ?? A;
  const [po] = await db.insert(purchaseOrders).values({ restaurantId: t.restaurantId, supplierId: t.supplierId, expectedDeliveryAt: at(day), status: 'closed', source: 'manual', sourceRef: `au:A16:${day}`, customerRef: `PO-${day}` }).returning();
  const [gr] = await db.insert(goodsReceipts).values({ restaurantId: t.restaurantId, poId: po!.id, receivedAt: at(day), status: o.status ?? 'completed', notes: o.notes ?? null }).returning();
  const [pl] = await db.insert(poLines).values({ poId: po!.id, productId: t.productId, qtyOrdered: '10', unit: 'kg', unitPriceExpected: '8.50' }).returning();
  await db.insert(grLines).values({ grId: gr!.id, poLineId: pl!.id, productId: t.productId, qtyReceived: String(received), qtyRejected: '0' });
  return gr!.id;
}
async function monthInvoice(listed: Array<{ number: string; date?: string }>, t: Tenant = A) {
  const [inv] = await db
    .insert(invoices)
    .values({
      restaurantId: t.restaurantId, supplierId: t.supplierId, invoiceNumber: `M-${randomUUID().slice(0, 8)}`, invoiceDate: at(31), status: 'parsed', source: 'email',
      totalExclVat: '255.00', vatAmount: '45.90', totalInclVat: '300.90',
      ocrPayload: { provider: 'reconciled', raw: { kind: 'consolidated', periodStart: '2026-10-01', periodEnd: '2026-10-31', deliveryNotes: listed, reviewReasons: ['consolidated'] } } as never,
    })
    .returning();
  await db.insert(invoiceLines).values({ invoiceId: inv!.id, productId: t.productId, rawDescription: 'x', qtyBilled: '30', unit: 'kg', unitPriceBilled: '8.50', lineTotal: '255.00' });
  return inv!.id;
}
/** A paper photographed on a receipt and read as a delivery note, the way the reading job leaves it. */
async function photographed(receiptId: string, o: { kind?: string; number?: string | null; reasons?: string[]; t?: Tenant } = {}) {
  const t = o.t ?? A;
  const kind = o.kind ?? 'delivery_note';
  const [inv] = await db
    .insert(invoices)
    .values({
      restaurantId: t.restaurantId, supplierId: t.supplierId, invoiceNumber: o.number ?? null, status: 'parsed', source: 'photo', rawImageUrl: scan(randomUUID()),
      ocrPayload: { provider: 'reconciled', raw: { kind, scanGrId: receiptId, reviewReasons: o.reasons ?? [`doc_kind_${kind}`] } } as never,
    })
    .returning();
  await db.insert(invoiceLines).values({ invoiceId: inv!.id, productId: t.productId, rawDescription: 'x', qtyBilled: '10', unit: 'kg', unitPriceBilled: '0', lineTotal: '0' });
  return inv!.id;
}
const settle = (invoiceId: string, printed: string | null, t = A) => settleDeliveryNotePaper(db, t.restaurantId, { invoiceId, printed });
const receipt = async (id: string) => (await db.select().from(goodsReceipts).where(eq(goodsReceipts.id, id)))[0]!;
const paper = async (id: string) => {
  const [i] = await db.select().from(invoices).where(eq(invoices.id, id));
  return { ...i!, raw: (i!.ocrPayload as { raw: Record<string, unknown> }).raw };
};
const audits = (id: string) =>
  db.select({ before: auditLog.before, after: auditLog.after, userId: auditLog.userId }).from(auditLog).where(and(eq(auditLog.entityId, id), eq(auditLog.action, 'receipt.delivery_note_number'))).orderBy(asc(auditLog.at));
const waiting = async () => (await as().invoices.needsLines()).rows.map((r) => r.id);
const code = (appCode: string) => ({ cause: { appCode } });

beforeEach(async () => {
  await resetDb(db);
  await seedPlans(db);
  A = await seedTenant(db, 'A');
  B = await seedTenant(db, 'B');
  for (const t of [A, B]) await db.update(restaurants).set({ settings: { features: { consolidatedMatch: true } } as never }).where(eq(restaurants.id, t.restaurantId));
});
afterAll(() => resetDb(db));

describe('a month invoice that lists its notes (the measured case: two kilos never arrived, ₪17)', () => {
  it('nothing is compared while the receipts carry no number; three presses later the gap is found', async () => {
    const [r1, r2, r3] = [await delivery(5), await delivery(12), await delivery(19, 8)];
    const id = await monthInvoice([{ number: '61036', date: '2026-10-05' }, { number: '061043' }, { number: '61050', date: '2026-10-20' }]);
    const states = async () => (await deliveryNoteCoverage(db, A.restaurantId, A.supplierId, at(1), at(31))).map((n) => n.state);

    expect(await as('bookkeeper').consolidated.proposal({ invoiceId: id })).toMatchObject({ status: 'no_delivery_notes', deliveryNotes: [] });
    expect((await as('bookkeeper').consolidated.proposeSet({ invoiceId: id }))!.canCheck).toBe(false);
    expect(await states()).toEqual(['not_invoiced', 'not_invoiced', 'not_invoiced']);

    const view = (await as('bookkeeper').consolidated.missingNotes({ invoiceId: id }))!;
    // Only a printed day with exactly one receipt is offered; nothing is linked by itself.
    expect(view.notes).toEqual([
      { number: '61036', date: '2026-10-05', offer: r1 },
      { number: '61043', date: null, offer: null },
      { number: '61050', date: '2026-10-20', offer: null },
    ]);
    expect(view.receipts).toEqual([
      { receiptId: r1, day: '2026-10-05', orderRef: 'PO-5', walkIn: false, items: 1 },
      { receiptId: r2, day: '2026-10-12', orderRef: 'PO-12', walkIn: false, items: 1 },
      { receiptId: r3, day: '2026-10-19', orderRef: 'PO-19', walkIn: false, items: 1 },
    ]);
    for (const [receiptId, number] of [[r1, '61036'], [r2, '61043'], [r3, '61050']] as const) {
      await as('bookkeeper').consolidated.linkNote({ invoiceId: id, receiptId, number, clientMutationId: randomUUID() });
    }

    const p = (await as('bookkeeper').consolidated.proposal({ invoiceId: id }))!;
    expect(p.deliveryNotes.map((n) => n.number)).toEqual(['61036', '61043', '61050']);
    expect(p).toMatchObject({ status: 'differences', totals: { leakIls: 17 } });
    expect((await as('bookkeeper').consolidated.proposeSet({ invoiceId: id }))!.canCheck).toBe(true);
    expect(await states()).toEqual(['in_consolidated', 'in_consolidated', 'in_consolidated']);
    expect(await as('bookkeeper').consolidated.missingNotes({ invoiceId: id })).toMatchObject({ notes: [], receipts: [] });
  });

  it('the photographed note is not another invoice that bills the goods', async () => {
    const r = await delivery(5);
    const note = await photographed(r, { number: '61036' });
    await settle(note, '61036');
    const id = await monthInvoice([{ number: '61036' }]);
    const set = await as('bookkeeper').consolidated.proposeSet({ invoiceId: id });
    expect(set!.chosen.deliveryNotes.map((n) => n.number)).toEqual(['61036']);
    expect(JSON.stringify(set)).not.toContain('note_billed_twice');
    // Ruled a regular invoice, it bills them: now it is said.
    await as().deliveryNote.isInvoice({ invoiceId: note });
    await as().deliveryNote.set({ receiptId: r, number: '61036' });
    expect(JSON.stringify(await as('bookkeeper').consolidated.proposeSet({ invoiceId: id }))).toContain('note_billed_twice');
  });

  it('the ledger compares the two numbers as numbers: 007702 is 7702', async () => {
    const r = await delivery(5);
    await monthInvoice([{ number: '007702' }]);
    await as().deliveryNote.set({ receiptId: r, number: '7702' });
    expect((await deliveryNoteCoverage(db, A.restaurantId, A.supplierId, at(1), at(31)))[0]).toMatchObject({ number: '7702', state: 'in_consolidated' });
  });

  it('a press takes only what the screen offered, once, and its own undo takes it back', async () => {
    const r = await delivery(5);
    const open = await delivery(6, 10, { status: 'pending' });
    const id = await monthInvoice([{ number: '61036' }, { number: '61037' }]);
    const press = (receiptId: string, number: string) => as('bookkeeper').consolidated.linkNote({ invoiceId: id, receiptId, number, clientMutationId: randomUUID() });
    await expect(press(open, '61036')).rejects.toMatchObject(code('deliveryNote.stale'));
    await expect(press(r, '999')).rejects.toMatchObject(code('deliveryNote.stale'));
    await press(r, '61036');
    await expect(press(r, '61037')).rejects.toMatchObject(code('deliveryNote.stale')); // it has a number by now
    expect(await audits(r)).toMatchObject([{ before: { number: null }, after: { number: '61036', source: 'typed', fromInvoiceId: id } }]);
    await as('bookkeeper').consolidated.unlinkNote({ invoiceId: id, receiptId: r, number: '61036' });
    expect(await receipt(r)).toMatchObject({ notes: null, deliveryNoteNumber: null });
    await as('owner').deliveryNote.set({ receiptId: r, number: '61036' });
    await expect(as('bookkeeper').consolidated.unlinkNote({ invoiceId: id, receiptId: r, number: '61036' })).rejects.toMatchObject(code('deliveryNote.stale'));
  });
});

it("a receipt offered for a missing note shows the supplier's order number, never an internal key", async () => {
  const [typed, captured, synced] = [await delivery(5), await delivery(6), await delivery(7)];
  const order = (id: string, set: Partial<typeof purchaseOrders.$inferInsert>) =>
    db.update(purchaseOrders).set(set).where(sql`id = (select po_id from goods_receipts where id = ${id}::uuid)`);
  await order(typed, { customerRef: '1041' });
  await order(captured, { sourceRef: 'capture:abc', customerRef: null });
  await order(synced, { sourceRef: '7788', sourcePlatform: 'marketman', customerRef: null });
  const view = await as('bookkeeper').consolidated.missingNotes({ invoiceId: await monthInvoice([{ number: '61036' }]) });
  expect(view!.receipts.map((r) => r.orderRef)).toEqual(['1041', null, '7788']);
});

describe('the one writer', () => {
  it.each<[string, string | null]>([
    ['61036', '61036'], ['ת.מ. 007702', '7702'], ['ת״מ 61036', '61036'], ['61036A', '61036A'], [' 61 036 ', '61036'],
    ['A-77', null], ['123א', null], ['---', null], ['', null], ['123456789012345678901', null],
  ])('%s is stored as %s', (typed, stored) => expect(readableNoteNumber(typed)).toBe(stored));

  it('the number goes first and every other word stays after it', () => {
    expect(notesWithNumber(null, '5')).toBe('ת.מ. 5');
    expect(notesWithNumber('הנהג איחר', '5')).toBe('ת.מ. 5 · הנהג איחר');
    expect(notesWithNumber('ת.מ. 5 · הנהג איחר', '61')).toBe('ת.מ. 61 · הנהג איחר');
    expect(notesWithNumber('ת.מ. 5 הנהג איחר', null)).toBe('הנהג איחר');
    expect(notesWithNumber('ת.מ. 5', null)).toBeNull();
  });

  it('writes both places, one audit row, no new version; the same number again changes nothing', async () => {
    const r = await delivery(5, 10, { notes: 'הנהג איחר' });
    const was = await receipt(r);
    for (const number of ['0061036', 'ת.מ. 61036']) expect(await as('manager').deliveryNote.set({ receiptId: r, number })).toEqual({ number: '61036' });
    const now = await receipt(r);
    expect(now).toMatchObject({ notes: 'ת.מ. 61036 · הנהג איחר', deliveryNoteNumber: '61036' });
    expect(now.updatedAt).toEqual(was.updatedAt);
    expect(await audits(r)).toEqual([{ before: { number: null }, after: { number: '61036', source: 'typed' }, userId: A.ownerUserId }]);
    // The stock's reader is anchored at the start of the notes: it finds it there.
    expect(await deliveryNoteAccruals(db, A.restaurantId, 'Asia/Jerusalem', '2026-10-01', '2026-10-31')).toMatchObject({ accruedNotes: 1 });
    await expect(as().deliveryNote.set({ receiptId: r, number: 'A-77' })).rejects.toMatchObject(code('deliveryNote.unreadable'));
    await as().deliveryNote.set({ receiptId: r, number: ' ' });
    expect(await receipt(r)).toMatchObject({ notes: 'הנהג איחר', deliveryNoteNumber: null });
  });

  it('receiving staff only while the receipt is counted; the kitchen and bookkeeping never here', async () => {
    const open = await delivery(5, 10, { status: 'pending' });
    const closed = await delivery(6);
    await as('receiver').deliveryNote.set({ receiptId: open, number: '1' });
    await expect(as('receiver').deliveryNote.set({ receiptId: closed, number: '2' })).rejects.toMatchObject({ code: 'FORBIDDEN', ...code('deliveryNote.receiptClosed') });
    for (const role of ['chef', 'bookkeeper'] as const) await expect(as(role).deliveryNote.set({ receiptId: open, number: '3' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect([(await receipt(open)).deliveryNoteNumber, (await receipt(closed)).deliveryNoteNumber]).toEqual(['1', null]);
  });

  it("another restaurant's receipt, document and month invoice", async () => {
    const r = await delivery(5, 10, { t: B });
    const mine = await delivery(5);
    const theirs = await monthInvoice([{ number: '61036' }], B);
    const own = await monthInvoice([{ number: '61036' }]);
    const note = await photographed(r, { t: B });
    await expect(as().deliveryNote.set({ receiptId: r, number: '1' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(as().deliveryNote.isInvoice({ invoiceId: note })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(as('receiver').deliveryNote.ofPaper({ invoiceId: note })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(as().consolidated.missingNotes({ invoiceId: theirs })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await as().consolidated.missingNotes({ invoiceId: own }))!.receipts.map((x) => x.receiptId)).toEqual([mine]);
    const link = { number: '61036', clientMutationId: randomUUID() };
    await expect(as().consolidated.linkNote({ invoiceId: theirs, receiptId: mine, ...link })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(as().consolidated.linkNote({ invoiceId: own, receiptId: r, ...link, clientMutationId: randomUUID() })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(as().consolidated.unlinkNote({ invoiceId: theirs, receiptId: mine, number: '1' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(as().consolidated.unlinkNote({ invoiceId: own, receiptId: r, number: '1' })).rejects.toMatchObject({ code: 'CONFLICT' });
    for (const call of [
      () => as('receiver').consolidated.missingNotes({ invoiceId: own }),
      () => as('receiver').consolidated.linkNote({ invoiceId: own, receiptId: mine, ...link }),
      () => as('receiver').consolidated.unlinkNote({ invoiceId: own, receiptId: mine, number: '1' }),
      () => as('receiver').deliveryNote.isInvoice({ invoiceId: note }),
    ]) await expect(call()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await receipt(r)).toMatchObject({ notes: null, deliveryNoteNumber: null });
    expect((await paper(note)).raw.kind).toBe('delivery_note');
  });
});

describe('the paper photographed on the receipt', () => {
  it('a blind count learns only that it is a note, and its number', async () => {
    const r = await delivery(5, 10, { status: 'pending' });
    const note = await photographed(r);
    const regular = await photographed(r, { kind: 'invoice', number: '5512', reasons: [] });
    const ask = (invoiceId: string) => as('receiver').deliveryNote.ofPaper({ invoiceId });
    expect(await ask(note)).toEqual({ id: note, status: 'read', ocrFailed: false, deliveryNote: { number: null } });
    await settle(note, '61036');
    expect((await ask(note)).deliveryNote).toEqual({ number: '61036' });
    expect(await ask(regular)).toEqual({ id: regular, status: 'read', ocrFailed: false, deliveryNote: null });
    await db.update(invoices).set({ status: 'ocr_pending' }).where(eq(invoices.id, regular));
    expect((await ask(regular)).status).toBe('ocr_pending');
    for (const role of ['chef', 'bookkeeper'] as const) await expect(as(role).deliveryNote.ofPaper({ invoiceId: note })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('gives its number, and then waits for nobody', async () => {
    const r = await delivery(5);
    const id = await photographed(r, { number: '61036' });
    expect(await waiting()).toContain(id);
    expect(await settle(id, '61036')).toEqual({ receiptId: r, number: '61036' });
    expect(await receipt(r)).toMatchObject({ notes: 'ת.מ. 61036', deliveryNoteNumber: '61036' });
    expect(await audits(r)).toEqual([{ before: { number: null }, after: { number: '61036', source: 'read', invoiceId: id }, userId: null }]);
    expect(await waiting()).not.toContain(id);
    expect(await as().invoices.detail({ invoiceId: id })).toMatchObject({ state: 'included', notPurchase: true, deliveryNote: { number: '61036' } });
    expect((await as('receiver').receiving.pendingInvoices()).map((x) => x.id)).not.toContain(id);
    expect(await as('receiver').receiving.getInvoice({ invoiceId: id })).toMatchObject({ deliveryNote: { number: '61036' }, totalInclVat: null });
    // A manual re-match never makes a purchase of it.
    expect(await as().match.runForInvoice({ invoiceId: id })).toMatchObject({ status: 'held', held: 'delivery_note' });
    // The same read again changes nothing.
    await settle(id, '61036');
    expect(await audits(r)).toHaveLength(1);
  });

  it('never over a number a person typed; the paper is finished all the same', async () => {
    const r = await delivery(5);
    await as().deliveryNote.set({ receiptId: r, number: '700' });
    const id = await photographed(r, { number: '61036' });
    await settle(id, '61036');
    expect((await receipt(r)).deliveryNoteNumber).toBe('700');
    expect(await waiting()).not.toContain(id);
    // What a screen says of the paper is what the receipt carries, never the number that was not taken.
    expect((await as('receiver').receiving.getInvoice({ invoiceId: id })).deliveryNote).toEqual({ number: '700' });
  });

  it('a person corrects the number that was read: the paper says the new one, and its printed number is kept', async () => {
    const r = await delivery(5);
    const id = await photographed(r, { number: '61036' });
    await settle(id, '61036');
    await as().deliveryNote.set({ receiptId: r, number: '61039' });
    expect(await paper(id)).toMatchObject({ raw: { deliveryNote: { number: '61039', printed: '61036' } } });
  });

  it('no number could be read: it waits, until a person types the number on the receipt', async () => {
    const r = await delivery(5);
    const id = await photographed(r);
    expect(await settle(id, null)).toBeNull();
    expect(await waiting()).toContain(id);
    await as().deliveryNote.set({ receiptId: r, number: '61036' });
    expect(await waiting()).not.toContain(id);
    await as().deliveryNote.set({ receiptId: r, number: null });
    expect(await waiting()).toContain(id);
  });

  it("with another supplier's business number on it, nothing is taken from it", async () => {
    const r = await delivery(5);
    const id = await photographed(r, { number: '61036', reasons: ['doc_kind_delivery_note', 'supplier_id_mismatch'] });
    expect(await settle(id, '61036')).toBeNull();
    expect((await receipt(r)).deliveryNoteNumber).toBeNull();
    expect(await waiting()).toContain(id);
  });

  it('read again as an invoice, it takes its number back; read again with another number, it corrects its own', async () => {
    const r = await delivery(5);
    const id = await photographed(r, { number: '61036' });
    await settle(id, '61036');
    await settle(id, '61037');
    expect((await receipt(r)).deliveryNoteNumber).toBe('61037');
    const { raw } = await paper(id);
    await db.update(invoices).set({ status: 'matched', ocrPayload: { raw: { ...raw, kind: 'tax_invoice' } } as never }).where(eq(invoices.id, id));
    await settle(id, null);
    expect((await receipt(r)).deliveryNoteNumber).toBeNull();
    expect((await paper(id)).raw.deliveryNote).toBeUndefined();
  });

  it('a regular invoice after all: it counts again, and a number only it gave comes off; a typed one stays', async () => {
    const [r1, r2] = [await delivery(5), await delivery(6)];
    const id = await photographed(r1, { number: '61036' });
    await settle(id, '61036');
    await as('bookkeeper').deliveryNote.isInvoice({ invoiceId: id });
    expect(await receipt(r1)).toMatchObject({ notes: null, deliveryNoteNumber: null });
    expect(await paper(id)).toMatchObject({ invoiceNumber: '61036', raw: { kind: 'tax_invoice' } });
    expect((await as().invoices.detail({ invoiceId: id })).notPurchase).toBe(false);
    await expect(as().deliveryNote.isInvoice({ invoiceId: id })).rejects.toMatchObject(code('deliveryNote.stale'));

    await as().deliveryNote.set({ receiptId: r2, number: '700' });
    const other = await photographed(r2, { number: '61040' });
    await settle(other, '61040');
    await as().deliveryNote.isInvoice({ invoiceId: other });
    expect((await receipt(r2)).deliveryNoteNumber).toBe('700');
  });

  it('closing the count matches nothing with it, and it stays finished', async () => {
    const r = await delivery(5, 10, { status: 'pending' });
    const id = await photographed(r, { number: '61036' });
    await settle(id, '61036');
    await as('receiver').receiving.submitReceipt({ grId: r, invoiceIds: [id] });
    expect(await db.select().from(matchRuns).where(eq(matchRuns.invoiceId, id))).toHaveLength(0);
    expect(await paper(id)).toMatchObject({ status: 'parsed', raw: { deliveryNote: { number: '61036' } } });
  });
});

describe('item 4: the real invoice does not replace the note', () => {
  it.each([['receiver', 'pending'], ['receiver', 'completed'], ['owner', 'completed']] as const)('%s, receipt %s: the invoice is a document of its own, with the same printed number', async (role, status) => {
    const r = await delivery(5, 10, { status });
    const note = await photographed(r, { number: '61036' });
    await settle(note, '61036');
    const url = (await paper(note)).rawImageUrl;
    expect((await as('receiver').receiving.resumeState({ poId: (await receipt(r)).poId! })).invoice).toBeNull();
    const reg = await as(role).receiving.registerInvoice({ grId: r, imageUrl: scan('invoice'), supplierId: A.supplierId });
    expect(reg).toMatchObject({ alreadyExisted: false });
    expect(reg.invoiceId).not.toBe(note);
    expect((await paper(note)).rawImageUrl).toBe(url);
    // Many suppliers print one number on both: the invoice can take it.
    await db.update(invoices).set({ invoiceNumber: '61036' }).where(eq(invoices.id, reg.invoiceId));
    // Photographed again, it is the invoice that is resumed, never the note.
    expect((await as('receiver').receiving.registerInvoice({ grId: r, imageUrl: scan('again'), supplierId: A.supplierId })).invoiceId).toBe(reg.invoiceId);
    expect((await receipt(r)).deliveryNoteNumber).toBe('61036');
  });
});
