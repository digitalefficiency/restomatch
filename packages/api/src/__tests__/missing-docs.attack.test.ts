import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyAuditImmutableRls,
  applyAuthCredentialTables,
  applyCoreTenantRls,
  auditLog,
  createDb,
  ensureRlsAppRole,
  eq,
  goodsReceipts,
  matchRuns,
  notificationsOutbox,
  restaurants,
  suppliers,
  testDbUrl,
  type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { Session } from '../context';
import { previousMonth } from '../missingDocs/report';
import { resetDb, seedTenant, type Tenant } from './fixtures';

/** AU-18 ATTACK SUITE on the RLS role, like production. A = attacker, B = victim. */

const url = testDbUrl();
const ownerDb = createDb(url);
let appDb: Database;
let A: Tenant;
let B: Tenant;
const month = previousMonth(new Date(), 'Asia/Jerusalem');

const caller = (t: Tenant, role: Session['role']) =>
  appRouter.createCaller({ db: appDb, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } });

beforeAll(async () => {
  await applyCoreTenantRls(url);
  await applyAuditImmutableRls(url);
  await applyAuthCredentialTables(url);
  appDb = createDb(await ensureRlsAppRole(url));
  await resetDb(ownerDb);
  A = await seedTenant(ownerDb, 'A');
  B = await seedTenant(ownerDb, 'B');
  for (const t of [A, B]) {
    await ownerDb.update(restaurants).set({ settings: { features: { all: true } } as never }).where(eq(restaurants.id, t.restaurantId));
    await ownerDb
      .update(suppliers)
      .set({ contactEmail: 'supplier@target.test', contactWhatsapp: '0541234567' })
      .where(eq(suppliers.id, t.supplierId));
  }
  // Only the victim has something missing.
  const [po] = await ownerDb.query.purchaseOrders.findMany({ where: (p) => eq(p.restaurantId, B.restaurantId), limit: 1 });
  await ownerDb
    .update(goodsReceipts)
    .set({ status: 'completed', receivedAt: new Date(`${month}-10T08:00:00+02:00`), notes: 'ת.מ. 99881' })
    .where(eq(goodsReceipts.poId, po!.id));
  await ownerDb.delete(matchRuns).where(eq(matchRuns.restaurantId, B.restaurantId));
});

afterAll(async () => {
  for (const d of [ownerDb, appDb]) await (d as unknown as { $client?: { end?: () => Promise<void> } }).$client?.end?.();
});

describe('missingDocs · attack', () => {
  it('the victim sees the note, the attacker sees nothing of it', async () => {
    expect(JSON.stringify(await caller(B, 'bookkeeper').missingDocs.report({ month }))).toContain('99881');
    const a = JSON.stringify(await caller(A, 'bookkeeper').missingDocs.report({ month }));
    for (const s of ['99881', B.supplierId, 'ספק B']) expect(a).not.toContain(s);
  });

  it('another restaurant’s supplier is NOT_FOUND and leaves no trace', async () => {
    await expect(caller(A, 'owner').missingDocs.requestDraft({ supplierId: B.supplierId, month })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await ownerDb.select().from(auditLog).where(eq(auditLog.action, 'missingDocs.request_opened'))).toHaveLength(0);
  });

  it('receiving and the kitchen are refused everywhere; a manager reads and asks but does not send', async () => {
    for (const role of ['receiver', 'chef'] as const) {
      const c = caller(B, role).missingDocs;
      await expect(c.report({ month })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.sendNow({ month })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.requestDraft({ supplierId: B.supplierId, month })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    await expect(caller(B, 'manager').missingDocs.sendNow({ month })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('no message is ever addressed to a supplier', async () => {
    await caller(B, 'bookkeeper').missingDocs.requestDraft({ supplierId: B.supplierId, month });
    await caller(B, 'bookkeeper').missingDocs.sendNow({ month });
    const rows = (await ownerDb.select().from(notificationsOutbox)).filter((r) => !r.target.startsWith('ops-')); // the fixture's own rows
    expect(rows.map((r) => r.target)).toEqual(['owner-B@attack.test']);
    expect(rows[0]!.restaurantId).toBe(B.restaurantId);
  });
});
