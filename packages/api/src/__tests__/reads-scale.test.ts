import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import {
  and, auditLog, createDb, discrepancies, eq, goodsReceipts, grLines, invoiceLines, invoices, matchRuns, memberships, poLines, products, purchaseOrders, restaurants,
  suppliers, testDbUrl, users, type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { hasColumn } from '../lifecycle/capabilities';
import { releaseStandings } from '../match/consolidatedRelease';
import { resetDb } from './fixtures';

/**
 * Pages stay as fast when the restaurant grows:
 *  1. a release recorded before the comparisons were read together still stands (the same `seen` token);
 *  2. the procedures behind the heavy pages send as many queries with nine suppliers as with three.
 */
const URL = testDbUrl();
const db = createDb(URL);
const client = postgres(URL, { prepare: false, max: 1 });
let queries: string[] = [];
const counted = drizzle(client, { logger: { logQuery: (q: string) => void queries.push(q) } }) as unknown as Database;

/** Fixed ids and days: the token is a digest of them. */
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const RID = uid(1);
const OWNER = uid(2);
const PRODUCT = uid(3);
const DAY = new Date('2026-11-03T09:00:00Z');
const MONTH = '2026-11';
let next = 100;
const id = () => uid(next++);

const caller = (on: Database = db) =>
  appRouter.createCaller({ db: on, session: { userId: OWNER, restaurantId: RID, role: 'owner' } } as unknown as AppContext);

async function supplier() {
  const sid = id();
  await db.insert(suppliers).values({ id: sid, restaurantId: RID, name: `ספק ${sid.slice(-3)}`, businessId: `5${sid.slice(-8)}` });
  return sid;
}
async function note(supplierId: string, qty: number, number: string | null) {
  const [po, pl, gr] = [id(), id(), id()];
  await db.insert(purchaseOrders).values({ id: po, restaurantId: RID, supplierId, expectedDeliveryAt: DAY, status: 'closed', source: 'manual' });
  await db.insert(poLines).values({ id: pl, poId: po, productId: PRODUCT, qtyOrdered: String(qty), unit: 'kg', unitPriceExpected: '8.5' });
  await db.insert(goodsReceipts).values({ id: gr, restaurantId: RID, poId: po, receivedAt: DAY, status: 'completed', notes: number && `ת.מ. ${number}` });
  await db.insert(grLines).values({ id: id(), grId: gr, poLineId: pl, productId: PRODUCT, qtyReceived: String(qty), qtyRejected: '0' });
}
async function invoice(supplierId: string, qty: number, price: number, consolidated: { deliveryNotes: string[] } | null) {
  const inv = id();
  const total = qty * price;
  await db.insert(invoices).values({
    id: inv, restaurantId: RID, supplierId, invoiceNumber: `C-${inv.slice(-4)}`, invoiceDate: DAY, createdAt: DAY, status: consolidated ? 'parsed' : 'matched', source: 'email',
    totalExclVat: total.toFixed(2), vatAmount: (total * 0.18).toFixed(2), totalInclVat: (total * 1.18).toFixed(2),
    ocrPayload: { raw: consolidated ? { kind: 'consolidated', periodStart: '2026-11-01', periodEnd: '2026-11-30', reviewReasons: ['consolidated'], ...consolidated } : {} } as never,
  });
  const line = id();
  await db.insert(invoiceLines).values({ id: line, invoiceId: inv, productId: PRODUCT, rawDescription: 'עגבניות', qtyBilled: String(qty), unit: 'kg', unitPriceBilled: String(price), lineTotal: total.toFixed(2) });
  return { inv, line };
}
async function release(invoiceId: string) {
  const { seen } = (await caller().consolidated.releaseView({ invoiceId }))!;
  await caller().consolidated.release({ invoiceId, seen, clientMutationId: randomUUID(), reasonCode: 'price_agreed', reason: 'המחיר סוכם' });
}

/** One supplier more: two released consolidated invoices, one that waits, a gap, and a note no invoice covers. */
async function grow() {
  const s = await supplier();
  const n = s.slice(-4);
  await note(s, 10, `1${n}`);
  await note(s, 20, `2${n}`);
  await note(s, 7, null);
  const fits = await invoice(s, 10, 8.5, { deliveryNotes: [`1${n}`] });
  const dearer = await invoice(s, 20, 9, { deliveryNotes: [`2${n}`] });
  await invoice(s, 50, 8.5, { deliveryNotes: [] });
  const plain = await invoice(s, 5, 9, null);
  const run = id();
  await db.insert(matchRuns).values({ id: run, restaurantId: RID, invoiceId: plain.inv, overallStatus: 'blocked' } as never);
  await db.insert(discrepancies).values({ id: id(), restaurantId: RID, matchRunId: run, type: 'PRICE_HIGHER', severity: 'block', lineRef: plain.line, expected: { unitPrice: 8.5 }, actual: { unitPrice: 9 }, deltaAmount: '2.5', resolutionStatus: 'open' } as never);
  await release(fits.inv);
  await release(dearer.inv);
  return { supplierId: s, released: [fits.inv, dearer.inv] };
}

const released: string[] = [];
let firstSupplier = '';

beforeAll(async () => {
  await resetDb(db);
  await db.insert(restaurants).values({ id: RID, name: 'סקייל', createdAt: DAY, settings: { features: { consolidatedMatch: true, payRun: true, contracts: true, vatAtRisk: true, recovery: true, supplierLedger: true, missingDocs: true, monthClose: true, monthlyReport: true } } as never });
  await db.insert(users).values({ id: OWNER, email: 'owner-scale@attack.test', name: 'Owner', emailVerified: DAY });
  await db.insert(memberships).values({ userId: OWNER, restaurantId: RID, role: 'owner' });
  await db.insert(products).values({ id: PRODUCT, restaurantId: RID, canonicalName: 'עגבניה', category: 'ירקות', defaultUnit: 'ק״ג' });
  for (let i = 0; i < 3; i++) {
    const g = await grow();
    firstSupplier ||= g.supplierId;
    released.push(...g.released);
  }
}, 120_000);
afterAll(async () => {
  await resetDb(db);
  await client.end();
});

describe('releases recorded before the comparisons were read together', () => {
  /** What the code before (one comparison at a time) recorded for these invoices. */
  const RECORDED_BEFORE: string[] = [
    'b38993c9fd2be9c3ceda0eb2fbab0d1c703900dde6493092fd52ef60dfe583cb',
    '9b5b37d22013d516761d7f8dac53d68dd51f1a43e33dc2abd77d4b9ed76c246e',
  ];

  it('give the same token byte for byte, so they stand', async () => {
    const rows = await Promise.all(
      released.slice(0, 2).map(async (inv) => (await db.select().from(auditLog).where(and(eq(auditLog.entityId, inv), eq(auditLog.action, 'consolidated.released'))))[0]!),
    );
    expect(rows.map((r) => (r.after as { seen: string }).seen)).toEqual(RECORDED_BEFORE);
    const standing = await releaseStandings(db, RID, released);
    expect(released.map((inv) => standing.get(inv))).toEqual(released.map(() => 'live'));
  });

  it('a change in one invoice holds that one again and no other', async () => {
    const line = and(eq(invoiceLines.invoiceId, released[0]!));
    await db.update(invoiceLines).set({ qtyBilled: '11' }).where(line);
    const standing = await releaseStandings(db, RID, released);
    expect(released.map((inv) => standing.get(inv))).toEqual(['held', ...released.slice(1).map(() => 'live')]);
    await db.update(invoiceLines).set({ qtyBilled: '10' }).where(line);
  });
});

describe('the number of queries does not grow with the restaurant', () => {
  const READS: Record<string, (c: ReturnType<typeof caller>) => Promise<unknown>> = {
    'releaseStandings': () => releaseStandings(counted, RID, released),
    'payRun.list': (c) => c.payRun.list({}),
    'invoices.list': (c) => c.invoices.list({}),
    'owner.suppliers': (c) => c.owner.suppliers(),
    'suppliers.table': (c) => c.suppliers.table(),
    'suppliers.ledgerGrid': (c) => c.suppliers.ledgerGrid({}),
    'close.checklist': (c) => c.close.checklist({ month: MONTH }),
    'missingDocs.report': (c) => c.missingDocs.report({ month: MONTH }),
    'missingDocs.requestDraft': (c) => c.missingDocs.requestDraft({ supplierId: firstSupplier, month: MONTH }),
    'approvals.myQueue': (c) => c.approvals.myQueue({ limit: 50, scope: 'all' }),
    'monthlyReport.breakdown': (c) => c.monthlyReport.breakdown({ month: MONTH }),
    'tasks.mine': (c) => c.tasks.mine(),
    'nav.badges': (c) => c.nav.badges(),
  };
  const count = async () => {
    const out: Record<string, number> = {};
    for (const [name, read] of Object.entries(READS)) {
      queries = [];
      await read(caller(counted));
      out[name] = queries.length;
    }
    return out;
  };

  it('three suppliers and nine: the same', async () => {
    // Asked once per process, then remembered (payRun.list: may invoices be marked as paid here?).
    await hasColumn(db, 'invoices', 'paid_at');
    const few = await count();
    for (let i = 0; i < 6; i++) released.push(...(await grow()).released);
    expect(await count()).toEqual(few);
    expect(Math.min(...Object.values(few))).toBeGreaterThan(0);
  }, 120_000);
});
