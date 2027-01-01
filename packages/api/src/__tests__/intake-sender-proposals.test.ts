import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { and, auditLog, eq, ingestChannels, ingestDocuments, ingestMessages, ingestSenders, invoices, restaurants, suppliers, type Database, type UserRole } from '@restomatch/db';
import type { Desk } from './approvals-desk.fixtures';
import { resetDb } from './fixtures';
import { areaDbs, callerOn, seedTwo } from './invoice-area.fixtures';

/** AU-10 (acceptance 1, 2): known senders are proposed, and a sender's documents are approved in one press. */
let ownerDb: Database;
let appDb: Database;
let A: Desk;
let B: Desk;
const DAY = 86_400_000;
const settings = (automations: Record<string, boolean> = {}) => ({ features: { ingestWhatsapp: true, ingestEmail: true }, automations }) as never;
const api = (t: Desk, role: UserRole) => callerOn(appDb, t, role).ingest;
const proposalsOf = async (t: Desk, role: UserRole = 'owner') => (await api(t, role).handwork()).proposals;
const sendersOf = (t: Desk) => ownerDb.select().from(ingestSenders).where(eq(ingestSenders.restaurantId, t.restaurantId));
const audits = (action: string) => ownerDb.select().from(auditLog).where(eq(auditLog.action, action));
const contact = (t: Desk, over: { contactWhatsapp?: string | null; contactEmail?: string | null; active?: boolean }, id = t.supplierId) =>
  ownerDb.update(suppliers).set(over).where(eq(suppliers.id, id));
const addSupplier = async (t: Desk, name: string, over: object = {}) => (await ownerDb.insert(suppliers).values({ restaurantId: t.restaurantId, name, ...over }).returning())[0]!.id;

async function message(t: Desk, sender: string, over: { kind?: 'email' | 'whatsapp'; supplierId?: string | null; registered?: boolean; stored?: boolean; at?: Date } = {}) {
  const kind = over.kind ?? 'whatsapp';
  const [channel] = await ownerDb.select().from(ingestChannels).where(and(eq(ingestChannels.restaurantId, t.restaurantId), eq(ingestChannels.kind, kind)));
  const invoiceId = over.registered
    ? (await ownerDb.insert(invoices).values({ restaurantId: t.restaurantId, supplierId: over.supplierId ?? null, status: 'parsed', source: kind }).returning())[0]!.id
    : null;
  const [m] = await ownerDb
    .insert(ingestMessages)
    .values({ restaurantId: t.restaurantId, channelId: channel!.id, kind, provider: 'mock', providerMessageId: randomUUID(), sender, senderAllowed: false, status: over.registered ? 'accepted' : 'needs_review', receivedAt: over.at ?? new Date() })
    .returning();
  const [d] = await ownerDb
    .insert(ingestDocuments)
    .values({ restaurantId: t.restaurantId, messageId: m!.id, invoiceId, filename: 'a.pdf', mimeType: 'application/pdf', sha256: randomUUID().replaceAll('-', '').repeat(2), storagePath: over.stored === false ? null : `${t.restaurantId}/scan-${randomUUID().slice(0, 8)}-${randomUUID().slice(0, 8)}.pdf`, status: over.registered ? 'registered' : 'needs_review' })
    .returning();
  return d!.id;
}

beforeAll(async () => {
  ({ ownerDb, appDb } = await areaDbs());
});
beforeEach(async () => {
  ({ A, B } = await seedTwo(ownerDb, 'AU10P'));
  for (const t of [A, B]) {
    await ownerDb.update(restaurants).set({ settings: settings() }).where(eq(restaurants.id, t.restaurantId));
    await contact(t, { contactWhatsapp: null, contactEmail: null });
    for (const kind of ['whatsapp', 'email'] as const) await ownerDb.insert(ingestChannels).values({ restaurantId: t.restaurantId, kind, tokenHash: randomUUID(), tokenHint: 'x' });
  }
});
afterAll(async () => {
  await resetDb(ownerDb);
});

describe('which senders are proposed', () => {
  it('the contact on the supplier card, as the list writes it; not when listed, shared, inactive or its channel is closed', async () => {
    await contact(A, { contactWhatsapp: '050-123-4567', contactEmail: 'Orders@Veg.test' });
    await contact(B, { contactWhatsapp: '050-999-9999' });
    const keys = async () => (await proposalsOf(A)).map((p) => `${p.kind}:${p.sender}:${p.basis}`).sort();
    expect(await keys()).toEqual(['email:orders@veg.test:supplier_contact', 'whatsapp:972501234567:supplier_contact']);
    await ownerDb.insert(ingestSenders).values({ restaurantId: A.restaurantId, kind: 'email', sender: 'orders@veg.test' });
    expect(await keys()).toEqual(['whatsapp:972501234567:supplier_contact']);
    const twin = await addSupplier(A, 'אותו טלפון', { contactWhatsapp: '+972501234567' });
    expect(await keys()).toEqual([]);
    await contact(A, { active: false }, twin);
    expect(await keys()).toHaveLength(1);
    await ownerDb.update(ingestChannels).set({ active: false }).where(and(eq(ingestChannels.restaurantId, A.restaurantId), eq(ingestChannels.kind, 'whatsapp')));
    expect(await keys()).toEqual([]);
  });

  it('two approved documents for one supplier within 90 days; not one, not two suppliers, not older ones', async () => {
    const from = '972521112233';
    await message(A, from, { registered: true, supplierId: A.supplierId });
    expect(await proposalsOf(A)).toEqual([]);
    await message(A, from, { registered: true, supplierId: A.supplierId, at: new Date(Date.now() - 100 * DAY) });
    expect(await proposalsOf(A)).toEqual([]);
    await message(A, from, { registered: true, supplierId: A.supplierId });
    expect(await proposalsOf(A, 'bookkeeper')).toMatchObject([{ sender: from, supplierId: A.supplierId, basis: 'approved_twice', approved: 2 }]);
    await message(A, from, { registered: true, supplierId: await addSupplier(A, 'אחר') });
    expect(await proposalsOf(A)).toEqual([]);
    // Nothing was added by looking.
    expect(await sendersOf(A)).toEqual([]);
  });

  it('a contact whose documents were approved for another supplier is not a known sender', async () => {
    await contact(A, { contactWhatsapp: '0521112233' });
    await message(A, '972521112233', { registered: true, supplierId: await addSupplier(A, 'אחר') });
    expect(await proposalsOf(A)).toEqual([]);
  });

  it('dismissed: hidden for 90 days, then shown again', async () => {
    await contact(A, { contactWhatsapp: '0501234567' });
    expect(await api(A, 'manager').dismissSenderProposal({ kind: 'whatsapp', sender: '972501234567' })).toEqual({ dismissed: true });
    expect(await api(A, 'manager').dismissSenderProposal({ kind: 'whatsapp', sender: '972501234567' })).toEqual({ dismissed: false });
    expect(await proposalsOf(A)).toEqual([]);
    expect(await audits('ingest.sender_proposal_dismissed')).toHaveLength(1);
    await ownerDb.insert(auditLog).values({ restaurantId: B.restaurantId, action: 'ingest.sender_proposal_dismissed', entityType: 'ingest_sender', after: { key: 'whatsapp:972501234567' }, at: new Date(Date.now() - 100 * DAY) });
    await contact(B, { contactWhatsapp: '0501234567' });
    expect(await proposalsOf(B)).toHaveLength(1);
  });
});

describe('ingest.acceptSenderProposal', () => {
  const sender = '972501234567';
  const accept = (t: Desk, role: UserRole, over: object = {}) =>
    api(t, role).acceptSenderProposal({ kind: 'whatsapp', sender, supplierId: A.supplierId, basis: 'supplier_contact', clientMutationId: randomUUID(), ...over });
  beforeEach(() => contact(A, { contactWhatsapp: '0501234567' }));

  it('owner or management: one row with the supplier, one audit row; the same press again changes nothing', async () => {
    const clientMutationId = randomUUID();
    const out = await accept(A, 'manager', { clientMutationId });
    expect(await accept(A, 'manager', { clientMutationId })).toEqual(out);
    expect(await sendersOf(A)).toMatchObject([{ id: out.senderId, sender, supplierId: A.supplierId, createdBy: A.users.manager }]);
    const rows = await audits('ingest.sender_proposal_accepted');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.after).toMatchObject({ basis: 'supplier_contact', automationId: 'A15' });
  });

  it('bookkeeping, receiving and the kitchen are refused', async () => {
    for (const role of ['bookkeeper', 'receiver', 'chef'] as const) {
      await expect(accept(A, role), role).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(api(A, role).dismissSenderProposal({ kind: 'whatsapp', sender }), role).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect(await sendersOf(A)).toEqual([]);
  });

  it('a basis that no longer holds, or a sender someone listed meanwhile: CONFLICT, and the list is not overwritten', async () => {
    await expect(accept(A, 'owner', { basis: 'approved_twice' })).rejects.toMatchObject({ code: 'CONFLICT' });
    const other = await addSupplier(A, 'אחר');
    await ownerDb.insert(ingestSenders).values({ restaurantId: A.restaurantId, kind: 'whatsapp', sender, supplierId: other });
    await expect(accept(A, 'owner')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await sendersOf(A)).toMatchObject([{ supplierId: other }]);
  });

  it('another restaurant: its supplier is NOT_FOUND, its contact is never proposed here', async () => {
    await expect(accept(B, 'owner')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(accept(B, 'owner', { supplierId: B.supplierId })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await proposalsOf(B)).toEqual([]);
    expect(await sendersOf(B)).toEqual([]);
  });

  it('the option off: nothing is proposed and nothing is accepted', async () => {
    await ownerDb.update(restaurants).set({ settings: settings({ senderProposals: false }) }).where(eq(restaurants.id, A.restaurantId));
    expect(await proposalsOf(A)).toEqual([]);
    await expect(accept(A, 'owner')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(api(A, 'owner').dismissSenderProposal({ kind: 'whatsapp', sender })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('ingest.handwork: documents by sender', () => {
  it('ten documents of one sender are one group and one approval, with an audit row each', async () => {
    const from = '972521112233';
    const ids: string[] = [];
    for (let n = 0; n < 10; n++) ids.push(await message(A, from, { at: new Date(Date.now() - (10 - n) * 60_000) }));
    await message(A, from, { stored: false });
    await message(A, 'x@y.test', { kind: 'email' });
    await message(B, from);
    const { groups } = await api(A, 'bookkeeper').handwork();
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatchObject({ kind: 'whatsapp', sender: from, listed: false, documentIds: ids, waiting: 10, notStored: 1, supplierName: null });
    const out = await api(A, 'bookkeeper').bulkApprove({ documentIds: groups[0]!.documentIds });
    expect(new Set(out.invoiceIds).size).toBe(10);
    expect(await audits('ingest.bulk_approved')).toHaveLength(10);
    expect((await api(A, 'owner').handwork()).groups.map((g) => [g.sender, g.waiting])).toEqual([['x@y.test', 1], [from, 0]]);
    // Approving documents never lists the sender.
    expect(await sendersOf(A)).toEqual([]);
  });

  it('opens with the channels off (upload only); receiving and the kitchen are refused', async () => {
    await contact(A, { contactWhatsapp: '0501234567' });
    await message(A, '972521112233');
    await ownerDb.update(restaurants).set({ settings: {} as never }).where(eq(restaurants.id, A.restaurantId));
    expect(await api(A, 'bookkeeper').handwork()).toEqual({ groups: [], proposals: [], copies: [], canUpload: true });
    for (const role of ['receiver', 'chef'] as const) await expect(api(A, role).handwork(), role).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('approveDocument lists the sender for the owner and management only', async () => {
    const documentId = await message(A, '972521112233');
    await expect(api(A, 'bookkeeper').approveDocument({ documentId, allowSender: true })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await sendersOf(A)).toEqual([]);
    await api(A, 'manager').approveDocument({ documentId, allowSender: true });
    expect(await sendersOf(A)).toHaveLength(1);
  });
});
