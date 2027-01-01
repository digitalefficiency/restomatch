import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, eq, invoices, memberships, notificationsOutbox, restaurants, suppliers, testDbUrl, users, type UserRole } from '@restomatch/db';
import { queueSql } from '@restomatch/queue';
import type { InvoiceOcrResult } from '@restomatch/types';

/**
 * AU-02 (acceptance 5): a read that ends as a חשבונית מרכזת tells owner, manager and
 * bookkeeper once, with no ₪, and never chains the match. ClaudeVision is a spy.
 */
const h = vi.hoisted(() => ({ result: null as unknown }));
vi.mock('@restomatch/ocr', async (importOriginal) => {
  const real = await importOriginal<typeof import('@restomatch/ocr')>();
  class FakeClaudeVision {
    readonly id = 'claude_vision' as const;
    readonly model = 'fake';
    async extract() {
      return h.result as InvoiceOcrResult;
    }
  }
  return { ...real, ClaudeVision: FakeClaudeVision };
});
vi.mock('@restomatch/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('@restomatch/api')>();
  return { ...real, meterOcrScan: async () => ({ metered: true, used: 1, limit: null }) };
});
const { processOcrInvoice } = await import('../jobs/ocrInvoice');

const db = createDb(testDbUrl());
const qsql = queueSql(testDbUrl());
const SCAN_PREFIX = 'https://scans.test/storage/v1/object/sign/invoice-scans/';
const RESULT = {
  supplier: { name: 'ירקות השדה', businessId: '514778125' },
  invoiceNumber: 'M-1',
  invoiceDate: '2026-10-31',
  allocationNumber: null,
  lines: [{ rawDescription: 'עגבניות', qty: 2, unit: 'kg', unitPrice: 1010.5, lineTotal: 2021, vatRate: 0.18, confidence: 0.99 }],
  totals: { subtotal: 2021, vat: 363.78, total: 2384.78 },
  confidence: 0.99,
  documentKind: 'consolidated',
  consolidation: 'consolidated',
  billingPeriod: { start: '2026-10-01', end: '2026-10-31' },
  deliveryNotes: [{ number: '101' }, { number: '102' }, { number: '103' }],
};

describe('AU-02 consolidated invoice notice (DB)', () => {
  const saved = { ...process.env };
  let rid = '';
  let userIds: Partial<Record<UserRole, string>> = {};

  async function read(supplierId: string | null, invoiceId?: string) {
    let id = invoiceId;
    if (!id) {
      const [inv] = await db
        .insert(invoices)
        .values({ restaurantId: rid, supplierId, status: 'ocr_pending', source: 'email', rawImageUrl: `${SCAN_PREFIX}${rid}/x.pdf?token=t` })
        .returning();
      id = inv!.id;
    }
    await processOcrInvoice({ data: { restaurantId: rid, invoiceId: id, supplierId, imageUrl: 'ignored' } } as never);
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    const outbox = await db.select().from(notificationsOutbox).where(eq(notificationsOutbox.restaurantId, rid));
    const jobs = await qsql`SELECT id FROM job_queue WHERE queue = 'match-invoice' AND restaurant_id = ${rid}`;
    return { id, row: row!, outbox, jobs: jobs.length };
  }
  const addSupplier = async () => (await db.insert(suppliers).values({ restaurantId: rid, name: 'ירקות השדה' }).returning())[0]!.id;

  beforeEach(async () => {
    process.env.DATABASE_URL = testDbUrl();
    process.env.INVOICE_SCAN_URL_PREFIX = SCAN_PREFIX;
    process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
    process.env.APP_BASE_URL = 'https://app.test';
    h.result = RESULT as unknown as InvoiceOcrResult;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    rid = (await db.insert(restaurants).values({ name: 'AU-02 A9', settings: { features: { consolidatedMatch: true } } as never }).returning())[0]!.id;
    process.env.OCR_REAL_RESTAURANT_IDS = rid;
    userIds = {};
    for (const role of ['owner', 'manager', 'bookkeeper', 'receiver', 'chef'] as const) {
      const [u] = await db.insert(users).values({ email: `${role}-${randomUUID()}@au02.test`, name: role, emailVerified: new Date() }).returning();
      await db.insert(memberships).values({ restaurantId: rid, userId: u!.id, role });
      userIds[role] = u!.id;
    }
  });
  afterEach(async () => {
    await qsql`DELETE FROM job_queue WHERE restaurant_id = ${rid}`;
    await db.delete(restaurants).where(eq(restaurants.id, rid));
    for (const id of Object.values(userIds)) await db.delete(users).where(eq(users.id, id));
    process.env = { ...saved };
    vi.restoreAllMocks();
  });

  it('owner, manager and bookkeeper get one notice each: supplier, notes, period, the link, no ₪; no match job', async () => {
    const { id, row, outbox, jobs } = await read(await addSupplier());
    expect(row.ocrPayload?.raw).toMatchObject({ kind: 'consolidated' });
    expect(outbox.map((o) => (o.payload as { userId: string }).userId).sort()).toEqual([userIds.owner, userIds.manager, userIds.bookkeeper].sort());
    for (const o of outbox) {
      expect(o.channel).toBe('email');
      expect(o.body.split('\n')[0]).toBe('התקבלה חשבונית מרכזת מירקות השדה · 3 תעודות משלוח · 01.10.2026–31.10.2026 · ההצעה מוכנה לבדיקה');
      expect(o.body).toContain(`https://app.test/dashboard/go?r=${rid}&to=${encodeURIComponent(`/dashboard/invoices/${id}`)}`);
      expect(`${o.subject}\n${o.body}`).not.toMatch(/₪|ש"ח|2,?021|2,?384/);
      expect(o.dedupeKey).toMatch(new RegExp(`^au:A9:${rid}:${id}:`));
    }
    expect(jobs).toBe(0);
  });

  it('read again: nobody is told twice', async () => {
    const first = await read(await addSupplier());
    await db.update(invoices).set({ status: 'ocr_pending' }).where(eq(invoices.id, first.id));
    const second = await read(first.row.supplierId, first.id);
    expect(second.row.status).toBe('parsed');
    expect(second.outbox).toHaveLength(3);
  });

  it('no supplier: the text asks for one', async () => {
    const { outbox, jobs } = await read(null);
    expect(outbox).toHaveLength(3);
    expect(outbox[0]!.body.split('\n')[0]).toBe(
      'התקבלה חשבונית מרכזת · 3 תעודות משלוח · 01.10.2026–31.10.2026 · ספק לא מזוהה · בחרו ספק כדי לראות את ההצעה',
    );
    expect(jobs).toBe(0);
  });

  it('the flag is off, or the invoice is an ordinary one: no notice', async () => {
    await db.update(restaurants).set({ settings: { features: { consolidatedMatch: false } } as never }).where(eq(restaurants.id, rid));
    expect((await read(await addSupplier())).outbox).toHaveLength(0);
    await db.update(restaurants).set({ settings: { features: { consolidatedMatch: true } } as never }).where(eq(restaurants.id, rid));
    h.result = { ...RESULT, invoiceNumber: 'T-1', documentKind: 'tax_invoice', consolidation: undefined, billingPeriod: undefined, deliveryNotes: [] };
    expect((await read(null)).outbox).toHaveLength(0);
  });
});
