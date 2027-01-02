import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, eq, invoices, productAliases, products, restaurants, suppliers, testDbUrl } from '@restomatch/db';
import { queueSql } from '@restomatch/queue';
import type { InvoiceOcrResult } from '@restomatch/types';

/**
 * AU-10 (acceptance 3): the same paper by WhatsApp and by e-mail. The second one read waits for a
 * person and gets no match job; an ordinary second invoice is matched as before.
 * ClaudeVision is a spy: no Anthropic call.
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
const PRINTED = '514778125';
const read = (businessId?: string, over: object = {}): InvoiceOcrResult =>
  ({
    supplier: { name: 'ירקות השדה', ...(businessId ? { businessId } : {}) },
    invoiceNumber: 'S-0',
    invoiceDate: '2026-10-30',
    allocationNumber: null,
    lines: [{ rawDescription: 'עגבניות', qty: 2, unit: 'kg', unitPrice: 10, lineTotal: 20, vatRate: 0.18, confidence: 0.99 }],
    totals: { subtotal: 20, vat: 3.6, total: 23.6 },
    confidence: 0.99,
    ...over,
  }) as InvoiceOcrResult;

describe('AU-10 the same paper twice, in the OCR job (DB)', () => {
  const saved = { ...process.env };
  let rid = '';
  let supplierId = '';
  let n = 0;
  /** The two papers are read with two numbers (one of them misread): an equal number is the number rule's. */
  async function readInvoice(source: 'email' | 'whatsapp') {
    h.result = { ...(h.result as InvoiceOcrResult), invoiceNumber: `S-${++n}` };
    const [inv] = await db
      .insert(invoices)
      .values({ restaurantId: rid, supplierId, status: 'ocr_pending', source, rawImageUrl: `${SCAN_PREFIX}${rid}/x.pdf?token=t` })
      .returning();
    const id = inv!.id;
    await processOcrInvoice({ data: { restaurantId: rid, invoiceId: id, supplierId, imageUrl: 'ignored' } } as never);
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    const jobs = await qsql`SELECT id FROM job_queue WHERE queue = 'match-invoice' AND payload->>'invoiceId' = ${id}`;
    return { id, status: row!.status, raw: row!.ocrPayload?.raw as Record<string, unknown>, jobs: jobs.length };
  }

  beforeEach(async () => {
    process.env.DATABASE_URL = testDbUrl();
    process.env.INVOICE_SCAN_URL_PREFIX = SCAN_PREFIX;
    process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
    h.result = read(PRINTED);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    rid = (await db.insert(restaurants).values({ name: 'AU-10 QA' }).returning())[0]!.id;
    process.env.OCR_REAL_RESTAURANT_IDS = rid;
    supplierId = (await db.insert(suppliers).values({ restaurantId: rid, name: 'ירקות השדה', businessId: PRINTED }).returning())[0]!.id;
    const [p] = await db.insert(products).values({ restaurantId: rid, canonicalName: 'עגבנייה' }).returning();
    await db.insert(productAliases).values({ productId: p!.id, supplierId, supplierNameRaw: 'עגבניות', confidence: '1.000' });
  });
  afterEach(async () => {
    await qsql`DELETE FROM job_queue WHERE restaurant_id = ${rid}`;
    await db.delete(restaurants).where(eq(restaurants.id, rid));
    process.env = { ...saved };
    vi.restoreAllMocks();
  });

  it('the second paper is held with the question and gets no match job; the first was matched', async () => {
    const first = await readInvoice('whatsapp');
    expect([first.status, first.jobs], JSON.stringify(first.raw.reviewReasons)).toEqual(['matched', 1]);
    const second = await readInvoice('email');
    expect([second.status, second.jobs]).toEqual(['parsed', 0]);
    expect(second.raw).toMatchObject({ possibleDuplicateOf: { invoiceId: first.id, clean: true }, reviewReasons: ['possible_duplicate'] });
  });

  it('another amount, or the option off: matched as before', async () => {
    await readInvoice('whatsapp');
    h.result = read(PRINTED, { lines: [{ rawDescription: 'עגבניות', qty: 3, unit: 'kg', unitPrice: 10, lineTotal: 30, vatRate: 0.18, confidence: 0.99 }], totals: { subtotal: 30, vat: 5.4, total: 35.4 } });
    const other = await readInvoice('email');
    expect([other.status, other.jobs, other.raw.possibleDuplicateOf]).toEqual(['matched', 1, undefined]);
    await db.update(restaurants).set({ settings: { automations: { crossChannelHold: false } } as never }).where(eq(restaurants.id, rid));
    h.result = read(PRINTED);
    const off = await readInvoice('email');
    expect([off.status, off.jobs]).toEqual(['matched', 1]);
  });
});
