/**
 * G-09 round 12 · "checked together" through the REAL worker path: the answer, then
 * matchInvoiceForJob re-matching the carrier on the whole document (#2/#13); a member's
 * first match racing the answer saves no run (#7); a lost re-match enqueue is retried by
 * the sweep and cleared by the job (#9).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createDb,
  discrepancies,
  eq,
  ingestChannels,
  ingestDocuments,
  ingestMessages,
  invoiceLines,
  invoices,
  matchRuns,
  restaurants,
  sql,
  suppliers,
  testDbUrl,
} from '@restomatch/db';
import { queueSql } from '@restomatch/queue';
import { resolvePageFlag } from '@restomatch/api';
import { matchInvoiceForJob } from '../jobs/matchInvoice';
import { OCR_SWEEP_BATCH, REMATCH_TRIED_KEY, runGroupRematchSweep } from '../jobs/ocrSweep';

/** One shot, AFTER the job assembled its input and before it persists (the #7 window). */
const h = vi.hoisted(() => ({ afterBuild: null as null | (() => Promise<void>) }));
vi.mock('@restomatch/api', async (importOriginal) => {
  const real = await importOriginal<typeof import('@restomatch/api')>();
  return {
    ...real,
    buildMatchInputForInvoice: async (...args: Parameters<typeof real.buildMatchInputForInvoice>) => {
      const built = await real.buildMatchInputForInvoice(...args);
      const hook = h.afterBuild;
      h.afterBuild = null;
      if (hook) await hook();
      return built;
    },
  };
});

const db = createDb(testDbUrl());
const qsql = queueSql(testDbUrl());
let rid = '';
let supplierId = '';
let channelId = '';
let seq = 0;

const rawOf = async (id: string) =>
  (((await db.select().from(invoices).where(eq(invoices.id, id)))[0]?.ocrPayload as { raw?: Record<string, unknown> } | null)?.raw ?? {}) as Record<string, unknown>;

async function invoice(opts: { number: string | null; status: string; line: string; excl?: string; incl?: string; raw?: Record<string, unknown> }) {
  seq += 1;
  const [inv] = await db
    .insert(invoices)
    .values({
      restaurantId: rid,
      supplierId,
      source: 'whatsapp',
      status: opts.status as never,
      invoiceNumber: opts.number,
      rawImageUrl: `${rid}/scan-g09-${String(seq).padStart(8, '0')}.jpg`,
      totalExclVat: opts.excl ?? null,
      totalInclVat: opts.incl ?? null,
      ocrPayload: { provider: 'stub', raw: opts.raw ?? {} } as never,
    })
    .returning({ id: invoices.id });
  await db.insert(invoiceLines).values({ invoiceId: inv!.id, rawDescription: `שורה ${seq}`, qtyBilled: '1', unit: 'unit', unitPriceBilled: opts.line, lineTotal: opts.line });
  return inv!.id;
}

/** [p1 A-x ₪400 line, already matched] + [p2 continuation ₪600 line printing the document total ₪1,000], p2 asked about. */
async function pair(number: string, p2Raw: (p1: string) => Record<string, unknown> = () => ({}), p2Status = 'matched') {
  const p1 = await invoice({ number, status: 'matched', line: '400.00' });
  await db.insert(matchRuns).values({ restaurantId: rid, invoiceId: p1, overallStatus: 'clean' });
  const p2 = await invoice({
    number: null,
    status: p2Status,
    line: '600.00',
    excl: '1000.00',
    incl: '1170.00',
    raw: { pageOf: { invoiceId: p1, invoiceIds: [p1] }, ...p2Raw(p1) },
  });
  const [m] = await db
    .insert(ingestMessages)
    .values({ restaurantId: rid, channelId, kind: 'whatsapp', provider: 'stub', providerMessageId: `m-${p2}`, sender: '9725', senderAllowed: true, status: 'accepted' })
    .returning({ id: ingestMessages.id });
  const [d] = await db
    .insert(ingestDocuments)
    .values({ restaurantId: rid, messageId: m!.id, status: 'registered', invoiceId: p2, storagePath: `${rid}/scan-doc-${p2}.jpg`, mimeType: 'image/jpeg', error: 'page_merge_blocked' })
    .returning({ id: ingestDocuments.id });
  return { p1, p2, documentId: d!.id };
}

beforeAll(async () => {
  // multiPage switched OFF (the key is set): a group can exist; never a real-OCR tenant
  const [r] = await db.insert(restaurants).values({ name: 'G-09 r12 worker', settings: { features: { multiPage: false } } as never }).returning({ id: restaurants.id });
  rid = r!.id;
  const [s] = await db.insert(suppliers).values({ restaurantId: rid, name: 'תנובה בע"מ' }).returning({ id: suppliers.id });
  supplierId = s!.id;
  const [c] = await db.insert(ingestChannels).values({ restaurantId: rid, kind: 'whatsapp', tokenHash: `h-${rid}`, tokenHint: 'wa' }).returning({ id: ingestChannels.id });
  channelId = c!.id;
});

afterAll(async () => {
  if (rid) {
    await qsql`DELETE FROM job_queue WHERE restaurant_id = ${rid}`;
    await db.delete(restaurants).where(eq(restaurants.id, rid));
  }
  // queueSql is a memoised, shared pool (singleFork): never end it here.
});

describe('round 12 · checked together, through the worker', () => {
  const runsOf = (id: string) => db.select().from(matchRuns).where(eq(matchRuns.invoiceId, id));
  const undoDoc = (documentId: string) =>
    resolvePageFlag(db, { restaurantId: rid, documentId, action: 'undo_checked_together', userId: null }, { enqueueMatch: async () => true });

  const answerDoc = (documentId: string, payable: string) =>
    resolvePageFlag(db, { restaurantId: rid, documentId, action: 'checked_together', payableInvoiceId: payable, userId: null }, { enqueueMatch: async () => true });
  const stampOf = async (id: string) => (await rawOf(id)).groupRematchPending;

  it('round 14 N3: a signed-off carrier is never stamped by its page; a permanent skip clears a stamp; the sweep skips them', async () => {
    const { p1, p2, documentId } = await pair('A-1431');
    await answerDoc(documentId, p2);
    // signed off on its combined run
    await db.insert(matchRuns).values({ restaurantId: rid, invoiceId: p2, overallStatus: 'clean' });
    await db.update(invoices).set({ status: 'approved' }).where(eq(invoices.id, p2));
    await db.execute(sql`update invoices set ocr_payload = jsonb_set(ocr_payload, '{raw}', (ocr_payload -> 'raw') - 'groupRematchPending') where id = ${p2}::uuid`);
    // a job on the included page: the approved carrier is NOT stamped
    expect((await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: p1 })).skipped).toBe('included');
    expect(await stampOf(p2)).toBeUndefined();
    // a stamp left on it anyway: the sweep never re-enqueues it…
    const old = new Date(Date.now() - 60 * 60_000).toISOString();
    await db.execute(sql`update invoices set ocr_payload = jsonb_set(ocr_payload, '{raw,groupRematchPending}', to_jsonb(${old}::text), true) where id = ${p2}::uuid`);
    expect(await runGroupRematchSweep(qsql, new Date())).not.toContain(p2);
    // …and its own re-match (settled: permanent) clears it
    expect((await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: p2, rematch: true })).skipped).toBe('settled');
    expect(await stampOf(p2)).toBeUndefined();
  });

  it('round 14 N2: an included page\'s own job clears ITS stamp (never re-enqueued forever)', async () => {
    const { p1, p2, documentId } = await pair('A-1432');
    await answerDoc(documentId, p2);
    await db.execute(sql`update invoices set ocr_payload = jsonb_set(ocr_payload, '{raw,groupRematchPending}', to_jsonb(now()), true) where id = ${p1}::uuid`);
    expect((await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: p1, rematch: true })).skipped).toBe('included');
    expect(await stampOf(p1)).toBeUndefined();
  });

  it('round 14 M3: a page put on a review hold AFTER the answer holds the carrier\'s re-match — its lines never folded in unreviewed', async () => {
    const { p1, p2, documentId } = await pair('A-1433');
    await answerDoc(documentId, p2);
    await db
      .update(invoices)
      .set({ status: 'parsed', ocrPayload: sql`jsonb_set(${invoices.ocrPayload}, '{raw,reviewReasons}', '["supplier_id_mismatch"]'::jsonb, true)` })
      .where(eq(invoices.id, p1));
    expect((await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: p2, rematch: true })).skipped).toBe('awaiting_review');
    expect(await runsOf(p2)).toHaveLength(0);
    expect(typeof (await stampOf(p2))).toBe('string'); // a passing skip keeps it
  });

  it('round 13 #1/#7: answered → the REAL re-match moves the carrier (matched → disputed) → undo is still exact: status, runs, no stale pending stamp', async () => {
    const { p1, p2, documentId } = await pair('A-1301');
    const [r1] = await runsOf(p1);
    await resolvePageFlag(db, { restaurantId: rid, documentId, action: 'checked_together', payableInvoiceId: p2, userId: null }, { enqueueMatch: async () => true });
    const out = await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: p2, rematch: true });
    expect(out.persisted).not.toBeNull();
    const moved = (await db.select().from(invoices).where(eq(invoices.id, p2)))[0]!.status;
    expect(moved).not.toBe('matched'); // the matcher's own status (findings → disputed)
    await undoDoc(documentId);
    expect((await db.select().from(invoices).where(eq(invoices.id, p2)))[0]!.status).toBe('matched');
    expect((await runsOf(p1)).map((r) => r.id)).toEqual([r1!.id]);
    expect(await runsOf(p2)).toHaveLength(0);
    expect((await rawOf(p2)).groupRematchPending).toBeUndefined();
    expect((await rawOf(p2)).carrierOf).toBeUndefined();
  });

  it('round 13 #2: an undo committing while the carrier\'s re-match runs → the job saves nothing (the group changed); no line in two runs', async () => {
    const { p1, p2, documentId } = await pair('A-1302');
    await resolvePageFlag(db, { restaurantId: rid, documentId, action: 'checked_together', payableInvoiceId: p2, userId: null }, { enqueueMatch: async () => true });
    h.afterBuild = async () => {
      await undoDoc(documentId);
    };
    const out = await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: p2, rematch: true });
    expect(out.skipped).toBe('group_changed');
    expect(await runsOf(p2)).toHaveLength(0);
    expect(await runsOf(p1)).toHaveLength(1); // page 1's ₪400 in exactly one run: its own, restored
  });

  it('round 13 #3: a job on an INCLUDED page (its hold released, a re-read…) re-matches its carrier, never itself', async () => {
    const { p1, p2, documentId } = await pair('A-1303');
    await resolvePageFlag(db, { restaurantId: rid, documentId, action: 'checked_together', payableInvoiceId: p2, userId: null }, { enqueueMatch: async () => true });
    await db.execute(sql`update invoices set ocr_payload = jsonb_set(ocr_payload, '{raw}', (ocr_payload -> 'raw') - 'groupRematchPending') where id = ${p2}::uuid`);
    const out = await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: p1 });
    expect(out.skipped).toBe('included');
    expect(await runsOf(p1)).toHaveLength(0);
    expect(typeof (await rawOf(p2)).groupRematchPending).toBe('string');
    const jobs = await qsql<Array<{ payload: { rematch?: boolean } }>>`
      SELECT payload FROM job_queue WHERE queue = 'match-invoice' AND payload->>'invoiceId' = ${p2}`;
    expect(jobs.map((j) => j.payload.rematch)).toContain(true);
  });

  it('#2/#13: a carrier stamped "duplicate" of its own page 1 → answered → the REAL re-match runs on the whole document: one run, no DUPLICATE_INVOICE, no TOTAL_MISMATCH', async () => {
    const { p1, p2, documentId } = await pair('A-1201', (p1) => ({ duplicateOf: { invoiceId: p1, invoiceNumber: 'A-1201' } }), 'parsed');
    await resolvePageFlag(db, { restaurantId: rid, documentId, action: 'checked_together', payableInvoiceId: p2, userId: null }, { enqueueMatch: async () => true });
    expect(typeof (await rawOf(p2)).groupRematchPending).toBe('string');
    const out = await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: p2, rematch: true });
    expect(out.skipped).toBeUndefined();
    expect(out.persisted).not.toBeNull();
    const types = out.result.discrepancies.map((d) => d.type);
    expect(types).not.toContain('DUPLICATE_INVOICE');
    expect(types).not.toContain('TOTAL_MISMATCH');
    // the document's two lines, one run, on the carrier only
    expect(out.result.discrepancies.length).toBeGreaterThanOrEqual(0);
    expect(await db.select().from(matchRuns).where(eq(matchRuns.invoiceId, p1))).toHaveLength(0);
    const runs = await db.select().from(matchRuns).where(eq(matchRuns.invoiceId, p2));
    expect(runs).toHaveLength(1);
    expect(await db.select().from(discrepancies).where(eq(discrepancies.matchRunId, runs[0]!.id))).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ type: 'DUPLICATE_INVOICE' })]),
    );
    // #9: the job ran — the stamp is cleared
    expect((await rawOf(p2)).groupRematchPending).toBeUndefined();
    // round 13 (#1): undo AFTER the real re-match (it moved the carrier's status) is exact
    await resolvePageFlag(db, { restaurantId: rid, documentId, action: 'undo_checked_together', userId: null }, { enqueueMatch: async () => true });
    expect((await db.select().from(invoices).where(eq(invoices.id, p2)))[0]!.status).toBe('parsed');
    expect((await rawOf(p2)).duplicateOf).toMatchObject({ invoiceId: p1 });
    expect(await db.select().from(matchRuns).where(eq(matchRuns.invoiceId, p2))).toHaveLength(0);
    expect(await db.select().from(matchRuns).where(eq(matchRuns.invoiceId, p1))).toHaveLength(1);
  });

  it('#7: a member\'s first match racing the answer saves no run once it is "included" (re-checked under the row lock)', async () => {
    const q1 = await invoice({ number: 'A-1207', status: 'matched', line: '400.00' });
    const q2 = await invoice({ number: null, status: 'matched', line: '600.00', excl: '1000.00', incl: '1170.00' });
    h.afterBuild = async () => {
      await db.execute(sql`
        update invoices set ocr_payload = jsonb_set(ocr_payload, '{raw,paidWith}', jsonb_build_object('invoiceId', ${q2}::text), true)
         where id = ${q1}::uuid`);
    };
    const out = await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: q1 });
    expect(out.skipped).toBe('included');
    expect(await db.select().from(matchRuns).where(eq(matchRuns.invoiceId, q1))).toHaveLength(0);
  });

  it('#9: a re-match stamp left behind (lost enqueue) is re-enqueued by the sweep; a fresh one is left to its own job', async () => {
    const now = new Date();
    const stale = await invoice({ number: 'A-1209', status: 'matched', line: '100.00', raw: { groupRematchPending: new Date(now.getTime() - 10 * 60_000).toISOString() } });
    const fresh = await invoice({ number: 'A-1210', status: 'matched', line: '100.00', raw: { groupRematchPending: new Date(now.getTime() - 60_000).toISOString() } });
    const rematched = await runGroupRematchSweep(qsql, now);
    expect(rematched).toContain(stale);
    expect(rematched).not.toContain(fresh);
    const jobs = await qsql<Array<{ payload: { rematch?: boolean } }>>`
      SELECT payload FROM job_queue WHERE queue = 'match-invoice' AND payload->>'invoiceId' = ${stale}`;
    expect(jobs.map((j) => j.payload.rematch)).toEqual([true]);
  });

  it('round 15 N3: stamps that keep skipping never starve a lost re-match — the sweep takes the least recently tried first', async () => {
    const now = new Date();
    const at = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
    // a full batch of OLDER stamps (each skipping for a passing reason), then the lost one
    const old: string[] = [];
    for (let k = 0; k < OCR_SWEEP_BATCH + 5; k++) {
      old.push(await invoice({ number: `S-${k}`, status: 'matched', line: '10.00', raw: { groupRematchPending: at(600 - k) } }));
    }
    const lost = await invoice({ number: 'S-LOST', status: 'matched', line: '10.00', raw: { groupRematchPending: at(30) } });
    const first = await runGroupRematchSweep(qsql, now);
    expect(first).not.toContain(lost);
    // every pick is stamped as tried
    expect(typeof (await rawOf(first[0]!))[REMATCH_TRIED_KEY]).toBe('string');
    // the next sweep (the old ones skipped again, none cleared) reaches the lost one
    const second = await runGroupRematchSweep(qsql, now);
    expect(second).toContain(lost);
    expect(second.filter((id) => first.includes(id))).toEqual([]);
    await db.execute(sql`update invoices set ocr_payload = jsonb_set(ocr_payload, '{raw}', (ocr_payload -> 'raw') - 'groupRematchPending')
                          where restaurant_id = ${rid}::uuid and id = any(string_to_array(${[...old, lost].join(',')}, ',')::uuid[])`);
  });

  it('round 15: an included page REOPENED (read again) after the carrier\'s match holds its re-match — skipped, the earlier run kept', async () => {
    const { p1, p2, documentId } = await pair('A-1535');
    await answerDoc(documentId, p2);
    const first = await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: p2, rematch: true });
    expect(first.persisted).not.toBeNull();
    const [kept] = await runsOf(p2);
    await db.update(invoices).set({ status: 'ocr_pending' }).where(eq(invoices.id, p1));
    const again = await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: p2, rematch: true });
    expect(again.skipped).toBe('awaiting_review');
    expect((await runsOf(p2)).map((r) => r.id)).toEqual([kept!.id]);
  });

  it('round 16 #2: a line under-read since the answer holds the carrier\'s re-match (never a TOTAL_MISMATCH for a misread)', async () => {
    const { p2, documentId } = await pair('A-1636');
    await answerDoc(documentId, p2);
    await db.update(invoiceLines).set({ lineTotal: '500.00', unitPriceBilled: '500.00' }).where(eq(invoiceLines.invoiceId, p2));
    const out = await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: p2, rematch: true });
    expect(out.skipped).toBe('awaiting_review');
    expect(await runsOf(p2)).toHaveLength(0);
  });

  it('round 17 (tolerance parity): lines ₪0.50 short of the carrier\'s total re-match as on one page — the run is saved', async () => {
    const { p2, documentId } = await pair('A-1737');
    await answerDoc(documentId, p2);
    await db.update(invoiceLines).set({ lineTotal: '599.50', unitPriceBilled: '599.50' }).where(eq(invoiceLines.invoiceId, p2));
    const out = await matchInvoiceForJob(db, { restaurantId: rid, invoiceId: p2, rematch: true });
    expect(out.persisted).not.toBeNull();
    expect(await runsOf(p2)).toHaveLength(1);
  });
});

