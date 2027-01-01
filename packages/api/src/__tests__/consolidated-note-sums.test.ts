import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { createDb, eq, goodsReceipts, grLines, invoiceLines, invoices, poLines, purchaseOrders, restaurants, sql, testDbUrl } from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { latestSetChoice } from '../match/consolidatedChoice';
import { printedNotesOf } from '../match/consolidatedNoteSums';
import { onlyNoteNumberIn } from '../match/receiptTruth';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';

/** AU-09 · a month invoice that lists delivery notes and their sums, and no products. Fixed dates (October 2026). */
const db = createDb(testDbUrl());
let A: Tenant;
let B: Tenant;
const at = (day: number, month = 10) => new Date(`2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T06:00:00Z`);
const caller = (t: Tenant = A) => appRouter.createCaller({ db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role: 'bookkeeper' } } satisfies AppContext);

interface Goods { qty: number; price: number | null; text?: string; received?: number | null }
/** A delivery note of the supplier: ordered goods at a price, and what came. `received: null`: on the order, on no receipt line. */
async function note(number: string, goods: Goods[], o: { when?: Date; status?: 'completed' | 'pending'; t?: Tenant } = {}) {
  const t = o.t ?? A;
  const when = o.when ?? at(5);
  const [po] = await db.insert(purchaseOrders).values({ restaurantId: t.restaurantId, supplierId: t.supplierId, expectedDeliveryAt: when, status: 'closed', source: 'manual' }).returning();
  const [gr] = await db.insert(goodsReceipts).values({ restaurantId: t.restaurantId, poId: po!.id, receivedAt: when, status: o.status ?? 'completed', notes: `ת.מ. ${number}` }).returning();
  for (const g of goods) {
    const productId = g.text ? null : t.productId;
    const [pl] = await db.insert(poLines).values({ poId: po!.id, productId, rawDescription: g.text ?? null, qtyOrdered: String(g.qty), unit: 'kg', unitPriceExpected: g.price == null ? null : String(g.price) }).returning();
    if (g.received !== null) await db.insert(grLines).values({ grId: gr!.id, poLineId: pl!.id, productId, qtyReceived: String(g.received ?? g.qty), qtyRejected: '0' });
  }
  return gr!.id;
}
type Listed = string | { number: string; totalExclVat?: number; date?: string };
async function paper(o: { listed?: Listed[]; lines?: Array<{ text: string; total: number; product?: boolean; qty?: number }>; subtotal: number; vat?: number; raw?: Record<string, unknown>; t?: Tenant; date?: Date }) {
  const t = o.t ?? A;
  const vat = o.vat ?? Math.round(o.subtotal * 18) / 100;
  const [inv] = await db
    .insert(invoices)
    .values({
      restaurantId: t.restaurantId, supplierId: t.supplierId, invoiceNumber: `P-${randomUUID().slice(0, 8)}`, invoiceDate: o.date ?? at(31), status: 'parsed', source: 'email',
      totalExclVat: o.subtotal.toFixed(2), vatAmount: vat.toFixed(2), totalInclVat: (o.subtotal + vat).toFixed(2),
      ocrPayload: { provider: 'reconciled', raw: { kind: 'consolidated', periodStart: '2026-10-01', periodEnd: '2026-10-31', deliveryNotes: (o.listed ?? []).map((n) => (typeof n === 'string' ? { number: n } : n)), ...o.raw } } as never,
    })
    .returning();
  for (const l of o.lines ?? []) {
    await db.insert(invoiceLines).values({ invoiceId: inv!.id, productId: l.product ? t.productId : null, rawDescription: l.text, qtyBilled: String(l.qty ?? 1), unit: 'kg', unitPriceBilled: String(l.total / (l.qty ?? 1)), lineTotal: l.total.toFixed(2) });
  }
  return inv!.id;
}
const proposal = async (invoiceId: string, t?: Tenant) => (await caller(t).consolidated.proposal({ invoiceId }))!;
const propose = async (invoiceId: string) => (await caller().consolidated.proposeSet({ invoiceId }))!;
const states = (p: { noteSums?: Array<{ number: string; state: string; gapAgorot: number | null }> }) => Object.fromEntries((p.noteSums ?? []).map((r) => [r.number, r.gapAgorot == null ? r.state : `${r.state} ${r.gapAgorot}`]));
const asked = (p: { findings: Array<{ countsAsLeak: boolean; deliveryNoteNumber: string | null; expected: number | null; actual: number | null; deltaAmount: number }> }) =>
  p.findings.filter((f) => f.countsAsLeak).map((f) => [f.deliveryNoteNumber, f.actual, f.expected, f.deltaAmount]);
const press = async (invoiceId: string, p?: Awaited<ReturnType<typeof propose>>) => {
  const s = (p ?? (await propose(invoiceId))).shown;
  return caller().consolidated.chooseSet({ invoiceId, grIds: s.grIds, seen: s.seen, clientMutationId: randomUUID() });
};
const sums = (a = 100, b = 60): Listed[] => [{ number: '9001', totalExclVat: a, date: '2026-10-05' }, { number: '9002', totalExclVat: b, date: '2026-10-12' }];

let n1: string;
let n2: string;
beforeEach(async () => {
  await resetDb(db);
  await seedPlans(db);
  A = await seedTenant(db, 'A');
  B = await seedTenant(db, 'B');
  for (const t of [A, B]) await db.update(restaurants).set({ settings: { features: { consolidatedMatch: true } } as never }).where(eq(restaurants.id, t.restaurantId));
  n1 = await note('9001', [{ qty: 10, price: 10 }]);
  n2 = await note('9002', [{ qty: 6, price: 10 }], { when: at(12) });
});

describe('the two measured papers', () => {
  it('no lines, a list with no sums: only the whole is compared, and nothing is asked back', async () => {
    const id = await paper({ listed: ['9001', '9002'], subtotal: 180 });
    const p = await proposal(id);
    expect(p.totals).toMatchObject({ deliveryNotesIls: 160, invoiceSubtotalIls: 180, differenceIls: 20, leakIls: 0 });
    expect(states(p)).toEqual({ 9001: 'no_sum', 9002: 'no_sum' });
    expect(p).toMatchObject({ status: 'differences', claim: { exclIls: 0, inclIls: 0 }, findings: [], products: [] });
    const set = await propose(id);
    expect(set).toMatchObject({ result: 'exact', shown: { valueGapAgorot: 2000, residual: { gapAgorot: 2000 } }, canCheck: true });
    expect(set.shown.grIds).toEqual([n1, n2]);
  });
  it('lines that only name a note, for exactly what came: nothing is wrong', async () => {
    const id = await paper({ listed: ['9001', '9002'], lines: [{ text: 'תעודת משלוח 9001', total: 100 }, { text: 'תעודת משלוח 9002', total: 60 }], subtotal: 160 });
    const p = await proposal(id);
    expect(p).toMatchObject({ status: 'matched', findings: [], products: [], claim: { exclIls: 0, inclIls: 0 }, totals: { leakIls: 0, differenceIls: 0 } });
    expect(states(p)).toEqual({ 9001: 'fits 0', 9002: 'fits 0' });
    await press(id);
    expect(await latestSetChoice(db, A.restaurantId, id)).toMatchObject({ clean: true, upToDate: true, result: 'exact' });
  });
});

describe('each note, its sum against its goods', () => {
  it('9001 billed 120 for 100: one gap of 20 on that note, and a letter for 20', async () => {
    const p = await proposal(await paper({ listed: sums(120), subtotal: 180 }));
    expect(states(p)).toEqual({ 9001: 'above 2000', 9002: 'fits 0' });
    expect(asked(p)).toEqual([['9001', 120, 100, 20]]);
    expect(p).toMatchObject({ status: 'differences', claim: { exclIls: 20, inclIls: 0 }, totals: { leakIls: 20 } });
    expect(p.deliveryNotes.map((n) => [n.number, n.deltaIls])).toEqual([['9001', 20], ['9002', 0]]);
  });
  it('the same from its lines, with no list', async () => {
    const id = await paper({ lines: [{ text: 'ת.מ. 9001 מתאריך 05/10/2026', total: 120 }, { text: 'תעודה 9002 - 12/10', total: 60 }], subtotal: 180 });
    expect(asked(await proposal(id))).toEqual([['9001', 120, 100, 20]]);
    expect((await propose(id)).shown.grIds).toEqual([n1, n2]);
  });
  it('billed 90: said, and never a claim', async () => {
    const id = await paper({ listed: sums(90), subtotal: 150 });
    const p = await proposal(id);
    expect(states(p)).toEqual({ 9001: 'below -1000', 9002: 'fits 0' });
    expect(p).toMatchObject({ status: 'differences', findings: [], claim: { exclIls: 0, inclIls: 0 }, totals: { leakIls: 0 } });
    await press(id);
    expect((await latestSetChoice(db, A.restaurantId, id))!.clean).toBe(false);
  });
  it('20 above on one note and 20 below on the other: no gap of the whole, and not clean', async () => {
    const id = await paper({ listed: sums(120, 40), subtotal: 160 });
    expect(asked(await proposal(id))).toEqual([['9001', 120, 100, 20]]);
    await press(id);
    expect((await latestSetChoice(db, A.restaurantId, id))!.clean).toBe(false);
  });
  it.each([[100.05, 'fits 5'], [100.06, 'within 6'], [99.95, 'fits -5']])('rounding: %s for 100', async (sum, state) => {
    expect(states(await proposal(await paper({ listed: sums(sum), subtotal: sum + 60 })))[9001]).toBe(state);
  });
  it('an agora for each line of a long note', async () => {
    await note('9003', Array.from({ length: 8 }, () => ({ qty: 1, price: 5 })), { when: at(14) });
    const p = await proposal(await paper({ listed: [{ number: '9003', totalExclVat: 40.08 }], subtotal: 40.08 }));
    expect(states(p)).toEqual({ 9003: 'fits 8' });
  });
  it('mixed VAT: sums with VAT cannot be compared, and ask nothing back', async () => {
    const p = await proposal(await paper({ listed: sums(118, 60), subtotal: 160, vat: 18 })); // 9002 has no VAT
    expect(p).toMatchObject({ findings: [], claim: { exclIls: 0, inclIls: 0 } });
    expect(states(p)).toEqual({ 9001: 'no_sum', 9002: 'no_sum' });
  });
  it('a subtotal above the sums is the whole’s gap, and is not asked back', async () => {
    const id = await paper({ listed: sums(), subtotal: 190 });
    expect(await proposal(id)).toMatchObject({ status: 'differences', claim: { exclIls: 0 }, totals: { differenceIls: 30 } });
    expect((await propose(id)).shown.residual.parts.unexplained).toMatchObject({ agorot: 3000, restAgorot: 3000, lines: [] });
  });
  it.each(['duplicateOf', 'supersededBy', 'credited'])('a %s invoice asks nothing back', async (k) => {
    const p = await proposal(await paper({ listed: sums(120), subtotal: 180, raw: { [k]: k === 'credited' ? true : { invoiceId: randomUUID() } } }));
    expect(p.claim.exclIls).toBe(0);
  });
});

describe('a weighing difference is no claim', () => {
  const tolerances = (v: Record<string, number>) => db.update(restaurants).set({ settings: { features: { consolidatedMatch: true }, tolerances: v } as never }).where(eq(restaurants.id, A.restaurantId));
  it('1 kg in a hundred on two notes: said with its sum, no letter, no leak, not clean', async () => {
    await note('9003', [{ qty: 42, price: 10 }], { when: at(14) });
    const id = await paper({ listed: [{ number: '9001', totalExclVat: 101 }, { number: '9003', totalExclVat: 424.2 }], subtotal: 525.2 });
    const p = await proposal(id);
    expect(states(p)).toEqual({ 9001: 'within 100', 9003: 'within 420' });
    expect(p).toMatchObject({ status: 'differences', findings: [], claim: { exclIls: 0, inclIls: 0 }, totals: { leakIls: 0, differenceIls: 5.2 }, noteSumPercent: 0.03 });
    expect(p.deliveryNotes.map((n) => n.deltaIls)).toEqual([1, 4.2]);
    await press(id);
    expect((await latestSetChoice(db, A.restaurantId, id))!.clean).toBe(false);
    expect((await propose(id)).shown.residual.gapAgorot).toBe(520);
  });
  it.each([[100.3, 'within 30', 0], [101.5, 'within 150', 0], [103, 'within 300', 0], [103.01, 'above 301', 3.01], [120, 'above 2000', 20]])('%s for 100: %s, asked %s', async (sum, state, claim) => {
    const p = await proposal(await paper({ listed: sums(sum), subtotal: sum + 60 }));
    expect(states(p)[9001]).toBe(state);
    expect(p.claim.exclIls).toBe(claim);
  });
  it.each([['qtyPercent', 104.9, 'within 490'], ['pricePercent', 104.9, 'within 490'], ['qtyPercent', 105.1, 'above 510']])('the restaurant’s own 5%% (%s): %s', async (key, sum, state) => {
    await tolerances({ [key]: 0.05 });
    const p = await proposal(await paper({ listed: sums(sum), subtotal: sum + 60 }));
    expect(states(p)[9001]).toBe(state);
    expect(p.noteSumPercent).toBe(0.05);
    const byLines = await proposal(await paper({ lines: [{ text: 'תעודת משלוח 9001', total: sum }], subtotal: sum }));
    expect(byLines.noteSumPercent).toBe(0.05);
  });
  it('nothing came on the note: any sum is above', async () => {
    await note('9003', [{ qty: 4, price: 10, received: 0 }], { when: at(14) });
    expect(asked(await proposal(await paper({ listed: [{ number: '9003', totalExclVat: 1 }], subtotal: 1 })))).toEqual([['9003', 1, 0, 1]]);
  });
});

describe('sums printed with VAT', () => {
  const vatSums = sums(118, 70.8);
  it('one rate on all of it: each before VAT, and nothing is wrong', async () => {
    const id = await paper({ listed: vatSums, subtotal: 160 });
    const p = await proposal(id);
    expect(p.noteSums!.map((r) => [r.number, r.state, r.billedAgorot])).toEqual([['9001', 'fits', 10000], ['9002', 'fits', 6000]]);
    expect(p).toMatchObject({ status: 'matched', findings: [], claim: { exclIls: 0 } });
    await press(id);
    expect((await latestSetChoice(db, A.restaurantId, id))!.clean).toBe(true);
  });
  it('a note billed above is asked before VAT', async () => {
    expect(asked(await proposal(await paper({ listed: sums(141.6, 70.8), subtotal: 180 })))).toEqual([['9001', 120, 100, 20]]);
  });
  it('the same on lines that only name a note', async () => {
    const p = await proposal(await paper({ lines: [{ text: 'תעודת משלוח 9001', total: 118 }, { text: 'תעודת משלוח 9002', total: 70.8 }], subtotal: 160 }));
    expect(states(p)).toEqual({ 9001: 'fits 0', 9002: 'fits 0' });
  });
  it('beside lines of products: nothing false is asked', async () => {
    const p = await proposal(await paper({ listed: ['9001', '9002'], lines: [{ text: 'עגבניות ת.מ. 9001', total: 100, qty: 10, product: true }, { text: 'תעודת משלוח 9002', total: 70.8 }], subtotal: 160 }));
    expect(p.claim).toEqual({ exclIls: 0, inclIls: 0 });
    expect(p.noteSums).toMatchObject([{ number: '9002', state: 'fits', billedAgorot: 6000 }]);
  });
  it('a discount at the foot: more than the subtotal, not the total with VAT, asks nothing back', async () => {
    const p = await proposal(await paper({ listed: sums(120, 60), subtotal: 170 }));
    expect(p).toMatchObject({ findings: [], claim: { exclIls: 0 } });
  });
  it('the same discount beside lines of products asks nothing back', async () => {
    const p = await proposal(await paper({ listed: ['9001', '9002'], lines: [{ text: 'עגבניות ת.מ. 9001', total: 100, qty: 10, product: true }, { text: 'תעודת משלוח 9002', total: 75 }], subtotal: 165 }));
    expect(p.claim).toEqual({ exclIls: 0, inclIls: 0 });
  });
});

describe('fees and prices of the order', () => {
  const fee: Goods = { text: 'משלוח', qty: 1, price: 30, received: null };
  it.each([[100, 'fits 0', 0], [130, 'fits 0', 0], [150, 'above 2000', 20], [115, 'below -1500', 0]])('goods 100 and a delivery fee of 30, billed %s', async (sum, state, claim) => {
    await note('9003', [{ qty: 10, price: 10 }, fee], { when: at(14) });
    const id = await paper({ listed: [{ number: '9003', totalExclVat: sum }], subtotal: sum });
    const p = await proposal(id);
    expect(states(p)).toEqual({ 9003: state });
    expect(p.claim.exclIls).toBe(claim);
    await press(id);
    expect((await latestSetChoice(db, A.restaurantId, id))!.clean).toBe(state === 'fits 0');
  });
  it('the fee is on the receipt too: counted once', async () => {
    await note('9003', [{ qty: 10, price: 10 }, { ...fee, received: 1 }], { when: at(14) });
    expect(states(await proposal(await paper({ listed: [{ number: '9003', totalExclVat: 130 }], subtotal: 130 })))).toEqual({ 9003: 'fits 0' });
  });
  it('goods with no order price: no amount, a thing to look at', async () => {
    await note('9003', [{ qty: 10, price: 10 }, { qty: 2, price: null, text: 'בצל' }], { when: at(14) });
    const p = await proposal(await paper({ listed: [{ number: '9003', totalExclVat: 120 }], subtotal: 120 }));
    expect(states(p)).toEqual({ 9003: 'no_price' });
    expect(p).toMatchObject({ status: 'differences', findings: [], claim: { exclIls: 0 } });
  });
});

describe('notes that are not compared', () => {
  const withThird = (sum?: number) => paper({ listed: [...sums(), { number: '9003', ...(sum ? { totalExclVat: sum } : {}) }], subtotal: 160 + (sum ?? 40) });
  it('listed and not received', async () => {
    const id = await withThird(40);
    const p = await proposal(id);
    expect(states(p)).toMatchObject({ 9003: 'not_in_system' });
    expect(p.reviewItems).toEqual([expect.objectContaining({ flag: 'note_not_in_system', noteNumber: '9003', amountIls: 40 })]);
    expect(p).toMatchObject({ status: 'differences', claim: { exclIls: 0 } });
    expect(await propose(id)).toMatchObject({ result: 'none', flags: { notInSystem: 1 } });
  });
  it('still being counted, with a sum and without one', async () => {
    await note('9003', [{ qty: 4, price: 10 }], { when: at(14), status: 'pending' });
    const first = await withThird(40);
    expect(await proposal(first)).toMatchObject({ status: 'pending', pendingNotes: [{ number: '9003', billedIls: 40 }] });
    await db.delete(invoices).where(eq(invoices.id, first)); // else it bills the same notes
    expect(await proposal(await withThird())).toMatchObject({ status: 'pending', pendingNotes: [{ number: '9003', billedIls: null }] });
  });
  it('of another month: reviewed with its day, never asked back', async () => {
    await note('9003', [{ qty: 1, price: 10 }], { when: at(20, 9) });
    const p = await proposal(await withThird(40));
    expect(states(p)).toMatchObject({ 9003: 'other_month' });
    expect(p.reviewItems).toEqual([expect.objectContaining({ flag: 'note_other_month', noteNumber: '9003', receivedOn: '2026-09-20', amountIls: 40 })]);
    expect(p.claim.exclIls).toBe(0);
  });
  it.each(['lists it', 'was checked against it'])('billed elsewhere: another invoice %s', async (how) => {
    const first = await paper({ listed: how === 'lists it' ? sums() : [], lines: how === 'lists it' ? [] : [{ text: 'עגבניות', total: 100, qty: 10, product: true }], subtotal: how === 'lists it' ? 160 : 100 });
    if (how !== 'lists it') await press(first);
    // Read in first, and not in the same millisecond: then it is the later one that bills twice.
    await db.update(invoices).set({ createdAt: new Date('2026-10-31T00:00:00Z') }).where(eq(invoices.id, first));
    const id = await paper({ listed: [{ number: '9001', totalExclVat: 120 }], subtotal: 120 });
    const p = await propose(id);
    expect(states(p.chosen)).toMatchObject({ 9001: expect.stringContaining('billed_elsewhere') });
    expect(p.chosen.claim.exclIls).toBe(0);
    expect(p.flags.billedTwice).toContainEqual(expect.objectContaining({ noteNumber: '9001', otherInvoice: expect.objectContaining({ invoiceId: first }) }));
  });
  it('a note of another restaurant with the number is not in the system here', async () => {
    await note('9003', [{ qty: 4, price: 10 }], { t: B });
    expect(states(await proposal(await withThird(40)))).toMatchObject({ 9003: 'not_in_system' });
    await expect(caller(B).consolidated.proposal({ invoiceId: await withThird(40) })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('beside lines of products', () => {
  it('products that add up to the subtotal are the bill: the sums only repeat it', async () => {
    const id = await paper({ listed: sums(), lines: [{ text: 'עגבניות', total: 160, qty: 16, product: true }, { text: 'תעודת משלוח 9001', total: 100 }, { text: 'תעודת משלוח 9002', total: 60 }], subtotal: 160 });
    const p = await proposal(id);
    expect(p.noteSums).toBeUndefined();
    expect(p).toMatchObject({ status: 'matched', findings: [], products: [{ qtyBilled: 16, qtyReceived: 16, status: 'ok' }] });
  });
  it('one note by its products, the other by its sum', async () => {
    const id = await paper({ listed: ['9001', '9002'], lines: [{ text: 'עגבניות ת.מ. 9001', total: 100, qty: 10, product: true }, { text: 'תעודת משלוח 9002', total: 75 }], subtotal: 175 });
    const p = await proposal(id);
    expect(asked(p)).toEqual([['9002', 75, 60, 15]]);
    expect(p.findings.map((f) => f.type)).toEqual(['TOTAL_MISMATCH']);
    expect(p).toMatchObject({ claim: { exclIls: 15, inclIls: 0 }, totals: { deliveryNotesIls: 160, differenceIls: 15 }, products: [{ status: 'ok' }] });
  });
  it('a note named in a heading of ₪0 above its products is no sum', async () => {
    const id = await paper({ listed: ['9001'], lines: [{ text: 'תעודת משלוח 9001', total: 0 }, { text: 'עגבניות', total: 100, qty: 10, product: true }], subtotal: 100 });
    expect(await proposal(id)).toMatchObject({ status: 'matched', findings: [] });
  });
  it('products that do not add up, and a list with no sums: compared by the products, as before', async () => {
    const id = await paper({ listed: ['9001', '9002'], lines: [{ text: 'עגבניות', total: 100, qty: 10, product: true }], subtotal: 160 });
    const p = await proposal(id);
    expect(p.noteSums).toBeUndefined();
    expect(p.products).toEqual([expect.objectContaining({ qtyBilled: 10, qtyReceived: 16 })]);
  });
  it('an invoice with no lines and no list has no proposal, as before', async () => {
    expect(await proposal(await paper({ subtotal: 100 }))).toBeNull();
    const line = { id: 'l', texts: ['עגבניות'], productId: null, lineTotal: '50', note: null };
    expect(printedNotesOf({ listed: new Map([['9001', { agorot: null, on: null }]]), lines: [line], subtotalAgorot: 9000 }).notes.size).toBe(0);
  });
});

it('400 invoices of the supplier: as fast as the others', async () => {
  const id = await paper({ listed: sums(), subtotal: 160 });
  await db.execute(sql`
    insert into invoices (restaurant_id, supplier_id, invoice_number, invoice_date, total_excl_vat, vat_amount, total_incl_vat, status, source, ocr_payload)
    select ${A.restaurantId}, ${A.supplierId}, 'S-' || n, timestamptz '2026-10-31 06:00Z' - (n % 90) * interval '1 day', 50, 9, 59, 'paid', 'email',
           jsonb_build_object('provider', 'reconciled', 'text', repeat('טקסט הסריקה ', 400), 'raw',
             jsonb_build_object('kind', 'consolidated', 'deliveryNotes', jsonb_build_array(jsonb_build_object('number', (20000 + n)::text, 'totalExclVat', 50))))
      from generate_series(1, 400) n`);
  await db.execute(sql`analyze invoices`);
  const times: number[] = [];
  for (let i = 0; i < 7; i++) {
    const t = performance.now();
    await propose(id);
    times.push(performance.now() - t);
  }
  const median = times.sort((a, b) => a - b)[3]!;
  if (process.env.AU09_TIMES) console.log(`400 invoices: ${median.toFixed(0)} ms`);
  // Under 100 ms on a quiet machine; the room is for a busy one.
  expect(median).toBeLessThan(300);
});

describe('the check', () => {
  it('is out of date when a sum, a receipt or the order changes, and can be taken back', async () => {
    const id = await paper({ listed: sums(), subtotal: 160 });
    const c = await press(id);
    const now = async () => (await latestSetChoice(db, A.restaurantId, id))!;
    expect(await now()).toMatchObject({ clean: true, upToDate: true });
    const listed = (v: Listed[]) => db.update(invoices).set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,deliveryNotes}', ${JSON.stringify(v)}::jsonb)` as never }).where(eq(invoices.id, id));
    await listed(sums(110, 50));
    expect(await now()).toMatchObject({ clean: false, upToDate: false });
    await listed(sums());
    await db.update(grLines).set({ qtyReceived: '9' }).where(eq(grLines.grId, n1));
    expect(await now()).toMatchObject({ clean: false, upToDate: false });
    await db.update(grLines).set({ qtyReceived: '10' }).where(eq(grLines.grId, n1));
    expect(await now()).toMatchObject({ clean: true, upToDate: true });
    await caller().consolidated.undoSet({ invoiceId: id, choiceId: c.choiceId });
    expect(await latestSetChoice(db, A.restaurantId, id)).toBeNull();
    expect((await caller().invoices.history({ invoiceId: id })).events.slice(0, 2).map((e: { kind: string }) => e.kind)).toEqual(['set_undone', 'set_checked']);
  });
  it('is refused when the sums changed since the screen was drawn', async () => {
    const id = await paper({ listed: sums(), subtotal: 160 });
    const p = await propose(id);
    await db.update(invoices).set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,deliveryNotes,0,totalExclVat}', '101')` as never }).where(eq(invoices.id, id));
    await expect(press(id, p)).rejects.toMatchObject({ code: 'CONFLICT' });
  });
  it('VAT that is not the rate’s is not clean', async () => {
    const id = await paper({ listed: sums(), subtotal: 160, vat: 32 });
    await press(id);
    expect((await latestSetChoice(db, A.restaurantId, id))!.clean).toBe(false);
  });
});

it('which texts only name a note', () => {
  for (const t of ['תעודת משלוח 9001', 'ת.מ. 9001', 'לפי ת.מ. 9001 מתאריך 05/10/2026', 'תעודה 9001 - 05/10', 'סה״כ תעודה 9001', 'Delivery note 9001', '05/10 ת.מ. 9001']) expect(onlyNoteNumberIn(t), t).toBe('9001');
  for (const t of ['עגבניות ת.מ. 9001', 'ת.מ. 9001-9003', 'ת.מ. 9001, 9002', 'עגבניות', 'דמי משלוח', '', null]) expect(onlyNoteNumberIn(t), String(t)).toBeNull();
});
