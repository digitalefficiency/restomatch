import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb, eq, goodsReceipts, invoiceLines, invoices, matchRuns, productAliases, products, purchaseOrders, restaurants, suppliers, testDbUrl } from '@restomatch/db';
import { appRouter, buildMatchInputForInvoice } from '@restomatch/api';
import { queueSql } from '@restomatch/queue';
import type { InvoiceOcrResult } from '@restomatch/types';

/**
 * OCR-A / PR-OCR-2b: persistence of a real read (+ the 31.10 owner decision:
 * real consolidated invoices). ClaudeVision is a spy — no Anthropic call.
 */
const h = vi.hoisted(() => ({
  result: null as unknown,
  /** Runs inside extract(), before it returns (e.g. another read lands meanwhile). */
  during: null as null | (() => Promise<void>),
}));

vi.mock('@restomatch/ocr', async (importOriginal) => {
  const real = await importOriginal<typeof import('@restomatch/ocr')>();
  class FakeClaudeVision {
    readonly id = 'claude_vision' as const;
    constructor(private readonly opts: { onUsage?: (u: { input_tokens?: number; output_tokens?: number }) => void }) {}
    /** Like ClaudeVision's getter: the model the call will use. */
    get model() {
      return 'claude-opus-4-8';
    }
    async extract() {
      if (h.during) await h.during();
      this.opts.onUsage?.({ input_tokens: 2000, output_tokens: 500 });
      return h.result as InvoiceOcrResult;
    }
  }
  return { ...real, ClaudeVision: FakeClaudeVision };
});
vi.mock('@restomatch/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('@restomatch/api')>();
  return { ...real, meterOcrScan: async () => ({ metered: true, used: 1, limit: null }) };
});

const { canonicalNoteNumber, documentFacts, normalizeBusinessId, ocrCostUsd, printedNoteNumber, processOcrInvoice } = await import('../jobs/ocrInvoice');

const db = createDb(testDbUrl());
const qsql = queueSql(testDbUrl());
const SCAN_PREFIX = 'https://scans.test/storage/v1/object/sign/invoice-scans/';

const base: InvoiceOcrResult = {
  supplier: { name: 'ספק ירקות' },
  invoiceNumber: 'P-1',
  invoiceDate: '2026-10-30',
  allocationNumber: null,
  lines: [{ rawDescription: 'עגבניות', qty: 2, unit: 'kg', unitPrice: 10, lineTotal: 20, vatRate: 0.18, confidence: 0.99 }],
  totals: { subtotal: 20, vat: 3.6, total: 23.6 },
  confidence: 0.99,
};
const consolidated = {
  ...base,
  invoiceNumber: 'R-10',
  // S14's shape (packages/ocr): consolidation + billingPeriod {from, to} on reconciled.
  consolidation: 'consolidated',
  consolidationBasis: 'delivery_note_list',
  documentKind: 'consolidated',
  billingPeriod: { from: '2026-10-01', to: '2026-10-31' },
  deliveryNotes: [{ number: '9001' }, { number: '9002' }, '9001'],
} as unknown as InvoiceOcrResult;

describe('documentFacts', () => {
  it('no documentKind (today’s extraction, the stub) → an ordinary tax invoice', () => {
    expect(documentFacts(base)).toEqual({ kind: 'tax_invoice', periodStart: null, periodEnd: null, deliveryNotes: [], consolidatedEvidence: false });
  });
  it('a consolidated invoice: period + unique note numbers', () => {
    expect(documentFacts(consolidated)).toEqual({
      kind: 'consolidated',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      deliveryNotes: [{ number: '9001' }, { number: '9002' }],
      consolidatedEvidence: false,
    });
  });
  it('other kinds pass through as a safe slug; a bad period date is dropped', () => {
    const f = documentFacts({ documentKind: 'Delivery Note', billingPeriod: { start: '1.10.26', end: '2026-10-31' } });
    expect(f.kind).toBe('delivery_note');
    expect([f.periodStart, f.periodEnd]).toEqual([null, '2026-10-31']);
  });
  it("S14's classifier wins: documentKind 'consolidated' without its evidence (consolidation 'regular') is an ordinary invoice", () => {
    expect(documentFacts({ documentKind: 'consolidated', consolidation: 'regular' }).kind).toBe('tax_invoice');
    expect(documentFacts({ consolidation: 'consolidated', deliveryNotes: [{ number: '1' }, { number: '2' }] }).kind).toBe('consolidated');
  });
  it('ח.פ. normalisation (review #6, S14 semantics): digits only, 10→9 on a leading 0, 8–9 padded, check digit — else unknown', () => {
    expect(normalizeBusinessId('51-477812-5')).toBe('514778125');
    expect(normalizeBusinessId('0514778125')).toBe('514778125'); // a leading 0 is not significant
    expect(normalizeBusinessId('ח.פ. 514778125')).toBe('514778125');
    expect(normalizeBusinessId('12345674')).toBe('012345674'); // 8 digits → padded (valid checksum)
    expect(normalizeBusinessId('012345674')).toBe('012345674'); // the same id either way: symmetric
    expect(normalizeBusinessId('18')).toBeNull(); // too short (S14 semantics: 8–9 digits, or 10 with a leading 0)
    expect(normalizeBusinessId('514276385')).toBe('514276385');
    expect(normalizeBusinessId('515209641')).toBe('515209641');
    expect(normalizeBusinessId('1514778125')).toBeNull(); // 10 digits without a leading 0
    expect(normalizeBusinessId('514778123')).toBeNull(); // check digit fails → unknown, not a mismatch
    expect(normalizeBusinessId('0541234567')).toBeNull(); // a phone number: 10 significant digits
    expect(normalizeBusinessId(undefined)).toBeNull();
    // All zeros passes the check digit but is no one's ח.פ. (S14 semantics).
    for (const zeros of ['000000000', '00000000', '0000000000', '00-000000-0']) expect(normalizeBusinessId(zeros), zeros).toBeNull();
  });
  it('delivery-note numbers are canonical (review #9): label stripped, ranges and lists rejected', () => {
    expect(canonicalNoteNumber('ת.מ. 9001')).toBe('9001');
    expect(canonicalNoteNumber('ת"מ 9002')).toBe('9002');
    expect(canonicalNoteNumber('ת״מ: 9003')).toBe('9003');
    expect(canonicalNoteNumber('DN-9004')).toBe('9004');
    expect(canonicalNoteNumber(9005)).toBe('9005');
    expect(canonicalNoteNumber('9001-9005')).toBeNull();
    expect(canonicalNoteNumber('9001, 9002')).toBeNull();
    expect(canonicalNoteNumber('abc')).toBeNull();
    expect(documentFacts({ consolidation: 'consolidated', deliveryNotes: ['ת.מ. 9001', { number: '9001' }, '9001-9003'] }).deliveryNotes)
      .toEqual([{ number: '9001', printed: 'ת.מ. 9001' }]);
  });
  it('the date and the sum printed beside each note are kept: benchmark paper 2', () => {
    const truth = JSON.parse(readFileSync(new URL('../../../../packages/ocr/bench/invoice-2.truth.json', import.meta.url), 'utf8')) as { deliveryNotes: unknown[] };
    const f = documentFacts(truth);
    expect(f.kind).toBe('consolidated');
    expect(f.deliveryNotes).toEqual([
      { number: '30512', date: '2026-10-03', totalExclVat: 412.5 },
      { number: '30587', date: '2026-10-08', totalExclVat: 388 },
      { number: '30644', date: '2026-10-15', totalExclVat: 455.2 },
      { number: '30702', date: '2026-10-22', totalExclVat: 401.3 },
      { number: '30771', date: '2026-10-29', totalExclVat: 420 },
    ]);
  });
  it('a date or a sum that cannot be read is left out', () => {
    expect(documentFacts({ consolidation: 'consolidated', deliveryNotes: [{ number: '9001', date: '3.10.26', totalExclVat: '412' }, { number: '9002', date: null, totalExclVat: Number.NaN }, { number: '9003', totalExclVat: 0 }] }).deliveryNotes)
      .toEqual([{ number: '9001' }, { number: '9002' }, { number: '9003', totalExclVat: 0 }]);
  });
  it('consolidated evidence on a document read as an ordinary invoice (review #8)', () => {
    expect(documentFacts({ deliveryNotes: [{ number: '1' }, { number: '2' }] })).toMatchObject({ kind: 'tax_invoice', consolidatedEvidence: true });
    expect(documentFacts({ billingPeriod: { from: '2026-10-01', to: '2026-10-31' } })).toMatchObject({ kind: 'tax_invoice', consolidatedEvidence: true });
    expect(documentFacts({ deliveryNotes: [{ number: '1' }] }).consolidatedEvidence).toBe(false);
    // A raw range or list, or ≥ 2 distinct alphanumeric entries, is evidence too (delta review, optional).
    expect(documentFacts({ deliveryNotes: [{ number: '1001-1005' }] }).consolidatedEvidence).toBe(true);
    expect(documentFacts({ deliveryNotes: ['12, 14'] }).consolidatedEvidence).toBe(true);
    expect(documentFacts({ deliveryNotes: [{ number: 'A12' }, { number: 'B7' }] }).consolidatedEvidence).toBe(true);
    // …but one note printed twice (with and without its prefix) is still one note.
    expect(documentFacts({ deliveryNotes: [{ number: '12345' }, { number: 'ת.מ. 12345' }] }).consolidatedEvidence).toBe(false);
    expect(documentFacts({ deliveryNotes: [{ number: 'A12' }] }).consolidatedEvidence).toBe(false);
    expect(documentFacts(consolidated).consolidatedEvidence).toBe(false); // already consolidated
  });
  it('estimated cost from the list price; an unknown model is not guessed', () => {
    expect(ocrCostUsd({ model: 'claude-opus-4-8', inputTokens: 2000, outputTokens: 500 })).toBeCloseTo(0.0225, 6);
    expect(ocrCostUsd({ model: 'some-model', inputTokens: 1, outputTokens: 1 })).toBeNull();
  });
});

describe('processOcrInvoice persistence (DB)', () => {
  const saved = { ...process.env };
  let rid = '';
  let supplierId = '';
  let tomatoId = '';
  /**
   * G-08 (#200): a read line no exact key links is an open "זה אותו מוצר?" question
   * and adds the 'unlinked' review reason. These tests are about the document /
   * ח.פ. / consolidated reasons, so the line ('עגבניות') is linked by a person's
   * alias for the supplier the invoice is read under — the reason arrays below
   * stay exact (no 'unlinked' to filter out). null = an invoice with no supplier.
   */
  const linkTomatoes = (forSupplier: string | null) =>
    db.insert(productAliases).values({ productId: tomatoId, supplierId: forSupplier, supplierNameRaw: 'עגבניות', confidence: '1.000' });

  async function newInvoice(opts: { supplier?: boolean } = {}) {
    const [inv] = await db
      .insert(invoices)
      .values({
        restaurantId: rid,
        supplierId: opts.supplier === false ? null : supplierId,
        status: 'ocr_pending',
        source: 'email',
        rawImageUrl: `${SCAN_PREFIX}${rid}/x.pdf?token=t`,
      })
      .returning();
    return inv!.id;
  }
  const run = (invoiceId: string) =>
    processOcrInvoice({ data: { restaurantId: rid, invoiceId, supplierId: null, imageUrl: 'ignored' } } as never);
  const row = async (id: string) => (await db.select().from(invoices).where(eq(invoices.id, id)))[0]!;
  const matchJobs = async (id: string) =>
    qsql`SELECT id FROM job_queue WHERE queue = 'match-invoice' AND payload->>'invoiceId' = ${id}`;
  const raw = async (id: string) => (await row(id)).ocrPayload?.raw as Record<string, unknown>;

  beforeEach(async () => {
    process.env.DATABASE_URL = testDbUrl();
    process.env.INVOICE_SCAN_URL_PREFIX = SCAN_PREFIX;
    process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
    delete process.env.OCR_CLAUDE_MODEL;
    h.result = base;
    h.during = null;
    const [r] = await db
      .insert(restaurants)
      .values({ name: 'OCR persist QA', settings: { features: { consolidatedMatch: true } } as never })
      .returning();
    rid = r!.id;
    process.env.OCR_REAL_RESTAURANT_IDS = rid;
    const [s] = await db.insert(suppliers).values({ restaurantId: rid, name: 'ספק ירקות' }).returning();
    supplierId = s!.id;
    // Not 'עגבניות' itself: the one-copy test counts that text in raw.
    const [p] = await db.insert(products).values({ restaurantId: rid, canonicalName: 'עגבנייה' }).returning();
    tomatoId = p!.id;
    await linkTomatoes(supplierId);
    await linkTomatoes(null);
  });
  afterEach(async () => {
    await qsql`DELETE FROM job_queue WHERE restaurant_id = ${rid}`;
    await db.delete(restaurants).where(eq(restaurants.id, rid));
    process.env = { ...saved };
    vi.restoreAllMocks();
  });

  it('stores ONE copy of the extraction (no primary / providers duplicates) + raw.kind', async () => {
    const id = await newInvoice();
    await run(id);
    const r = await raw(id);
    expect(r).not.toHaveProperty('primary');
    expect(r).not.toHaveProperty('providers');
    expect(r).toMatchObject({ kind: 'tax_invoice', confidence: expect.any(Number), reconciled: { invoiceNumber: 'P-1' } });
    expect(JSON.stringify(r).split('"עגבניות"').length - 1).toBe(1); // the line text appears once
  });

  it('G-09 round 15 N5: raw keeps the pre-cap model confidence and the threshold it was judged against', async () => {
    const id = await newInvoice();
    await run(id);
    const r = await raw(id);
    expect(r).toMatchObject({ modelConfidence: expect.any(Number), reviewThreshold: 0.85 });
    expect(r.confidence as number).toBeLessThanOrEqual(r.modelConfidence as number);
  });

  it('a real consolidated invoice: top-level kind / period / notes, parsed, NO single-PO match; the cross-match proposal is available', async () => {
    h.result = consolidated;
    const id = await newInvoice();
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await run(id);
    const inv = await row(id);
    expect(inv.status).toBe('parsed');
    expect(inv.ocrPayload?.raw).toMatchObject({
      kind: 'consolidated',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      deliveryNotes: [{ number: '9001' }, { number: '9002' }],
    });
    expect(await matchJobs(id)).toHaveLength(0);
    expect(await db.select().from(matchRuns).where(eq(matchRuns.invoiceId, id))).toHaveLength(0);
    // Even a match job (re-match, receipt) builds nothing for it…
    expect(await buildMatchInputForInvoice(db, rid, id)).toBeNull();
    // …while the cross-match proposal reads it.
    const caller = appRouter.createCaller({ db, session: { userId: crypto.randomUUID(), restaurantId: rid, role: 'owner' } } as never);
    const proposal = await caller.consolidated.proposal({ invoiceId: id });
    expect(proposal).not.toBeNull();
    expect(proposal!.periodStart.slice(0, 7)).toBe('2026-09'); // 1 Oct 00:00 Israel = 30 Sep 21:00Z
    // One log line: kind + model / tokens / ms / $ — no content, no URL.
    const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith('[ocr-invoice] mode=claude'))!;
    expect(line).toMatch(/kind=consolidated .* model=claude-opus-4-8 tokens=2000\/500 ms=\d+ usd=0\.0225/);
    expect(line).not.toContain('scans.test');
    expect(line).not.toContain('עגבניות');
  });

  it("the cost log names the model the provider reports (meta.model), over the configured one", async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    h.result = { ...base, meta: { model: 'claude-sonnet-5-5', effort: 'low', usage: { inputTokens: 2000, outputTokens: 500 }, elapsedMs: 1 } };
    const id = await newInvoice();
    await run(id);
    const line = log.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith('[ocr-invoice] mode=claude'))!;
    expect(line).toMatch(/model=claude-sonnet-5-5 tokens=2000\/500 ms=\d+ usd=0\.0090/);
  });

  it('consolidated with no known supplier: held for a human (review reason), no match — never guessed', async () => {
    h.result = consolidated;
    const id = await newInvoice({ supplier: false });
    await run(id);
    expect((await row(id)).status).toBe('parsed');
    expect((await raw(id)).reviewReasons).toEqual(['consolidated', 'consolidated_unknown_supplier']);
    expect(await matchJobs(id)).toHaveLength(0);
  });

  it('a document that is not a tax invoice: parsed, review reason doc_kind_<kind>, no match', async () => {
    h.result = { ...base, documentKind: 'delivery_note' };
    const id = await newInvoice();
    await run(id);
    expect((await row(id)).status).toBe('parsed');
    expect(await raw(id)).toMatchObject({ kind: 'delivery_note', reviewReasons: ['doc_kind_delivery_note'] });
    expect(await matchJobs(id)).toHaveLength(0);
  });

  describe('a delivery note photographed on a receipt', () => {
    /** An open receipt of the supplier, and the paper photographed on it. */
    const onReceipt = async (notes: string | null = null) => {
      const [po] = await db.insert(purchaseOrders).values({ restaurantId: rid, supplierId, status: 'sent', source: 'manual', sourceRef: 'DN-1' }).returning();
      const [gr] = await db.insert(goodsReceipts).values({ restaurantId: rid, poId: po!.id, receivedAt: new Date(), status: 'pending', notes }).returning();
      const id = await newInvoice();
      await db.update(invoices).set({ ocrPayload: { raw: { scanGrId: gr!.id } } as never }).where(eq(invoices.id, id));
      return { id, grId: gr!.id };
    };
    const number = async (grId: string) => (await db.select({ n: goodsReceipts.deliveryNoteNumber }).from(goodsReceipts).where(eq(goodsReceipts.id, grId)))[0]!.n;

    it('its number goes to the receipt, the paper is finished and gives its number back; no match', async () => {
      h.result = { ...base, documentKind: 'delivery_note', invoiceNumber: '61036', deliveryNotes: [{ number: '61036' }] };
      const { id, grId } = await onReceipt();
      await run(id);
      expect(await number(grId)).toBe('61036');
      expect(await raw(id)).toMatchObject({ kind: 'delivery_note', deliveryNote: { receiptId: grId, number: '61036', printed: '61036' } });
      expect(await row(id)).toMatchObject({ status: 'parsed', invoiceNumber: null });
      expect(await matchJobs(id)).toHaveLength(0);
    });
    it('never over a number a person typed', async () => {
      h.result = { ...base, documentKind: 'delivery_note', invoiceNumber: '61036' };
      const { id, grId } = await onReceipt('ת.מ. 700');
      await run(id);
      expect((await db.select({ notes: goodsReceipts.notes }).from(goodsReceipts).where(eq(goodsReceipts.id, grId)))[0]!.notes).toBe('ת.מ. 700');
    });
    it('an invoice photographed on the receipt gives no number', async () => {
      h.result = { ...base, deliveryNotes: [{ number: '61036' }] };
      const { id, grId } = await onReceipt();
      await run(id);
      expect(await number(grId)).toBeNull();
    });
  });

  it("a note's own number: the one it prints; two are never guessed between", () => {
    const own = (documentNumber: string | null, notes: string[]) => printedNoteNumber(documentFacts({ documentKind: 'delivery_note', deliveryNotes: notes.map((number) => ({ number })) }), documentNumber);
    expect(own('61036', [])).toBe('61036');
    expect(own('61036', ['61036', '900'])).toBe('61036');
    expect(own('ORD-5', ['61036'])).toBe('61036');
    expect(own('ORD-5', ['61036', '61037'])).toBeNull();
    expect(own(null, [])).toBeNull();
    expect(printedNoteNumber(documentFacts(base), '61036')).toBeNull();
  });

  it('ח.פ. on the document differs from the supplier on file: held (supplier_id_mismatch), no match', async () => {
    await db.update(suppliers).set({ businessId: '514778125' }).where(eq(suppliers.id, supplierId));
    h.result = { ...base, supplier: { name: 'ספק ירקות', businessId: '511111114' } };
    const id = await newInvoice();
    await run(id);
    expect((await row(id)).status).toBe('parsed');
    expect((await raw(id)).reviewReasons).toEqual(['supplier_id_mismatch']);
    expect(await matchJobs(id)).toHaveLength(0);
  });

  it('the same ח.פ. (as printed: with dashes) or none on file is not a mismatch', async () => {
    await db.update(suppliers).set({ businessId: '514778125' }).where(eq(suppliers.id, supplierId));
    h.result = { ...base, supplier: { name: 'ספק ירקות', businessId: '51-477812-5' } };
    const same = await newInvoice();
    await run(same);
    expect(await raw(same)).not.toHaveProperty('reviewReasons');
    await db.update(suppliers).set({ businessId: null }).where(eq(suppliers.id, supplierId));
    h.result = { ...base, invoiceNumber: 'P-2', supplier: { name: 'ספק ירקות', businessId: '511111114' } };
    const none = await newInvoice();
    await run(none);
    expect(await raw(none)).not.toHaveProperty('reviewReasons');
  });

  it("another tenant's supplier row is never consulted", async () => {
    const [other] = await db.insert(restaurants).values({ name: 'OCR persist other' }).returning();
    try {
      // A VALID ח.פ. (599999992 passes the check digit), so a cross-tenant read
      // would really flag a mismatch — the test is not vacuous.
      const [s2] = await db.insert(suppliers).values({ restaurantId: other!.id, name: 'x', businessId: '599999992' }).returning();
      await linkTomatoes(s2!.id); // the read line is not a question under that supplier id either (G-08)
      h.result = { ...base, supplier: { name: 'x', businessId: '511111114' } };
      // An invoice of OUR tenant pointing at the other tenant's supplier id (a corrupt row).
      const [inv] = await db
        .insert(invoices)
        .values({ restaurantId: rid, supplierId: s2!.id, status: 'ocr_pending', source: 'email', rawImageUrl: `${SCAN_PREFIX}${rid}/y.pdf` })
        .returning();
      await run(inv!.id);
      expect(await raw(inv!.id)).not.toHaveProperty('reviewReasons');
      // Positive control: the same pair on OUR supplier is a mismatch.
      await db.update(suppliers).set({ businessId: '599999992' }).where(eq(suppliers.id, supplierId));
      const ours = await newInvoice();
      await run(ours);
      expect((await raw(ours)).reviewReasons).toEqual(['supplier_id_mismatch']);
    } finally {
      await db.delete(restaurants).where(eq(restaurants.id, other!.id));
    }
  });

  it("a consolidated invoice always carries the explicit 'consolidated' reason (review #2)", async () => {
    h.result = consolidated;
    const id = await newInvoice();
    await run(id);
    expect((await raw(id)).reviewReasons).toEqual(['consolidated']);
  });

  it('a read merges over raw keys stamped before it (scanGrId, reasons) — review #4', async () => {
    const id = await newInvoice();
    const stamped = crypto.randomUUID();
    await db
      .update(invoices)
      .set({ ocrPayload: { provider: 'claude_vision', raw: { scanGrId: stamped, reviewReasons: ['unlinked'], keep: 'me' } } })
      .where(eq(invoices.id, id));
    await run(id);
    const r = await raw(id);
    expect(r).toMatchObject({ scanGrId: stamped, keep: 'me', kind: 'tax_invoice', reconciled: { invoiceNumber: 'P-1' } });
    expect(r.reviewReasons).toEqual(['unlinked']);
  });

  it('two delivery notes on a document read as an ordinary invoice: the pipeline (#232) calls it consolidated — held', async () => {
    h.result = { ...base, deliveryNotes: [{ number: '7001' }, { number: '7002' }] };
    const id = await newInvoice();
    await run(id);
    expect((await row(id)).status).toBe('parsed');
    expect(await raw(id)).toMatchObject({ kind: 'consolidated', reviewReasons: ['consolidated'] });
    expect(await matchJobs(id)).toHaveLength(0);
  });

  it('consolidated evidence the pipeline leaves regular (a printed period) is held, never auto-matched — review #8', async () => {
    h.result = { ...base, periodStart: '2026-10-01', periodEnd: '2026-10-31' } as unknown as InvoiceOcrResult;
    const id = await newInvoice();
    await run(id);
    expect((await row(id)).status).toBe('parsed');
    expect((await raw(id)).reviewReasons).toEqual(expect.arrayContaining(['consolidated_evidence']));
    expect((await raw(id)).kind).toBe('tax_invoice');
    expect(await matchJobs(id)).toHaveLength(0);
  });

  it('needsHumanReview: parsed, no auto-match', async () => {
    h.result = { ...base, confidence: 0.4, lines: [{ ...base.lines[0]!, confidence: 0.1 }] };
    const id = await newInvoice();
    await run(id);
    expect((await row(id)).status).toBe('parsed');
    expect(await matchJobs(id)).toHaveLength(0);
  });

  it('G-09 round 16 (b): an included page read again — even one parked for review — stamps its carrier for a group re-match', async () => {
    h.result = { ...base, confidence: 0.4, lines: [{ ...base.lines[0]!, confidence: 0.1 }] };
    const carrier = await newInvoice();
    await db.update(invoices).set({ status: 'matched', ocrPayload: { provider: 'stub', raw: {} } as never }).where(eq(invoices.id, carrier));
    const page = await newInvoice();
    await db.update(invoices).set({ ocrPayload: { provider: 'stub', raw: { paidWith: { invoiceId: carrier } } } as never }).where(eq(invoices.id, page));
    await run(page);
    expect((await row(page)).status).toBe('parsed');
    expect((await raw(page)).paidWith).toEqual({ invoiceId: carrier });
    expect(typeof (await raw(carrier)).groupRematchPending).toBe('string');
  });

  it('header + lines in one transaction guarded by ocr_pending: a read that lands meanwhile is never overwritten', async () => {
    const id = await newInvoice();
    h.during = async () => {
      await db.update(invoices).set({ status: 'matched', invoiceNumber: 'OTHER-READ' }).where(eq(invoices.id, id));
    };
    expect(await run(id)).toMatchObject({ skipped: 'already_read' });
    const inv = await row(id);
    expect(inv.invoiceNumber).toBe('OTHER-READ');
    expect(inv.ocrPayload).toBeNull();
    expect(await db.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, id))).toHaveLength(0);
    expect(await matchJobs(id)).toHaveLength(0);
  });
});
