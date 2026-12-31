import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, eq, invoices, productAliases, products, restaurants, suppliers, testDbUrl } from '@restomatch/db';
import { queueSql } from '@restomatch/queue';
import type { InvoiceOcrResult } from '@restomatch/types';

/**
 * AU-02 (acceptance 1): a read whose invoice has no supplier proposes the ONE active
 * supplier of this restaurant that has the printed ח״פ. It is stored as a suggestion
 * (`raw.supplierSuggestion`); `supplier_id` is never written and nothing is matched.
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
    invoiceNumber: 'S-1',
    invoiceDate: '2026-10-30',
    allocationNumber: null,
    lines: [{ rawDescription: 'עגבניות', qty: 2, unit: 'kg', unitPrice: 10, lineTotal: 20, vatRate: 0.18, confidence: 0.99 }],
    totals: { subtotal: 20, vat: 3.6, total: 23.6 },
    confidence: 0.99,
    ...over,
  }) as InvoiceOcrResult;

describe('AU-02 supplier suggestion after a read (DB)', () => {
  const saved = { ...process.env };
  let rid = '';
  let foreign = '';
  const addSupplier = async (restaurantId: string, name: string, businessId: string | null, active = true) =>
    (await db.insert(suppliers).values({ restaurantId, name, businessId, active }).returning())[0]!.id;
  async function readInvoice(raw?: Record<string, unknown>) {
    const [inv] = await db
      .insert(invoices)
      .values({
        restaurantId: rid,
        supplierId: null,
        status: 'ocr_pending',
        source: 'email',
        rawImageUrl: `${SCAN_PREFIX}${rid}/x.pdf?token=t`,
        ...(raw ? { ocrPayload: { raw } as never } : {}),
      })
      .returning();
    const id = inv!.id;
    await processOcrInvoice({ data: { restaurantId: rid, invoiceId: id, supplierId: null, imageUrl: 'ignored' } } as never);
    const [row] = await db.select().from(invoices).where(eq(invoices.id, id));
    const jobs = await qsql`SELECT id FROM job_queue WHERE queue = 'match-invoice' AND payload->>'invoiceId' = ${id}`;
    return { row: row!, raw: row!.ocrPayload?.raw as Record<string, unknown>, jobs: jobs.length };
  }

  beforeEach(async () => {
    process.env.DATABASE_URL = testDbUrl();
    process.env.INVOICE_SCAN_URL_PREFIX = SCAN_PREFIX;
    process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
    h.result = read(PRINTED);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    rid = (await db.insert(restaurants).values({ name: 'AU-02 QA' }).returning())[0]!.id;
    foreign = (await db.insert(restaurants).values({ name: 'AU-02 other' }).returning())[0]!.id;
    process.env.OCR_REAL_RESTAURANT_IDS = rid;
    // The line is linked by a supplier-less alias, so the only thing left open is the supplier.
    const [p] = await db.insert(products).values({ restaurantId: rid, canonicalName: 'עגבנייה' }).returning();
    await db.insert(productAliases).values({ productId: p!.id, supplierId: null, supplierNameRaw: 'עגבניות', confidence: '1.000' });
  });
  afterEach(async () => {
    await qsql`DELETE FROM job_queue WHERE restaurant_id IN (${rid}, ${foreign})`;
    for (const id of [rid, foreign]) await db.delete(restaurants).where(eq(restaurants.id, id));
    process.env = { ...saved };
    vi.restoreAllMocks();
  });

  it('exactly one supplier has the printed ח״פ → suggested, held for a person, supplier_id untouched, no match job', async () => {
    const s = await addSupplier(rid, 'ירקות השדה', '51-477812-5');
    await addSupplier(rid, 'אחר', '511111114');
    const { row, raw, jobs } = await readInvoice();
    expect(raw.supplierSuggestion).toEqual({ supplierId: s, basis: 'business_id', printed: PRINTED });
    expect(row.supplierId).toBeNull();
    expect(row.status).toBe('parsed');
    expect(raw.reviewReasons).toEqual(['supplier_suggested']);
    expect(jobs).toBe(0);
  });

  it('two suppliers with the same ח״פ → no guess: supplier_unknown', async () => {
    await addSupplier(rid, 'א', PRINTED);
    await addSupplier(rid, 'ב', PRINTED);
    const { row, raw, jobs } = await readInvoice();
    expect(raw).not.toHaveProperty('supplierSuggestion');
    expect(raw.reviewReasons).toEqual(['supplier_unknown']);
    expect([row.status, jobs]).toEqual(['parsed', 0]);
  });

  it('no ח״פ, an invalid one, an inactive supplier or another restaurant’s supplier → supplier_unknown', async () => {
    await addSupplier(rid, 'לא פעיל', PRINTED, false);
    await addSupplier(foreign, 'זר', PRINTED);
    await addSupplier(rid, 'שגוי', '514778123');
    for (const printed of [undefined, '514778123', PRINTED]) {
      h.result = read(printed);
      const { row, raw, jobs } = await readInvoice();
      expect(raw, String(printed)).not.toHaveProperty('supplierSuggestion');
      expect(raw.reviewReasons, String(printed)).toContain('supplier_unknown');
      expect([row.status, row.supplierId, jobs]).toEqual(['parsed', null, 0]);
    }
  });

  it('the suggestion merges into raw: keys stamped before the read stay', async () => {
    await addSupplier(rid, 'ירקות השדה', PRINTED);
    const { raw } = await readInvoice({ scanGrId: 'gr-1', printedTerms: 'שוטף 30' });
    expect(raw).toMatchObject({ scanGrId: 'gr-1', printedTerms: 'שוטף 30', kind: 'tax_invoice', supplierSuggestion: { basis: 'business_id' } });
  });

  it('a consolidated invoice keeps its own reason and gets the suggestion', async () => {
    await addSupplier(rid, 'ירקות השדה', PRINTED);
    h.result = read(PRINTED, { consolidation: 'consolidated', documentKind: 'consolidated', deliveryNotes: [{ number: '1' }, { number: '2' }] });
    const { raw, jobs } = await readInvoice();
    expect(raw.reviewReasons).toEqual(['consolidated', 'consolidated_unknown_supplier']);
    expect(raw).toHaveProperty('supplierSuggestion');
    expect(jobs).toBe(0);
  });
});
