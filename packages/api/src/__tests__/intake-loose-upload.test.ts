import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, auditLog, eq, ingestChannels, ingestDocuments, ingestMessages, invoiceLines, invoices, restaurants, suppliers, type Database, type UserRole } from '@restomatch/db';
import { queueSql } from '@restomatch/queue';
import type { Desk } from './approvals-desk.fixtures';
import { looseScanId, uploadIdOfSha } from '../ingest/looseRef';
import { invoiceStatesOf } from '../invoices/state';
import { resetDb } from './fixtures';
import { TEST_DB_URL, areaDbs, callerOn, seedTwo } from './invoice-area.fixtures';

/**
 * AU-10 (acceptance 5 and 6): an invoice that came without a delivery. The bookkeeper stores a file
 * (`scans.upload`) and registers it (`ingest.registerLooseInvoice`). On the RLS app role.
 */
let ownerDb: Database;
let appDb: Database;
let A: Desk;
let B: Desk;
const qsql = queueSql(TEST_DB_URL);
const shaOf = (text: string) => createHash('sha256').update(text).digest('hex');
const pathOf = (t: Desk, sha: string, ext = 'pdf') => `${t.restaurantId}/${looseScanId(t.restaurantId, sha)}.${ext}`;
const loose = (t: Desk, role: UserRole, sha: string, over: { storagePath?: string; supplierId?: string; key?: string } = {}) =>
  callerOn(appDb, t, role).ingest.registerLooseInvoice({
    storagePath: over.storagePath ?? pathOf(t, sha),
    sha256: sha,
    supplierId: over.supplierId ?? null,
    clientMutationId: over.key ?? randomUUID(),
  });
const manualOf = (t: Desk) => ownerDb.select().from(invoices).where(and(eq(invoices.restaurantId, t.restaurantId), eq(invoices.source, 'manual')));
const jobsOf = async (invoiceId: string) => (await qsql`SELECT payload FROM job_queue WHERE queue = 'ocr-invoice' AND payload->>'invoiceId' = ${invoiceId}`).length;

async function inboxDocument(t: Desk, sha: string, over: Partial<typeof ingestDocuments.$inferInsert> = {}) {
  await ownerDb.insert(ingestChannels).values({ restaurantId: t.restaurantId, kind: 'email', tokenHash: randomUUID(), tokenHint: 'x' }).onConflictDoNothing();
  const [channel] = await ownerDb.select().from(ingestChannels).where(eq(ingestChannels.restaurantId, t.restaurantId));
  const [m] = await ownerDb
    .insert(ingestMessages)
    .values({ restaurantId: t.restaurantId, channelId: channel!.id, kind: 'email', provider: 'mock', providerMessageId: randomUUID(), sender: 'a@b.test', senderAllowed: false, status: 'needs_review' })
    .returning();
  const [d] = await ownerDb
    .insert(ingestDocuments)
    .values({ restaurantId: t.restaurantId, messageId: m!.id, sha256: sha, mimeType: 'application/pdf', storagePath: `${t.restaurantId}/scan-${sha.slice(0, 12)}-${sha.slice(12, 20)}.pdf`, status: 'needs_review', ...over })
    .returning();
  return { documentId: d!.id, messageId: m!.id };
}

beforeAll(async () => {
  ({ ownerDb, appDb } = await areaDbs());
});
beforeEach(async () => {
  await qsql`DELETE FROM job_queue`;
  ({ A, B } = await seedTwo(ownerDb, 'AU10L'));
});
afterAll(async () => {
  await qsql`DELETE FROM job_queue`;
  await resetDb(ownerDb);
});

describe('ingest.registerLooseInvoice', () => {
  it('bookkeeping registers a file with no delivery and no channel on: one invoice to read, one job, one audit row', async () => {
    const sha = shaOf('portal.pdf');
    const out = await loose(A, 'bookkeeper', sha);
    expect(out.outcome).toBe('new');
    const rows = await manualOf(A);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: out.invoiceId, status: 'ocr_pending', supplierId: null, source: 'manual', createdBy: A.users.bookkeeper });
    expect(await jobsOf(out.invoiceId)).toBe(1);
    const audits = await ownerDb.select().from(auditLog).where(eq(auditLog.action, 'ingest.loose_registered'));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ entityId: out.invoiceId, userId: A.users.bookkeeper, after: { outcome: 'new', automationId: 'A15' } });
  });

  it('the same file again is the same invoice: a double press, another day, another person, another type', async () => {
    const sha = shaOf('twice.pdf');
    const key = randomUUID();
    const first = await loose(A, 'bookkeeper', sha, { key });
    expect(await loose(A, 'bookkeeper', sha, { key })).toEqual(first);
    expect(await loose(A, 'owner', sha)).toEqual({ invoiceId: first.invoiceId, outcome: 'known' });
    expect(await loose(A, 'manager', sha, { storagePath: pathOf(A, sha, 'jpg') })).toEqual({ invoiceId: first.invoiceId, outcome: 'known' });
    const both = await Promise.all([loose(A, 'owner', shaOf('race')), loose(A, 'bookkeeper', shaOf('race'))]);
    expect(both[0].invoiceId).toBe(both[1].invoiceId);
    expect(await manualOf(A)).toHaveLength(2);
    expect(await jobsOf(first.invoiceId)).toBe(1);
  });

  it('the same bytes that came by e-mail: an invoice already, or the waiting document is the one that is read', async () => {
    const known = shaOf('mailed');
    await inboxDocument(A, known, { status: 'registered', invoiceId: A.invoiceId });
    expect(await loose(A, 'bookkeeper', known)).toEqual({ invoiceId: A.invoiceId, outcome: 'known' });
    const waiting = shaOf('waiting');
    const { documentId, messageId } = await inboxDocument(A, waiting);
    const out = await loose(A, 'bookkeeper', waiting);
    expect(out.outcome).toBe('inbox');
    const [doc] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.id, documentId));
    expect(doc).toMatchObject({ status: 'registered', invoiceId: out.invoiceId });
    expect((await ownerDb.select().from(ingestMessages).where(eq(ingestMessages.id, messageId)))[0]!.status).toBe('accepted');
    expect(await manualOf(A)).toHaveLength(0);
  });

  it('a path or a supplier of another restaurant answers NOT_FOUND and writes nothing; a path of another file is refused', async () => {
    const sha = shaOf('foreign');
    await expect(loose(A, 'owner', sha, { storagePath: pathOf(B, sha) })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(loose(A, 'owner', sha, { storagePath: `${A.restaurantId}/../${B.restaurantId}/x.pdf` })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(loose(A, 'owner', sha, { supplierId: B.supplierId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(loose(A, 'owner', sha, { storagePath: pathOf(A, shaOf('other')) })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect([await manualOf(A), await manualOf(B)]).toEqual([[], []]);
    // The same file in two restaurants is two invoices.
    const [a, b] = [await loose(A, 'owner', sha), await loose(B, 'owner', sha)];
    expect([a.outcome, b.outcome]).toEqual(['new', 'new']);
    expect(a.invoiceId).not.toBe(b.invoiceId);
  });

  it('the receiver and the kitchen are refused, and so is everyone once the option is off', async () => {
    for (const role of ['receiver', 'chef'] as const) await expect(loose(A, role, shaOf('r'))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await ownerDb.update(restaurants).set({ settings: { automations: { looseUpload: false } } as never }).where(eq(restaurants.id, A.restaurantId));
    await expect(loose(A, 'owner', shaOf('r'))).rejects.toMatchObject({ code: 'FORBIDDEN', cause: { appCode: 'OPTION_OFF' } });
    expect(await manualOf(A)).toHaveLength(0);
  });

  it('once read, with nothing ordered, it waits for release: held in the pay run, never ready to pay', async () => {
    const out = await loose(A, 'bookkeeper', shaOf('read'));
    await ownerDb.update(restaurants).set({ settings: { features: { payRun: true } } as never }).where(eq(restaurants.id, A.restaurantId));
    const [stranger] = await ownerDb.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ספק בלי הזמנות' }).returning();
    await ownerDb
      .update(invoices)
      .set({ status: 'matched', supplierId: stranger!.id, invoiceNumber: 'L-1', invoiceDate: new Date(), totalExclVat: '100.00', vatAmount: '18.00', totalInclVat: '118.00' })
      .where(eq(invoices.id, out.invoiceId));
    await ownerDb.insert(invoiceLines).values({ invoiceId: out.invoiceId, rawDescription: 'שירות', qtyBilled: '10', unit: 'kg', unitPriceBilled: '10', lineTotal: '100', productId: A.productId });
    const stateNow = async () => (await invoiceStatesOf(ownerDb, A.restaurantId, [out.invoiceId])).get(out.invoiceId)!.state;
    expect(await stateNow()).toBe('awaiting_link');
    await callerOn(appDb, A, 'bookkeeper').match.runForInvoice({ invoiceId: out.invoiceId });
    expect(await stateNow()).toBe('awaiting_link');
    const { rows } = await callerOn(appDb, A, 'owner').payRun.list();
    expect(rows.filter((r) => r.invoiceId === out.invoiceId)).toMatchObject([{ status: 'hold', selectable: false }]);
  });
});

describe('ingest.readStatus', () => {
  it('tells reading, read and failed; a foreign id is absent; the dock roles are refused', async () => {
    const { invoiceId } = await loose(A, 'bookkeeper', shaOf('s'));
    const ask = (t: Desk, role: UserRole) => callerOn(appDb, t, role).ingest.readStatus({ invoiceIds: [invoiceId] });
    expect(await ask(A, 'bookkeeper')).toMatchObject([{ invoiceId, state: 'reading' }]);
    expect(await ask(B, 'owner')).toEqual([]);
    await ownerDb.update(invoices).set({ status: 'parsed', ocrPayload: { raw: { ocrFailed: true, reason: 'ocr_disabled' } } as never }).where(eq(invoices.id, invoiceId));
    expect(await ask(A, 'owner')).toMatchObject([{ state: 'failed', failureReason: 'ocr_disabled' }]);
    for (const role of ['receiver', 'chef'] as const) await expect(ask(A, role)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

it('the upload id of a file: one vector, the same in the browser', () => {
  expect(uploadIdOfSha('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')).toBe('ba7816bf-8f01-4fea-8141-40de5dae2223');
});
