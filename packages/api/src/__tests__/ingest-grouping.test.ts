/**
 * G-09 · one document = one invoice on the WhatsApp / e-mail intake, FROM THE
 * SAME SUPPLIER ONLY (owner decision 31.10). Drives processInboundMessage on the
 * RLS-enforced app role with the stub provider (as ingest.attack.test.ts does),
 * then plays the OCR worker: write the page's OCR header + a line, then call
 * settleDocumentPages exactly where the worker does. No network, no paid OCR.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  and,
  applyAuditImmutableRls,
  auditLog,
  discrepancies,
  recoveryClaims,
  applyAuthCredentialTables,
  applyCoreTenantRls,
  createDb,
  ensureRlsAppRole,
  eq,
  inArray,
  ingestChannels,
  ingestDocuments,
  ingestSenders,
  invoiceLines,
  invoiceScans,
  invoices,
  matchRuns,
  restaurants,
  sql,
  suppliers,
  testDbUrl,
  withRestaurant,
  type Database,
} from '@restomatch/db';
import { StubIngestProvider, type InboundMessage } from '@restomatch/ingest';
import { processInboundMessage, registerReviewGroup, type ResolvedChannel } from '../ingest/pipeline';
import { decidePages, settleDocumentPages, windowCloseGate, WINDOW_MAX_ATTEMPTS, WINDOW_RETRY_MS, WINDOW_LONG_RETRY_MS, WINDOW_CEILING_ATTEMPTS, type PageHeader, type SettleResult } from '../documents/settle';
import { resolvePageFlag, REMATCH_PENDING_KEY } from '../documents/resolve';
import { rematchHoldReason } from '../receiving/matchTriggers';
import { buildClaimLetters } from '../recovery/letters';
import { fetchInvoices } from '../routers/exports';
import { computeExportPreview } from '../exports/preview';
import { openPageQuestionSql } from '../documents/questions';
import { computePayRunMonth, computePayRunPayable, payableOfMonth } from '../routers/payRun';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { toObjectRef } from '../documents/objectRef';
import { localDocumentStorage } from '../documents/storage';
import { splitDocument } from '../documents/attach';
import { reopenForOcr, retireInvoice } from '../documents/reocr';
import { buildMatchInputForInvoice } from '../match/buildMatchInput';
import { persistMatchRun } from '../match/persist';
import { buildRules, resolveApprovalThresholds } from '../approvals/engine';
import { runMatch } from '@restomatch/matching';
import { resetDb, seedTenant, type Tenant } from './fixtures';
import { jpegBytes, pngBytes } from './documentTestKit';
import { restaurantMonthKey } from './helpers/il-day';

const TEST_DB_URL = testDbUrl();
const ownerDb = createDb(TEST_DB_URL);
let appDb: Database;
let A: Tenant;
const ch: { wa: ResolvedChannel; email: ResolvedChannel } = {} as never;
const SUPPLIER_PHONE = '972501111111';
const SUPPLIER_MAIL = 'bills@supplier-a.co.il';
const T0 = new Date('2026-11-02T08:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);

process.env.LOCAL_SCAN_DIR = mkdtempSync(join(tmpdir(), 'ingest-grouping-'));

let provider: StubIngestProvider;
let seq = 0;

function wa(images: Uint8Array[], opts: { from?: string } = {}): InboundMessage {
  const id = `wamid.g${++seq}`;
  return {
    kind: 'whatsapp',
    providerMessageId: id,
    sender: opts.from ?? SUPPLIER_PHONE,
    subject: null,
    sentAtSec: null,
    phoneNumberId: null,
    authVerdict: 'pass',
    attachments: images.map((bytes, i) => {
      const ref = `${id}-${i}`;
      provider.register(ref, { bytes, mimeType: 'image/jpeg' });
      return { filename: null, declaredMime: 'image/jpeg', declaredSize: null, providerRef: ref };
    }),
  };
}

function mail(files: Array<{ name: string; bytes: Uint8Array }>): InboundMessage {
  return {
    kind: 'email',
    providerMessageId: `mail-${++seq}`,
    sender: SUPPLIER_MAIL,
    subject: 'חשבונית',
    sentAtSec: null,
    phoneNumberId: null,
    authVerdict: 'pass',
    attachments: files.map((f) => ({
      filename: f.name,
      declaredMime: null,
      declaredSize: f.bytes.byteLength,
      contentBase64: Buffer.from(f.bytes).toString('base64'),
    })),
  };
}

async function send(channel: ResolvedChannel, m: InboundMessage, now: Date) {
  return processInboundMessage(appDb, channel, m, provider, { now });
}

async function docsOf(messageId: string) {
  return ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.messageId, messageId)).orderBy(ingestDocuments.createdAt);
}

async function ocrJobs(invoiceId: string) {
  return (await ownerDb.execute(
    sql`select dedupe_key from job_queue where queue = 'ocr-invoice' and payload->>'invoiceId' = ${invoiceId} order by id`,
  )) as unknown as Array<{ dedupe_key: string | null }>;
}

async function pdfPagesOf(invoiceId: string): Promise<number> {
  const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, invoiceId));
  const ref = toObjectRef(inv!.rawImageUrl!, A.restaurantId)!;
  const bytes = await localDocumentStorage().read(A.restaurantId, ref);
  if (!bytes) throw new Error(`no object for ${ref}`);
  if (Buffer.from(bytes.subarray(0, 5)).toString('latin1') !== '%PDF-') return 1;
  return (await PDFDocument.load(bytes)).getPageCount();
}

async function setSettings(opts: { multiPage?: boolean; groupMinutes?: number; all?: boolean }) {
  const features: Record<string, boolean> = { ingestWhatsapp: true, ingestEmail: true };
  if (opts.multiPage !== undefined) features.multiPage = opts.multiPage;
  if (opts.all) features.all = true;
  await ownerDb
    .update(restaurants)
    .set({ settings: { features, ...(opts.groupMinutes !== undefined ? { ingest: { groupMinutes: opts.groupMinutes } } : {}) } as never })
    .where(eq(restaurants.id, A.restaurantId));
}

interface OcrHead {
  supplierName?: string;
  businessId?: string;
  invoiceNumber?: string | null;
  status?: 'parsed' | 'matched';
  /** writeOcrHeader's duplicate branch: number blanked, raw.duplicateOf set. */
  duplicateOf?: { invoiceId: string | null; invoiceNumber: string };
  /** markOcrFailed: no lines, raw.ocrFailed. */
  failed?: boolean;
  /** Line content (default: unique per invoice). Same content = a re-shot photo. */
  lineTotal?: string;
  lines?: Array<{ qty: string; total: string; desc?: string; unitPrice?: string }>;
  totalInclVat?: string;
  /** A whole invoice on its own: totalExclVat = the lines' sum (selfComplete). */
  totalExclVat?: string;
  /** raw.reviewReasons the read wrote (round 9: reasons can outlive their hold). */
  reviewReasons?: string[];
  /** Further raw keys the real read writes (checks, modelConfidence, reviewThreshold). */
  rawExtra?: Record<string, unknown>;
}
const ACME: OcrHead = { supplierName: 'תנובה בע"מ', businessId: '51-000123-4', invoiceNumber: 'A-100' };
const OTHER: OcrHead = { supplierName: 'שטראוס', businessId: '52-999888-7', invoiceNumber: 'S-7' };

let matchCalls: string[] = [];
let lineSeq = 0;
let delayedCalls: Array<{ invoiceId: string; runAt: Date }> = [];

/** The object id (scan-…) an invoice points at: the OCR dedupe key's suffix. */
async function objectOf(invoiceId: string): Promise<string> {
  const [scan] = await ownerDb.select().from(invoiceScans).where(eq(invoiceScans.invoiceId, invoiceId));
  return scan!.storagePath.split('/')[1]!.replace(/\.[a-z0-9]+$/i, '');
}
let ocrCalls: Array<{ invoiceId: string; dedupeKey?: string }> = [];

/**
 * Play the OCR worker for one invoice: header + one line (as writeOcrHeader +
 * the line insert do), then the settle hook. Returns its verdict.
 */
async function ocr(invoiceId: string, head: OcrHead): Promise<SettleResult> {
  await writeOcr(invoiceId, head);
  return settle(invoiceId);
}

/** The worker's writes for one page (writeOcrHeader + lines, or markOcrFailed). */
async function writeOcr(invoiceId: string, head: OcrHead): Promise<void> {
  const raw = head.failed
    ? { ocrFailed: true, reason: 'provider error' }
    : {
        reconciled: { supplier: { name: head.supplierName, businessId: head.businessId }, invoiceNumber: head.invoiceNumber },
        ...(head.duplicateOf ? { duplicateOf: head.duplicateOf } : {}),
        ...(head.reviewReasons ? { reviewReasons: head.reviewReasons } : {}),
        ...(head.rawExtra ?? {}),
      };
  await ownerDb
    .update(invoices)
    .set({
      status: head.failed || head.duplicateOf ? 'parsed' : (head.status ?? 'matched'),
      invoiceNumber: head.duplicateOf || head.failed ? null : (head.invoiceNumber ?? null),
      totalInclVat: head.totalInclVat ?? null,
      totalExclVat: head.totalExclVat ?? null,
      ocrPayload: { provider: 'stub', raw } as never,
    })
    .where(eq(invoices.id, invoiceId));
  await ownerDb.delete(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));
  if (head.failed) return;
  // Default content is unique per page (its own quantity and total), so two
  // different pages never look like a re-shot copy of each other.
  lineSeq += 1;
  const lines: Array<{ qty: string; total: string; desc?: string; unitPrice?: string }> = head.lines ?? [
    { qty: String(lineSeq), total: `${100 + lineSeq * 37}.00`, desc: `item ${lineSeq} unique` },
  ];
  if (head.lineTotal) lines.splice(0, lines.length, { qty: '1', total: head.lineTotal, desc: 'עגבניות שרי' });
  await ownerDb.insert(invoiceLines).values(
    lines.map((l, i) => ({
      invoiceId,
      rawDescription: l.desc ?? `line ${i} item`,
      qtyBilled: l.qty,
      unit: 'unit',
      unitPriceBilled: l.unitPrice ?? '10.0000',
      lineTotal: l.total,
    })),
  );
}

/** The settle hook, exactly where the worker calls it. */
async function settle(invoiceId: string, now = new Date('2027-01-01T00:00:00Z')): Promise<SettleResult> {
  return withRestaurant(appDb, A.restaurantId, (tx) =>
    settleDocumentPages(
      tx,
      { restaurantId: A.restaurantId, invoiceId, now },
      {
        enqueueOcr: async (jobs) => {
          ocrCalls.push(...jobs.map((j) => ({ invoiceId: j.invoiceId, dedupeKey: j.dedupeKey })));
        },
        enqueueMatch: async (j) => {
          matchCalls.push(j.invoiceId);
        },
        enqueueDelayedMatch: async (j, runAt) => {
          delayedCalls.push({ invoiceId: j.invoiceId, runAt });
        },
      },
    ),
  );
}

async function invoiceOf(out: { messageId?: string } | unknown): Promise<string> {
  const [d] = await docsOf((out as { messageId: string }).messageId);
  return d!.invoiceId!;
}

async function invoicesOfA() {
  return ownerDb.select().from(invoices).where(and(eq(invoices.restaurantId, A.restaurantId), sql`${invoices.source} in ('whatsapp','email')`));
}

beforeAll(async () => {
  await applyCoreTenantRls(TEST_DB_URL);
  await applyAuditImmutableRls(TEST_DB_URL);
  await applyAuthCredentialTables(TEST_DB_URL);
  appDb = createDb(await ensureRlsAppRole(TEST_DB_URL));
});

beforeEach(async () => {
  await resetDb(ownerDb);
  await ownerDb.execute(sql`delete from job_queue`);
  A = await seedTenant(ownerDb, 'A');
  await ownerDb
    .update(restaurants)
    .set({ settings: { features: { ingestWhatsapp: true, ingestEmail: true } } as never })
    .where(eq(restaurants.id, A.restaurantId));
  const [w] = await ownerDb
    .insert(ingestChannels)
    .values({ restaurantId: A.restaurantId, kind: 'whatsapp', tokenHash: `h-wa-${seq}`, tokenHint: 'wa' })
    .returning({ id: ingestChannels.id });
  const [e] = await ownerDb
    .insert(ingestChannels)
    .values({ restaurantId: A.restaurantId, kind: 'email', tokenHash: `h-em-${seq}`, tokenHint: 'em' })
    .returning({ id: ingestChannels.id });
  ch.wa = { channelId: w!.id, restaurantId: A.restaurantId, kind: 'whatsapp', phoneNumberId: null };
  ch.email = { channelId: e!.id, restaurantId: A.restaurantId, kind: 'email', phoneNumberId: null };
  await ownerDb.insert(ingestSenders).values([
    { restaurantId: A.restaurantId, kind: 'whatsapp', sender: SUPPLIER_PHONE, supplierId: A.supplierId },
    { restaurantId: A.restaurantId, kind: 'email', sender: SUPPLIER_MAIL, supplierId: A.supplierId },
  ]);
  provider = new StubIngestProvider('whatsapp');
  await setSettings({ multiPage: true });
});
afterAll(async () => {
  await resetDb(ownerDb);
});


describe('owner rule: multi-page invoices FROM THE SAME SUPPLIER', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });

  it('2 pages, same supplier (2 WhatsApp messages 3 min apart) → ONE invoice, 2 pages, one extra OCR', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('s-p1')]), at(0)));
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('s-p2')]), at(3)));
    expect(p2).not.toBe(p1); // each page is OCR'd alone first
    // Page 1 is read while page 2 is still pending → no match yet.
    expect(await ocr(p1, ACME)).toMatchObject({ hold: true, absorbed: false });
    // Page 2: same ח.פ., no invoice number (a continuation page) → merged.
    const s2 = await ocr(p2, { ...ACME, invoiceNumber: null });
    expect(s2).toMatchObject({ absorbed: true, mergedInto: p1, flagged: [] });
    expect((await invoicesOfA()).map((i) => i.id)).toEqual([p1]);
    expect(await pdfPagesOf(p1)).toBe(2);
    expect(ocrCalls).toEqual([{ invoiceId: p1, dedupeKey: `ocr:${p1}:${await objectOf(p1)}:1` }]); // re-open generation 1
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, p1));
    expect(inv!.status).toBe('ocr_pending');
    // The re-OCR of page 1 settles as a 2-page document: nothing left to merge.
    expect(await ocr(p1, ACME)).toMatchObject({ hold: false, absorbed: false, flagged: [] });
  });

  it('page 2 from ANOTHER supplier (different ח.פ.) → NOT merged, flagged, page 1 is matched on its own', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('o-p1')]), at(0)));
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('o-p2')]), at(2)));
    expect((await ocr(p1, ACME)).hold).toBe(true);
    const s2 = await ocr(p2, OTHER);
    expect(s2).toMatchObject({ absorbed: false, hold: false, flagged: [{ invoiceId: p2, reason: 'page_other_supplier' }] });
    expect((await invoicesOfA()).map((i) => i.id).sort()).toEqual([p1, p2].sort());
    const [d2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2));
    expect(d2!.error).toBe('page_other_supplier');
    // Never summed: each invoice keeps only its own line.
    for (const id of [p1, p2]) expect(await ownerDb.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, id))).toHaveLength(1);
    expect(ocrCalls).toEqual([]);
    expect(matchCalls).toEqual([p1]); // the held page 1 is released to the match
  });

  it('a different supplier NAME (no ח.פ. read) is another supplier too', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('n-p1')]), at(0)));
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('n-p2')]), at(2)));
    await ocr(p1, { supplierName: 'תנובה בע"מ', invoiceNumber: 'A-1' });
    const s2 = await ocr(p2, { supplierName: 'שטראוס בע"מ', invoiceNumber: null });
    expect(s2.flagged).toEqual([{ invoiceId: p2, reason: 'page_other_supplier' }]);
    expect(await invoicesOfA()).toHaveLength(2);
  });

  it('same supplier, a DIFFERENT invoice number → NOT merged (two invoices), flagged', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('i-p1')]), at(0)));
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('i-p2')]), at(2)));
    await ocr(p1, ACME);
    const s2 = await ocr(p2, { ...ACME, invoiceNumber: 'A-101' });
    expect(s2.flagged).toEqual([{ invoiceId: p2, reason: 'page_other_invoice' }]);
    expect(await invoicesOfA()).toHaveLength(2);
    expect(ocrCalls).toEqual([]);
  });

  it('after a flagged page NOTHING later merges into page 1, even with page 1\'s own number', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('f-p1')]), at(0)));
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('f-p2')]), at(1)));
    const p3 = await invoiceOf(await send(ch.wa, wa([jpegBytes('f-p3')]), at(2)));
    await ocr(p1, ACME);
    await ocr(p2, OTHER);
    const s3 = await ocr(p3, { ...ACME, invoiceNumber: 'A 100' }); // same number, other spacing
    expect(s3.flagged).toEqual([
      { invoiceId: p2, reason: 'page_other_supplier' },
      { invoiceId: p3, reason: 'page_not_merged' },
    ]);
    expect(s3.absorbed).toBe(false);
    expect(await invoicesOfA()).toHaveLength(3);
  });
});

const pages = async (n: number, tag: string, gapMin = 1, startMin = 0) => {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(await invoiceOf(await send(ch.wa, wa([jpegBytes(`${tag}-${i}`)]), at(startMin + i * gapMin))));
  return ids;
};
/**
 * A continuation page as the real OCR writes it (round 14 N5): no number of its own, so its
 * per-document checks park it 'parsed' with the page-level reasons — exactly the pages
 * settle asks about.
 */
/**
 * A continuation page exactly as the real read stores it (round 15 N5): the pipeline's
 * summary codes 'checks' (a check failed) and 'confidence' (the checks cap pulled the
 * score to 0.5) next to the checks' own partial-page codes; the model itself was sure.
 */
const NOHEAD: OcrHead = {
  invoiceNumber: null,
  status: 'parsed',
  reviewReasons: ['checks', 'confidence', 'missing_invoice_number', 'continues_on_another_page'],
  rawExtra: {
    confidence: 0.5,
    modelConfidence: 0.95,
    reviewThreshold: 0.85,
    checks: { passed: false, reasons: ['missing_invoice_number', 'continues_on_another_page'], issues: [], score: 0.5, vatRateUsed: 0.18 },
  },
};
const linesOf = async (id: string) => ownerDb.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, id));

describe('review fixes: false-leak paths (CRITICAL-1/2, HIGH-1)', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });

  it('CRITICAL-1: a page whose number is ANOTHER invoice already on file is never a continuation', async () => {
    const [p1, p2] = await pages(2, 'c1a');
    await ocr(p1!, ACME);
    const s2 = await ocr(p2!, { ...ACME, duplicateOf: { invoiceId: A.invoiceId, invoiceNumber: A.invoiceNumber } });
    expect(s2).toMatchObject({ absorbed: false, flagged: [{ invoiceId: p2, reason: 'page_other_invoice' }] });
    expect(await invoicesOfA()).toHaveLength(2);
    expect(ocrCalls).toEqual([]);
  });

  it('CRITICAL-1: a new invoice after a duplicate page 1 keeps its own number (effective numbers compared)', async () => {
    const [p1, p2] = await pages(2, 'c1b');
    await ocr(p1!, { ...ACME, duplicateOf: { invoiceId: A.invoiceId, invoiceNumber: 'A-100' } });
    const s2 = await ocr(p2!, { ...ACME, invoiceNumber: 'A-555' });
    expect(s2.flagged).toEqual([{ invoiceId: p2, reason: 'page_other_invoice' }]);
    expect(await invoicesOfA()).toHaveLength(2);
  });

  it('CRITICAL-1: a real page 2 that repeats page 1\'s number (blanked against page 1 itself) still merges', async () => {
    const [p1, p2] = await pages(2, 'c1c');
    await ocr(p1!, ACME);
    const s2 = await ocr(p2!, { ...ACME, duplicateOf: { invoiceId: p1!, invoiceNumber: 'A-100' } });
    expect(s2).toMatchObject({ absorbed: true, mergedInto: p1 });
    expect(await pdfPagesOf(p1!)).toBe(2);
  });

  it('HIGH-1: a re-shot photo of page 1 (same number, same content) is flagged page_duplicate, never merged', async () => {
    const [p1, p2] = await pages(2, 'h1');
    await ocr(p1!, { ...ACME, lineTotal: '77.00', totalInclVat: '90.86' });
    const s2 = await ocr(p2!, { ...ACME, duplicateOf: { invoiceId: p1!, invoiceNumber: 'A-100' }, lineTotal: '77.00', totalInclVat: '90.86' });
    expect(s2.flagged).toEqual([{ invoiceId: p2, reason: 'page_duplicate', repeats: p1 }]);
    expect(await invoicesOfA()).toHaveLength(2);
    const [dup] = await ownerDb.select().from(invoices).where(eq(invoices.id, p2!));
    expect(dup!.status).toBe('parsed'); // the duplicate hold stays for a human
    expect(ocrCalls).toEqual([]);
  });

  it('CRITICAL-2 v1: [ACME, OTHER, header-less] → the header-less page is NOT summed into ACME', async () => {
    const [p1, p2, p3] = await pages(3, 'c2v1');
    await ocr(p1!, ACME);
    await ocr(p2!, OTHER);
    const s3 = await ocr(p3!, NOHEAD);
    expect(s3.absorbed).toBe(false);
    expect(s3.flagged).toEqual([
      { invoiceId: p2, reason: 'page_other_supplier' },
      { invoiceId: p3, reason: 'page_not_merged' },
    ]);
    expect(await linesOf(p1!)).toHaveLength(1);
    expect(await invoicesOfA()).toHaveLength(3);
  });

  it('CRITICAL-2 v2: [ACME, header-less, OTHER, header-less] → only the page right after ACME joins it', async () => {
    const [p1, p2, p3, p4] = await pages(4, 'c2v2');
    await ocr(p1!, ACME);
    await ocr(p2!, NOHEAD);
    await ocr(p3!, OTHER);
    const s4 = await ocr(p4!, NOHEAD);
    expect(s4.flagged).toEqual([
      { invoiceId: p3, reason: 'page_other_supplier' },
      { invoiceId: p4, reason: 'page_not_merged' },
    ]);
    expect((await invoicesOfA()).map((i) => i.id).sort()).toEqual([p1, p3, p4].sort());
    expect(await pdfPagesOf(p1!)).toBe(2);
  });

  it('CRITICAL-2 v3: [ACME A-100, ACME A-200, header-less] → A-200\'s continuation is not summed into A-100', async () => {
    const [p1, p2, p3] = await pages(3, 'c2v3');
    await ocr(p1!, ACME);
    await ocr(p2!, { ...ACME, invoiceNumber: 'A-200' });
    const s3 = await ocr(p3!, NOHEAD);
    expect(s3.flagged).toEqual([
      { invoiceId: p2, reason: 'page_other_invoice' },
      { invoiceId: p3, reason: 'page_not_merged' },
    ]);
    expect(await invoicesOfA()).toHaveLength(3);
  });

  it('CRITICAL-2 v4: a failed read or a no-lines page is never a continuation, and breaks the chain', async () => {
    const [p1, p2, p3] = await pages(3, 'c2v4');
    await ocr(p1!, ACME);
    await ocr(p2!, { failed: true });
    const s3 = await ocr(p3!, NOHEAD);
    expect(s3.flagged).toEqual([
      { invoiceId: p2, reason: 'page_unreadable' },
      { invoiceId: p3, reason: 'page_not_merged' },
    ]);
    expect(await invoicesOfA()).toHaveLength(3);
    // A 'parsed' page with no lines is unreadable too.
    const [q1, q2] = await pages(2, 'c2v4b', 1, 60); // a later, separate cluster
    await ocr(q1!, { ...ACME, invoiceNumber: 'A-9' });
    await writeOcr(q2!, { ...NOHEAD, status: 'parsed' });
    await ownerDb.delete(invoiceLines).where(eq(invoiceLines.invoiceId, q2!));
    expect((await settle(q2!)).flagged).toEqual([{ invoiceId: q2, reason: 'page_unreadable' }]);
  });
});

describe('review fixes: stranded clusters and ₪ hygiene (HIGH-2/3, MEDIUM-1, U-2)', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });

  it('HIGH-2: a sibling whose OCR fails terminally releases the held page 1 to the match', async () => {
    const [p1, p2] = await pages(2, 'h2');
    expect((await ocr(p1!, ACME)).hold).toBe(true);
    // The worker's catch: markOcrFailed, then the G-09 release (settle).
    const s2 = await ocr(p2!, { failed: true });
    expect(s2.flagged).toEqual([{ invoiceId: p2, reason: 'page_unreadable' }]);
    expect(matchCalls).toEqual([p1]);
  });

  it('HIGH-3: pages summing above the 10 MB limit are not merged; flagged, page 1 released, no rollback loop', async () => {
    const big = (t: string) => jpegBytes(t, 6_000_000);
    const p1 = await invoiceOf(await send(ch.wa, wa([big('h3-1')]), at(0)));
    const p2 = await invoiceOf(await send(ch.wa, wa([big('h3-2')]), at(1)));
    expect((await ocr(p1, ACME)).hold).toBe(true);
    const s2 = await ocr(p2, NOHEAD);
    expect(s2).toMatchObject({ absorbed: false, flagged: [{ invoiceId: p2, reason: 'page_too_large' }] });
    expect(matchCalls).toEqual([p1]);
    // Settling again is stable: the flagged page left the cluster.
    expect(await settle(p2)).toEqual({ hold: false, absorbed: false, flagged: [] });
  });

  it('HIGH-3: a compose failure inside the merge rolls back ONLY the merge; pages flagged, page 1 released', async () => {
    const [p1, p2] = await pages(2, 'h3b');
    const [d2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2!));
    expect((await ocr(p1!, ACME)).hold).toBe(true);
    await localDocumentStorage().remove(A.restaurantId, [d2!.storagePath!]); // the page object vanished
    const s2 = await ocr(p2!, NOHEAD);
    expect(s2).toMatchObject({ absorbed: false, flagged: [{ invoiceId: p2, reason: 'page_merge_blocked' }] });
    expect((await invoicesOfA()).map((i) => i.id).sort()).toEqual([p1, p2].sort());
    const [one] = await ownerDb.select().from(invoices).where(eq(invoices.id, p1!));
    expect(one!.status).toBe('matched'); // the re-open was rolled back
    expect(await linesOf(p1!)).toHaveLength(1);
    expect(matchCalls).toEqual([p1]);
  });

  it('MEDIUM-1: re-opening page 1 for the composed re-OCR clears its lines and totals', async () => {
    const [p1, p2] = await pages(2, 'm1');
    await ocr(p1!, { ...ACME, totalInclVat: '118.00' });
    expect((await ocr(p2!, NOHEAD)).absorbed).toBe(true);
    expect(await linesOf(p1!)).toHaveLength(0);
    const [one] = await ownerDb.select().from(invoices).where(eq(invoices.id, p1!));
    expect(one).toMatchObject({ status: 'ocr_pending', totalInclVat: null, totalExclVat: null, vatAmount: null });
  });

  it('U-2: with the switch OFF a small e-mail image is registered as before (not skipped)', async () => {
    await setSettings({});
    const out = await send(ch.email, mail([{ name: 'small.jpg', bytes: jpegBytes('u2-small', 4_000) }]), at(0));
    const docs = await docsOf((out as { messageId: string }).messageId);
    expect(docs.map((d) => [d.status, d.error])).toEqual([['registered', null]]);
  });
});

describe('one message and one sender window', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });

  it('an e-mail with 3 images of one invoice → ONE 3-page invoice after OCR', async () => {
    const out = await send(ch.email, mail([1, 2, 3].map((i) => ({ name: `p${i}.jpg`, bytes: jpegBytes(`m3-${i}`, 40_000) }))), at(0));
    expect(out.status).toBe('accepted');
    const docs = await docsOf((out as { messageId: string }).messageId);
    expect(docs.map((d) => d.status)).toEqual(['registered', 'registered', 'registered']);
    const [a, b, c] = docs.map((d) => d.invoiceId!);
    expect((await ocr(a!, ACME)).hold).toBe(true);
    expect((await ocr(b!, { ...ACME, invoiceNumber: null })).hold).toBe(true); // page 3 still pending
    const last = await ocr(c!, { ...ACME, invoiceNumber: null });
    expect(last).toMatchObject({ absorbed: true, mergedInto: a });
    expect((await invoicesOfA()).map((i) => i.id)).toEqual([a]);
    expect(await pdfPagesOf(a!)).toBe(3);
    const [scan] = await ownerDb.select().from(invoiceScans).where(eq(invoiceScans.invoiceId, a!));
    expect(scan).toMatchObject({ pageCount: 3, mimeType: 'application/pdf' });
  });

  it('an e-mail with a PDF + a 4 KB logo → one document, the logo skipped:inline_image', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.addPage();
    const out = await send(
      ch.email,
      mail([
        { name: 'inv.pdf', bytes: await pdf.save() },
        { name: 'logo.png', bytes: jpegBytes('logo', 4_000, 120, 40) },
      ]),
      at(0),
    );
    const docs = await docsOf((out as { messageId: string }).messageId);
    expect(docs.map((d) => [d.status, d.error])).toEqual([
      ['registered', null],
      ['skipped', 'inline_image'],
    ]);
    expect(await invoicesOfA()).toHaveLength(1);
    const [scan] = await ownerDb.select().from(invoiceScans).where(eq(invoiceScans.invoiceId, docs[0]!.invoiceId!));
    expect(scan).toMatchObject({ mimeType: 'application/pdf', pageCount: 2, restaurantId: A.restaurantId });
  });

  it('a 3rd photo 11 min after the first → its own document, even from the same supplier', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('w-p1')]), at(0)));
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('w-p2')]), at(3)));
    const p3 = await invoiceOf(await send(ch.wa, wa([jpegBytes('w-p3')]), at(11)));
    await ocr(p1, ACME);
    await ocr(p2, { ...ACME, invoiceNumber: null });
    expect(await ocr(p3, { ...ACME, invoiceNumber: null })).toMatchObject({ absorbed: false, hold: false, flagged: [] });
    expect((await invoicesOfA()).map((i) => i.id).sort()).toEqual([p1, p3].sort());
  });

  it('settings.ingest.groupMinutes (5) is honoured', async () => {
    await setSettings({ multiPage: true, groupMinutes: 5 });
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('g-p1')]), at(0)));
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('g-p2')]), at(6)));
    await ocr(p1, ACME);
    expect(await ocr(p2, { ...ACME, invoiceNumber: null })).toMatchObject({ absorbed: false });
    expect(await invoicesOfA()).toHaveLength(2);
  });

  it('a page after page 1 was approved → not merged (flagged), page 1 untouched', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('ap-p1')]), at(0)));
    await ocr(p1, ACME);
    await ownerDb.update(invoices).set({ status: 'approved' }).where(eq(invoices.id, p1));
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('ap-p2')]), at(2)));
    const s2 = await ocr(p2, { ...ACME, invoiceNumber: null });
    expect(s2.flagged).toEqual([{ invoiceId: p2, reason: 'page_merge_blocked' }]);
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, p1));
    expect(inv!.status).toBe('approved');
    expect(ocrCalls).toEqual([]);
  });

  it('a merged page leaves an audit row and its scan object stays in storage', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('au-p1')]), at(0)));
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('au-p2')]), at(2)));
    const [page2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2));
    await ocr(p1, ACME);
    expect(await ocr(p2, { ...ACME, invoiceNumber: null })).toMatchObject({ absorbed: true });
    const audit = await ownerDb.select().from(auditLog).where(and(eq(auditLog.restaurantId, A.restaurantId), eq(auditLog.entityId, p2)));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'document.page_absorbed', entityType: 'invoice', userId: null, after: { absorbedInto: p1 } });
    expect(await localDocumentStorage().read(A.restaurantId, page2!.storagePath!)).not.toBeNull();
  });

  it('a page that anything references is never retired: claim, decided gap, receipt link, credit note', async () => {
    const cases: Array<[string, (inv: string) => Promise<void>]> = [
      ['claim', async (inv) => {
        const [run] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: inv, overallStatus: 'minor' }).returning();
        const [gap] = await ownerDb
          .insert(discrepancies)
          .values({ matchRunId: run!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn' }) // undecided
          .returning();
        await ownerDb.insert(recoveryClaims).values({ restaurantId: A.restaurantId, discrepancyId: gap!.id, invoiceId: inv, amountAgorot: 500 });
      }],
      ['decided', async (inv) => {
        const [run] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: inv, overallStatus: 'minor' }).returning();
        await ownerDb.insert(discrepancies).values({ matchRunId: run!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', resolutionStatus: 'accepted' });
      }],
      ['receipt', async (inv) => {
        await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: inv, grId: A.grId, overallStatus: 'clean' });
      }],
      ['scan stamp', async (inv) => {
        await ownerDb.update(invoices).set({ ocrPayload: sql`jsonb_set(coalesce(${invoices.ocrPayload}, '{}'::jsonb), '{raw,scanGrId}', ${JSON.stringify(A.grId)}::jsonb, true)` }).where(eq(invoices.id, inv));
      }],
      ['credit note', async (inv) => {
        const [line] = await ownerDb
          .insert(invoiceLines)
          .values({ invoiceId: inv, rawDescription: 'credited', qtyBilled: '1', unit: 'unit', unitPriceBilled: '1.0000', lineTotal: '1.00' })
          .returning();
        await ownerDb.execute(
          sql`insert into credit_notes (restaurant_id, supplier_id, invoice_id, invoice_line_id, amount_agorot, issued_on, source)
              values (${A.restaurantId}, ${A.supplierId}, ${inv}, ${line!.id}, 100, '2026-11-02', 'invoice_line')`,
        );
      }],
    ];
    let minute = 0;
    for (const [label, link] of cases) {
      const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes(`ref-${label}-1`)]), at(minute)));
      const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes(`ref-${label}-2`)]), at(minute + 1)));
      await ocr(p1, { ...ACME, invoiceNumber: `A-${minute}` });
      await writeOcr(p2, { supplierName: ACME.supplierName, businessId: ACME.businessId, invoiceNumber: null });
      await link(p2);
      const res = await withRestaurant(appDb, A.restaurantId, (tx) => settleDocumentPages(tx, { restaurantId: A.restaurantId, invoiceId: p2 }, { enqueueOcr: async () => {}, enqueueMatch: async () => {} }));
      expect({ label, res }).toMatchObject({ label, res: { absorbed: false, flagged: [{ invoiceId: p2, reason: 'page_merge_blocked' }] } });
      expect(await ownerDb.select().from(invoices).where(eq(invoices.id, p2))).toHaveLength(1);
      expect(await ownerDb.select().from(auditLog).where(eq(auditLog.entityId, p2))).toHaveLength(0);
      minute += 30;
    }
  });

  it("merging into an already-matched page 1 resets its undecided match run (no stale gap)", async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('mr-p1')]), at(0)));
    await ocr(p1, ACME);
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1, overallStatus: 'minor' });
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('mr-p2')]), at(2)));
    expect(await ocr(p2, { ...ACME, invoiceNumber: null })).toMatchObject({ absorbed: true, mergedInto: p1 });
    expect(await ownerDb.select().from(matchRuns).where(eq(matchRuns.invoiceId, p1))).toHaveLength(0);
  });

  it('the same bytes re-sent → duplicate: no page, no OCR', async () => {
    const bytes = jpegBytes('same');
    const m1 = await send(ch.wa, wa([bytes]), at(0));
    const m2 = await send(ch.wa, wa([bytes]), at(1));
    const [d1] = await docsOf((m1 as { messageId: string }).messageId);
    const [d2] = await docsOf((m2 as { messageId: string }).messageId);
    expect(d2).toMatchObject({ status: 'duplicate', invoiceId: d1!.invoiceId });
    expect(await ocrJobs(d1!.invoiceId!)).toHaveLength(1);
  });

  it('with features.multiPage OFF (the default, even with features.all) every page stays its own invoice', async () => {
    await setSettings({ all: true });
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('off-p1')]), at(0)));
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('off-p2')]), at(2)));
    expect(await ocr(p1, ACME)).toEqual({ hold: false, absorbed: false, flagged: [] });
    expect(await ocr(p2, { ...ACME, invoiceNumber: null })).toEqual({ hold: false, absorbed: false, flagged: [] });
    expect(await invoicesOfA()).toHaveLength(2);
  });

  it('INGEST_MULTIPAGE_OFF=1 is a global kill switch (FEATURES_OFF=multiPage too)', async () => {
    process.env.INGEST_MULTIPAGE_OFF = '1';
    try {
      const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('k-p1')]), at(0)));
      const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('k-p2')]), at(2)));
      await ocr(p1, ACME);
      expect((await ocr(p2, { ...ACME, invoiceNumber: null })).absorbed).toBe(false);
      expect(await invoicesOfA()).toHaveLength(2);
    } finally {
      delete process.env.INGEST_MULTIPAGE_OFF;
    }
  });

  it("another restaurant's id settles nothing (tenant-scoped)", async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('t-p1')]), at(0)));
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('t-p2')]), at(2)));
    await ocr(p1, ACME);
    const other = await seedTenant(ownerDb, 'X');
    const res = await withRestaurant(appDb, other.restaurantId, (tx) => settleDocumentPages(tx, { restaurantId: other.restaurantId, invoiceId: p2 }));
    expect(res).toEqual({ hold: false, absorbed: false, flagged: [] });
    expect(await invoicesOfA()).toHaveLength(2);
  });
});

describe('review documents and the mapping row', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });

  it("an unknown sender's 2 photos → one review group; approved, OCR'd, same supplier → ONE invoice", async () => {
    const stranger = '972509999999';
    const m1 = await send(ch.wa, wa([pngBytes('u1')], { from: stranger }), at(0));
    const m2 = await send(ch.wa, wa([pngBytes('u2')], { from: stranger }), at(2));
    expect(m1.status).toBe('needs_review');
    expect(m2.status).toBe('needs_review');
    expect(await invoicesOfA()).toHaveLength(0);
    const [d1] = await docsOf((m1 as { messageId: string }).messageId);
    const [d2] = await docsOf((m2 as { messageId: string }).messageId);
    const reg = await withRestaurant(appDb, A.restaurantId, (tx) =>
      registerReviewGroup(tx, { restaurantId: A.restaurantId, documentId: d1!.id, kind: 'whatsapp', supplierId: A.supplierId, userId: A.ownerUserId }),
    );
    expect(reg.documentIds.sort()).toEqual([d1!.id, d2!.id].sort());
    expect(reg.invoiceIds).toHaveLength(2);
    await ocr(reg.invoiceIds[0]!, ACME);
    expect(await ocr(reg.invoiceIds[1]!, { ...ACME, invoiceNumber: null })).toMatchObject({ absorbed: true });
    expect(await invoicesOfA()).toHaveLength(1);
    expect(await pdfPagesOf(reg.invoiceIds[0]!)).toBe(2);
  });

  it('invoice_scans.invoice_id is the invoice UUID, with page_count', async () => {
    const id = await invoiceOf(await send(ch.wa, wa([jpegBytes('map-1')]), at(0)));
    const rows = await ownerDb.select().from(invoiceScans).where(eq(invoiceScans.restaurantId, A.restaurantId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ invoiceId: id, pageCount: 1, mimeType: 'image/jpeg' });
    expect(rows[0]!.storagePath.startsWith(`${A.restaurantId}/`)).toBe(true);
    expect(await ocrJobs(id)).toEqual([{ dedupe_key: `ocr:${id}:${await objectOf(id)}:0` }]);
  });

  it('a new invoice row never stores an expiring signed URL (a stable object form)', async () => {
    const id = await invoiceOf(await send(ch.wa, wa([jpegBytes('stable')]), at(0)));
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, id));
    expect(inv!.rawImageUrl).not.toMatch(/[?&]token=/);
    expect(toObjectRef(inv!.rawImageUrl!, A.restaurantId)).toBeTruthy();
  });
});

describe('re-review fixes (C-1, C-2, H-1)', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });

  it('C-1: a page sent AFTER a flagged page has settled is not merged into page 1 (other supplier / failed read / other number)', async () => {
    const variants: Array<[string, OcrHead]> = [
      ['other supplier', OTHER],
      ['failed read', { failed: true }],
      ['other number', { ...ACME, invoiceNumber: 'A-200' }],
    ];
    let start = 0;
    for (const [label, p2Head] of variants) {
      const [p1, p2] = await pages(2, `c1-${start}`, 1, start);
      await ocr(p1!, { ...ACME, invoiceNumber: `A-${start}` });
      const s2 = await ocr(p2!, p2Head);
      expect({ label, flagged: s2.flagged.length }).toEqual({ label, flagged: 1 });
      // Two minutes later, OTHER's (or A-200's) header-less page 2 arrives.
      const p3 = await invoiceOf(await send(ch.wa, wa([jpegBytes(`c1-${start}-late`)]), at(start + 3)));
      const s3 = await ocr(p3, NOHEAD);
      expect({ label, s3 }).toMatchObject({ label, s3: { absorbed: false, flagged: [{ invoiceId: p3, reason: 'page_not_merged' }] } });
      expect(await linesOf(p1!)).toHaveLength(1); // nothing summed into page 1
      start += 60;
    }
    expect(ocrCalls).toEqual([]);
  });

  it('C-2 (a): a header-less page 1 absorbs nothing, not even a page with a full ח.פ. + number', async () => {
    const [p1, p2] = await pages(2, 'c2a');
    await ocr(p1!, NOHEAD);
    const s2 = await ocr(p2!, OTHER);
    expect(s2).toMatchObject({ absorbed: false, flagged: [{ invoiceId: p2, reason: 'page_not_merged' }] });
    expect(await invoicesOfA()).toHaveLength(2);
  });

  it('C-2 (b): a blurry page 1 (nothing readable) and its re-shot with a full header are never merged (no doubled lines)', async () => {
    const [p1, p2] = await pages(2, 'c2b');
    const L = [{ qty: '3', total: '77.00' }, { qty: '2', total: '40.00' }];
    await ocr(p1!, { ...NOHEAD, lines: L });
    const s2 = await ocr(p2!, { ...ACME, lines: [{ qty: '3', total: '77.10' }, { qty: '2', total: '40.00' }] });
    expect(s2.absorbed).toBe(false);
    expect(s2.flagged).toHaveLength(1);
    expect(['page_duplicate', 'page_not_merged']).toContain(s2.flagged[0]!.reason);
    expect(await invoicesOfA()).toHaveLength(2);
  });

  it('C-2 (c): the 10-min anchor — X = A-100 at t0/t5/t11 (t11 header-less), Y = A-200 at t12/t13 → Y is not absorbed by t11', async () => {
    const x0 = await invoiceOf(await send(ch.wa, wa([jpegBytes('c2c-x0')]), at(0)));
    const x5 = await invoiceOf(await send(ch.wa, wa([jpegBytes('c2c-x5')]), at(5)));
    const x11 = await invoiceOf(await send(ch.wa, wa([jpegBytes('c2c-x11')]), at(11)));
    const y12 = await invoiceOf(await send(ch.wa, wa([jpegBytes('c2c-y12')]), at(12)));
    const y13 = await invoiceOf(await send(ch.wa, wa([jpegBytes('c2c-y13')]), at(13)));
    await ocr(x0, ACME);
    expect((await ocr(x5, NOHEAD)).absorbed).toBe(true); // X's page 2 joins A-100
    await ocr(x11, NOHEAD);
    await ocr(y12, { ...ACME, invoiceNumber: 'A-200' });
    const s = await ocr(y13, NOHEAD);
    expect(s.absorbed).toBe(false);
    expect((await invoicesOfA()).map((i) => i.id).sort()).toEqual([x0, x11, y12, y13].sort());
    for (const id of [x11, y12, y13]) expect(await linesOf(id)).toHaveLength(1);
  });

  it('H-1 (1): a re-shot of page 1 that reads one line a little differently (77.10 vs 77.00) is page_duplicate', async () => {
    const [p1, p2] = await pages(2, 'h1a');
    await ocr(p1!, { ...ACME, lines: [{ qty: '3', total: '77.00', desc: 'עגבניות שרי' }] });
    // The re-shot carries page 1's number; the worker blanks it as a duplicate of page 1.
    const s2 = await ocr(p2!, {
      ...ACME,
      duplicateOf: { invoiceId: p1!, invoiceNumber: 'A-100' },
      lines: [{ qty: '3', total: '77.10', desc: 'עגבניות שרי' }],
    });
    expect(s2.flagged).toEqual([{ invoiceId: p2, reason: 'page_duplicate', repeats: p1 }]);
    expect(s2.hold).toBe(true); // never auto-matched
    expect(await invoicesOfA()).toHaveLength(2);
  });

  it('H-1 (2): [P1, P2] merged and re-OCR\'d, then P1 re-shot → page_duplicate against P1\'s stored single-page print', async () => {
    const [p1, p2] = await pages(2, 'h1b');
    const L1 = [{ qty: '3', total: '77.00' }, { qty: '2', total: '40.00' }];
    await ocr(p1!, { ...ACME, lines: L1 });
    expect((await ocr(p2!, NOHEAD)).absorbed).toBe(true);
    const re = await invoiceOf(await send(ch.wa, wa([jpegBytes('h1b-reshot')]), at(4)));
    await ocr(p1!, { ...ACME, lines: [...L1, { qty: '9', total: '999.00' }] }); // the composed 2-page re-OCR
    // The worker blanks A-100 as already on file (duplicateOf = page 1).
    const s = await ocr(re, {
      ...ACME,
      duplicateOf: { invoiceId: p1!, invoiceNumber: 'A-100' },
      lines: [{ qty: '3', total: '77.10' }, { qty: '2', total: '40.00' }],
    });
    expect(s.flagged).toEqual([{ invoiceId: re, reason: 'page_duplicate', repeats: p1 }]);
    expect(await pdfPagesOf(p1!)).toBe(2);
  });

  it('H-1 (3): a re-shot of PAGE 2 is page_duplicate against the absorbed page 2, never page 3', async () => {
    const [p1, p2] = await pages(2, 'h1c');
    const L2 = [{ qty: '7', total: '210.00' }];
    await ocr(p1!, ACME);
    expect((await ocr(p2!, { ...NOHEAD, lines: L2 })).absorbed).toBe(true);
    const re2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('h1c-reshot2')]), at(3)));
    expect((await ocr(re2, { ...NOHEAD, lines: L2 })).hold).toBe(true); // page 1 is being re-read
    const s1 = await ocr(p1!, ACME); // the composed re-OCR settles the cluster
    expect(s1.flagged).toEqual([{ invoiceId: re2, reason: 'page_duplicate', repeats: p1 }]);
    expect(await pdfPagesOf(p1!)).toBe(2);
    expect(matchCalls).not.toContain(re2);
  });

  it("H-1 (4): 'A 100' vs 'A-100' slips past the unique index but is still a duplicate, and is never matched", async () => {
    const [p1, p2] = await pages(2, 'h1d');
    const L = [{ qty: '4', total: '88.00' }];
    await ocr(p1!, { ...ACME, lines: L });
    const s2 = await ocr(p2!, { ...ACME, invoiceNumber: 'A 100', lines: L });
    expect(s2).toMatchObject({ hold: true, flagged: [{ invoiceId: p2, reason: 'page_duplicate' }] });
    expect(matchCalls).toEqual([p1]); // page 1 released, the duplicate not
  });
});

describe('round-3 fixes (HIGH chain identity, MEDIUM samePage, inbox recourse)', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });

  it('HIGH: a NAME-only page 1 does not adopt a page that carries an invoice number', async () => {
    const [p1, p2] = await pages(2, 'r3h1');
    await ocr(p1!, { supplierName: ACME.supplierName, invoiceNumber: null });
    const s2 = await ocr(p2!, { supplierName: ACME.supplierName, invoiceNumber: 'A-700' });
    expect(s2).toMatchObject({ absorbed: false, flagged: [{ invoiceId: p2, reason: 'page_not_merged' }] });
    expect(await invoicesOfA()).toHaveLength(2);
  });

  it('HIGH: a number-only page 1 absorbs ONE ח.פ., then refuses a second, different ח.פ. (accumulated identity)', async () => {
    const [p1, p2, p3] = await pages(3, 'r3h2');
    await ocr(p1!, { invoiceNumber: 'A-800' });
    await ocr(p2!, { businessId: '51-000123-4', invoiceNumber: null });
    const s3 = await ocr(p3!, { businessId: '52-999888-7', invoiceNumber: null });
    expect(s3.flagged).toEqual([{ invoiceId: p3, reason: 'page_other_supplier' }]);
    expect(s3.absorbed).toBe(false);
    expect((await invoicesOfA()).map((i) => i.id).sort()).toEqual([p1, p3].sort());
  });

  it('round 5 (was round 3): page 1 with name + ח.פ. and no number does NOT take a page 2 that adds a number — maybe the next invoice', async () => {
    const [p1, p2] = await pages(2, 'r3h3');
    await ocr(p1!, { ...ACME, invoiceNumber: null });
    expect(await ocr(p2!, { ...ACME, invoiceNumber: 'A-900' })).toMatchObject({
      absorbed: false,
      flagged: [{ invoiceId: p2, reason: 'page_not_merged' }],
    });
  });

  it('round 4: a page that REPEATS page 1\'s items is NEVER merged (in doubt, a person decides)', async () => {
    const [p1, p2] = await pages(2, 'r3m1');
    const L = [{ qty: '5', total: '120.00', desc: 'חלב 3%' }, { qty: '2', total: '30.00', desc: 'לחם אחיד' }];
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-910', lines: L });
    const s2 = await ocr(p2!, { ...NOHEAD, lines: L });
    expect(s2.absorbed).toBe(false);
    expect(s2.flagged).toHaveLength(1);
  });

  it('round 5: an equal printed total is overlap enough — never merged; held as a possible duplicate (never billed twice)', async () => {
    const [p1, p2] = await pages(2, 'r3m2');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-920', totalInclVat: '500.00' });
    const s2 = await ocr(p2!, { ...ACME, duplicateOf: { invoiceId: p1!, invoiceNumber: 'A-920' }, totalInclVat: '500.00' });
    expect(s2).toMatchObject({ absorbed: false, hold: true, flagged: [{ invoiceId: p2, reason: 'page_duplicate', repeats: p1 }] });
  });

  it("MEDIUM: a page is never a 'duplicate' of a FLAGGED other-supplier page; it is just not merged", async () => {
    const [p1, p2, p3] = await pages(3, 'r3m3');
    const L = [{ qty: '4', total: '64.00', desc: 'קמח לבן' }];
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-930' });
    await ocr(p2!, { ...OTHER, lines: L });
    const s3 = await ocr(p3!, { ...NOHEAD, lines: L });
    expect(s3.flagged).toContainEqual({ invoiceId: p3, reason: 'page_not_merged' });
  });

  it("inbox: 'separate' answers the question for good — audited, matched, and it never joins a document again", async () => {
    const [p1, p2] = await pages(2, 'r3s');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-940' });
    await ocr(p2!, { ...ACME, invoiceNumber: 'A-941' }); // page_other_invoice
    const [d2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2!));
    expect(d2!.error).toBe('page_other_invoice');
    matchCalls = [];
    const res = await withRestaurant(appDb, A.restaurantId, (tx) =>
      resolvePageFlag(tx, { restaurantId: A.restaurantId, documentId: d2!.id, action: 'separate', userId: A.ownerUserId }, { enqueueMatch: async (j) => void matchCalls.push(j.invoiceId) }),
    );
    expect(res).toEqual({ invoiceId: p2, action: 'separate' });
    const [after] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.id, d2!.id));
    expect(after!.error).toBe('page_separate');
    expect(matchCalls).toEqual([p2]);
    const audit = await ownerDb.select().from(auditLog).where(and(eq(auditLog.entityId, p2!), eq(auditLog.action, 'document.page_separated')));
    expect(audit[0]).toMatchObject({ userId: A.ownerUserId, before: { flag: 'page_other_invoice' } });
    // A later header-less page right after it does not join page 1 (the separated page is a break).
    const p3 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r3s-late')]), at(3)));
    expect((await ocr(p3, NOHEAD)).absorbed).toBe(false);
  });

  it("inbox: 'delete the duplicate' retires a page_duplicate (scan kept), and is refused for anything referenced or not a duplicate", async () => {
    const [p1, p2] = await pages(2, 'r3d');
    const L = [{ qty: '3', total: '77.00', desc: 'עגבניות' }];
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-950', lines: L });
    await ocr(p2!, { ...ACME, duplicateOf: { invoiceId: p1!, invoiceNumber: 'A-950' }, lines: L });
    const [d2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2!));
    expect(d2!.error).toBe('page_duplicate');
    const [d1] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p1!));
    const asA = <T>(fn: (tx: typeof appDb) => Promise<T>) => withRestaurant(appDb, A.restaurantId, fn);
    const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string; message?: string }) => e.message ?? e.code);
    expect(await code(asA((tx) => resolvePageFlag(tx, { restaurantId: A.restaurantId, documentId: d1!.id, action: 'delete_duplicate', userId: null })))).toBe('not_flagged');
    // A claim on the duplicate refuses the delete.
    const [run] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p2!, overallStatus: 'minor' }).returning();
    const [gap] = await ownerDb.insert(discrepancies).values({ matchRunId: run!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn' }).returning();
    const [claim] = await ownerDb.insert(recoveryClaims).values({ restaurantId: A.restaurantId, discrepancyId: gap!.id, invoiceId: p2!, amountAgorot: 100 }).returning();
    expect(await code(asA((tx) => resolvePageFlag(tx, { restaurantId: A.restaurantId, documentId: d2!.id, action: 'delete_duplicate', userId: null })))).toBe('has_claim');
    await ownerDb.delete(recoveryClaims).where(eq(recoveryClaims.id, claim!.id));
    await ownerDb.delete(matchRuns).where(eq(matchRuns.id, run!.id));
    await asA((tx) => resolvePageFlag(tx, { restaurantId: A.restaurantId, documentId: d2!.id, action: 'delete_duplicate', userId: A.ownerUserId }));
    expect(await ownerDb.select().from(invoices).where(eq(invoices.id, p2!))).toHaveLength(0);
    const [gone] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.id, d2!.id));
    expect(gone).toMatchObject({ status: 'duplicate', error: null, invoiceId: null });
    expect(await localDocumentStorage().read(A.restaurantId, gone!.storagePath!)).not.toBeNull();
  });

  it('inbox: ingest.resolvePageFlag is manager-tier and tenant-scoped (foreign document → NOT_FOUND, receiver → FORBIDDEN)', async () => {
    const [p1, p2] = await pages(2, 'r3t');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-960' });
    await ocr(p2!, OTHER);
    const [d2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2!));
    const other = await seedTenant(ownerDb, 'Y');
    await ownerDb
      .update(restaurants)
      .set({ settings: { features: { ingestWhatsapp: true, ingestEmail: true } } as never })
      .where(eq(restaurants.id, other.restaurantId));
    const caller = (t: { restaurantId: string; userId: string }, role: Session['role']) =>
      appRouter.createCaller({ db: ownerDb, session: { userId: t.userId, restaurantId: t.restaurantId, role } } as AppContext);
    await expect(
      caller({ restaurantId: other.restaurantId, userId: other.ownerUserId }, 'owner').ingest.resolvePageFlag({ documentId: d2!.id, action: 'separate' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      caller({ restaurantId: A.restaurantId, userId: A.ownerUserId }, 'receiver').ingest.resolvePageFlag({ documentId: d2!.id, action: 'separate' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const [still] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.id, d2!.id));
    expect(still!.error).toBe('page_other_supplier');
    const ok = await caller({ restaurantId: A.restaurantId, userId: A.ownerUserId }, 'owner').ingest.resolvePageFlag({ documentId: d2!.id, action: 'separate' });
    expect(ok.action).toBe('separate');
    // The Errors filter lists a message whose page is flagged.
    const p3 = await pages(2, 'r3t-err', 1, 30);
    await ocr(p3[0]!, { ...ACME, invoiceNumber: 'A-961' });
    await ocr(p3[1]!, { ...OTHER, invoiceNumber: 'S-8' });
    const inbox = await caller({ restaurantId: A.restaurantId, userId: A.ownerUserId }, 'owner').ingest.inbox({ filter: 'errors', limit: 50 });
    expect(inbox.some((m) => m.documents.some((d) => d.invoiceId === p3[1] && d.error === 'page_other_supplier'))).toBe(true);
  });
});

describe('round-3 LOW items', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });

  it('a recompose removes the superseded composed PDF (no row references it any more)', async () => {
    const [p1, p2, p3] = await pages(3, 'r3low');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-970' });
    expect((await ocr(p2!, NOHEAD)).hold).toBe(true); // p3 still pending
    expect((await ocr(p3!, NOHEAD)).absorbed).toBe(true); // p2 + p3 into p1 → 3-page PDF
    const [scan] = await ownerDb.select().from(invoiceScans).where(eq(invoiceScans.invoiceId, p1!));
    expect(scan!.pageCount).toBe(3);
    // A 4th page joins later: the 3-page PDF is superseded and removed.
    const p4 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r3low-4')]), at(5)));
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-970' }); // the composed re-OCR of 3 pages
    expect((await ocr(p4, NOHEAD)).absorbed).toBe(true);
    const [scan4] = await ownerDb.select().from(invoiceScans).where(eq(invoiceScans.invoiceId, p1!));
    expect(scan4!.pageCount).toBe(4);
    expect(scan4!.storagePath).not.toBe(scan!.storagePath);
    expect(await localDocumentStorage().read(A.restaurantId, scan!.storagePath)).toBeNull();
    expect(await localDocumentStorage().read(A.restaurantId, scan4!.storagePath)).not.toBeNull();
  });
});

/* ───────────────────────── round 4 ───────────────────────── */

const L5: LineIn[] = [
  { qty: '5', total: '120.00', desc: 'חלב תנובה 3% קרטון', unitPrice: '24.00' },
  { qty: '2', total: '30.00', desc: 'לחם אחיד פרוס', unitPrice: '15.00' },
  { qty: '10', total: '45.00', desc: 'ביצים L תבנית', unitPrice: '4.50' },
  { qty: '1', total: '80.00', desc: 'גבינה צהובה עמק 1 קג', unitPrice: '80.00' },
  { qty: '3', total: '27.00', desc: 'יוגורט דנונה 1.5%', unitPrice: '9.00' },
];
type LineIn = { qty: string; total: string; desc: string; unitPrice?: string };
type Head = Partial<PageHeader> & { lines?: LineIn[]; totalExclVat?: string | null; totalInclVat?: string | null; number?: string | null };
const H = (id: string, h: Head = {}): PageHeader => ({
  invoiceId: id,
  status: 'matched',
  supplierId: 'sup-1',
  invoiceNumber: h.number ?? h.invoiceNumber ?? null,
  supplierName: h.supplierName ?? null,
  businessId: h.businessId ?? null,
  duplicateOf: h.duplicateOf ?? null,
  unreadable: h.unreadable ?? false,
  alreadyFlagged: h.alreadyFlagged ?? null,
  print: {
    number: h.number ?? h.invoiceNumber ?? null,
    totalExclVat: h.totalExclVat ?? null,
    totalInclVat: h.totalInclVat ?? null,
    lines: (h.lines ?? []).map((l) => ({ qty: l.qty, total: l.total, unitPrice: l.unitPrice ?? null, description: l.desc })),
  },
});
const TNUVA = { supplierName: 'תנובה בע"מ', businessId: '510001234' };
const OTHERL: LineIn[] = [
  { qty: '7', total: '210.00', desc: 'קמח לבן 25 קג' },
  { qty: '4', total: '64.00', desc: 'שמן קנולה 4 ליטר' },
];
const verdict = (members: PageHeader[]) => {
  const d = decidePages(members);
  return { merged: d.merge.map((m) => m.invoiceId), flagged: d.flagged.map(({ heads: _h, ...f }) => f) };
};

describe('round 9 · decidePages (pure): the heads a stray page may continue', () => {
  const headsOf = (members: PageHeader[], id: string) => decidePages(members).flagged.find((f) => f.invoiceId === id)?.heads;
  const COMPLETE_L = [{ qty: '1', total: '500.00', desc: 'whole invoice' }];
  it('after a complete page 1, a continuation follows the run head only', () => {
    const m = [H('a', { ...TNUVA, number: 'A-1', lines: COMPLETE_L, totalExclVat: '500.00' }), H('b1', { ...TNUVA, number: 'B-2', lines: L5 }), H('b2', { lines: OTHERL })];
    expect(headsOf(m, 'b2')).toEqual(['b1']);
  });
  it('after an OPEN page 1, the run head first, then page 1', () => {
    const m = [H('a1', { ...TNUVA, number: 'A-1', lines: L5 }), H('a2', { lines: OTHERL }), H('b1', { ...TNUVA, number: 'B-2', lines: [{ qty: '9', total: '99.00', desc: 'x' }] }), H('b2', { lines: [{ qty: '3', total: '33.00', desc: 'y' }] })];
    expect(headsOf(m, 'b2')).toEqual(['b1', 'a1']);
  });
  it("another supplier's page is never a head", () => {
    const m = [H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { supplierName: 'שטראוס', businessId: '529998887', number: 'S-7', lines: OTHERL }), H('p3', { ...TNUVA, number: 'A 1', lines: [{ qty: '3', total: '33.00', desc: 'y' }] })];
    expect(headsOf(m, 'p3')).toEqual(['p1']);
  });
});

describe('round 4 · decidePages (pure): in doubt, a person — never a merge', () => {
  it('HIGH-1 c1: an exact re-shot whose number was lost to glare → page_duplicate, not page 2', () => {
    expect(verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { lines: L5 })])).toEqual({
      merged: [],
      flagged: [{ invoiceId: 'p2', reason: 'page_duplicate', repeats: 'p1' }],
    });
  });

  it('HIGH-1 c2: a re-shot read with 2-of-5 wording differences is still never merged', () => {
    const reworded = L5.map((l, i) => (i < 2 ? { ...l, desc: `${l.desc} מבצע` } : l));
    const v = verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { lines: reworded })]);
    expect(v.merged).toEqual([]);
    expect(v.flagged[0]!.invoiceId).toBe('p2');
  });

  it('HIGH-1 c3 / c3b: a cropped first shot, or a cropped re-shot, overlaps → held possible duplicate (round 5)', () => {
    expect(verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5.slice(0, 3) }), H('p2', { lines: L5 })]).flagged).toEqual([
      { invoiceId: 'p2', reason: 'page_duplicate', repeats: 'p1' },
    ]);
    expect(verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { lines: L5.slice(1, 4) })]).flagged).toEqual([
      { invoiceId: 'p2', reason: 'page_duplicate', repeats: 'p1' },
    ]);
  });

  it('HIGH-1 c4 / c7: the same printed total (number missing on one side, or different lines) is never merged', () => {
    expect(verdict([H('p1', { ...TNUVA, number: 'A-1', totalInclVat: '355.00', lines: L5 }), H('p2', { totalInclVat: '355.00', lines: OTHERL })]).merged).toEqual([]);
  });

  it('HIGH-1: an unpriced signed delivery note of the same items is never merged into the invoice', () => {
    const note = L5.map((l) => ({ qty: l.qty, total: '', desc: l.desc }));
    expect(verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { lines: note })])).toEqual({
      merged: [],
      flagged: [{ invoiceId: 'p2', reason: 'page_duplicate', repeats: 'p1' }],
    });
  });

  it('HIGH-1: a one-letter misread of every description still reads as the same items', () => {
    const misread = L5.map((l) => ({ ...l, desc: l.desc.replace('ב', 'כ') }));
    expect(verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { lines: misread })]).merged).toEqual([]);
  });

  it('control: a real page 2 with DIFFERENT items still joins page 1', () => {
    expect(verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { lines: OTHERL })])).toEqual({ merged: ['p2'], flagged: [] });
  });

  it("HIGH-2: 'כהן' does not adopt 'כהן ובניו''s ח.פ. as evidence for its numbered page (two suppliers)", () => {
    const v = verdict([
      H('p1', { supplierName: 'כהן', lines: L5.slice(0, 1) }),
      H('p2', { supplierName: 'כהן ובניו', businessId: '520009999', lines: OTHERL.slice(0, 1) }),
      H('p3', { supplierName: 'כהן ובניו', businessId: '520009999', number: 'K-77', lines: OTHERL.slice(1) }),
    ]);
    expect(v.merged).not.toContain('p3');
    expect(v.flagged).toContainEqual({ invoiceId: 'p3', reason: 'page_not_merged' });
  });

  it('round 5 (was LOW-12): a footer-only page 1 (ח.פ.) does NOT take a header page bringing a number — a person decides', () => {
    expect(
      verdict([
        H('p1', { businessId: '510001234', lines: L5.slice(0, 2) }),
        H('p2', { ...TNUVA, number: 'A-5', lines: OTHERL }),
      ]),
    ).toEqual({ merged: [], flagged: [{ invoiceId: 'p2', reason: 'page_not_merged' }] });
  });

  it('MEDIUM-7: a self-complete number-less invoice absorbs nothing and is never absorbed; a credit note never merges', () => {
    const complete = { lines: OTHERL, totalExclVat: '274.00' };
    expect(verdict([H('p1', { ...TNUVA, ...complete }), H('p2', { lines: L5.slice(0, 1) })]).merged).toEqual([]);
    // round 5: after an OPEN document a whole invoice is a question, never silent
    expect(verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { ...complete })])).toEqual({
      merged: [],
      flagged: [{ invoiceId: 'p2', reason: 'page_not_merged' }],
    });
    const credit: LineIn[] = [{ qty: '1', total: '-50.00', desc: 'זיכוי החזרה' }];
    expect(verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { lines: credit })]).merged).toEqual([]);
  });

  it('MEDIUM-6 (round 5): an overcharged near-copy is held as a possible duplicate (never matched), and it cuts the chain', () => {
    const overcharged = L5.map((l, i) => (i === 0 ? { ...l, total: '156.00' } : l));
    expect(verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { lines: overcharged })]).flagged).toEqual([
      { invoiceId: 'p2', reason: 'page_duplicate', repeats: 'p1' },
    ]);
    const v = verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { lines: overcharged }), H('p3', { lines: OTHERL })]);
    expect(v).toEqual({
      merged: [],
      flagged: [
        { invoiceId: 'p2', reason: 'page_duplicate', repeats: 'p1' },
        { invoiceId: 'p3', reason: 'page_not_merged' },
      ],
    });
  });
});

describe('round 4 · DB', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
    delayedCalls = [];
  });

  it('HIGH-4: two pages whose OCR finishes 30 s apart → page 1 is HELD (delayed match), page 2 then merges', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r4w-1')]), at(0)));
    await writeOcr(p1, { ...ACME, invoiceNumber: 'A-401' });
    const s1 = await settle(p1, new Date(at(0).getTime() + 30_000)); // alone, window open
    expect(s1).toMatchObject({ hold: true, absorbed: false });
    expect(delayedCalls).toEqual([{ invoiceId: p1, runAt: new Date(at(11).getTime()) }]);
    expect(matchCalls).toEqual([]);
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r4w-2')]), at(1)));
    await writeOcr(p2, NOHEAD);
    expect(await settle(p2, new Date(at(1).getTime() + 30_000))).toMatchObject({ absorbed: true, mergedInto: p1 });
    expect(await ownerDb.select().from(matchRuns).where(eq(matchRuns.invoiceId, p1))).toHaveLength(0);
  });

  it('HIGH-3: deleting the copy that HOLDS the number moves the number to the kept page 1 and matches it', async () => {
    const [keep, copy] = await pages(2, 'r4k');
    const L = [{ qty: '6', total: '66.00', desc: 'פלפל אדום' }];
    await writeOcr(copy!, { ...ACME, invoiceNumber: 'A-990', lines: L }); // read first, took the number
    await writeOcr(keep!, { ...ACME, duplicateOf: { invoiceId: copy!, invoiceNumber: 'A-990' }, lines: L });
    const s = await settle(keep!);
    expect(s.flagged).toEqual([{ invoiceId: copy, reason: 'page_duplicate', repeats: keep }]);
    const [dCopy] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, copy!));
    matchCalls = [];
    await withRestaurant(appDb, A.restaurantId, (tx) =>
      resolvePageFlag(tx, { restaurantId: A.restaurantId, documentId: dCopy!.id, action: 'delete_duplicate', userId: A.ownerUserId }, { enqueueMatch: async (j) => void matchCalls.push(j.invoiceId) }),
    );
    const [k] = await ownerDb.select().from(invoices).where(eq(invoices.id, keep!));
    expect(k!.invoiceNumber).toBe('A-990');
    expect((k!.ocrPayload as { raw?: { duplicateOf?: unknown } }).raw?.duplicateOf).toBeUndefined();
    expect(matchCalls).toEqual([keep]);
    expect(await ownerDb.select().from(invoices).where(eq(invoices.id, copy!))).toHaveLength(0);
  });

  it('MEDIUM-5: delete_duplicate is refused for an invoice that holds more than the clicked page', async () => {
    const [p1, p2] = await pages(2, 'r4m5');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-501' });
    expect((await ocr(p2!, NOHEAD)).absorbed).toBe(true); // p1 now holds two pages
    const docs = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p1!));
    await ownerDb.update(ingestDocuments).set({ error: 'page_duplicate' }).where(eq(ingestDocuments.id, docs[1]!.id));
    const code = await withRestaurant(appDb, A.restaurantId, (tx) =>
      resolvePageFlag(tx, { restaurantId: A.restaurantId, documentId: docs[1]!.id, action: 'delete_duplicate', userId: null }),
    ).then(
      () => 'ok',
      (e: { message?: string }) => e.message,
    );
    expect(code).toBe('multi_page');
    expect(await ownerDb.select().from(invoices).where(eq(invoices.id, p1!))).toHaveLength(1);
  });
});

describe('round 5 · decidePages (pure): HIGH money findings', () => {
  it('HIGH silentBreak: a carried-forward page 2 that "adds up" after an open document → page_not_merged, never silent', () => {
    const carried = { lines: OTHERL, totalExclVat: '274.00' }; // its lines add up to its own subtotal
    expect(verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', carried)])).toEqual({
      merged: [],
      flagged: [{ invoiceId: 'p2', reason: 'page_not_merged' }],
    });
  });

  it('HIGH silentBreak: a discount / credit page after an open document → page_not_merged, never silent', () => {
    const discount: LineIn[] = [{ qty: '1', total: '-35.00', desc: 'הנחה' }];
    expect(verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { lines: discount })]).flagged).toEqual([
      { invoiceId: 'p2', reason: 'page_not_merged' },
    ]);
  });

  it('silentBreak stays silent only when page 1 is itself a whole invoice (two separate invoices)', () => {
    const whole = { lines: OTHERL, totalExclVat: '274.00' };
    const other = { lines: L5, totalExclVat: L5.reduce((n, l) => n + Number(l.total), 0).toFixed(2) };
    expect(verdict([H('p1', { ...TNUVA, ...whole }), H('p2', { ...other })])).toEqual({ merged: [], flagged: [] });
  });

  it('HIGH two invoices: page 1 without a number never takes a page bringing one (VAT-inclusive lines miss selfComplete)', () => {
    const vatIncl: LineIn[] = OTHERL.map((l) => ({ ...l, total: String((Number(l.total) * 1.17).toFixed(2)) }));
    expect(
      verdict([H('p1', { ...TNUVA, lines: L5.slice(0, 2) }), H('p2', { ...TNUVA, number: 'A-77', lines: vatIncl, totalExclVat: '274.00' })]),
    ).toEqual({ merged: [], flagged: [{ invoiceId: 'p2', reason: 'page_not_merged' }] });
  });

  it('HIGH near-copy: an overlapping page records the chain page it repeats (the delete keeper)', () => {
    const cropped = L5.slice(0, 3);
    const v = verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { lines: cropped })]);
    expect(v.flagged).toEqual([{ invoiceId: 'p2', reason: 'page_duplicate', repeats: 'p1' }]);
  });
});

describe('round 5 · DB: HIGH money findings', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
    delayedCalls = [];
  });

  it('HIGH near-copy: an overcharged near-copy is HELD (never matched) and can be deleted in the inbox', async () => {
    const [p1, p2] = await pages(2, 'r5nc');
    const L = [
      { qty: '5', total: '120.00', desc: 'חלב 3%' },
      { qty: '2', total: '30.00', desc: 'לחם אחיד' },
    ];
    await writeOcr(p1!, { ...ACME, invoiceNumber: 'A-551', lines: L });
    await writeOcr(p2!, { ...ACME, invoiceNumber: null, lines: [{ ...L[0]!, total: '126.00' }, L[1]!] });
    const s = await settle(p2!);
    expect(s).toMatchObject({ absorbed: false, hold: true, flagged: [{ invoiceId: p2, reason: 'page_duplicate', repeats: p1 }] });
    expect(matchCalls).not.toContain(p2);
    const [d2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2!));
    await withRestaurant(appDb, A.restaurantId, (tx) =>
      resolvePageFlag(tx, { restaurantId: A.restaurantId, documentId: d2!.id, action: 'delete_duplicate', userId: A.ownerUserId }, { enqueueMatch: async (j) => void matchCalls.push(j.invoiceId) }),
    );
    expect(await ownerDb.select().from(invoices).where(eq(invoices.id, p2!))).toHaveLength(0);
    const [k] = await ownerDb.select().from(invoices).where(eq(invoices.id, p1!));
    expect(k!.invoiceNumber).toBe('A-551');
  });

  it('HIGH keeper: deleting the copy un-blanks ONLY the chain page it repeats; an unrelated re-send stays blanked and unmatched', async () => {
    const [keep, copy] = await pages(2, 'r5k');
    const L = [{ qty: '6', total: '66.00', desc: 'פלפל אדום' }];
    await writeOcr(copy!, { ...ACME, invoiceNumber: 'A-991', lines: L }); // read first, took the number
    await writeOcr(keep!, { ...ACME, duplicateOf: { invoiceId: copy!, invoiceNumber: 'A-991' }, lines: L });
    // an unrelated re-send an hour later (another cluster), also blanked against the copy
    const resend = await invoiceOf(await send(ch.wa, wa([jpegBytes('r5k-resend')]), at(60)));
    await writeOcr(resend, { ...ACME, duplicateOf: { invoiceId: copy!, invoiceNumber: 'A-991' }, lines: L });
    expect((await settle(keep!)).flagged).toEqual([{ invoiceId: copy, reason: 'page_duplicate', repeats: keep }]);
    const [dCopy] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, copy!));
    matchCalls = [];
    await withRestaurant(appDb, A.restaurantId, (tx) =>
      resolvePageFlag(tx, { restaurantId: A.restaurantId, documentId: dCopy!.id, action: 'delete_duplicate', userId: A.ownerUserId }, { enqueueMatch: async (j) => void matchCalls.push(j.invoiceId) }),
    );
    expect(matchCalls).toEqual([keep]);
    const [k] = await ownerDb.select().from(invoices).where(eq(invoices.id, keep!));
    expect(k!.invoiceNumber).toBe('A-991');
    const [r] = await ownerDb.select().from(invoices).where(eq(invoices.id, resend));
    expect(r!.invoiceNumber).toBeNull();
    expect((r!.ocrPayload as { raw?: { duplicateOf?: { invoiceId?: string } } }).raw?.duplicateOf?.invoiceId).toBe(keep);
  });
});

describe('round 5 · decidePages (pure): MED findings', () => {
  const notes = (n: string, date: string): LineIn[] => [
    { qty: '1', total: '120.00', desc: `ת.מ. ${n} מיום ${date}` },
    { qty: '1', total: '95.00', desc: `ת.מ. ${Number(n) + 1} מיום ${date}` },
  ];

  it('MED digit-blind: two consolidated pages listing DIFFERENT delivery notes are not a copy, and not an overlap', () => {
    const p1 = H('p1', { ...TNUVA, number: 'R-7', lines: notes('4411', '01/11') });
    const p2 = H('p2', { lines: notes('4511', '08/11') });
    expect(verdict([p1, p2])).toEqual({ merged: ['p2'], flagged: [] }); // a continuation page, not a duplicate
  });

  it('MED digit-aware: the same delivery notes again IS an exact copy (held duplicate)', () => {
    const p1 = H('p1', { ...TNUVA, number: 'R-7', lines: notes('4411', '01/11') });
    const p2 = H('p2', { lines: notes('4411', '01/11') });
    expect(verdict([p1, p2]).flagged).toEqual([{ invoiceId: 'p2', reason: 'page_duplicate', repeats: 'p1' }]);
  });

  it('MED name substring: a number-less page whose name only CONTAINS page 1\'s name (no equal ח.פ.) is a question, never merged', () => {
    const v = verdict([
      H('p1', { supplierName: 'כהן ירקות', number: 'A-1', lines: L5 }),
      H('p2', { supplierName: 'כהן', lines: OTHERL }),
    ]);
    expect(v).toEqual({ merged: [], flagged: [{ invoiceId: 'p2', reason: 'page_not_merged' }] });
  });

  it('control: the same name exactly still continues the document', () => {
    const v = verdict([H('p1', { ...TNUVA, number: 'A-1', lines: L5 }), H('p2', { supplierName: 'תנובה בע"מ', lines: OTHERL })]);
    expect(v.merged).toEqual(['p2']);
  });
});

describe('round 6 · HIGH: the window-close match is settle-aware', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
    delayedCalls = [];
  });

  const gate = (invoiceId: string, now: Date, attempt = 0, resched: Array<{ runAt: Date; attempt: number }> = []) =>
    withRestaurant(appDb, A.restaurantId, (tx) =>
      windowCloseGate(
        tx,
        { restaurantId: A.restaurantId, invoiceId, attempt, now },
        {
          enqueueOcr: async (jobs) => void ocrCalls.push(...jobs.map((j) => ({ invoiceId: j.invoiceId, dedupeKey: j.dedupeKey }))),
          enqueueMatch: async (j) => void matchCalls.push(j.invoiceId),
          reschedule: async (_j, runAt, a) => void resched.push({ runAt, attempt: a }),
        },
      ),
    );

  it('page 2 still being read at runAt → page 1 is NOT matched, the job re-schedules; page 2 then merges', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r6w-1')]), at(0)));
    await writeOcr(p1, { ...ACME, invoiceNumber: 'A-601' });
    expect(await settle(p1, new Date(at(0).getTime() + 30_000))).toMatchObject({ hold: true, holdReason: 'window_open' });
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r6w-2')]), at(9))); // inside the window, still ocr_pending
    const resched: Array<{ runAt: Date; attempt: number }> = [];
    const runAt = at(11);
    expect(await gate(p1, runAt, 0, resched)).toBe('rescheduled');
    expect(resched).toEqual([{ runAt: new Date(runAt.getTime() + WINDOW_RETRY_MS), attempt: 1 }]);
    expect(await ownerDb.select().from(matchRuns).where(eq(matchRuns.invoiceId, p1))).toHaveLength(0);
    // page 2's read lands: it merges into page 1 (no run blocked it)
    expect(await ocr(p2, { ...ACME, invoiceNumber: null })).toMatchObject({ absorbed: true, mergedInto: p1 });
  });

  it('round 8: at the cap, a sibling still ALIVE → re-checked later (longer backoff), never page 1 alone; the ceiling ends it', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r6c-1')]), at(0)));
    await writeOcr(p1, { ...ACME, invoiceNumber: 'A-602' });
    await invoiceOf(await send(ch.wa, wa([jpegBytes('r6c-2')]), at(5))); // still being read (just touched)
    const resched: Array<{ runAt: Date; attempt: number }> = [];
    const now = new Date();
    expect(await gate(p1, now, WINDOW_MAX_ATTEMPTS, resched)).toBe('rescheduled'); // nothing is ever left un-queued
    expect(resched).toEqual([{ runAt: new Date(now.getTime() + WINDOW_LONG_RETRY_MS), attempt: WINDOW_MAX_ATTEMPTS + 1 }]);
    expect(await ownerDb.select().from(matchRuns).where(eq(matchRuns.invoiceId, p1))).toHaveLength(0);
    expect(await gate(p1, now, WINDOW_CEILING_ATTEMPTS)).toBe('match'); // the hard ceiling
  });

  it('round 8: the window job never auto-matches an invoice the OCR held for a person', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r8h-1')]), at(0)));
    await writeOcr(p1, { ...ACME, invoiceNumber: 'A-606', status: 'parsed' });
    await ownerDb
      .update(invoices)
      .set({ ocrPayload: sql`jsonb_set(coalesce(${invoices.ocrPayload}, '{}'::jsonb), '{raw,reviewReasons}', '["supplier_id_mismatch"]'::jsonb, true)` })
      .where(eq(invoices.id, p1));
    expect(await gate(p1, at(11))).toBe('skip');
    expect(await gate(p1, at(11), WINDOW_CEILING_ATTEMPTS)).toBe('skip');
  });

  it('round 9 (N2): a released invoice (status matched) whose reasons outlived the hold IS matched — the OCR job\'s own rule', async () => {
    // learned-charge release: 'matched' with reviewReasons ['unlinked'] kept
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r9n2-1')]), at(0)));
    await writeOcr(p1, { ...ACME, invoiceNumber: 'A-901', reviewReasons: ['unlinked'] });
    expect(await settle(p1, new Date(at(0).getTime() + 30_000))).toMatchObject({ hold: true, holdReason: 'window_open' });
    expect(await gate(p1, at(11))).toBe('match');
    expect(await gate(p1, at(11), WINDOW_CEILING_ATTEMPTS)).toBe('match');
    // control: a number already on file (raw.duplicateOf) is still never auto-matched
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r9n2-2')]), at(20)));
    await writeOcr(p2, { ...ACME, invoiceNumber: 'A-902' });
    await ownerDb
      .update(invoices)
      .set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,duplicateOf}', '{"invoiceId":null,"invoiceNumber":"A-902"}'::jsonb, true)` })
      .where(eq(invoices.id, p2));
    expect(await gate(p2, at(31))).toBe('skip');
  });

  it('round 9 (N5): a merge drops page 1\'s own verdict — the composed read is never held by a single page\'s failed checks', async () => {
    const [p1, p2] = await pages(2, 'r9n5');
    // page 1 read alone: no total, "continues on another page" → held 'parsed'
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-905', status: 'parsed', reviewReasons: ['missing_total', 'continues_on_another_page'] });
    expect((await ocr(p2!, NOHEAD)).absorbed).toBe(true); // p1 → ocr_pending (one composed re-read)
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, p1!));
    const raw = (inv!.ocrPayload as { raw?: Record<string, unknown> }).raw ?? {};
    expect(raw.reviewReasons).toBeUndefined(); // nothing for the composed read to inherit
    expect(raw.reconciled).toBeDefined(); // the rest of the payload stays
    // the composed read is confident → 'matched'; at window close it is matched
    await writeOcr(p1!, { ...ACME, invoiceNumber: 'A-905', totalInclVat: '1170.00' });
    expect(await settle(p1!, new Date(at(0).getTime() + 30_000))).toMatchObject({ hold: true });
    expect(await gate(p1!, at(11))).toBe('match');
  });

  it('round 7: at the cap, a STALE sibling (no live job, untouched > 1 h) → page 1 is matched alone', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r6d-1')]), at(0)));
    await writeOcr(p1, { ...ACME, invoiceNumber: 'A-604' });
    const p2 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r6d-2')]), at(5)));
    await ownerDb.update(invoices).set({ updatedAt: new Date(Date.now() - 2 * 60 * 60_000) }).where(eq(invoices.id, p2));
    await ownerDb.execute(sql`delete from job_queue where payload->>'invoiceId' = ${p2}`);
    expect(await gate(p1, new Date(), WINDOW_MAX_ATTEMPTS)).toBe('match');
  });

  it('round 7: the window job of an invoice that is itself being re-read → skip (its read settles)', async () => {
    const [p1, p2] = await pages(2, 'r7r');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-605' });
    expect((await ocr(p2!, NOHEAD)).absorbed).toBe(true); // p1 is now ocr_pending (composed re-read)
    expect(await settle(p1!)).toMatchObject({ hold: true, holdReason: 'reocr' });
    expect(await gate(p1!, new Date())).toBe('skip');
  });

  it('a lone page whose window has closed is matched at once', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r6l-1')]), at(0)));
    await writeOcr(p1, { ...ACME, invoiceNumber: 'A-603' });
    expect(await gate(p1, at(11))).toBe('match');
  });
});

describe('round 6 · MED: a failed composed re-read is never silent', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });

  it("the merged document's terminal re-read failure flags every page row page_unreadable", async () => {
    const [p1, p2] = await pages(2, 'r6f');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-611' });
    expect((await ocr(p2!, NOHEAD)).absorbed).toBe(true); // p1 is now re-read as one 2-page document
    await writeOcr(p1!, { failed: true }); // the composed read failed terminally (markOcrFailed)
    const s = await settle(p1!);
    expect(s.flagged).toEqual([{ invoiceId: p1, reason: 'page_unreadable' }]);
    const rows = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p1!));
    expect(rows.length).toBe(2);
    expect(rows.every((r) => r.error === 'page_unreadable')).toBe(true);
  });

  it('a single page whose own read failed is unchanged by this rule (no merge happened)', async () => {
    const p1 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r6f-lone')]), at(0)));
    await writeOcr(p1, { failed: true });
    const s = await settle(p1);
    expect(s.flagged).toEqual([]);
  });
});

describe('round 8 · M3/M7: inbox approval is per page (own supplier); page 1 waits for a page still in review', () => {
  it("approving page 1 of an unknown sender's 2 photos registers ONLY page 1; it waits; page 2 approved → merges", async () => {
    const stranger = '972508888888';
    const m1 = await send(ch.wa, wa([pngBytes('r6a-1')], { from: stranger }), at(0));
    const m2 = await send(ch.wa, wa([pngBytes('r6a-2')], { from: stranger }), at(2));
    const [d1] = await docsOf((m1 as { messageId: string }).messageId);
    const [d2] = await docsOf((m2 as { messageId: string }).messageId);
    const caller = appRouter.createCaller({
      db: ownerDb,
      session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' },
    } as AppContext);
    const r1 = await caller.ingest.approveDocument({ documentId: d1!.id, supplierId: A.supplierId });
    expect(r1.invoiceIds).toHaveLength(1);
    expect((await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.id, d2!.id)))[0]!.status).toBe('needs_review');
    // page 1 read: a same-sender page in its window still waits for approval → held, never matched alone
    delayedCalls = [];
    expect(await ocr(r1.invoiceId!, ACME)).toMatchObject({ hold: true, holdReason: 'sibling_pending', pendingReview: true });
    // round 9 (L1/L8): the hold has its own scheduled, settle-aware re-check (never only the sweep)
    expect(delayedCalls.map((c) => c.invoiceId)).toEqual([r1.invoiceId]);
    const r2 = await caller.ingest.approveDocument({ documentId: d2!.id, supplierId: A.supplierId });
    expect(await ocr(r2.invoiceId!, { ...ACME, invoiceNumber: null })).toMatchObject({ absorbed: true, mergedInto: r1.invoiceId });
  });
});

describe('round 6 · MED: distinct reasons + a real "attach" recourse', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const callerOf = (t: { restaurantId: string; userId: string }, role: Session['role']) =>
    appRouter.createCaller({ db: ownerDb, session: { userId: t.userId, restaurantId: t.restaurantId, role } } as AppContext);

  it('page 1 already linked → the page that belongs is page_merge_blocked (not "unclear it belongs")', async () => {
    const [p1, p2] = await pages(2, 'r6b');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-621' });
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1!, overallStatus: 'minor' });
    await ownerDb.insert(auditLog).values({ restaurantId: A.restaurantId, action: 'invoice.approved', entityType: 'invoice', entityId: p1! });
    await ownerDb.update(invoices).set({ status: 'approved' }).where(eq(invoices.id, p1!));
    const s = await ocr(p2!, NOHEAD);
    expect(s).toMatchObject({ absorbed: false, flagged: [{ invoiceId: p2, reason: 'page_merge_blocked' }] });
  });

});

describe('round 6 · MED: page questions are counted, visible and reversible', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const callerOf = (t: { restaurantId: string; userId: string }, role: Session['role']) =>
    appRouter.createCaller({ db: ownerDb, session: { userId: t.userId, restaurantId: t.restaurantId, role } } as AppContext);

  it('ingest.pageQuestionOf: A sees its open page question; another restaurant gets null (isolation); overview counts it', async () => {
    const [p1, p2] = await pages(2, 'r6q');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-641' });
    await ocr(p2!, OTHER); // another supplier → page_other_supplier
    const a = callerOf({ restaurantId: A.restaurantId, userId: A.ownerUserId }, 'owner');
    expect(await a.ingest.pageQuestionOf({ invoiceId: p2! })).toMatchObject({ flag: 'page_other_supplier' });
    expect((await a.ingest.overview()).pageQuestions).toBeGreaterThanOrEqual(1);
    const other = await seedTenant(ownerDb, 'Q6');
    await ownerDb
      .update(restaurants)
      .set({ settings: { features: { ingestWhatsapp: true, ingestEmail: true } } as never })
      .where(eq(restaurants.id, other.restaurantId));
    expect(await callerOf({ restaurantId: other.restaurantId, userId: other.ownerUserId }, 'owner').ingest.pageQuestionOf({ invoiceId: p2! })).toBeNull();
  });

  it('"separate" on a possible duplicate is reversible: the copy can still be deleted afterwards', async () => {
    const [keep, copy] = await pages(2, 'r6s');
    const L = [{ qty: '6', total: '66.00', desc: 'פלפל צהוב' }];
    await writeOcr(keep!, { ...ACME, invoiceNumber: 'A-651', lines: L });
    await writeOcr(copy!, { ...ACME, invoiceNumber: null, lines: L });
    expect((await settle(copy!)).flagged).toEqual([{ invoiceId: copy, reason: 'page_duplicate', repeats: keep }]);
    const [dCopy] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, copy!));
    const run = (action: 'separate' | 'delete_duplicate') =>
      withRestaurant(appDb, A.restaurantId, (tx) =>
        resolvePageFlag(tx, { restaurantId: A.restaurantId, documentId: dCopy!.id, action, userId: A.ownerUserId }, { enqueueMatch: async () => {} }),
      );
    await run('separate');
    await run('delete_duplicate');
    expect(await ownerDb.select().from(invoices).where(eq(invoices.id, copy!))).toHaveLength(0);
    expect(await ownerDb.select().from(invoices).where(eq(invoices.id, keep!))).toHaveLength(1);
  });
});

describe('round 7 · R3: a transient storage failure never releases both halves', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
    delayedCalls = [];
  });

  it('page reads that FAIL (not missing) keep both pages held and unflagged; the last attempt asks a person', async () => {
    const [p1, p2] = await pages(2, 'r7t');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-711' });
    await writeOcr(p2!, NOHEAD);
    const real = localDocumentStorage();
    const flaky = { ...real, read: async () => Promise.reject(new Error('storage 503')) };
    const run = (finalAttempt: boolean) =>
      withRestaurant(appDb, A.restaurantId, (tx) =>
        settleDocumentPages(
          tx,
          { restaurantId: A.restaurantId, invoiceId: p2!, now: new Date('2027-01-01T00:00:00Z'), finalAttempt },
          {
            storage: flaky,
            enqueueOcr: async () => {},
            enqueueMatch: async (j) => void matchCalls.push(j.invoiceId),
            enqueueDelayedMatch: async (j, runAt) => void delayedCalls.push({ invoiceId: j.invoiceId, runAt }),
          },
        ),
      );
    const s = await run(false);
    expect(s).toMatchObject({ hold: true, holdReason: 'merge_retry', flagged: [] });
    expect(matchCalls).toEqual([]); // neither half released
    expect(delayedCalls.map((d) => d.invoiceId)).toEqual([p1]); // a settle-aware retry is scheduled
    expect((await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2!)))[0]!.error).toBeNull();
    const last = await run(true);
    expect(last.flagged).toEqual([{ invoiceId: p2, reason: 'page_merge_blocked' }]);
  });
});

describe('round 7 · R4: an open page question holds approvals (its invoice and page 1)', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({
      db: ownerDb,
      session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' },
    } as AppContext);

  it("page 1's discrepancy is marked and approve/reject are refused while page 2 is page_merge_blocked", async () => {
    const [p1, p2] = await pages(2, 'r7a');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-721' });
    // page 1 already matched against its goods receipt → page 2 cannot join (merge blocked)
    const [run] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1!, grId: A.grId, overallStatus: 'minor' }).returning();
    const [gap] = await ownerDb
      .insert(discrepancies)
      .values({ matchRunId: run!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', requiresRole: 'manager', deltaAmount: '12.00' })
      .returning();
    expect(await ocr(p2!, NOHEAD)).toMatchObject({ flagged: [{ invoiceId: p2, reason: 'page_merge_blocked' }] }); // page 1 has a run
    const rows = await owner().approvals.myQueue();
    expect(rows.find((r) => r.id === gap!.id)?.pageQuestion).toBe(true);
    expect((await owner().approvals.queueSummary()).pageHeld.count).toBeGreaterThanOrEqual(1);
    await expect(owner().approvals.approve({ discrepancyId: gap!.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(owner().approvals.reject({ discrepancyId: gap!.id, reason: 'x' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await owner().ingest.pageQuestionOf({ invoiceId: p1! })).toMatchObject({ flag: 'page_belongs' });
    // the person decides the page ("separate") → the hold lifts
    const [d2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2!));
    await owner().ingest.resolvePageFlag({ documentId: d2!.id, action: 'separate' });
    await expect(owner().approvals.approve({ discrepancyId: gap!.id })).resolves.toBeTruthy();
  });

  it('round 21 (III.1): decideMany refuses the WHOLE batch when any row waits for a page question — accepted and rejected — and decides both once the page is answered', async () => {
    // a free finding on an invoice of its own
    const [f1] = await pages(1, 'r21free', 1, 6000);
    await ocr(f1!, { ...ACME, invoiceNumber: 'A-2101' });
    const [fr] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: f1!, grId: A.grId, overallStatus: 'minor' }).returning();
    const [free] = await ownerDb
      .insert(discrepancies)
      .values({ matchRunId: fr!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', requiresRole: 'manager', deltaAmount: '3.00' })
      .returning();
    // a held finding: page 1 of a 2-page document whose page 2 is page_merge_blocked
    const [p1, p2] = await pages(2, 'r21held', 1, 6200);
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-2102' });
    const [hr] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1!, grId: A.grId, overallStatus: 'minor' }).returning();
    const [held] = await ownerDb
      .insert(discrepancies)
      .values({ matchRunId: hr!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', requiresRole: 'manager', deltaAmount: '4.00' })
      .returning();
    expect(await ocr(p2!, NOHEAD)).toMatchObject({ flagged: [{ invoiceId: p2, reason: 'page_merge_blocked' }] });
    const statusOf = async (id: string) => (await ownerDb.select().from(discrepancies).where(eq(discrepancies.id, id)))[0]!.resolutionStatus;
    const items = [free!, held!].map((d) => ({ discrepancyId: d.id, expectedStatus: 'open' as const }));
    for (const [k, decision] of (['accepted', 'rejected'] as const).entries()) {
      await expect(
        owner().approvals.decideMany({ items, decision, ...(decision === 'rejected' ? { reason: 'x' } : {}), clientMutationId: `r21-many-held-${k}` }),
      ).rejects.toMatchObject({ code: 'CONFLICT', cause: { appCode: 'invoice.pageQuestionOpen' } });
      expect(await statusOf(free!.id), decision).toBe('open');
      expect(await statusOf(held!.id), decision).toBe('open');
    }
    // the person answers the page ("separate") → the batch goes through, both rows decided
    const [d2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2!));
    await owner().ingest.resolvePageFlag({ documentId: d2!.id, action: 'separate' });
    await owner().approvals.decideMany({ items, decision: 'accepted', clientMutationId: 'r21-many-held-ok' });
    expect(await statusOf(free!.id)).not.toBe('open');
    expect(await statusOf(held!.id)).not.toBe('open');
  });
});

describe('round 7 · R6–R9', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({
      db: ownerDb,
      session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' },
    } as AppContext);

  it('R6: an unreadable page has a way out ("close as unread"), and stops asking once its invoice got lines', async () => {
    const [p1, p2] = await pages(2, 'r7u');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-731' });
    expect((await ocr(p2!, { failed: true })).flagged).toEqual([{ invoiceId: p2, reason: 'page_unreadable' }]);
    expect(await owner().ingest.pageQuestionOf({ invoiceId: p2! })).toMatchObject({ flag: 'page_unreadable' });
    // a person types its lines → answered (no dead end), without a write
    await ownerDb.insert(invoiceLines).values({ invoiceId: p2!, rawDescription: 'הוקלד ידנית', qtyBilled: '1', unit: 'unit', unitPriceBilled: '10.0000', lineTotal: '10.00' });
    expect(await owner().ingest.pageQuestionOf({ invoiceId: p2! })).toBeNull();
    // …and the explicit close works too
    await ownerDb.delete(invoiceLines).where(eq(invoiceLines.invoiceId, p2!));
    const [d2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2!));
    await owner().ingest.resolvePageFlag({ documentId: d2!.id, action: 'close_unreadable' });
    expect(await owner().ingest.pageQuestionOf({ invoiceId: p2! })).toBeNull();
  });

  it('R6: a merged document whose rows are all flagged counts as ONE question', async () => {
    const [p1, p2] = await pages(2, 'r7n');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-732' });
    expect((await ocr(p2!, NOHEAD)).absorbed).toBe(true);
    const before = (await owner().ingest.overview()).pageQuestions;
    await writeOcr(p1!, { failed: true });
    expect((await settle(p1!)).flagged).toEqual([{ invoiceId: p1, reason: 'page_unreadable' }]); // 2 rows flagged
    expect((await owner().ingest.overview()).pageQuestions).toBe(before + 1);
  });

  it('R7/M11 (round 8): the number stays reserved through the re-read; only a terminal failure releases it (audit keeps it)', async () => {
    const [p1, p2] = await pages(2, 'r7o');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-733' });
    expect((await ocr(p2!, NOHEAD)).absorbed).toBe(true);
    const [during] = await ownerDb.select().from(invoices).where(eq(invoices.id, p1!));
    expect(during!.invoiceNumber).toBe('A-733'); // a copy read meanwhile collides with THIS (it is the duplicate)
    await ownerDb.update(invoices).set({ status: 'parsed', ocrPayload: { raw: { ocrFailed: true } } as never }).where(eq(invoices.id, p1!));
    expect((await settle(p1!)).flagged).toEqual([{ invoiceId: p1, reason: 'page_unreadable' }]);
    const [after] = await ownerDb.select().from(invoices).where(eq(invoices.id, p1!));
    expect(after!.invoiceNumber).toBeNull();
    const audit = await ownerDb.select().from(auditLog).where(eq(auditLog.entityId, p1!));
    expect(audit.find((a) => a.action === 'document.reopened_for_ocr')?.before).toMatchObject({ invoiceNumber: 'A-733' });
  });

  it('round 9 (L4): a number a manager typed after the stall is never erased by the failed-re-read release', async () => {
    const [p1, p2] = await pages(2, 'r9l4');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-944' });
    expect((await ocr(p2!, NOHEAD)).absorbed).toBe(true);
    // the composed read stalled and failed; a manager typed the real number meanwhile
    await ownerDb
      .update(invoices)
      .set({ status: 'parsed', invoiceNumber: 'A-944-B', ocrPayload: { raw: { ocrFailed: true } } as never })
      .where(eq(invoices.id, p1!));
    expect((await settle(p1!)).flagged).toEqual([{ invoiceId: p1, reason: 'page_unreadable' }]);
    const [after] = await ownerDb.select().from(invoices).where(eq(invoices.id, p1!));
    expect(after!.invoiceNumber).toBe('A-944-B');
  });

  it("R8: page 1 a person corrected (hand lines / typed header) is never read away → page_merge_blocked", async () => {
    const [p1, p2] = await pages(2, 'r7c');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-734' });
    await ownerDb
      .update(invoices)
      .set({ ocrPayload: sql`jsonb_set(coalesce(${invoices.ocrPayload}, '{}'::jsonb), '{raw,headerEntered}', 'true'::jsonb, true)` })
      .where(eq(invoices.id, p1!));
    expect(await ocr(p2!, NOHEAD)).toMatchObject({ absorbed: false, flagged: [{ invoiceId: p2, reason: 'page_merge_blocked' }] });
  });

  it('R9 (round 8): approving one page never registers — or stamps a supplier on — a page nobody looked at', async () => {
    const stranger = '972507777777';
    const m1 = await send(ch.wa, wa([pngBytes('r7g-1')], { from: stranger }), at(0));
    const m2 = await send(ch.wa, wa([pngBytes('r7g-2')], { from: stranger }), at(2));
    const [d1] = await docsOf((m1 as { messageId: string }).messageId);
    const [d2] = await docsOf((m2 as { messageId: string }).messageId);
    const res = await owner().ingest.approveDocument({ documentId: d1!.id, supplierId: A.supplierId });
    const [r2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.id, d2!.id));
    expect(r2!.status).toBe('needs_review'); // approved later, with ITS supplier
    expect(r2!.invoiceId).toBeNull();
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, res.invoiceId!));
    expect(inv!.supplierId).toBe(A.supplierId);
  });
});

describe('round 7 · R11: every recomposition path keeps the failed-re-read guard', () => {
  it('splitDocument: a split-off part (and the re-opened original) whose read fails terminally is page_unreadable, never silent', async () => {
    const [p1, p2] = await pages(2, 'r7s');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-741' });
    expect((await ocr(p2!, NOHEAD)).absorbed).toBe(true);
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-741' }); // the composed read landed
    const split = await withRestaurant(appDb, A.restaurantId, (tx) =>
      splitDocument(tx, { restaurantId: A.restaurantId, invoiceId: p1!, pages: [[0], [1]] }, { enqueue: async () => {} }),
    );
    expect(split.invoiceIds).toHaveLength(2);
    for (const id of split.invoiceIds) {
      await writeOcr(id, { failed: true });
      expect((await settle(id)).flagged).toEqual([{ invoiceId: id, reason: 'page_unreadable' }]);
    }
  });
});

describe('round 8 · P1: page 1 is the chain page settle recorded (never a "newest earlier row" guess)', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({
      db: ownerDb,
      session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' },
    } as AppContext);
  const related = async (invoiceId: string) => {
    const inbox = await owner().ingest.inbox({ filter: 'errors' });
    return inbox.flatMap((m) => m.documents).find((d) => d.invoiceId === invoiceId)?.relatedInvoiceId ?? null;
  };

  it('ONE message with 3 photos [p1 no number, p2 A-777, p3]: p1 is held; both flagged pages point at p1', async () => {
    const m = await send(ch.wa, wa([jpegBytes('r8o-1'), jpegBytes('r8o-2'), jpegBytes('r8o-3')]), at(0));
    const [d1, d2, d3] = await docsOf((m as { messageId: string }).messageId);
    const [p1, p2, p3] = [d1!.invoiceId!, d2!.invoiceId!, d3!.invoiceId!];
    await writeOcr(p1, { ...ACME, invoiceNumber: null });
    await writeOcr(p2, { ...ACME, invoiceNumber: 'A-777' });
    await writeOcr(p3, NOHEAD);
    const s = await settle(p3);
    expect(s.flagged.map((f) => [f.invoiceId, f.reason])).toEqual([
      [p2, 'page_not_merged'],
      [p3, 'page_not_merged'],
    ]);
    expect(await owner().ingest.pageQuestionOf({ invoiceId: p1 })).toMatchObject({ flag: 'page_belongs' });
    expect(await related(p2)).toBe(p1);
    // Round 9 (N1): p3 most likely continues A-777 (the run head) — p1, still open, is held too.
    expect(await related(p3)).toBe(p2);
    expect(await owner().ingest.pageQuestionOf({ invoiceId: p2 })).toMatchObject({ documentId: d2!.id });
  });

  it('interleaved [p1 ACME A-100, p2 OTHER supplier, p3 ACME]: p3 points at p1, never at the other supplier', async () => {
    const [p1, p2, p3] = await pages(3, 'r8i');
    await writeOcr(p1!, { ...ACME, invoiceNumber: 'A-801' });
    await writeOcr(p2!, OTHER);
    await writeOcr(p3!, { ...ACME, invoiceNumber: 'A 801' });
    const s = await settle(p3!);
    expect(s.flagged.find((f) => f.invoiceId === p3)?.reason).toBe('page_not_merged');
    expect(await related(p3!)).toBe(p1);
    expect(await owner().ingest.pageQuestionOf({ invoiceId: p1! })).toMatchObject({ flag: 'page_belongs' });
  });
});

describe('round 8 · M16/M9: a truthful "checked together" answer, available with intake OFF', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({
      db: ownerDb,
      session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' },
    } as AppContext);

  it('flag (page 1 linked) → intake switched OFF → "checked together" → page 1 approvable, no "separate" claimed', async () => {
    const [p1, p2] = await pages(2, 'r8t');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-811' });
    const [run] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1!, grId: A.grId, overallStatus: 'minor' }).returning();
    const [gap] = await ownerDb
      .insert(discrepancies)
      .values({ matchRunId: run!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', requiresRole: 'manager', deltaAmount: '9.00' })
      .returning();
    expect((await ocr(p2!, NOHEAD)).flagged).toEqual([{ invoiceId: p2, reason: 'page_merge_blocked' }]);
    expect(await owner().ingest.pageQuestionOf({ invoiceId: p1! })).toMatchObject({ flag: 'page_belongs', pageInvoiceId: p2, otherInvoiceId: p1 });
    const [rest] = await ownerDb.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, A.restaurantId));
    const saved = rest!.settings;
    try {
      await ownerDb
        .update(restaurants)
        .set({ settings: { ...(saved as object), features: { ...((saved as { features?: object }).features ?? {}), ingestWhatsapp: false, ingestEmail: false } } as never })
        .where(eq(restaurants.id, A.restaurantId));
      const [d2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2!));
      await owner().ingest.resolvePageFlag({ documentId: d2!.id, action: 'checked_together', payableInvoiceId: p1!, acceptShortTotal: true });
      expect((await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.id, d2!.id)))[0]!.error).toBe('page_checked_together');
      expect(await owner().ingest.pageQuestionOf({ invoiceId: p1! })).toBeNull();
      await expect(owner().approvals.approve({ discrepancyId: gap!.id })).resolves.toBeTruthy();
    } finally {
      await ownerDb.update(restaurants).set({ settings: saved as never }).where(eq(restaurants.id, A.restaurantId));
    }
  });
});

describe('round 9 · N4: "checked together" keeps exactly ONE of the two invoices payable', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({
      db: ownerDb,
      session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' },
    } as AppContext);
  const withPayRun = async <T,>(fn: () => Promise<T>): Promise<T> => {
    const [rest] = await ownerDb.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, A.restaurantId));
    const saved = rest!.settings as { features?: Record<string, unknown> };
    try {
      await ownerDb
        .update(restaurants)
        .set({ settings: { ...saved, features: { ...(saved.features ?? {}), payRun: true } } as never })
        .where(eq(restaurants.id, A.restaurantId));
      return await fn();
    } finally {
      await ownerDb.update(restaurants).set({ settings: saved as never }).where(eq(restaurants.id, A.restaurantId));
    }
  };
  const payRow = async (invoiceId: string) =>
    (await owner().payRun.month()).suppliers.flatMap((g) => g.invoices).find((i) => i.invoiceId === invoiceId) ?? null;

  it('page 1 ₪1,000 + page 2 ₪1,500 (the document total): the person picks page 2 → page 1 is held "paid with" page 2, never ₪2,500', async () => {
    const [p1, p2] = await pages(2, 'r9n4');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-941', totalInclVat: '1000.00' });
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1!, grId: A.grId, overallStatus: 'clean' });
    expect((await ocr(p2!, { ...NOHEAD, totalInclVat: '1500.00' })).flagged).toEqual([{ invoiceId: p2, reason: 'page_merge_blocked' }]);
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p2!, grId: A.grId, overallStatus: 'clean' });
    const [d2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2!));
    // the answer must say which invoice carries the total
    await expect(owner().ingest.resolvePageFlag({ documentId: d2!.id, action: 'checked_together' })).rejects.toMatchObject({ message: 'payable_required' });
    await withPayRun(async () => {
      await owner().ingest.resolvePageFlag({ documentId: d2!.id, action: 'checked_together', payableInvoiceId: p2!, acceptShortTotal: true });
      expect(await payRow(p1!)).toMatchObject({ status: 'hold', paidWith: p2 });
      expect(await payRow(p2!)).toMatchObject({ paidWith: null, openPageQuestion: false });
    });
  });

  it('a foreign / unrelated invoice is never accepted as the payable one', async () => {
    const [p1, p2] = await pages(2, 'r9n4b');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-942' });
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1!, grId: A.grId, overallStatus: 'clean' });
    await ocr(p2!, NOHEAD);
    const [d2] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, p2!));
    await expect(
      owner().ingest.resolvePageFlag({ documentId: d2!.id, action: 'checked_together', payableInvoiceId: A.invoiceId, acceptShortTotal: true }),
    ).rejects.toMatchObject({ message: 'payable_required' });
    expect((await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.id, d2!.id)))[0]!.error).toBe('page_merge_blocked');
  });
});

describe('round 8 · L4: switch OFF intake is as before G-09', () => {
  it('no invoice_scans mapping row and no G-09 OCR dedupe key while multiPage is off', async () => {
    const [rest] = await ownerDb.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, A.restaurantId));
    const saved = rest!.settings as { features?: Record<string, unknown> };
    try {
      await ownerDb
        .update(restaurants)
        .set({ settings: { ...saved, features: { ...(saved.features ?? {}), multiPage: false } } as never })
        .where(eq(restaurants.id, A.restaurantId));
      const id = await invoiceOf(await send(ch.wa, wa([jpegBytes('r8-off')]), at(0)));
      expect(await ownerDb.select().from(invoiceScans).where(eq(invoiceScans.invoiceId, id))).toHaveLength(0);
      expect((await ocrJobs(id)).map((j) => j.dedupe_key)).toEqual([null]);
    } finally {
      await ownerDb.update(restaurants).set({ settings: saved as never }).where(eq(restaurants.id, A.restaurantId));
    }
  });
});

describe('round 9 · N1/N3: a stray page points at the run it follows — every plausible head is held', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({
      db: ownerDb,
      session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' },
    } as AppContext);
  const related = async (invoiceId: string) => {
    const inbox = await owner().ingest.inbox({ filter: 'errors' });
    return inbox.flatMap((m) => m.documents).find((d) => d.invoiceId === invoiceId)?.relatedInvoiceId ?? null;
  };
  const COMPLETE: OcrHead = { ...ACME, lines: [{ qty: '1', total: '500.00', desc: 'whole invoice line' }], totalExclVat: '500.00' };
  const pageQ = (invoiceId: string) => owner().ingest.pageQuestionOf({ invoiceId });

  const burst = async (shape: 'messages' | 'one', tag: string): Promise<string[]> => {
    if (shape === 'messages') return pages(3, tag);
    const m = await send(ch.wa, wa([jpegBytes(`${tag}-0`), jpegBytes(`${tag}-1`), jpegBytes(`${tag}-2`)]), at(0));
    return (await docsOf((m as { messageId: string }).messageId)).map((d) => d.invoiceId!);
  };

  for (const shape of ['messages', 'one'] as const) {
    it(`[complete A-100, B-200 p1, B-200 p2] (${shape}): the continuation holds B-200, never the complete A-100`, async () => {
      const [a, b1, b2] = await burst(shape, `r9n1-${shape}`);
      await writeOcr(a!, { ...COMPLETE, invoiceNumber: shape === 'one' ? 'A-911' : 'A-910' });
      await writeOcr(b1!, { ...ACME, invoiceNumber: shape === 'one' ? 'B-211' : 'B-210' });
      await writeOcr(b2!, NOHEAD);
      const s = await settle(b2!);
      expect(s.flagged.find((f) => f.invoiceId === b2)?.reason).toBe('page_not_merged');
      expect(await pageQ(a!)).toBeNull(); // the complete invoice is not held
      expect(await related(b2!)).toBe(b1); // compare / "check both together" shows B-200
      // B-200 answered "separate" is STILL held by its continuation (r8 let it be paid)
      const [db1] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, b1!));
      if (db1!.error) await owner().ingest.resolvePageFlag({ documentId: db1!.id, action: 'separate' });
      expect(await pageQ(b1!)).toMatchObject({ flag: 'page_belongs', otherInvoiceId: b1 });
    });
  }

  it('[unreadable p1, A-100, continuation]: the continuation holds A-100 AND the open page 1', async () => {
    const [p1, p2, p3] = await pages(3, 'r9n1u');
    await writeOcr(p1!, { failed: true });
    await writeOcr(p2!, { ...ACME, invoiceNumber: 'A-912' });
    await writeOcr(p3!, NOHEAD);
    await settle(p3!);
    expect(await related(p3!)).toBe(p2);
    expect(await pageQ(p2!)).not.toBeNull();
    expect(await pageQ(p1!)).not.toBeNull();
  });

  it("[ACME A-100, OTHER supplier, ACME 'A 100']: the run head skips the other supplier's page", async () => {
    const [p1, p2, p3] = await pages(3, 'r9n1o');
    await writeOcr(p1!, { ...ACME, invoiceNumber: 'A-913' });
    await writeOcr(p2!, OTHER);
    await writeOcr(p3!, { ...ACME, invoiceNumber: 'A 913' });
    await settle(p3!);
    expect(await related(p3!)).toBe(p1);
    expect(await pageQ(p1!)).toMatchObject({ flag: 'page_belongs', otherInvoiceId: p1 });
    expect(await pageQ(p2!)).not.toMatchObject({ flag: 'page_belongs' });
  });

  it('N3: two back-to-back 2-page invoices [A p1, A p2, B p1, B p2] — B p2 holds B (and the open A), compare shows B', async () => {
    const [a1, a2, b1, b2] = await pages(4, 'r9n3');
    await writeOcr(a1!, { ...ACME, invoiceNumber: 'A-914' });
    await writeOcr(a2!, NOHEAD);
    await writeOcr(b1!, { ...ACME, invoiceNumber: 'B-214' });
    await writeOcr(b2!, NOHEAD);
    const s = await settle(b2!);
    expect(s.flagged.find((f) => f.invoiceId === b2)?.reason).toBe('page_not_merged');
    expect(await related(b2!)).toBe(b1);
    expect(await pageQ(a1!)).not.toBeNull(); // when in doubt: the open A is held too
    // B p1's own question answered "separate" — B is STILL held by its undecided page 2
    const [db1] = await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, b1!));
    expect(await pageQ(b1!)).toMatchObject({ documentId: db1!.id });
    await owner().ingest.resolvePageFlag({ documentId: db1!.id, action: 'separate' });
    expect(await pageQ(b1!)).toMatchObject({ flag: 'page_belongs', otherInvoiceId: b1 });
  });
});

describe('round 10 · run heads: only a NUMBERED page of the same supplier starts a run', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({ db: ownerDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } as AppContext);
  const related = async (invoiceId: string) =>
    (await owner().ingest.inbox({ filter: 'errors' })).flatMap((m) => m.documents).find((d) => d.invoiceId === invoiceId)?.relatedInvoiceId ?? null;
  const pageQ = (invoiceId: string) => owner().ingest.pageQuestionOf({ invoiceId });
  const docOf = async (invoiceId: string) => (await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, invoiceId)))[0]!;
  const LETTERHEAD: OcrHead = { ...ACME, invoiceNumber: null }; // name + ח.פ., no number
  const COMPLETE: OcrHead = { ...ACME, lines: [{ qty: '1', total: '500.00', desc: 'whole invoice line' }], totalExclVat: '500.00' };

  for (const shape of ['open', 'complete'] as const) {
    it(`P1/P2 [A ${shape}, B p1, B p2 letterhead, B p3 letterhead + total]: B p1 stays held until B p3 is answered`, async () => {
      const [a, b1, b2, b3] = await pages(4, `r10p1-${shape}`);
      await writeOcr(a!, shape === 'open' ? { ...ACME, invoiceNumber: `A-98${shape === 'open' ? 0 : 1}` } : { ...COMPLETE, invoiceNumber: 'A-981' });
      await writeOcr(b1!, { ...ACME, invoiceNumber: `B-28${shape === 'open' ? 0 : 1}` });
      await writeOcr(b2!, LETTERHEAD);
      await writeOcr(b3!, { ...LETTERHEAD, totalInclVat: '2500.00' });
      await settle(b3!);
      expect(await related(b2!)).toBe(b1); // a letterhead page never heads a run
      expect(await related(b3!)).toBe(b1);
      // B p1's own question → "separate"; B p2 → "checked together" (B p1 pays): B p3 still holds B p1
      if ((await docOf(b1!)).error) await owner().ingest.resolvePageFlag({ documentId: (await docOf(b1!)).id, action: 'separate' });
      await owner().ingest.resolvePageFlag({ documentId: (await docOf(b2!)).id, action: 'checked_together', payableInvoiceId: b1!, acceptShortTotal: true });
      expect(await pageQ(b1!)).toMatchObject({ flag: 'page_belongs', pageInvoiceId: b3 });
    });
  }

  it('P3 [A p1, B one-page, A p2 printing "A-960"]: A p2 is compared with A p1 (its own number), not B', async () => {
    const [a1, b, a2] = await pages(3, 'r10p3');
    await writeOcr(a1!, { ...ACME, invoiceNumber: 'A-960' });
    await writeOcr(b!, { ...COMPLETE, invoiceNumber: 'B-260' });
    await writeOcr(a2!, { ...ACME, invoiceNumber: 'A 960' });
    await settle(a2!);
    expect(await related(a2!)).toBe(a1);
    expect(await pageQ(a1!)).toMatchObject({ flag: 'page_belongs', otherInvoiceId: a1 });
  });

  it('P7 [ACME p1, OTHER answered "separate", ACME continuation]: the other supplier never heads the run', async () => {
    const [p1, other] = await pages(2, 'r10p7');
    await writeOcr(p1!, { ...ACME, invoiceNumber: 'A-300' });
    await writeOcr(other!, { ...OTHER, invoiceNumber: 'S-77' });
    expect((await settle(other!)).flagged.find((f) => f.invoiceId === other)?.reason).toBe('page_other_supplier');
    await owner().ingest.resolvePageFlag({ documentId: (await docOf(other!)).id, action: 'separate' });
    const p3 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r10p7-2')]), at(2))); // later, same phone
    await writeOcr(p3, NOHEAD);
    await settle(p3!);
    expect(await related(p3!)).toBe(p1);
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, p3!));
    expect(JSON.stringify((inv!.ocrPayload as { raw?: { pageOf?: unknown } }).raw?.pageOf)).not.toContain(other!);
  });

  it('P9/M6 [A p1, A p2, B p1, B p2]: from A\'s CTA the page is compared with B p1 first, and A is offered too; never an unrecorded invoice', async () => {
    const [a1, a2, b1, b2] = await pages(4, 'r10p9');
    await writeOcr(a1!, { ...ACME, invoiceNumber: 'A-990' });
    await writeOcr(a2!, NOHEAD);
    await writeOcr(b1!, { ...ACME, invoiceNumber: 'B-290' });
    await writeOcr(b2!, { ...NOHEAD, totalInclVat: '2340.00' });
    await settle(b2!);
    const q = await pageQ(a1!);
    expect(q).toMatchObject({ pageInvoiceId: b2, otherInvoiceId: b1 });
    expect(q!.heads).toEqual(expect.arrayContaining([b1, a1])); // round 11 (M6): every head is shown
    await expect(
      owner().ingest.resolvePageFlag({ documentId: (await docOf(b2!)).id, action: 'checked_together', payableInvoiceId: b2!, acceptShortTotal: true, withInvoiceId: A.invoiceId }),
    ).rejects.toMatchObject({ message: 'payable_required' });
  });
});

describe('round 10 · "checked together" keeps ONE payable, never on a duplicate, and is final', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({ db: ownerDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } as AppContext);
  const docOf = async (invoiceId: string) => (await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, invoiceId)))[0]!;
  const paidWith = async (invoiceId: string) => {
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, invoiceId));
    return ((inv?.ocrPayload as { raw?: { paidWith?: { invoiceId?: string } } } | null)?.raw?.paidWith?.invoiceId ?? null) as string | null;
  };
  const together = async (page: string, payable: string) =>
    owner().ingest.resolvePageFlag({ documentId: (await docOf(page)).id, action: 'checked_together', payableInvoiceId: payable, acceptShortTotal: true });

  /** [A p1 ₪1,000, OTHER photo, p3 ₪700, p4 ₪2,500 total]: p3 and p4 both point at p1. */
  const burst = async (tag: string) => {
    const [p1, other, p3, p4] = await pages(4, tag);
    await writeOcr(p1!, { ...ACME, invoiceNumber: `A-97${tag.length}`, totalInclVat: '1000.00' });
    await writeOcr(other!, OTHER);
    await writeOcr(p3!, { ...NOHEAD, totalInclVat: '700.00' });
    await writeOcr(p4!, { ...NOHEAD, totalInclVat: '2500.00' });
    await settle(p4!);
    return { p1: p1!, p3: p3!, p4: p4! };
  };

  it('P4/Q4: two answers sharing one head → exactly ONE payable (p3 then p4)', async () => {
    const { p1, p3, p4 } = await burst('r10p4a');
    await together(p3, p3);
    await together(p4, p4);
    expect([await paidWith(p1), await paidWith(p3), await paidWith(p4)]).toEqual([p4, p4, null]);
  });

  it('P4/Q4: … and in the other order (p4 then p3, keeping p4 — the invoice p1 is already included in)', async () => {
    const { p1, p3, p4 } = await burst('r10p4bb');
    await together(p4, p4);
    expect(await owner().ingest.pageQuestionOf({ invoiceId: p3 })).toMatchObject({ otherInvoiceId: p1, otherIncludedIn: p4 });
    await together(p3, p4);
    expect([await paidWith(p1), await paidWith(p3), await paidWith(p4)]).toEqual([p4, p4, null]);
  });

  it('P5: never on an invoice already on file as a duplicate (it would hide as "included" while its copy is paid)', async () => {
    const [p1, p2] = await pages(2, 'r10p5');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-951' });
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1!, grId: A.grId, overallStatus: 'clean' });
    expect((await ocr(p2!, { ...NOHEAD, totalInclVat: '600.00' })).flagged).toEqual([{ invoiceId: p2, reason: 'page_merge_blocked' }]);
    await ownerDb
      .update(invoices)
      .set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,duplicateOf}', '{"invoiceId":null,"invoiceNumber":"A-951"}'::jsonb, true)` })
      .where(eq(invoices.id, p1!));
    await expect(together(p2!, p2!)).rejects.toMatchObject({ message: 'duplicate_on_file' });
    expect(await paidWith(p1!)).toBeNull();
  });

  it('P6: an answered page is a permanent break — a later settle never merges it (the payable invoice survives)', async () => {
    const [p1, p2] = await pages(2, 'r10p6');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-952', totalInclVat: '1000.00' });
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1!, grId: A.grId, overallStatus: 'clean' });
    expect((await ocr(p2!, { ...NOHEAD, totalInclVat: '1500.00' })).flagged).toEqual([{ invoiceId: p2, reason: 'page_merge_blocked' }]);
    await together(p2!, p2!);
    // the merge blocker is gone; the window job / a composed read settles again
    await ownerDb.delete(matchRuns).where(eq(matchRuns.invoiceId, p1!));
    expect((await settle(p1!)).absorbed).toBe(false);
    expect(await settle(p2!)).toMatchObject({ absorbed: false });
    expect(await ownerDb.select().from(invoices).where(eq(invoices.id, p2!))).toHaveLength(1);
    expect(await paidWith(p1!)).toBe(p2);
    // a new photo from the same phone in the window: still nothing merges into the answered pair
    const p3 = await invoiceOf(await send(ch.wa, wa([jpegBytes('r10p6-x')]), at(2)));
    await writeOcr(p3, NOHEAD);
    await settle(p3);
    expect(await ownerDb.select().from(invoices).where(eq(invoices.id, p2!))).toHaveLength(1);
  });

  it('P6: refused while either invoice is being re-read; the undo releases the "included" one (audited)', async () => {
    const [p1, p2] = await pages(2, 'r10p6u');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-953' });
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1!, grId: A.grId, overallStatus: 'clean' });
    await ocr(p2!, NOHEAD);
    await ownerDb.update(invoices).set({ status: 'ocr_pending' }).where(eq(invoices.id, p1!));
    await expect(together(p2!, p2!)).rejects.toMatchObject({ message: 'reocr_pending' });
    await ownerDb.update(invoices).set({ status: 'matched' }).where(eq(invoices.id, p1!));
    await together(p2!, p2!);
    expect(await paidWith(p1!)).toBe(p2);
    await owner().ingest.resolvePageFlag({ documentId: (await docOf(p2!)).id, action: 'undo_checked_together' });
    expect(await paidWith(p1!)).toBeNull();
    expect((await docOf(p2!)).error).toBe('page_merge_blocked');
    const audit = await ownerDb.select().from(auditLog).where(eq(auditLog.entityId, p2!));
    expect(audit.map((a) => a.action)).toContain('document.page_checked_together_undone');
  });

  it('P6: retiring the carrier re-points "included in" to the document that absorbed it (never a deleted invoice)', async () => {
    const [x, y, z] = await pages(3, 'r10p6r');
    await ownerDb.update(invoices).set({ ocrPayload: { raw: { paidWith: { invoiceId: x } } } as never }).where(eq(invoices.id, z!));
    await ownerDb.update(invoices).set({ ocrPayload: { raw: { paidWith: { invoiceId: x } } } as never }).where(eq(invoices.id, y!));
    const r = await withRestaurant(appDb, A.restaurantId, (tx) => retireInvoice(tx, { restaurantId: A.restaurantId, invoiceId: x!, absorbedInto: y!, userId: null }));
    expect(r).toEqual({ ok: true });
    expect(await paidWith(z!)).toBe(y); // follows into the absorbing document
    expect(await paidWith(y!)).toBeNull(); // never included in itself
  });

  it('Q1: a re-read that fails for good gives the copy its duplicate stamp back', async () => {
    const [p1] = await pages(1, 'r10q1');
    await writeOcr(p1!, { ...ACME, invoiceNumber: null, duplicateOf: { invoiceId: A.invoiceId, invoiceNumber: A.invoiceNumber } });
    await withRestaurant(appDb, A.restaurantId, (tx) => reopenForOcr(tx, A.restaurantId, p1!));
    await ownerDb.update(invoices).set({ status: 'parsed', ocrPayload: { raw: { ocrFailed: true } } as never }).where(eq(invoices.id, p1!));
    await settle(p1!);
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, p1!));
    expect((inv!.ocrPayload as { raw?: { duplicateOf?: { invoiceNumber?: string } } }).raw?.duplicateOf?.invoiceNumber).toBe(A.invoiceNumber);
  });
});

describe('round 10 · pay run: "included in" only while its carrier is real', () => {
  const owner = () =>
    appRouter.createCaller({ db: ownerDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } as AppContext);
  it('P6/Q3: a carrier that is gone → an open question (never a calm T4); an included invoice is not "waiting for a link"', async () => {
    const [rest] = await ownerDb.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, A.restaurantId));
    const saved = rest!.settings as { features?: Record<string, unknown> };
    const [p1, p2] = await pages(2, 'r10pr');
    await writeOcr(p1!, { ...ACME, invoiceNumber: 'A-954' });
    await writeOcr(p2!, { ...ACME, invoiceNumber: 'A-955' });
    try {
      await ownerDb
        .update(restaurants)
        .set({ settings: { ...saved, features: { ...(saved.features ?? {}), payRun: true } } as never })
        .where(eq(restaurants.id, A.restaurantId));
      const before = (await owner().payRun.month()).totals.linkCount;
      await ownerDb.update(invoices).set({ ocrPayload: { raw: { paidWith: { invoiceId: p2 } } } as never }).where(eq(invoices.id, p1!));
      const run1 = await owner().payRun.month();
      const row1 = run1.suppliers.flatMap((g) => g.invoices).find((i) => i.invoiceId === p1);
      expect(row1).toMatchObject({ paidWith: p2, openPageQuestion: false });
      expect(run1.totals.linkCount).toBe(before - 1); // p1 (no run) was "waiting for a link"; included now, not counted
      await ownerDb.update(invoices).set({ ocrPayload: { raw: { paidWith: { invoiceId: '00000000-0000-4000-8000-000000000000' } } } as never }).where(eq(invoices.id, p1!));
      const row2 = (await owner().payRun.month()).suppliers.flatMap((g) => g.invoices).find((i) => i.invoiceId === p1);
      expect(row2).toMatchObject({ status: 'hold', paidWith: null, openPageQuestion: true });
    } finally {
      await ownerDb.update(restaurants).set({ settings: saved as never }).where(eq(restaurants.id, A.restaurantId));
    }
  });
});

describe('round 11 · run heads: the page that FIRST printed a number heads its run (M1/M6)', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({ db: ownerDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } as AppContext);
  const pageQ = (invoiceId: string) => owner().ingest.pageQuestionOf({ invoiceId });
  const docOf = async (invoiceId: string) => (await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, invoiceId)))[0]!;
  const COMPLETE: OcrHead = { ...ACME, lines: [{ qty: '1', total: '500.00', desc: 'whole invoice line' }], totalExclVat: '500.00' };
  const withPayRun = async <T,>(fn: () => Promise<T>): Promise<T> => {
    const [rest] = await ownerDb.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, A.restaurantId));
    const saved = rest!.settings as { features?: Record<string, unknown> };
    try {
      await ownerDb.update(restaurants).set({ settings: { ...saved, features: { ...(saved.features ?? {}), payRun: true } } as never }).where(eq(restaurants.id, A.restaurantId));
      return await fn();
    } finally {
      await ownerDb.update(restaurants).set({ settings: saved as never }).where(eq(restaurants.id, A.restaurantId));
    }
  };

  for (const shape of ['open', 'complete'] as const) {
    for (const stamp of ['kept', 'dup'] as const) {
      it(`M1 [A ${shape}, B p1, B p2 printing "B 28x" (${stamp}), B p3 total no number]: B p1 stays held until B p3 is answered`, async () => {
        const tag = `r11m1-${shape}-${stamp}`;
        const n = `B-${shape === 'open' ? 1 : 2}${stamp === 'kept' ? 1 : 2}8`;
        const [a, b1, b2, b3] = await pages(4, tag);
        await writeOcr(a!, shape === 'open' ? { ...ACME, invoiceNumber: `A-${n}` } : { ...COMPLETE, invoiceNumber: `A-${n}` });
        await writeOcr(b1!, { ...ACME, invoiceNumber: n });
        await writeOcr(b2!, stamp === 'kept' ? { ...ACME, invoiceNumber: n.replace('-', ' ') } : { ...ACME, invoiceNumber: n, duplicateOf: { invoiceId: b1!, invoiceNumber: n } });
        await writeOcr(b3!, { ...NOHEAD, totalInclVat: '2800.00' });
        await settle(b3!);
        // two truthful "separate" answers (B p1's own question, B p2's) — B p3 still asks about B p1
        for (const id of [b1!, b2!]) {
          const d = await docOf(id);
          if (d.error && d.error !== 'page_separate') await owner().ingest.resolvePageFlag({ documentId: d.id, action: 'separate' });
        }
        expect(await pageQ(b1!)).toMatchObject({ flag: 'page_belongs', pageInvoiceId: b3 });
        await withPayRun(async () => {
          const row = (await owner().payRun.month()).suppliers.flatMap((g) => g.invoices).find((i) => i.invoiceId === b1);
          expect(row).toMatchObject({ status: 'hold', openPageQuestion: true });
        });
      });
    }
  }

  it('M6 [A p1 open, B whole interleaved, unnumbered continuation]: the continuation names A p1 first and B too; compare offers both', async () => {
    const [a1, b, p3] = await pages(3, 'r11m6');
    await writeOcr(a1!, { ...ACME, invoiceNumber: 'A-1106' });
    await writeOcr(b!, { ...COMPLETE, invoiceNumber: 'B-1106' });
    await writeOcr(p3!, NOHEAD);
    await settle(p3!);
    const q = await pageQ(a1!);
    expect(q).toMatchObject({ pageInvoiceId: p3, otherInvoiceId: a1 });
    expect(q!.heads.slice(0, 2)).toEqual([a1, b]);
  });
});

describe('round 11 · "checked together": same-document repeats, exact LIFO undo, the whole group held, one payable under concurrency', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({ db: ownerDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } as AppContext);
  const docOf = async (invoiceId: string) => (await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, invoiceId)))[0]!;
  const paidWith = async (invoiceId: string) => {
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, invoiceId));
    return ((inv?.ocrPayload as { raw?: { paidWith?: { invoiceId?: string } } } | null)?.raw?.paidWith?.invoiceId ?? null) as string | null;
  };
  const together = async (page: string, payable: string) =>
    owner().ingest.resolvePageFlag({ documentId: (await docOf(page)).id, action: 'checked_together', payableInvoiceId: payable, acceptShortTotal: true });
  const undo = async (page: string) => owner().ingest.resolvePageFlag({ documentId: (await docOf(page)).id, action: 'undo_checked_together' });
  let seq = 0;
  /** [A p1 ₪1,000, OTHER photo, p3 ₪700, p4 ₪2,500 total]: p3 and p4 both point at p1. */
  const burst = async (tag: string) => {
    seq += 1;
    const [p1, other, p3, p4] = await pages(4, tag);
    await writeOcr(p1!, { ...ACME, invoiceNumber: `A-11${seq}0`, totalInclVat: '1000.00' });
    await writeOcr(other!, OTHER);
    await writeOcr(p3!, { ...NOHEAD, totalInclVat: '700.00' });
    await writeOcr(p4!, { ...NOHEAD, totalInclVat: '2500.00' });
    await settle(p4!);
    return { p1: p1!, p3: p3!, p4: p4! };
  };

  it('M2: a continuation stamped as a "duplicate" of its OWN page 1 can be answered "one invoice"', async () => {
    const [p1, p2] = await pages(2, 'r11m2');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-1102' });
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1!, grId: A.grId, overallStatus: 'clean' });
    await ocr(p2!, { ...ACME, invoiceNumber: 'A-1102', duplicateOf: { invoiceId: p1!, invoiceNumber: 'A-1102' } });
    expect((await docOf(p2!)).error).toBe('page_merge_blocked');
    await together(p2!, p2!);
    expect(await paidWith(p1!)).toBe(p2);
  });

  it('M3: undo the LATER answer → the earlier link stands exactly as it was', async () => {
    const { p1, p3, p4 } = await burst('r11m3a');
    await together(p3, p3);
    await together(p4, p4);
    expect([await paidWith(p1), await paidWith(p3), await paidWith(p4)]).toEqual([p4, p4, null]);
    await undo(p4);
    expect([await paidWith(p1), await paidWith(p3), await paidWith(p4)]).toEqual([p3, null, null]);
    expect((await docOf(p3)).error).toBe('page_checked_together');
    expect((await docOf(p4)).error).not.toBe('page_checked_together');
  });

  it('M3: undoing the EARLIER answer while a later one builds on it is refused', async () => {
    const { p3, p4 } = await burst('r11m3bb');
    await together(p3, p3);
    await together(p4, p4);
    await expect(undo(p3)).rejects.toMatchObject({ message: 'undo_later_first' });
  });

  it('M3: undo + re-answer → exactly ONE payable; undo + "separate" hides nothing', async () => {
    const { p1, p3, p4 } = await burst('r11m3ccc');
    await together(p3, p3);
    await together(p4, p4);
    await undo(p4);
    await together(p4, p4);
    const marks = [await paidWith(p1), await paidWith(p3), await paidWith(p4)];
    expect(marks.filter((m) => m === null)).toHaveLength(1);
    await undo(p4);
    await owner().ingest.resolvePageFlag({ documentId: (await docOf(p4)).id, action: 'separate' });
    expect(await paidWith(p4)).toBeNull();
    expect(await paidWith(p1)).toBe(p3); // the earlier answer — still standing, still exact
  });

  it('M4: the carrier is held while another page question of its document is still open', async () => {
    const { p3 } = await burst('r11m4dddd');
    await together(p3, p3); // p1 included in p3; p4 still asks about p1
    const [run] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p3, grId: A.grId, overallStatus: 'minor' }).returning();
    const [gap] = await ownerDb
      .insert(discrepancies)
      .values({ matchRunId: run!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', requiresRole: 'manager', deltaAmount: '7.00' })
      .returning();
    await expect(owner().approvals.approve({ discrepancyId: gap!.id })).rejects.toBeTruthy();
    const [rest] = await ownerDb.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, A.restaurantId));
    const saved = rest!.settings as { features?: Record<string, unknown> };
    try {
      await ownerDb.update(restaurants).set({ settings: { ...saved, features: { ...(saved.features ?? {}), payRun: true } } as never }).where(eq(restaurants.id, A.restaurantId));
      const row = (await owner().payRun.month()).suppliers.flatMap((g) => g.invoices).find((i) => i.invoiceId === p3);
      expect(row).toMatchObject({ status: 'hold', openPageQuestion: true });
    } finally {
      await ownerDb.update(restaurants).set({ settings: saved as never }).where(eq(restaurants.id, A.restaurantId));
    }
  });

  it('L3: two answers on pages sharing a head, at the same moment → exactly ONE payable', async () => {
    const { p1, p3, p4 } = await burst('r11l3eeeee');
    const caller = (userId: string) =>
      appRouter.createCaller({ db: appDb, session: { userId, restaurantId: A.restaurantId, role: 'owner' } } as AppContext);
    const [d3, d4] = [await docOf(p3), await docOf(p4)];
    const results = await Promise.allSettled([
      caller(A.ownerUserId).ingest.resolvePageFlag({ documentId: d3.id, action: 'checked_together', payableInvoiceId: p3, acceptShortTotal: true }),
      caller(A.ownerUserId).ingest.resolvePageFlag({ documentId: d4.id, action: 'checked_together', payableInvoiceId: p4, acceptShortTotal: true }),
    ]);
    expect(results.some((r) => r.status === 'fulfilled')).toBe(true);
    const marks = [await paidWith(p1), await paidWith(p3), await paidWith(p4)];
    expect(marks.filter((m) => m === null)).toHaveLength(1);
  });

  it('L1: one document, one match — the carrier is matched on every page\'s lines (no page TOTAL_MISMATCH), the hero never moves', async () => {
    const [p1, p2] = await pages(2, 'r11l1');
    await ocr(p1!, { ...ACME, invoiceNumber: 'A-1101', lines: [{ qty: '1', total: '400.00', desc: 'עגבניות שרי ארגז' }] });
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1!, grId: A.grId, overallStatus: 'clean' });
    // the last page carries the DOCUMENT total (₪1,000 = 400 + 600)
    expect(
      (await ocr(p2!, { ...NOHEAD, lines: [{ qty: '1', total: '600.00', desc: 'מלפפונים ארגז' }], totalExclVat: '1000.00', totalInclVat: '1170.00' })).flagged,
    ).toEqual([{ invoiceId: p2, reason: 'page_merge_blocked' }]);
    const types = (r: ReturnType<typeof runMatch>) => r.discrepancies.map((d) => d.type).sort();
    // control: matched ALONE, the total page is a phantom TOTAL_MISMATCH (its 600 vs the 1,000 printed)
    const alone = await withRestaurant(appDb, A.restaurantId, (tx) => buildMatchInputForInvoice(tx, A.restaurantId, p2!));
    expect(types(runMatch(alone!.input))).toContain('TOTAL_MISMATCH');
    const before = await owner().owner.leakHero();
    const hero0 = before.leakIls;
    await together(p2!, p2!);
    // round 12 (#5): the included page (no run of its own, ever) is never "waiting to be linked"
    const afterAnswer = await owner().owner.leakHero();
    expect({ count: afterAnswer.pendingLinkCount, ils: afterAnswer.pendingLinkIls }).toEqual({ count: before.pendingLinkCount, ils: before.pendingLinkIls });
    // the included page is never matched on its own; its run is gone
    expect(await withRestaurant(appDb, A.restaurantId, (tx) => buildMatchInputForInvoice(tx, A.restaurantId, p1!))).toBeNull();
    expect(await ownerDb.select().from(matchRuns).where(eq(matchRuns.invoiceId, p1!))).toHaveLength(0);
    // the carrier: the document's real lines against its printed total
    const carrier = await withRestaurant(appDb, A.restaurantId, (tx) => buildMatchInputForInvoice(tx, A.restaurantId, p2!));
    const result = runMatch(carrier!.input);
    expect(types(result)).not.toContain('TOTAL_MISMATCH');
    // …equal to a single-invoice match of the combined lines
    const single = await invoiceOf(await send(ch.wa, wa([jpegBytes('r11l1-single')]), at(30)));
    await writeOcr(single, {
      ...NOHEAD,
      lines: [
        { qty: '1', total: '400.00', desc: 'עגבניות שרי ארגז' },
        { qty: '1', total: '600.00', desc: 'מלפפונים ארגז' },
      ],
      totalExclVat: '1000.00',
      totalInclVat: '1170.00',
    });
    const one = await withRestaurant(appDb, A.restaurantId, (tx) => buildMatchInputForInvoice(tx, A.restaurantId, single));
    const oneResult = runMatch(one!.input);
    expect({ status: result.status, total: result.totalDiscrepancyAmount, types: types(result) }).toEqual({
      status: oneResult.status,
      total: oneResult.totalDiscrepancyAmount,
      types: types(oneResult),
    });
    const rules = buildRules(resolveApprovalThresholds(undefined));
    // the answer itself moves nothing in the hero (the included page's run had no leak)
    expect((await owner().owner.leakHero()).leakIls).toBe(hero0);
    // the later match (window job / re-match) persists the carrier's run…
    await withRestaurant(appDb, A.restaurantId, (tx) =>
      persistMatchRun(tx, { restaurantId: A.restaurantId, invoiceId: p2!, poId: carrier!.poId, grId: carrier!.grId }, carrier!.input, result, rules, undefined),
    );
    const heroGroup = (await owner().owner.leakHero()).leakIls;
    // …and moves the hero by EXACTLY what the same document matched as one ordinary invoice
    // does — its real findings, never a phantom page total.
    await ownerDb.delete(matchRuns).where(eq(matchRuns.invoiceId, p2!));
    await withRestaurant(appDb, A.restaurantId, (tx) =>
      persistMatchRun(tx, { restaurantId: A.restaurantId, invoiceId: single, poId: one!.poId, grId: one!.grId }, one!.input, oneResult, rules, undefined),
    );
    expect((await owner().owner.leakHero()).leakIls).toBe(heroGroup);
    // never leave state for later suites (charts' hero tests share the DB)
    await ownerDb.delete(matchRuns).where(inArray(matchRuns.invoiceId, [single, p2!]));
    await ownerDb.delete(invoices).where(eq(invoices.id, single));
  });
});

describe('round 11 · month close, rollback and OFF-path lows (L2/L4/L5)', () => {
  const owner = () =>
    appRouter.createCaller({ db: ownerDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } as AppContext);
  const setMultiPage = async (on: boolean) => {
    const [rest] = await ownerDb.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, A.restaurantId));
    const saved = rest!.settings as { features?: Record<string, unknown> };
    await ownerDb.update(restaurants).set({ settings: { ...saved, features: { ...(saved.features ?? {}), multiPage: on } } as never }).where(eq(restaurants.id, A.restaurantId));
    return saved;
  };

  it('L2: the month close never counts an invoice "included in" another as unchecked', async () => {
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
    const [p1, p2] = await pages(2, 'r11l2');
    await writeOcr(p1!, { ...ACME, invoiceNumber: 'A-1112', totalInclVat: '300.00' });
    await writeOcr(p2!, { ...ACME, invoiceNumber: 'A-1113', totalInclVat: '900.00' });
    const before = (await owner().close.checklist({ month })).unchecked.count;
    await ownerDb.update(invoices).set({ ocrPayload: { raw: { paidWith: { invoiceId: p2 } } } as never }).where(eq(invoices.id, p1!));
    expect((await owner().close.checklist({ month })).unchecked.count).toBe(before - 1);
  });

  it('L4: on rollback (switch OFF) a failed re-read still gives back its duplicate stamp and reserved number', async () => {
    const [p1] = await pages(1, 'r11l4');
    await writeOcr(p1!, { ...ACME, invoiceNumber: 'A-1114' });
    await ownerDb
      .update(invoices)
      .set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,duplicateOf}', '{"invoiceId":null,"invoiceNumber":"A-1114"}'::jsonb, true)` })
      .where(eq(invoices.id, p1!));
    await withRestaurant(appDb, A.restaurantId, (tx) => reopenForOcr(tx, A.restaurantId, p1!));
    await ownerDb.update(invoices).set({ status: 'parsed', ocrPayload: { raw: { ocrFailed: true } } as never }).where(eq(invoices.id, p1!));
    const saved = await setMultiPage(false);
    try {
      await settle(p1!);
    } finally {
      await ownerDb.update(restaurants).set({ settings: saved as never }).where(eq(restaurants.id, A.restaurantId));
    }
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, p1!));
    expect((inv!.ocrPayload as { raw?: { duplicateOf?: { invoiceNumber?: string } } }).raw?.duplicateOf?.invoiceNumber).toBe('A-1114');
    expect(inv!.invoiceNumber).toBeNull();
  });

  it('L5: with the switch OFF, an e-mailed PDF is never parsed during intake', async () => {
    const saved = await setMultiPage(false);
    const spy = vi.spyOn(PDFDocument, 'load');
    try {
      const doc = await PDFDocument.create();
      doc.addPage();
      const bytes = await doc.save();
      spy.mockClear();
      await send(ch.email, mail([{ name: 'inv.pdf', bytes }]), at(0));
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
      await ownerDb.update(restaurants).set({ settings: saved as never }).where(eq(restaurants.id, A.restaurantId));
    }
  });
});

describe('round 12 · #1: a single invoice\'s lines reach the engine in main\'s order', () => {
  it('an ordinary invoice (no group) keeps storage order, not id order — the engine pairs each PO line with the FIRST unpaired line of its product', async () => {
    const [inv] = await pages(1, 'r12n1');
    await ocr(inv!, { ...ACME, invoiceNumber: 'A-1201', lines: [{ qty: '1', total: '10.00' }] });
    await ownerDb.delete(invoiceLines).where(eq(invoiceLines.invoiceId, inv!));
    // two lines of the same item, the HIGHER uuid stored first
    const hi = 'ffffffff-ffff-4fff-bfff-ffffffff1201';
    const lo = '00000000-0000-4000-8000-000000001201';
    for (const [id, qty] of [
      [hi, '3'],
      [lo, '5'],
    ] as const) {
      await ownerDb.insert(invoiceLines).values({ id, invoiceId: inv!, rawDescription: 'עגבניות שרי', qtyBilled: qty, unit: 'unit', unitPriceBilled: '10.0000', lineTotal: `${Number(qty) * 10}.00` });
    }
    const built = await withRestaurant(appDb, A.restaurantId, (tx) => buildMatchInputForInvoice(tx, A.restaurantId, inv!));
    expect(built!.input.invoiceLines.map((l) => l.qtyBilled)).toEqual([3, 5]);
  });
});

describe('round 12 · "checked together": the carrier\'s own stamp, an exact undo, a person\'s decision, a covered total', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({ db: ownerDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } as AppContext);
  const docOf = async (invoiceId: string) => (await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, invoiceId)))[0]!;
  const rawOf = async (invoiceId: string) => {
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, invoiceId));
    return ((inv?.ocrPayload as { raw?: Record<string, unknown> } | null)?.raw ?? {}) as Record<string, unknown>;
  };
  const answer = async (page: string, payable: string, extra: { acceptShortTotal?: boolean } = {}) =>
    owner().ingest.resolvePageFlag({ documentId: (await docOf(page)).id, action: 'checked_together', payableInvoiceId: payable, ...extra });
  const undo = async (page: string) => owner().ingest.resolvePageFlag({ documentId: (await docOf(page)).id, action: 'undo_checked_together' });
  /** [p1 A-12xx ₪400 line, p2 continuation ₪600 line printing the DOCUMENT total ₪1,000]. */
  const pair = async (tag: string, number: string, p2Head: (p1: string) => Partial<OcrHead> = () => ({})) => {
    const [p1, p2] = await pages(2, tag);
    await ocr(p1!, { ...ACME, invoiceNumber: number, lines: [{ qty: '1', total: '400.00', desc: 'עגבניות שרי ארגז' }] });
    // page 1 already matched (linked): the continuation is asked about, never merged into it
    const [r1] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1!, grId: A.grId, overallStatus: 'clean' }).returning();
    const settled = await ocr(p2!, {
      ...NOHEAD,
      lines: [{ qty: '1', total: '600.00', desc: 'מלפפונים ארגז' }],
      totalExclVat: '1000.00',
      totalInclVat: '1170.00',
      ...p2Head(p1!),
    });
    expect(settled.flagged).toEqual([{ invoiceId: p2, reason: 'page_merge_blocked' }]);
    return { p1: p1!, p2: p2!, r1: r1! };
  };
  const runOf = async (invoiceId: string) => ownerDb.select().from(matchRuns).where(eq(matchRuns.invoiceId, invoiceId));
  const findingsOf = async (runId: string) => ownerDb.select().from(discrepancies).where(eq(discrepancies.matchRunId, runId));

  it('#2: a carrier stamped as a "duplicate" of its own page 1 loses the stamp (undo gives it back), is not held for review, and its own pages are no DUPLICATE_INVOICE', async () => {
    const { p1, p2 } = await pair('r12n2', 'A-1202', (p1) => ({ ...ACME, invoiceNumber: 'A-1202', duplicateOf: { invoiceId: p1, invoiceNumber: 'A-1202' } }));
    const stamp = (await rawOf(p2)).duplicateOf;
    expect(stamp).toMatchObject({ invoiceId: p1 });
    await answer(p2, p2);
    expect((await rawOf(p2)).duplicateOf).toBeUndefined();
    const [carrier] = await ownerDb.select().from(invoices).where(eq(invoices.id, p2));
    expect(carrier!.status).toBe('matched');
    expect(rematchHoldReason(carrier!, false)).toBeNull();
    const built = await withRestaurant(appDb, A.restaurantId, (tx) => buildMatchInputForInvoice(tx, A.restaurantId, p2));
    expect(runMatch(built!.input).discrepancies.map((d) => d.type)).not.toContain('DUPLICATE_INVOICE');
    await undo(p2);
    expect((await rawOf(p2)).duplicateOf).toEqual(stamp);
    expect((await ownerDb.select().from(invoices).where(eq(invoices.id, p2)))[0]!.status).toBe('parsed');
  });

  it('#3/#4: an engine auto-approval on a member never blocks; the undo restores every run and finding EXACTLY and drops the combined run', async () => {
    const { p1, p2, r1 } = await pair('r12n3a', 'A-1203');
    const [f1] = await ownerDb
      .insert(discrepancies)
      .values({ matchRunId: r1!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', resolutionStatus: 'accepted' })
      .returning();
    const [r2] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p2, grId: A.grId, overallStatus: 'clean' }).returning();
    await answer(p2, p2);
    expect(await runOf(p1)).toHaveLength(0);
    // the re-match replaces the carrier's run with the combined one
    await ownerDb.delete(matchRuns).where(eq(matchRuns.id, r2!.id));
    const [combined] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p2, grId: A.grId, overallStatus: 'minor' }).returning();
    await ownerDb.insert(discrepancies).values({ matchRunId: combined!.id, restaurantId: A.restaurantId, type: 'QTY_SHORT', severity: 'warn' });
    await undo(p2);
    const back1 = await runOf(p1);
    expect(back1.map((r) => r.id)).toEqual([r1!.id]);
    expect((await findingsOf(r1!.id)).map((f) => [f.id, f.resolutionStatus])).toEqual([[f1!.id, 'accepted']]);
    expect((await runOf(p2)).map((r) => r.id)).toEqual([r2!.id]);
    expect(await ownerDb.select().from(matchRuns).where(eq(matchRuns.id, combined!.id))).toHaveLength(0);
  });

  it('#3: the undo is refused (never half-done) when the carrier was approved/paid, or a person decided on its combined run', async () => {
    const { p1, p2 } = await pair('r12n3b', 'A-1204');
    await answer(p2, p2);
    const [combined] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p2, grId: A.grId, overallStatus: 'minor' }).returning();
    const [f] = await ownerDb.insert(discrepancies).values({ matchRunId: combined!.id, restaurantId: A.restaurantId, type: 'QTY_SHORT', severity: 'warn', resolutionStatus: 'escalated' }).returning();
    // a person escalated it AFTER the answer (approvals writes this audit row; a re-match's carried copy says carried: true)
    await ownerDb.insert(auditLog).values({ restaurantId: A.restaurantId, userId: A.ownerUserId, action: 'discrepancy.escalated', entityType: 'discrepancy', entityId: f!.id, after: { status: 'escalated' } as never });
    await expect(undo(p2)).rejects.toMatchObject({ message: 'decided' });
    await ownerDb.update(discrepancies).set({ resolutionStatus: 'open' }).where(eq(discrepancies.id, f!.id));
    await ownerDb.update(invoices).set({ status: 'approved' }).where(eq(invoices.id, p2));
    await expect(undo(p2)).rejects.toMatchObject({ message: 'already_paid' });
    // nothing moved: still one document, the combined run stands
    expect((await rawOf(p1)).paidWith).toEqual({ invoiceId: p2 });
    expect((await runOf(p2)).map((r) => r.id)).toEqual([combined!.id]);
  });

  it('#4: a person\'s escalation on a member blocks the answer (its decision stays); an approved or paid carrier is refused too', async () => {
    const { p1, p2, r1 } = await pair('r12n4', 'A-1205');
    const [f] = await ownerDb.insert(discrepancies).values({ matchRunId: r1!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', resolutionStatus: 'escalated' }).returning();
    await expect(answer(p2, p2)).rejects.toMatchObject({ message: 'decided' });
    await ownerDb.update(discrepancies).set({ resolutionStatus: 'open' }).where(eq(discrepancies.id, f!.id));
    await ownerDb.update(invoices).set({ status: 'approved' }).where(eq(invoices.id, p2));
    await expect(answer(p2, p2)).rejects.toMatchObject({ message: 'already_paid' });
    await ownerDb.update(invoices).set({ status: 'matched' }).where(eq(invoices.id, p2));
    await answer(p2, p2);
    expect((await rawOf(p1)).paidWith).toEqual({ invoiceId: p2 });
  });

  it('#8: the server refuses a carrier whose printed total does not cover the document\'s lines — unless the person says so', async () => {
    const { p1, p2 } = await pair('r12n8', 'A-1208');
    // p1 prints no document total: ₪400 of lines on p1 + ₪600 on p2 = ₪1,000 > p1's nothing
    await expect(answer(p2, p1)).rejects.toMatchObject({ message: 'carrier_total_short' });
    expect((await rawOf(p2)).paidWith).toBeUndefined();
    await answer(p2, p1, { acceptShortTotal: true });
    const [audit] = await ownerDb
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, p2), eq(auditLog.action, 'document.page_checked_together')));
    expect(audit!.after).toMatchObject({ payableInvoiceId: p1, acceptedShortTotal: true });
  });

  it('#9: the answer stamps the carrier\'s re-match in its own transaction (the worker clears it; the sweep retries it)', async () => {
    const { p2 } = await pair('r12n9', 'A-1209');
    await answer(p2, p2);
    expect(typeof (await rawOf(p2))[REMATCH_PENDING_KEY]).toBe('string');
    const queued = (await ownerDb.execute(sql`
      select payload from job_queue where queue = 'match-invoice' and payload ->> 'invoiceId' = ${p2}`)) as unknown as Array<{ payload: { rematch?: boolean } }>;
    expect(queued.map((j) => j.payload.rematch)).toContain(true);
  });

  it('#11: an "included" invoice whose carrier is gone is unchecked again at month close', async () => {
    const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7);
    const [p1] = await pages(1, 'r12n11');
    await writeOcr(p1!, { ...ACME, invoiceNumber: 'A-1211', totalInclVat: '300.00' });
    const before = (await owner().close.checklist({ month })).unchecked.count;
    await ownerDb
      .update(invoices)
      .set({ ocrPayload: { raw: { paidWith: { invoiceId: '00000000-0000-4000-8000-00000000c0de' } } } as never })
      .where(eq(invoices.id, p1!));
    expect((await owner().close.checklist({ month })).unchecked.count).toBe(before);
  });

  it('#12: a claim letter keeps the line description of a finding on an included page\'s line', async () => {
    const { p1, p2 } = await pair('r12n12', 'A-1212');
    await answer(p2, p2);
    const [line] = await ownerDb.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, p1));
    const [run] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p2, grId: A.grId, overallStatus: 'minor' }).returning();
    const [gap] = await ownerDb
      .insert(discrepancies)
      // a ₪10 gap: the letter asks for the claim's share of it (G-14 Q3 owed cap, from main)
      .values({ matchRunId: run!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', invoiceLineId: line!.id, resolutionStatus: 'accepted', deltaAmount: '10.00' })
      .returning();
    const [carrier] = await ownerDb.select().from(invoices).where(eq(invoices.id, p2));
    const [claim] = await ownerDb
      .insert(recoveryClaims)
      .values({ restaurantId: A.restaurantId, discrepancyId: gap!.id, supplierId: carrier!.supplierId, invoiceId: p2, amountAgorot: 1_000, status: 'claimed' })
      .returning();
    try {
      const letters = await withRestaurant(appDb, A.restaurantId, (tx) => buildClaimLetters(tx, A.restaurantId));
      const lines = letters.flatMap((l) => [...l.beforePayment, ...l.forCredit]).filter((l) => l.claimId === claim!.id);
      expect(lines.map((l) => l.lineDescription)).toEqual(['עגבניות שרי ארגז']);
    } finally {
      await ownerDb.delete(recoveryClaims).where(eq(recoveryClaims.id, claim!.id));
    }
  });
});

describe('round 12 · nit: a repeated number sends the run back to an earlier head — ITS completeness applies', () => {
  const headsOf = (members: PageHeader[], id: string) => decidePages(members).flagged.find((f) => f.invoiceId === id)?.heads;
  it('[A open, B whole, C open, B repeated, unnumbered]: back on the WHOLE invoice B, the unnumbered page also names the open run C', () => {
    const m = [
      H('a1', { ...TNUVA, number: 'A-1', lines: L5 }),
      H('b1', { ...TNUVA, number: 'B-2', lines: [{ qty: '1', total: '500.00', desc: 'whole invoice' }], totalExclVat: '500.00' }),
      H('c1', { ...TNUVA, number: 'C-3', lines: [{ qty: '9', total: '99.00', desc: 'x' }] }),
      H('b2', { ...TNUVA, number: 'B-2', lines: [{ qty: '2', total: '22.00', desc: 'z' }] }),
      H('x', { lines: [{ qty: '3', total: '33.00', desc: 'y' }] }),
    ];
    expect(headsOf(m, 'x')?.[0]).toBe('c1');
  });
});

describe('round 13 · "checked together": held pages, the own-group stamp, an FK-safe exact restore, the register, server coverage, by-id groups, one lock order', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({ db: ownerDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } as AppContext);
  const docOf = async (invoiceId: string) => (await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, invoiceId)))[0]!;
  const rawOf = async (invoiceId: string) => {
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, invoiceId));
    return ((inv?.ocrPayload as { raw?: Record<string, unknown> } | null)?.raw ?? {}) as Record<string, unknown>;
  };
  const answer = async (page: string, payable: string, extra: { acceptShortTotal?: boolean; withInvoiceId?: string } = {}) =>
    owner().ingest.resolvePageFlag({ documentId: (await docOf(page)).id, action: 'checked_together', payableInvoiceId: payable, ...extra });
  const undo = async (page: string) => owner().ingest.resolvePageFlag({ documentId: (await docOf(page)).id, action: 'undo_checked_together' });
  /** [p1 ₪400 line, already matched] + continuations, each ₪600, the last printing the document total. */
  const chain = async (tag: string, number: string, n = 2, p2Head: (p1: string) => Partial<OcrHead> = () => ({})) => {
    const ids = await pages(n, tag);
    const p1 = ids[0]!;
    await ocr(p1, { ...ACME, invoiceNumber: number, lines: [{ qty: '1', total: '400.00', desc: 'עגבניות שרי ארגז' }] });
    const [r1] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1, grId: A.grId, overallStatus: 'clean' }).returning();
    for (const [k, id] of ids.slice(1).entries()) {
      const total = String(400 + 600 * (k + 1));
      await ocr(id, { ...NOHEAD, lines: [{ qty: '1', total: '600.00', desc: `מלפפונים ארגז ${k}` }], totalExclVat: `${total}.00`, totalInclVat: `${total}.00`, ...p2Head(p1) });
    }
    for (const id of ids.slice(1)) expect((await docOf(id)).error).toMatch(/^page_(merge_blocked|not_merged)$/);
    return { p1, p2: ids[1]!, p3: ids[2] ?? null, r1: r1! };
  };

  it('#3: a page still held for a person (parsed with review reasons, a failed read, a link hold) is never folded into the carrier', async () => {
    const { p1, p2 } = await chain('r13n3', 'A-1303');
    await ownerDb
      .update(invoices)
      .set({ status: 'parsed', ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,reviewReasons}', '["unlinked"]'::jsonb, true)` })
      .where(eq(invoices.id, p1));
    await expect(answer(p2, p2)).rejects.toMatchObject({ message: 'member_on_hold' });
    expect((await rawOf(p1)).paidWith).toBeUndefined();
  });

  it('#4: a carrier stamped as a duplicate of a recorded head OUTSIDE the group keeps its stamp (held, never answered away)', async () => {
    const { p1, p2 } = await chain('r13n4', 'A-1304');
    const [other] = await pages(1, 'r13n4-h2');
    await writeOcr(other!, { ...ACME, invoiceNumber: 'A-1399' });
    // the carrier repeats H2's number and settle recorded H2 as a head too
    await ownerDb
      .update(invoices)
      .set({
        status: 'parsed',
        ocrPayload: sql`jsonb_set(jsonb_set(${invoices.ocrPayload}, '{raw,duplicateOf}', ${JSON.stringify({ invoiceId: other, invoiceNumber: 'A-1399' })}::jsonb, true),
                         '{raw,pageOf}', ${JSON.stringify({ invoiceId: p1, invoiceIds: [p1, other] })}::jsonb, true)`,
      })
      .where(eq(invoices.id, p2));
    await expect(answer(p2, p2, { withInvoiceId: p1 })).rejects.toMatchObject({ message: 'member_on_hold' });
    expect((await rawOf(p2)).duplicateOf).toMatchObject({ invoiceId: other });
  });

  it('#9: the exact restore never fails on a row deleted since the answer — its reference is nulled (ON DELETE SET NULL)', async () => {
    const { p1, p2, r1 } = await chain('r13n9', 'A-1309');
    const [line] = await ownerDb.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, p1));
    const [f1] = await ownerDb
      .insert(discrepancies)
      .values({ matchRunId: r1.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', invoiceLineId: line!.id })
      .returning();
    await answer(p2, p2);
    // the page was re-read meanwhile: its old line is gone
    await ownerDb.delete(invoiceLines).where(eq(invoiceLines.id, line!.id));
    await undo(p2);
    const [back] = await ownerDb.select().from(discrepancies).where(eq(discrepancies.id, f1!.id));
    expect(back).toMatchObject({ matchRunId: r1.id, invoiceLineId: null });
  });

  it('#5: the register shows an included page as "included" — in no money tab and never in the totals', async () => {
    const { p1, p2 } = await chain('r13n5', 'A-1305');
    await ownerDb.update(invoices).set({ totalInclVat: '472.00' }).where(eq(invoices.id, p1));
    await answer(p2, p2);
    const all = await owner().invoices.list({});
    const page = all.rows.find((r) => r.id === p1);
    expect(page).toMatchObject({ state: 'included', tab: 'included' });
    const others = all.rows.filter((r) => r.id !== p1);
    expect(all.totals.totalInclVatAgorot).toBe(others.reduce((s, r) => s + r.totalInclVatAgorot, 0));
    for (const tab of ['review', 'awaiting', 'matched', 'held', 'paid'] as const) {
      expect((await owner().invoices.list({ tab })).rows.map((r) => r.id)).not.toContain(p1);
    }
  });

  it('#10: the compare page gets the SERVER\'s coverage per head (the answer\'s own rule)', async () => {
    const { p1, p2 } = await chain('r13n10', 'A-1310');
    const q = await owner().ingest.pageQuestionOf({ invoiceId: p2 });
    expect(q!.coverage[p1]).toEqual({ [p1]: false, [p2]: true });
  });

  it('#12 + nit: the carrier reads its group BY ID (a stray link never joins it), the whole document in arrival order', async () => {
    const { p1, p2 } = await chain('r13n12', 'A-1312');
    await answer(p2, p2);
    expect((await rawOf(p2)).carrierOf).toEqual([p1]);
    // a stray invoice pointing at the carrier that the carrier never recorded
    const [stray] = await pages(1, 'r13n12-stray');
    await writeOcr(stray!, { ...ACME, invoiceNumber: 'A-1398', lines: [{ qty: '1', total: '999.00' }] });
    await ownerDb.update(invoices).set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,paidWith}', ${JSON.stringify({ invoiceId: p2 })}::jsonb, true)` }).where(eq(invoices.id, stray!));
    const built = await withRestaurant(appDb, A.restaurantId, (tx) => buildMatchInputForInvoice(tx, A.restaurantId, p2));
    // page 1 (earlier) before the carrier (later); the stray never read
    expect(built!.input.invoiceLines.map((l) => l.lineTotal)).toEqual([400, 600]);
    expect(built!.groupMemberIds).toEqual([p1]);
  });

  it('#6/#13: answers on a CHAIN (p3 continues p2, p2 continues p1) at the same moment never deadlock — one lock order', async () => {
    for (let k = 0; k < 6; k++) {
      const { p1, p2, p3 } = await chain(`r13n6-${k}`, `A-136${k}`, 3);
      // p3 continues p2 (settle recorded p2 as its head)
      await ownerDb
        .update(invoices)
        .set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,pageOf}', ${JSON.stringify({ invoiceId: p2, invoiceIds: [p2] })}::jsonb, true)` })
        .where(eq(invoices.id, p3!));
      const results = await Promise.allSettled([answer(p2, p2, { acceptShortTotal: true }), answer(p3!, p3!, { acceptShortTotal: true })]);
      const errors = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => String((r.reason as Error).message));
      expect(errors.filter((m) => /deadlock/i.test(m))).toEqual([]);
      // Round 16 (#2): p3 answered FIRST sees only [p2, p3] — ₪1,200 of lines under its printed
      // ₪1,600 (page 1 not yet joined): refused (group_lines_short), never a deadlock. Once
      // p2's answer has joined page 1, the same answer goes through.
      expect(results[0]!.status).toBe('fulfilled');
      if (results[1]!.status === 'rejected') {
        expect(String((results[1].reason as Error).message)).toBe('group_lines_short');
        // the refused attempt left no mark of its own: only p2's answer (p1 → p2)
        expect((await rawOf(p3!)).paidWith ?? null).toBeNull();
        expect((await rawOf(p3!)).carrierOf).toBeUndefined();
        await answer(p3!, p3!, { acceptShortTotal: true });
      }
      const marks = await Promise.all([p1, p2, p3!].map(async (id) => (await rawOf(id)).paidWith ?? null));
      expect(marks.filter((m) => m === null)).toHaveLength(1);
    }
  });
});

describe('round 14 · "checked together": re-read carriers, chains, hand-typed pages, real partial pages, RLS restores, gone members, exports', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({ db: ownerDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } as AppContext);
  const docOf = async (invoiceId: string) => (await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, invoiceId)))[0]!;
  const rawOf = async (invoiceId: string) => {
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, invoiceId));
    return ((inv?.ocrPayload as { raw?: Record<string, unknown> } | null)?.raw ?? {}) as Record<string, unknown>;
  };
  const statusOf = async (invoiceId: string) => (await ownerDb.select().from(invoices).where(eq(invoices.id, invoiceId)))[0]?.status;
  const answer = async (page: string, payable: string, extra: { acceptShortTotal?: boolean; withInvoiceId?: string } = {}) =>
    owner().ingest.resolvePageFlag({ documentId: (await docOf(page)).id, action: 'checked_together', payableInvoiceId: payable, ...extra });
  const undo = async (page: string) => owner().ingest.resolvePageFlag({ documentId: (await docOf(page)).id, action: 'undo_checked_together' });
  const chain = async (tag: string, number: string, n = 2) => {
    const ids = await pages(n, tag);
    const p1 = ids[0]!;
    await ocr(p1, { ...ACME, invoiceNumber: number, lines: [{ qty: '1', total: '400.00', desc: 'עגבניות שרי ארגז' }] });
    const [r1] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1, grId: A.grId, overallStatus: 'clean' }).returning();
    for (const [k, id] of ids.slice(1).entries()) {
      const total = String(400 + 600 * (k + 1));
      await ocr(id, { ...NOHEAD, lines: [{ qty: '1', total: '600.00', desc: `מלפפונים ארגז ${k}` }], totalExclVat: `${total}.00`, totalInclVat: `${total}.00` });
    }
    return { p1, p2: ids[1]!, p3: ids[2] ?? null, r1: r1! };
  };

  it('N5: a continuation the OCR parked "parsed" only for its page-level checks is answerable — and the carrier goes to the matcher', async () => {
    const { p1, p2 } = await chain('r14n5', 'A-1405');
    expect(await statusOf(p2)).toBe('parsed');
    await answer(p2, p2);
    expect((await rawOf(p1)).paidWith).toEqual({ invoiceId: p2 });
    expect(await statusOf(p2)).toBe('matched');
    // …while a review reason beyond the page-level ones still holds the group
    const { p2: q2 } = await chain('r14n5b', 'A-1406');
    await ownerDb
      .update(invoices)
      .set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,reviewReasons}', '["missing_invoice_number","supplier_id_mismatch"]'::jsonb, true)` })
      .where(eq(invoices.id, q2));
    await expect(answer(q2, q2)).rejects.toMatchObject({ message: 'member_on_hold' });
  });

  it('N4: a failed read whose lines a person typed AND linked is no longer held', async () => {
    const { p1, p2 } = await chain('r14n4', 'A-1404');
    await ownerDb
      .update(invoices)
      .set({ ocrPayload: sql`jsonb_set(jsonb_set(${invoices.ocrPayload}, '{raw,ocrFailed}', 'true'::jsonb, true), '{raw,manualLines}', 'true'::jsonb, true)` })
      .where(eq(invoices.id, p1));
    await ownerDb.update(invoiceLines).set({ productId: A.productId }).where(eq(invoiceLines.invoiceId, p1));
    await answer(p2, p2);
    expect((await rawOf(p1)).paidWith).toEqual({ invoiceId: p2 });
  });

  it('N1: an undo while the carrier is being read again is refused (reocr_pending) — its ₪ never vanishes', async () => {
    const { p1, p2 } = await chain('r14n1', 'A-1401');
    await answer(p2, p2);
    await withRestaurant(appDb, A.restaurantId, (tx) => reopenForOcr(tx, A.restaurantId, p2));
    expect(await statusOf(p2)).toBe('ocr_pending');
    await expect(undo(p2)).rejects.toMatchObject({ message: 'reocr_pending' });
    expect(await statusOf(p2)).toBe('ocr_pending');
    expect((await rawOf(p1)).paidWith).toEqual({ invoiceId: p2 });
  });

  it('N2: a LIFO undo on a chain never stamps the page that stays included', async () => {
    const { p1, p2, p3 } = await chain('r14n2', 'A-1402', 3);
    await answer(p2, p2, { acceptShortTotal: true });
    await ownerDb
      .update(invoices)
      .set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,pageOf}', ${JSON.stringify({ invoiceId: p2, invoiceIds: [p2] })}::jsonb, true)` })
      .where(eq(invoices.id, p3!));
    await answer(p3!, p3!, { acceptShortTotal: true });
    await undo(p3!);
    expect((await rawOf(p1)).paidWith).toEqual({ invoiceId: p2 });
    expect((await rawOf(p1))[REMATCH_PENDING_KEY]).toBeUndefined();
  });

  it('m9: the exact restore keeps WHO decided, even on the RLS connection (other users are hidden there)', async () => {
    const { p2 } = await chain('r14m9', 'A-1409');
    // the carrier's own run, with a finding a person decided BEFORE the answer
    const [r2] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p2, grId: A.grId, overallStatus: 'minor' }).returning();
    const [f] = await ownerDb
      .insert(discrepancies)
      .values({ matchRunId: r2!.id, restaurantId: A.restaurantId, type: 'PRICE_HIGHER', severity: 'warn', resolutionStatus: 'rejected', resolvedBy: A.ownerUserId, resolvedAt: new Date(Date.now() - 3_600_000) })
      .returning();
    await answer(p2, p2);
    const doc = await docOf(p2);
    await withRestaurant(appDb, A.restaurantId, (tx) =>
      resolvePageFlag(tx, { restaurantId: A.restaurantId, documentId: doc.id, action: 'undo_checked_together', userId: A.ownerUserId }),
    );
    const [back] = await ownerDb.select().from(discrepancies).where(eq(discrepancies.id, f!.id));
    expect(back).toMatchObject({ matchRunId: r2!.id, resolvedBy: A.ownerUserId, resolutionStatus: 'rejected' });
  });

  it('m-new: an undo after a member was retired is refused (member_gone) — never an orphan run', async () => {
    const { p1, p2 } = await chain('r14mn', 'A-1407');
    await answer(p2, p1, { acceptShortTotal: true });
    // page 1 is gone since the answer (attached into another document and retired)
    await ownerDb.delete(matchRuns).where(eq(matchRuns.invoiceId, p1));
    await ownerDb.delete(invoices).where(eq(invoices.id, p1));
    await expect(undo(p2)).rejects.toMatchObject({ message: 'member_gone' });
    expect(await ownerDb.select().from(matchRuns).where(and(eq(matchRuns.restaurantId, A.restaurantId), sql`${matchRuns.invoiceId} is null`))).toHaveLength(0);
  });

  it('M5: the accounting export lists the document ONCE — as its carrier, under the number page 1 printed', async () => {
    const { p1, p2 } = await chain('r14m5', 'A-1405X');
    await answer(p2, p2);
    const day = new Date('2026-11-10T10:00:00Z');
    await ownerDb.update(invoices).set({ invoiceDate: day }).where(inArray(invoices.id, [p1, p2]));
    const rows = await fetchInvoices(ownerDb, A.restaurantId, '2026-11-01', '2026-11-30');
    const ids = rows.rows.map((r) => r.id);
    expect(ids).toContain(p2);
    expect(ids).not.toContain(p1);
    expect(rows.rows.find((r) => r.id === p2)!.invoiceNumber).toBe('A-1405X');
  });
});

describe('round 15 · "checked together": real OCR summary codes, document date, export groups', () => {
  beforeEach(() => {
    matchCalls = [];
    ocrCalls = [];
  });
  const owner = () =>
    appRouter.createCaller({ db: ownerDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } as AppContext);
  const docOf = async (invoiceId: string) => (await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, invoiceId)))[0]!;
  const rawOf = async (invoiceId: string) => {
    const [inv] = await ownerDb.select().from(invoices).where(eq(invoices.id, invoiceId));
    return ((inv?.ocrPayload as { raw?: Record<string, unknown> } | null)?.raw ?? {}) as Record<string, unknown>;
  };
  const statusOf = async (invoiceId: string) => (await ownerDb.select().from(invoices).where(eq(invoices.id, invoiceId)))[0]?.status;
  const answer = async (page: string, payable: string, extra: { acceptShortTotal?: boolean; withInvoiceId?: string } = {}) =>
    owner().ingest.resolvePageFlag({ documentId: (await docOf(page)).id, action: 'checked_together', payableInvoiceId: payable, ...extra });
  const chain = async (tag: string, number: string, n = 2, startMin = 0) => {
    const ids = await pages(n, tag, 1, startMin);
    const p1 = ids[0]!;
    await ocr(p1, { ...ACME, invoiceNumber: number, lines: [{ qty: '1', total: '400.00', desc: 'עגבניות שרי ארגז' }] });
    const [r1] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1, grId: A.grId, overallStatus: 'clean' }).returning();
    for (const [k, id] of ids.slice(1).entries()) {
      const total = String(400 + 600 * (k + 1));
      await ocr(id, { ...NOHEAD, lines: [{ qty: '1', total: '600.00', desc: `מלפפונים ארגז ${k}` }], totalExclVat: `${total}.00`, totalInclVat: `${total}.00` });
    }
    return { p1, p2: ids[1]!, p3: ids[2] ?? null, r1: r1! };
  };
  /** Park page 1 'parsed' with a real read's raw (the NOHEAD shape, overridden). */
  const parkP1 = async (p1: string, raw: Record<string, unknown>) =>
    ownerDb
      .update(invoices)
      .set({ status: 'parsed', ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw}', (${invoices.ocrPayload} -> 'raw') || ${JSON.stringify(raw)}::jsonb, true)` })
      .where(eq(invoices.id, p1));

  it('N5: a continuation exactly as the real read stores it (checks + confidence capped by the checks) is answerable', async () => {
    const { p1, p2 } = await chain('r15n5', 'A-1505');
    expect((await rawOf(p2)).reviewReasons).toEqual(['checks', 'confidence', 'missing_invoice_number', 'continues_on_another_page']);
    await answer(p2, p2);
    expect((await rawOf(p1)).paidWith).toEqual({ invoiceId: p2 });
    expect(await statusOf(p2)).toBe('matched');
  });

  it('N5: a doubtful read (the model itself under the threshold) stays member_on_hold', async () => {
    const { p1, p2 } = await chain('r15n5low', 'A-1506');
    await parkP1(p1, { ...NOHEAD.rawExtra, modelConfidence: 0.6, confidence: 0.5, reviewReasons: ['checks', 'confidence', 'continues_on_another_page'] });
    await expect(answer(p2, p2)).rejects.toMatchObject({ message: 'member_on_hold' });
    expect((await rawOf(p1)).paidWith).toBeUndefined();
  });

  it('N5: no recorded pre-cap confidence, a checks list beyond the partial codes, or "checks" with no list — each stays a hold', async () => {
    const cases: Array<Record<string, unknown>> = [
      { reviewReasons: ['checks', 'confidence', 'continues_on_another_page'], modelConfidence: null },
      { reviewReasons: ['checks'], checks: { passed: false, reasons: ['continues_on_another_page', 'supplier_id_invalid'], score: 0.5 } },
      { reviewReasons: ['checks', 'continues_on_another_page'], checks: null },
      { reviewReasons: ['lowLines', 'continues_on_another_page'] },
    ];
    for (const [k, raw] of cases.entries()) {
      const { p1, p2 } = await chain(`r15n5c${k}`, `A-157${k}`);
      await parkP1(p1, { ...NOHEAD.rawExtra, ...raw });
      await expect(answer(p2, p2)).rejects.toMatchObject({ message: 'member_on_hold' });
    }
  });

  const NOV = ['2026-11-01', '2026-11-30'] as const;
  const day = new Date('2026-11-10T10:00:00Z');

  it('M5: an UNDATED carrier takes its page 1 date — in the period, in the file at that date, never "undated"', async () => {
    const { p1, p2 } = await chain('r15m5d', 'A-1515');
    await answer(p2, p2);
    await ownerDb.update(invoices).set({ invoiceDate: day }).where(eq(invoices.id, p1));
    await ownerDb.update(invoices).set({ invoiceDate: null }).where(eq(invoices.id, p2));
    const { rows, undatedCount } = await fetchInvoices(ownerDb, A.restaurantId, ...NOV);
    const row = rows.find((r) => r.id === p2);
    expect(row).toBeDefined();
    expect((row!.invoiceDate as Date).toISOString()).toBe(day.toISOString());
    expect(row!.invoiceNumber).toBe('A-1515');
    expect(rows.map((r) => r.id)).not.toContain(p1);
    const preview = await computeExportPreview(ownerDb, A.restaurantId, ...NOV);
    const undated = preview.excluded.find((g) => g.reason === 'undated');
    expect(undated?.invoiceIds ?? []).not.toContain(p2);
    expect(undatedCount).toBe(undated?.count ?? 0);
  });

  it('M5: an included page is in no preview group and no undated count (the file\'s own rule)', async () => {
    const { p1, p2 } = await chain('r15m5g', 'A-1516');
    await answer(p2, p2);
    // both undated, created now (in the current month): only the carrier is "undated"
    await ownerDb.update(invoices).set({ invoiceDate: null }).where(inArray(invoices.id, [p1, p2]));
    // The whole month, to its real last day, in the restaurant's zone: the export counts its days there.
    const ym = restaurantMonthKey();
    const lastDay = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0)).getUTCDate();
    const month = [`${ym}-01`, `${ym}-${lastDay}`] as const;
    const before = await computeExportPreview(ownerDb, A.restaurantId, ...month);
    const ids = (r: string) => before.excluded.find((g) => g.reason === r)?.invoiceIds ?? [];
    expect(ids('undated')).toContain(p2);
    expect(ids('undated')).not.toContain(p1);
    // the included page parked for review, or stamped a duplicate: still in no group
    await ownerDb.update(invoices).set({ status: 'parsed' }).where(eq(invoices.id, p1));
    const after = await computeExportPreview(ownerDb, A.restaurantId, ...month);
    for (const g of after.excluded) expect(g.invoiceIds).not.toContain(p1);
  });

  it('M5 (a): pages printing two different numbers are refused (numbers_differ); the carrier\'s own number (a person\'s correction) wins', async () => {
    const { p1: q1, p2: q2 } = await chain('r15m5n2', 'A-1518');
    await answer(q2, q2);
    await ownerDb.update(invoices).set({ invoiceDate: day }).where(inArray(invoices.id, [q1, q2]));
    // a continuation carrier prints no number: the file carries page 1's
    expect((await fetchInvoices(ownerDb, A.restaurantId, ...NOV)).rows.find((r) => r.id === q2)!.invoiceNumber).toBe('A-1518');
    // round 16 #5: a person corrects the carrier's number — the file carries the correction
    await ownerDb.update(invoices).set({ invoiceNumber: 'A-1518-C' }).where(eq(invoices.id, q2));
    expect((await fetchInvoices(ownerDb, A.restaurantId, ...NOV)).rows.find((r) => r.id === q2)!.invoiceNumber).toBe('A-1518-C');
    const { p2 } = await chain('r15m5n', 'A-1517');
    await ownerDb.update(invoices).set({ invoiceNumber: 'B-77' }).where(eq(invoices.id, p2));
    await expect(answer(p2, p2)).rejects.toMatchObject({ message: 'numbers_differ' });
    expect((await rawOf(p2)).carrierOf).toBeUndefined();
  });

  it('round 16 #4: numbers_differ compares numbers as settle does — spacing, dashes, case and leading zeros are one number', async () => {
    for (const [k, [a, b]] of ([['B-100', 'B 100'], ['B-200', 'B-0200'], ['INV7781', 'inv7781']] as const).entries()) {
      const { p1, p2 } = await chain(`r16n4-${k}`, a, 2, 600 + k * 240); // its own arrival window
      await ownerDb.update(invoices).set({ invoiceNumber: b }).where(eq(invoices.id, p2));
      await answer(p2, p2);
      expect((await rawOf(p1)).paidWith).toEqual({ invoiceId: p2 });
    }
    const { p2 } = await chain('r16n4-diff', 'B-300', 2, 600 + 3 * 240);
    await ownerDb.update(invoices).set({ invoiceNumber: 'B-301' }).where(eq(invoices.id, p2));
    await expect(answer(p2, p2)).rejects.toMatchObject({ message: 'numbers_differ' });
  });

  it('M5 (b): a carrier accepted as short of its pages is named in the preview (shortTotal)', async () => {
    const { p1, p2 } = await chain('r15m5s', 'A-1519');
    await answer(p2, p1, { acceptShortTotal: true }); // page 1 (₪400) carries ₪1,000 of lines
    await ownerDb.update(invoices).set({ invoiceDate: day, totalExclVat: '400.00', totalInclVat: '472.00' }).where(eq(invoices.id, p1));
    const preview = await computeExportPreview(ownerDb, A.restaurantId, ...NOV);
    expect(preview.shortTotal.invoiceIds).toContain(p1);
    const { p1: f1, p2: f2 } = await chain('r15m5s2', 'A-1520');
    await answer(f2, f2); // the last page prints the whole document: covered
    await ownerDb.update(invoices).set({ invoiceDate: day }).where(inArray(invoices.id, [f1, f2]));
    expect((await computeExportPreview(ownerDb, A.restaurantId, ...NOV)).shortTotal.invoiceIds).not.toContain(f2);
  });

  it('round 15: a manual re-match of a carrier waits while one of its pages is held (read again, or parked) — the earlier run kept', async () => {
    const { p1, p2 } = await chain('r15rr', 'A-1525');
    await answer(p2, p2);
    const [kept] = await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p2, grId: A.grId, overallStatus: 'clean' }).returning();
    await ownerDb.update(invoiceLines).set({ productId: A.productId }).where(inArray(invoiceLines.invoiceId, [p1, p2]));
    for (const status of ['ocr_pending', 'parsed'] as const) {
      await ownerDb.update(invoices).set({ status }).where(eq(invoices.id, p1));
      if (status === 'parsed') await parkP1(p1, { reviewReasons: ['supplier_id_mismatch'] });
      await expect(owner().match.runForInvoice({ invoiceId: p2 })).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
        cause: { appCode: 'invoice.pageQuestionOpen' },
      });
      expect((await ownerDb.select().from(matchRuns).where(eq(matchRuns.invoiceId, p2))).map((r) => r.id)).toEqual([kept!.id]);
    }
  });

  /** Park the carrier 'parsed' with the OCR's own-totals code and its printed totals. */
  const parkCarrier = async (id: string, t: { excl: string; vat: string; incl: string }, code: string | null) => {
    await ownerDb
      .update(invoices)
      .set({
        status: 'parsed',
        totalExclVat: t.excl,
        vatAmount: t.vat,
        totalInclVat: t.incl,
        ocrPayload: sql`jsonb_set(jsonb_set(${invoices.ocrPayload}, '{raw,reviewReasons}', ${JSON.stringify(['checks', 'confidence', 'missing_invoice_number', 'continues_on_another_page', ...(code ? [code] : [])])}::jsonb, true),
                         '{raw,checks}', ${JSON.stringify({ passed: false, reasons: ['missing_invoice_number', 'continues_on_another_page', ...(code ? [code] : [])], score: 0.5 })}::jsonb, true)`,
      })
      .where(eq(invoices.id, id));
  };

  it('round 16 #1 / round 17: a payable whose printed totals don\'t add up NOW is refused (carrier_totals_unreconciled); the OCR\'s codes never decide', async () => {
    // total 1180 read as 1280: excl + VAT ≠ total → refused, even when accepting a short total
    const { p1: t1, p2: t2 } = await chain('r16n1t', 'A-1612', 2, 1700);
    await parkCarrier(t2, { excl: '1000.00', vat: '180.00', incl: '1280.00' }, 'total_mismatch');
    await expect(answer(t2, t2)).rejects.toMatchObject({ message: 'carrier_totals_unreconciled' });
    await expect(answer(t2, t2, { acceptShortTotal: true })).rejects.toMatchObject({ message: 'carrier_totals_unreconciled' });
    expect((await rawOf(t1)).paidWith).toBeUndefined();
    // a person corrects the header: answered (the OCR's stale 'total_mismatch' code doesn't decide)
    await ownerDb.update(invoices).set({ totalInclVat: '1180.00' }).where(eq(invoices.id, t2));
    await answer(t2, t2);
    expect((await rawOf(t1)).paidWith).toEqual({ invoiceId: t2 });
    // control: totals that add up — answered, released to the matcher
    const { p1: c1, p2: c2 } = await chain('r16n1c', 'A-1613', 2, 1800);
    await parkCarrier(c2, { excl: '1000.00', vat: '180.00', incl: '1180.00' }, null);
    await answer(c2, c2);
    expect((await rawOf(c1)).paidWith).toEqual({ invoiceId: c2 });
    expect(await statusOf(c2)).toBe('matched');
  });

  it('round 17 #1: a deposit printed AFTER VAT (marked "not a product") reconciles the payable\'s total — answered', async () => {
    const { p1, p2 } = await chain('r17n1d', 'A-1711', 2, 2700);
    const [dep] = await ownerDb
      .insert(invoiceLines)
      .values({ invoiceId: p2, rawDescription: 'פיקדון בקבוקים', qtyBilled: '1', unit: 'unit', unitPriceBilled: '20.00', lineTotal: '20.00' })
      .returning({ id: invoiceLines.id });
    await parkCarrier(p2, { excl: '1000.00', vat: '180.00', incl: '1200.00' }, 'total_mismatch'); // 1000 + 180 + 20 deposit = 1200
    await ownerDb.update(invoices).set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{chargeLineIds}', ${JSON.stringify([dep!.id])}::jsonb, true)` }).where(eq(invoices.id, p2));
    // the deposit sits in the lines (1,020 > the printed 1,000 before VAT): covered only by saying so — as the engine sees it
    await answer(p2, p2, { acceptShortTotal: true });
    expect((await rawOf(p1)).paidWith).toEqual({ invoiceId: p2 });
  });

  it('round 17 #1 (ii): a dateless carrier printing the pre-2025 17% VAT (OCR assumed 18%: vat_mismatch) is answerable — the engine judges the VAT', async () => {
    const { p1, p2 } = await chain('r17n1v', 'A-1712', 2, 2800);
    await ownerDb.update(invoices).set({ invoiceDate: new Date('2024-11-10T10:00:00Z') }).where(eq(invoices.id, p1));
    await parkCarrier(p2, { excl: '1000.00', vat: '170.00', incl: '1170.00' }, 'vat_mismatch');
    await ownerDb.update(invoices).set({ invoiceDate: null }).where(eq(invoices.id, p2));
    await answer(p2, p2);
    expect((await rawOf(p1)).paidWith).toEqual({ invoiceId: p2 });
    expect(await statusOf(p2)).toBe('matched');
  });

  it('round 16 #1: on a page that is NOT the payable, a VAT / total mismatch stays partial (answerable)', async () => {
    const { p1, p2 } = await chain('r16n1m', 'A-1614', 2, 1900);
    await parkP1(p1, { reviewReasons: ['checks', 'vat_mismatch', 'total_mismatch'], checks: { passed: false, reasons: ['vat_mismatch', 'total_mismatch'], score: 0.5 }, modelConfidence: 0.95 });
    await answer(p2, p2);
    expect((await rawOf(p1)).paidWith).toEqual({ invoiceId: p2 });
  });

  it('round 16 #2: lines SHORT of the printed total (under-read, dropped line) are refused (group_lines_short); over-read stays carrier_total_short', async () => {
    const { p1: u1, p2: u2 } = await chain('r16n2u', 'A-1621', 2, 2000);
    await ownerDb.update(invoiceLines).set({ lineTotal: '500.00', unitPriceBilled: '500.00' }).where(eq(invoiceLines.invoiceId, u2)); // ₪600 read as ₪500
    await expect(answer(u2, u2)).rejects.toMatchObject({ message: 'group_lines_short' });
    await expect(answer(u2, u2, { acceptShortTotal: true })).rejects.toMatchObject({ message: 'group_lines_short' });
    expect((await rawOf(u1)).paidWith).toBeUndefined();
    const { p1: d1, p2: d2 } = await chain('r16n2d', 'A-1622', 2, 2100);
    await ownerDb.delete(invoiceLines).where(eq(invoiceLines.invoiceId, d1)); // page 1's line dropped
    await expect(answer(d2, d2)).rejects.toMatchObject({ message: 'group_lines_short' });
    const { p2: o2 } = await chain('r16n2o', 'A-1623', 2, 2200);
    await ownerDb.update(invoiceLines).set({ lineTotal: '700.00', unitPriceBilled: '700.00' }).where(eq(invoiceLines.invoiceId, o2)); // over-read
    await expect(answer(o2, o2)).rejects.toMatchObject({ message: 'carrier_total_short' });
  });

  it('round 16 #3: a malformed raw.paidWith is no carrier link — the invoice is exported as itself, and nothing fails', async () => {
    const [x] = await pages(1, 'r16n3-bad', 1, 2400);
    await writeOcr(x!, { ...ACME, invoiceNumber: 'A-1631' });
    await ownerDb
      .update(invoices)
      .set({ invoiceDate: day, ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,paidWith}', '{"invoiceId":"not-a-uuid"}'::jsonb, true)` })
      .where(eq(invoices.id, x!));
    const { rows } = await fetchInvoices(ownerDb, A.restaurantId, ...NOV);
    expect(rows.map((r) => r.id)).toContain(x);
    const preview = await computeExportPreview(ownerDb, A.restaurantId, ...NOV);
    expect(preview.invoiceCount).toBe(rows.length);
  });

  it('merge with main (#392 nav badge): computePayRunPayable counts an included page\'s ₪ once, at its carrier — as payRun.list does', async () => {
    const [rest] = await ownerDb.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, A.restaurantId));
    const saved = rest!.settings as { features?: Record<string, unknown> };
    const [p1, p2] = await pages(2, 'r16pay', 1, 2600);
    await writeOcr(p1!, { ...ACME, invoiceNumber: 'A-1661', totalInclVat: '472.00' });
    await writeOcr(p2!, { ...ACME, invoiceNumber: 'A-1662', totalInclVat: '1170.00' });
    await ownerDb.update(invoices).set({ ocrPayload: { raw: { paidWith: { invoiceId: p2 } } } as never }).where(eq(invoices.id, p1!));
    let sawMonth = false;
    try {
      await ownerDb
        .update(restaurants)
        .set({ settings: { ...saved, features: { ...(saved.features ?? {}), payRun: true } } as never })
        .where(eq(restaurants.id, A.restaurantId));
      const list = (await owner().payRun.list()).totals;
      const badge = await withRestaurant(appDb, A.restaurantId, (tx) => computePayRunPayable(tx, A.restaurantId, 'owner'));
      expect({ payableIls: badge.payableIls, payableCount: badge.payableCount, heldIls: badge.heldIls, heldCount: badge.heldCount }).toEqual({
        payableIls: list.payableIls,
        payableCount: list.payableCount,
        heldIls: list.heldIls,
        heldCount: list.heldCount,
      });
      // round 18 F6: the month's derived count (chain strip) counts the included page once too
      for (const monthOffset of [0, -1] as const) {
        const month = await withRestaurant(appDb, A.restaurantId, (tx) => computePayRunMonth(tx, A.restaurantId, monthOffset, 'owner'));
        if (!month.suppliers.some((g) => g.invoices.some((i) => i.invoiceId === p1))) continue;
        expect(month.suppliers.flatMap((g) => g.invoices).find((i) => i.invoiceId === p1)!.paidWith).toBe(p2);
        const page = await owner().payRun.list({ monthOffset });
        expect(payableOfMonth(month)).toMatchObject({ heldCount: page.totals.heldCount, payableCount: page.totals.payableCount });
        sawMonth = true;
      }
      expect(sawMonth).toBe(true);
    } finally {
      await ownerDb.update(restaurants).set({ settings: saved as never }).where(eq(restaurants.id, A.restaurantId));
    }
  });

  it('round 17 (tolerance parity with one page): lines ₪0.50 short of the printed total are answerable; ₪1.50 short is refused', async () => {
    const { p1, p2 } = await chain('r17tol', 'A-1721', 2, 2900);
    await ownerDb.update(invoiceLines).set({ lineTotal: '599.50', unitPriceBilled: '599.50' }).where(eq(invoiceLines.invoiceId, p2));
    await answer(p2, p2);
    expect((await rawOf(p1)).paidWith).toEqual({ invoiceId: p2 });
    const { p2: q2 } = await chain('r17tol2', 'A-1722', 2, 3000);
    await ownerDb.update(invoiceLines).set({ lineTotal: '598.50', unitPriceBilled: '598.50' }).where(eq(invoiceLines.invoiceId, q2));
    await expect(answer(q2, q2)).rejects.toMatchObject({ message: 'group_lines_short' });
  });

  it('round 17 (MINOR): a 3-page document answered on its LAST page first — the open middle page joins; the dialog never offers a refused payable; undo is exact', async () => {
    const ids = await pages(3, 'r17sib', 1, 3100);
    const [p1, p2, p3] = ids as [string, string, string];
    await ocr(p1, { ...ACME, invoiceNumber: 'A-7001', lines: [{ qty: '1', total: '400.00', desc: 'עגבניות שרי ארגז' }] });
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1, grId: A.grId, overallStatus: 'clean' });
    await ocr(p2, { ...NOHEAD, lines: [{ qty: '1', total: '600.00', desc: 'מלפפונים ארגז' }] }); // continues, no totals
    await ocr(p3, { ...NOHEAD, lines: [{ qty: '1', total: '300.00', desc: 'פלפלים ארגז' }], totalExclVat: '1300.00', totalInclVat: '1534.00' });
    // settle names page 1 as the head of BOTH continuations
    expect(((await rawOf(p2)).pageOf as { invoiceId: string }).invoiceId).toBe(p1);
    expect(((await rawOf(p3)).pageOf as { invoiceId: string }).invoiceId).toBe(p1);
    // the dialog: p3 covers the whole document once its open sibling joins — offered, never "short"
    const q = await owner().ingest.pageQuestionOf({ invoiceId: p3 });
    expect(q!.linesShort[p1]![p3]).toBe(false);
    expect(q!.coverage[p1]![p3]).toBe(true);
    await answer(p3, p3);
    expect((await rawOf(p1)).paidWith).toEqual({ invoiceId: p3 });
    expect((await rawOf(p2)).paidWith).toEqual({ invoiceId: p3 });
    expect([...((await rawOf(p3)).carrierOf as string[])].sort()).toEqual([p1, p2].sort());
    // p2's own question stays open in the inbox (its own answer), the undo puts everything back
    await owner().ingest.resolvePageFlag({ documentId: (await docOf(p3)).id, action: 'undo_checked_together' });
    expect((await rawOf(p1)).paidWith).toBeUndefined();
    expect((await rawOf(p2)).paidWith).toBeUndefined();
    expect((await rawOf(p3)).carrierOf).toBeUndefined();
  });

  /** The natural 3-page path: p1 A-x ₪400 (+run); p2 ₪600 continues, no totals; p3 ₪300 prints 1300/1534. */
  const threePages = async (tag: string, number: string, start: number) => {
    const [p1, p2, p3] = (await pages(3, tag, 1, start)) as [string, string, string];
    await ocr(p1, { ...ACME, invoiceNumber: number, lines: [{ qty: '1', total: '400.00', desc: 'עגבניות שרי ארגז' }] });
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1, grId: A.grId, overallStatus: 'clean' });
    await ocr(p2, { ...NOHEAD, lines: [{ qty: '1', total: '600.00', desc: 'מלפפונים ארגז' }] });
    await ocr(p3, { ...NOHEAD, lines: [{ qty: '1', total: '300.00', desc: 'פלפלים ארגז' }], totalExclVat: '1300.00', totalInclVat: '1534.00' });
    expect(((await rawOf(p2)).pageOf as { invoiceId: string }).invoiceId).toBe(p1);
    expect(((await rawOf(p3)).pageOf as { invoiceId: string }).invoiceId).toBe(p1);
    return { p1, p2, p3 };
  };

  it('round 18 F1: a page of ANOTHER document recorded with the same head never joins — refused group_lines_short, also when accepting a short total', async () => {
    // document B: b1 B-9002 ₪300 (+run), b2 ₪100 (₪200 misread), printing 500
    const [b1, b2] = (await pages(2, 'r18f1b', 1, 3300)) as [string, string];
    await ocr(b1, { ...ACME, invoiceNumber: 'B-9002', lines: [{ qty: '1', total: '300.00', desc: 'גבינה' }] });
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: b1, grId: A.grId, overallStatus: 'clean' });
    await ocr(b2, { ...NOHEAD, lines: [{ qty: '1', total: '100.00', desc: 'חלב' }], totalExclVat: '500.00', totalInclVat: '590.00' });
    // document A's continuation pages, interleaved: settle recorded them under b1 too
    const [a2, a3] = (await pages(2, 'r18f1a', 1, 3303)) as [string, string];
    await writeOcr(a2, { ...NOHEAD, lines: [{ qty: '1', total: '600.00', desc: 'מלפפונים' }] });
    await writeOcr(a3, { ...NOHEAD, lines: [{ qty: '1', total: '300.00', desc: 'פלפלים' }], totalExclVat: '1300.00', totalInclVat: '1534.00' });
    for (const id of [a2, a3]) {
      await ownerDb.update(invoices).set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,pageOf}', ${JSON.stringify({ invoiceId: b1, invoiceIds: [b1] })}::jsonb, true)` }).where(eq(invoices.id, id));
      await ownerDb.update(ingestDocuments).set({ error: 'page_not_merged' }).where(eq(ingestDocuments.invoiceId, id));
    }
    const q = await owner().ingest.pageQuestionOf({ invoiceId: b2 });
    expect(q!.linesShort[b1]![b2]).toBe(true); // the dialog never offers b2 as covered by A's pages
    await expect(answer(b2, b2)).rejects.toMatchObject({ message: 'group_lines_short' });
    await expect(answer(b2, b2, { acceptShortTotal: true })).rejects.toMatchObject({ message: 'group_lines_short' });
    for (const id of [a2, a3]) expect((await rawOf(id)).paidWith).toBeUndefined();
  });

  it('round 18 F3: a sibling page that joined is answered WITH the answer — its question closes ("separate" on it is refused), and the undo from EITHER page reopens both', async () => {
    const { p1, p2, p3 } = await threePages('r18f3', 'A-7801', 3400);
    const [flag2, flag3] = [(await docOf(p2)).error, (await docOf(p3)).error];
    await answer(p3, p3);
    expect((await docOf(p2)).error).toBe('page_checked_together');
    await expect(owner().ingest.resolvePageFlag({ documentId: (await docOf(p2)).id, action: 'separate' })).rejects.toMatchObject({ message: 'not_flagged' });
    expect((await rawOf(p2)).paidWith).toEqual({ invoiceId: p3 });
    // undo from the sibling's own page: the whole answer comes back
    await owner().ingest.resolvePageFlag({ documentId: (await docOf(p2)).id, action: 'undo_checked_together' });
    expect((await docOf(p2)).error).toBe(flag2); // each page's own prior question, exactly
    expect((await docOf(p3)).error).toBe(flag3);
    for (const id of [p1, p2]) expect((await rawOf(id)).paidWith).toBeUndefined();
    expect((await rawOf(p3)).carrierOf).toBeUndefined();
    // round 19 (D): the pages the undo re-opens wait for their questions — no re-match stamp left on them
    expect((await rawOf(p3)).groupRematchPending).toBeUndefined();
    expect((await rawOf(p2)).groupRematchPending).toBeUndefined();
  });

  it('round 18 F4: a charge line INSIDE the subtotal never explains a misread total — refused carrier_totals_unreconciled', async () => {
    const { p1, p2 } = await chain('r18f4', 'A-1841', 2, 3500);
    await ownerDb.update(invoiceLines).set({ lineTotal: '500.00', unitPriceBilled: '500.00' }).where(eq(invoiceLines.invoiceId, p2));
    const [misc] = await ownerDb
      .insert(invoiceLines)
      .values({ invoiceId: p2, rawDescription: 'ירקות שונים', qtyBilled: '1', unit: 'unit', unitPriceBilled: '100.00', lineTotal: '100.00' })
      .returning({ id: invoiceLines.id });
    await parkCarrier(p2, { excl: '1000.00', vat: '180.00', incl: '1280.00' }, 'total_mismatch'); // the real total is 1180
    await ownerDb.update(invoices).set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{chargeLineIds}', ${JSON.stringify([misc!.id])}::jsonb, true)` }).where(eq(invoices.id, p2));
    await expect(answer(p2, p2)).rejects.toMatchObject({ message: 'carrier_totals_unreconciled' });
    await expect(answer(p2, p2, { acceptShortTotal: true })).rejects.toMatchObject({ message: 'carrier_totals_unreconciled' });
    expect((await rawOf(p1)).paidWith).toBeUndefined();
  });

  it('round 18 F7: openSiblingPages never pulls in a page the person SEPARATED, one included elsewhere, another supplier\'s, or a held one', async () => {
    const cases: Array<[string, (p2: string) => Promise<void>]> = [
      ['separated', async (p2) => void (await owner().ingest.resolvePageFlag({ documentId: (await docOf(p2)).id, action: 'separate' }))],
      ['included elsewhere', async (p2) => {
        const [x] = await pages(1, `r18f7-x-${p2.slice(0, 4)}`, 1, 9000);
        await writeOcr(x!, { ...ACME, invoiceNumber: 'X-1' });
        // no lines of its own: were p2 pulled in (with X through its link), the group would still
        // be covered exactly — only the filter keeps it out
        await ownerDb.delete(invoiceLines).where(eq(invoiceLines.invoiceId, x!));
        await ownerDb.update(invoices).set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,paidWith}', ${JSON.stringify({ invoiceId: x })}::jsonb, true)` }).where(eq(invoices.id, p2));
      }],
      ['another supplier', async (p2) => {
        const [o] = await ownerDb.insert(suppliers).values({ restaurantId: A.restaurantId, name: `ספק אחר ${p2.slice(0, 6)}` }).returning({ id: suppliers.id });
        await ownerDb.update(invoices).set({ supplierId: o!.id }).where(eq(invoices.id, p2));
      }],
      ['held', async (p2) => {
        await ownerDb.update(invoices).set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,reviewReasons}', '["supplier_id_mismatch"]'::jsonb, true)` }).where(eq(invoices.id, p2));
      }],
    ];
    for (const [k, [label, apply]] of cases.entries()) {
      const { p2, p3 } = await threePages(`r18f7-${k}`, `A-187${k}`, 3600 + k * 240);
      await apply(p2);
      await expect(answer(p3, p3), label).rejects.toMatchObject({ message: 'group_lines_short' });
      const paid = (await rawOf(p2)).paidWith as { invoiceId?: string } | undefined;
      expect(paid?.invoiceId === p3, label).toBe(false);
    }
  });

  it('round 19 C: answers and undos racing on pages of ONE document never deadlock (one lock order: the restaurant\'s, then the document row)', async () => {
    const undoOf = async (page: string) => owner().ingest.resolvePageFlag({ documentId: (await docOf(page)).id, action: 'undo_checked_together' });
    const failures = (rs: PromiseSettledResult<unknown>[]) =>
      rs
        .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        .map((r) => ({ code: (r.reason as { code?: string }).code, message: String((r.reason as Error).message) }))
        .filter((e) => e.code === 'INTERNAL_SERVER_ERROR' || /deadlock|40P01/i.test(e.message));
    for (let k = 0; k < 4; k++) {
      const { p2, p3 } = await threePages(`r19c-${k}`, `A-19${k}0`, 4000 + k * 240);
      // the carrier page closes p2's question (its document row) while p2's own answer holds it
      const docs = await Promise.all([docOf(p2), docOf(p3)]);
      const answered = await Promise.allSettled([
        owner().ingest.resolvePageFlag({ documentId: docs[1].id, action: 'checked_together', payableInvoiceId: p3 }),
        owner().ingest.resolvePageFlag({ documentId: docs[0].id, action: 'checked_together', payableInvoiceId: p2, acceptShortTotal: true }),
      ]);
      expect(failures(answered), `answers ${k}`).toEqual([]);
      expect(answered.some((r) => r.status === 'fulfilled'), `answers ${k}`).toBe(true); // round 20 (H2): never vacuous
      // the undo re-opens p2's question while an undo from p2's own page holds its row
      const undone = await Promise.allSettled([undoOf(p3), undoOf(p2)]);
      expect(failures(undone), `undos ${k}`).toEqual([]);
      expect(undone.some((r) => r.status === 'fulfilled'), `undos ${k}`).toBe(true);
    }
  });

  it('round 20 (G): the page-question rule is false — never NULL — for a run with no invoice', async () => {
    const [p1, p2] = (await pages(2, 'r20g', 1, 5000)) as [string, string];
    await ocr(p1, { ...ACME, invoiceNumber: 'A-2001' });
    await ownerDb.insert(matchRuns).values({ restaurantId: A.restaurantId, invoiceId: p1, grId: A.grId, overallStatus: 'clean' });
    await ocr(p2, { ...NOHEAD }); // an open page-one question: the heads set is not empty
    const [r] = (await ownerDb.execute(sql`select ${openPageQuestionSql(A.restaurantId, sql`null::uuid`)} as q`)) as unknown as Array<{ q: boolean | null }>;
    expect(r!.q).toBe(false);
  });
});


describe('round 15 #5 · the FK-violation test reads a wrapped cause too', () => {
  it('23503 on the error or on its cause; anything else is not', async () => {
    const { isForeignKeyViolation } = await import('../documents/resolve');
    expect(isForeignKeyViolation({ code: '23503' })).toBe(true);
    expect(isForeignKeyViolation(Object.assign(new Error('Failed query'), { cause: { code: '23503' } }))).toBe(true);
    expect(isForeignKeyViolation({ code: '23505' })).toBe(false);
    expect(isForeignKeyViolation({ cause: { code: '42P01' } })).toBe(false);
    expect(isForeignKeyViolation(null)).toBe(false);
  });
});

describe('AU-02 · pages that both print the ח״פ and the number of a supplier nobody linked yet', () => {
  const PRINTED = '514778125';
  let acme: string;
  beforeEach(async () => {
    matchCalls = [];
    ocrCalls = [];
    // the sender is known, its supplier is not: every page is read with no supplier
    await ownerDb.update(ingestSenders).set({ supplierId: null }).where(eq(ingestSenders.restaurantId, A.restaurantId));
    acme = (await ownerDb.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ירקות השדה', businessId: PRINTED }).returning())[0]!.id;
  });
  const owner = () =>
    appRouter.createCaller({ db: ownerDb, session: { userId: A.ownerUserId, restaurantId: A.restaurantId, role: 'owner' } } as AppContext);
  const docOf = async (invoiceId: string) => (await ownerDb.select().from(ingestDocuments).where(eq(ingestDocuments.invoiceId, invoiceId)))[0]!;
  const row = async (id: string) => (await ownerDb.select().from(invoices).where(eq(invoices.id, id)))[0]!;
  const rawOf = async (id: string) => ((await row(id)).ocrPayload as { raw: Record<string, unknown> }).raw;
  const link = (invoiceId: string, supplierId = acme) =>
    owner().ingest.setInvoiceSupplier({ invoiceId, supplierId, expectedSupplierId: null, clientMutationId: randomUUID() });
  const answer = async (page: string, payable: string) =>
    owner().ingest.resolvePageFlag({ documentId: (await docOf(page)).id, action: 'checked_together', payableInvoiceId: payable, acceptShortTotal: true });
  /** One e-mail, two pages, both read with no supplier; page 1 prints the document's total, page 2 its own subtotal, so settle asks. */
  const twoPages = async (number: string, suggestedForP2 = acme) => {
    const out = await send(ch.email, mail([1, 2].map((n) => ({ name: `${number}-${n}.jpg`, bytes: jpegBytes(`${number}-${n}`, 40_000) }))), at(0));
    const [p1, p2] = (await docsOf((out as { messageId: string }).messageId)).map((d) => d.invoiceId!);
    const head = (supplierId: string): OcrHead => ({
      supplierName: 'ירקות השדה', businessId: PRINTED, invoiceNumber: number, status: 'parsed',
      reviewReasons: ['supplier_suggested'], rawExtra: { supplierSuggestion: { supplierId, basis: 'business_id', printed: PRINTED } },
    });
    const product = { productId: A.productId };
    await writeOcr(p1!, { ...head(acme), lines: [{ qty: '1', total: '400.00', desc: 'עגבניות שרי ארגז' }], totalExclVat: '1000.00', totalInclVat: '1170.00' });
    await writeOcr(p2!, { ...head(suggestedForP2), lines: [{ qty: '1', total: '600.00', desc: 'מלפפונים ארגז' }], totalExclVat: '600.00' });
    await ownerDb.update(invoiceLines).set(product).where(inArray(invoiceLines.invoiceId, [p1!, p2!]));
    await settle(p1!);
    await settle(p2!);
    expect((await docOf(p2!)).error).toMatch(/^page_(merge_blocked|not_merged)$/);
    return { p1: p1!, p2: p2! };
  };

  it('page 1 linked, page 2 has the same number there: it joins page 1; then it asks nothing and cannot be linked', async () => {
    const { p1, p2 } = await twoPages('AU-2001');
    // nobody linked the document yet: it waits, whichever page is picked
    await expect(answer(p2, p1)).rejects.toMatchObject({ message: 'member_on_hold' });
    expect(await link(p1)).toMatchObject({ linked: true });
    expect(await link(p2)).toMatchObject({ linked: false, duplicateOf: { invoiceId: p1 } });
    await answer(p2, p1);
    expect((await rawOf(p2)).paidWith).toEqual({ invoiceId: p1 });
    expect((await row(p1)).status).toBe('matched');

    expect(await owner().ingest.supplierSuggestionOf({ invoiceId: p2 })).toBeNull();
    const before = await row(p2);
    await expect(link(p2)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(link(p2, A.supplierId)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await row(p2)).toEqual(before);
  });

  it('a page that suggests ANOTHER supplier stays a hold', async () => {
    const { p1, p2 } = await twoPages('AU-2002', A.supplierId);
    await link(p1);
    await expect(answer(p2, p1)).rejects.toMatchObject({ message: 'member_on_hold' });
  });

  it.each(['supplier_suggested', 'supplier_unknown'])('the paying page with no supplier still waits (%s), also when the other page has one', async (reason) => {
    const { p1, p2 } = await twoPages('AU-2003');
    await ownerDb
      .update(invoices)
      .set({ ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,reviewReasons}', ${JSON.stringify([reason])}::jsonb)` })
      .where(eq(invoices.id, p1));
    expect(await link(p2)).toMatchObject({ linked: true });
    await expect(answer(p2, p1)).rejects.toMatchObject({ message: 'member_on_hold' });
    expect((await row(p1)).status).toBe('parsed');
  });
});
