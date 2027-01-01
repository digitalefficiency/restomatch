import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { auditLog, discrepancies, eq, invoiceLines, invoices, matchRuns, restaurants, type Database, type UserRole } from '@restomatch/db';
import { queueSql } from '@restomatch/queue';
import { crossChannelHold, sameDocument, type CopyFacts } from '../ingest/crossChannel';
import type { Desk } from './approvals-desk.fixtures';
import { resetDb } from './fixtures';
import { TEST_DB_URL, areaDbs, callerOn, seedTwo } from './invoice-area.fixtures';

/** AU-10 (acceptance 3, 4): the same paper by WhatsApp and by e-mail waits for a person before it is matched. */
const facts = (over: Partial<CopyFacts> = {}): CopyFacts => ({
  id: 'a',
  supplierId: 's',
  invoiceNumber: null,
  at: '2026-11-12T10:00:00.000Z',
  totalAgorot: 118_000,
  source: 'email',
  family: 'invoice',
  messageIds: ['m1'],
  shas: ['f1'],
  marked: false,
  page: false,
  notCopyOf: [],
  ...over,
});
const other = (over: Partial<CopyFacts> = {}) => facts({ id: 'b', source: 'whatsapp', messageIds: ['m2'], shas: ['f2'], ...over });

describe('sameDocument', () => {
  const cases: Array<[string, Partial<CopyFacts>, Partial<CopyFacts>, boolean]> = [
    ['another way in, same amount and day', {}, {}, true],
    ['another way in, two different numbers read (one may be misread)', { invoiceNumber: '77' }, { invoiceNumber: '71' }, true],
    ['₪1.00 apart on a small invoice', { totalAgorot: 10_000 }, { totalAgorot: 10_100 }, true],
    ['₪1.01 apart on a small invoice', { totalAgorot: 10_000 }, { totalAgorot: 10_101 }, false],
    ['3 days apart', {}, { at: '2026-11-15T10:00:00.000Z' }, true],
    ['4 days apart', {}, { at: '2026-11-16T10:00:00.000Z' }, false],
    ['another supplier', {}, { supplierId: 't' }, false],
    ['no supplier on both', { supplierId: null }, { supplierId: null }, false],
    ['the same number (the number rule holds that)', { invoiceNumber: '77' }, { invoiceNumber: '77' }, false],
    ['no amount read', { totalAgorot: 0 }, { totalAgorot: 0 }, false],
    ['an invoice and its credit note', { totalAgorot: 5_000 }, { totalAgorot: -5_000, family: 'credit' }, false],
    ['a delivery note', {}, { family: null }, false],
    ['a page of a longer document', {}, { page: true }, false],
    ['a copy itself', {}, { marked: true }, false],
    ['ruled separate before, from either side', {}, { notCopyOf: ['a'] }, false],
    ['the same way in, no number on one', { invoiceNumber: '77' }, { source: 'email' }, true],
    ['the same way in, two printed numbers: two invoices', { invoiceNumber: '77' }, { source: 'email', invoiceNumber: '78' }, false],
    ['two files of one message', {}, { source: 'email', messageIds: ['m1'] }, false],
  ];
  it.each(cases)('%s', (_name, a, b, want) => expect(sameDocument(facts(a), other(b))).toBe(want));
});

describe('the hold and the answer', () => {
  let ownerDb: Database;
  let appDb: Database;
  let A: Desk;
  let B: Desk;
  const qsql = queueSql(TEST_DB_URL);
  const rowOf = async (id: string) => (await ownerDb.select().from(invoices).where(eq(invoices.id, id)))[0]!;
  const rawOf = async (id: string) => (await rowOf(id)).ocrPayload?.raw as Record<string, unknown>;
  const jobsOf = async (id: string) => (await qsql`SELECT id FROM job_queue WHERE queue = 'match-invoice' AND payload->>'invoiceId' = ${id}`).length;
  async function invoice(t: Desk, over: Partial<typeof invoices.$inferInsert> = {}, raw: Record<string, unknown> = {}) {
    const [i] = await ownerDb
      .insert(invoices)
      .values({ restaurantId: t.restaurantId, supplierId: t.supplierId, status: 'matched', source: 'whatsapp', invoiceDate: new Date('2026-11-12T10:00:00Z'), totalInclVat: '1180.00', ocrPayload: { raw: { kind: 'tax_invoice', ...raw } } as never, ...over })
      .returning();
    await ownerDb.insert(invoiceLines).values({ invoiceId: i!.id, productId: t.productId, rawDescription: 'x', unit: 'kg', qtyBilled: '1', unitPriceBilled: '1000', lineTotal: '1000' });
    return i!.id;
  }
  async function pair(over: Partial<typeof invoices.$inferInsert> = {}, raw: Record<string, unknown> = {}) {
    const first = await invoice(A);
    const second = await invoice(A, { source: 'email', ...over }, raw);
    return { first, second };
  }
  const answer = (t: Desk, role: UserRole, invoiceId: string, verdict: 'same' | 'separate' | 'reopen', clientMutationId: string = randomUUID()) =>
    callerOn(appDb, t, role).ingest.resolvePossibleDuplicate({ invoiceId, verdict, clientMutationId });

  beforeAll(async () => {
    ({ ownerDb, appDb } = await areaDbs());
  });
  beforeEach(async () => {
    await qsql`DELETE FROM job_queue`;
    ({ A, B } = await seedTwo(ownerDb, 'AU10C'));
  });
  afterAll(async () => {
    await qsql`DELETE FROM job_queue`;
    await resetDb(ownerDb);
  });

  it('the second paper is held and the first is not; no finding, no run, one audit row', async () => {
    const { first, second } = await pair();
    expect(await crossChannelHold(ownerDb, A.restaurantId, second)).toBe(true);
    expect((await rowOf(second)).status).toBe('parsed');
    expect(await rawOf(second)).toMatchObject({ possibleDuplicateOf: { invoiceId: first }, reviewReasons: ['possible_duplicate'] });
    expect((await rowOf(first)).status).toBe('matched');
    expect(await rawOf(first)).not.toHaveProperty('possibleDuplicateOf');
    expect(await ownerDb.select().from(matchRuns).where(eq(matchRuns.invoiceId, second))).toEqual([]);
    expect(await ownerDb.select().from(auditLog).where(eq(auditLog.action, 'ingest.copy_held'))).toMatchObject([{ entityId: second, userId: null, after: { otherInvoiceId: first, automationId: 'A15' } }]);
  });

  it('two read at the same moment: exactly one is held', async () => {
    const { first, second } = await pair();
    const held = await Promise.all([first, second].map((id) => crossChannelHold(ownerDb, A.restaurantId, id)));
    expect(held.filter(Boolean)).toHaveLength(1);
  });

  it('not held: another restaurant’s paper, one already matched, the option off', async () => {
    await invoice(B);
    const alone = await invoice(A, { source: 'email' });
    expect(await crossChannelHold(ownerDb, A.restaurantId, alone)).toBe(false);
    expect(await crossChannelHold(ownerDb, B.restaurantId, alone)).toBe(false);
    const late = await invoice(A);
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: late, overallStatus: 'clean', totalDiscrepancy: '0' } as never);
    expect(await crossChannelHold(ownerDb, A.restaurantId, late)).toBe(false);
    await ownerDb.update(restaurants).set({ settings: { automations: { crossChannelHold: false } } as never }).where(eq(restaurants.id, A.restaurantId));
    expect(await crossChannelHold(ownerDb, A.restaurantId, await invoice(A, { source: 'email' }))).toBe(false);
  });

  it('"separate": matched like any other, once, and never asked about that pair again', async () => {
    const { first, second } = await pair();
    await crossChannelHold(ownerDb, A.restaurantId, second);
    const key = randomUUID();
    expect(await answer(A, 'bookkeeper', second, 'separate', key)).toEqual({ invoiceId: second, match: 'first' });
    await answer(A, 'bookkeeper', second, 'separate', key);
    const raw = await rawOf(second);
    expect((await rowOf(second)).status).toBe('matched');
    expect(raw.notCopyOf).toEqual([first]);
    for (const gone of ['possibleDuplicateOf', 'reviewReasons', 'duplicateOf']) expect(raw).not.toHaveProperty(gone);
    expect(await jobsOf(second)).toBe(1);
    expect(await crossChannelHold(ownerDb, A.restaurantId, second)).toBe(false);
    await expect(answer(A, 'owner', second, 'separate')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await ownerDb.select().from(auditLog).where(eq(auditLog.action, 'ingest.copy_resolved'))).toHaveLength(1);
  });

  it('"separate" with another reason left: it still waits, and nothing is matched', async () => {
    const { second } = await pair({ status: 'parsed' }, { reviewReasons: ['subtotal_mismatch'] });
    await crossChannelHold(ownerDb, A.restaurantId, second);
    expect(await answer(A, 'owner', second, 'separate')).toMatchObject({ match: 'none' });
    expect((await rowOf(second)).status).toBe('parsed');
    expect((await rawOf(second)).reviewReasons).toEqual(['subtotal_mismatch']);
    expect(await jobsOf(second)).toBe(0);
  });

  it('"same": a copy in the shape every reader knows, not matched, no finding, absent from what can be paid; "reopen" takes it back', async () => {
    await ownerDb.update(restaurants).set({ settings: { features: { payRun: true } } as never }).where(eq(restaurants.id, A.restaurantId));
    const { first, second } = await pair({ invoiceNumber: '71' });
    await ownerDb.update(invoices).set({ invoiceNumber: '77' }).where(eq(invoices.id, first));
    await crossChannelHold(ownerDb, A.restaurantId, second);
    await answer(A, 'manager', second, 'same');
    expect((await rowOf(second)).status).toBe('parsed');
    expect((await rawOf(second)).duplicateOf).toMatchObject({ invoiceId: first, invoiceNumber: '77', basis: 'cross_channel' });
    expect(await jobsOf(second)).toBe(0);
    expect(await ownerDb.select().from(discrepancies).innerJoin(matchRuns, eq(matchRuns.id, discrepancies.matchRunId)).where(eq(matchRuns.invoiceId, second))).toEqual([]);
    const payable = (await callerOn(appDb, A, 'owner').payRun.list()).rows as Array<{ invoiceId: string; status: string; selectable: boolean }>;
    expect(payable.find((r) => r.invoiceId === second)).toMatchObject({ status: 'hold', selectable: false });
    expect(await callerOn(appDb, A, 'owner').ingest.copyQuestionOf({ invoiceId: second })).toMatchObject({ state: 'copy', other: { invoiceId: first } });
    await answer(A, 'manager', second, 'reopen');
    expect(await callerOn(appDb, A, 'owner').ingest.copyQuestionOf({ invoiceId: second })).toMatchObject({ state: 'open', other: { invoiceId: first, totalInclVatAgorot: 118_000 } });
    expect(await rawOf(second)).not.toHaveProperty('duplicateOf');
    await answer(A, 'manager', second, 'separate');
    expect((await rowOf(second)).status).toBe('matched');
  });

  it('"same" when the other one became a copy itself: CONFLICT, so never both are copies', async () => {
    const { first, second } = await pair();
    await crossChannelHold(ownerDb, A.restaurantId, second);
    await ownerDb.update(invoices).set({ ocrPayload: { raw: { duplicateOf: { invoiceId: second } } } as never }).where(eq(invoices.id, first));
    await expect(answer(A, 'owner', second, 'same')).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('a supplier linked later: the question is asked then, and nothing is matched', async () => {
    const first = await invoice(A);
    const late = await invoice(A, { source: 'email', supplierId: null, status: 'parsed' }, { reviewReasons: ['supplier_unknown'] });
    expect(await crossChannelHold(ownerDb, A.restaurantId, late)).toBe(false);
    const out = await callerOn(appDb, A, 'bookkeeper').ingest.setInvoiceSupplier({ invoiceId: late, supplierId: A.supplierId, expectedSupplierId: null, clientMutationId: randomUUID() });
    expect(out).toMatchObject({ linked: true, matching: false });
    expect((await rawOf(late)).possibleDuplicateOf).toMatchObject({ invoiceId: first });
    expect(await jobsOf(late)).toBe(0);
    await answer(A, 'bookkeeper', late, 'separate');
    expect(await jobsOf(late)).toBe(1);
  });

  it('the wrong restaurant is NOT_FOUND, the wrong role FORBIDDEN, and nothing changes', async () => {
    const { second } = await pair();
    await crossChannelHold(ownerDb, A.restaurantId, second);
    const before = await rowOf(second);
    await expect(answer(B, 'owner', second, 'same')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(callerOn(appDb, B, 'owner').ingest.copyQuestionOf({ invoiceId: second })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await callerOn(appDb, B, 'owner').ingest.handwork()).copies).toEqual([]);
    for (const role of ['receiver', 'chef'] as const) {
      await expect(answer(A, role, second, 'same'), role).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(callerOn(appDb, A, role).ingest.copyQuestionOf({ invoiceId: second }), role).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(await rowOf(second)).toEqual(before);
    expect((await callerOn(appDb, A, 'bookkeeper').ingest.handwork()).copies).toMatchObject([{ invoiceId: second, source: 'email', other: { source: 'whatsapp' } }]);
  });
});
