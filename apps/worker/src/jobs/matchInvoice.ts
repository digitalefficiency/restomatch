import {
  awaitingDecision,
  approvalNeededEmail,
  buildMatchInputForInvoice,
  claimableLines,
  buildRules,
  createEmailNotifier,
  createPushNotifier,
  createWhatsAppNotifier,
  getEntitlements,
  heldForReceipts,
  loadPriorDecisions,
  rebindDecidedClaims,
  lockRecovery,
  orderQuestionCount,
  pruneAnsweredReasons,
  releaseQuestionHolds,
  linkPinPoIdOf,
  receiptStillOpen,
  persistMatchRun,
  rematchHoldReason,
  recipientsForRestaurant,
  recordUsage,
  releaseClaimsForRematch,
  resolveApprovalThresholds,
  windowCloseGate,
  formatIlsAgorot,
  REMATCH_PENDING_KEY,
  pageOnHoldSql,
  GROUP_LINES_SHORT_TOLERANCE_ILS,
  findingIdentity,
  briefOptionOn,
  matchAlertBrief,
  newFindingKeys,
  openGapsByName,
} from '@restomatch/api';
import { and, desc, discrepancies, eq, invoices, matchRuns, restaurants, sql, suppliers, type Database, type UserRole } from '@restomatch/db';
import { enqueueMatchInvoice } from '@restomatch/queue';
import { sendBrief } from '../lib/briefSend';
import { computeInvoiceLeak, creditNoteDocumentSql, creditNoteRecordedSql, recordedDeliveryNoteSql } from '@restomatch/charts';
import { runMatch, type MatchOutput } from '@restomatch/matching';
import { makeWorker, type WorkerJob } from '../queue';
import { appBaseUrl } from '../lib/notifyHelpers';
import { jobDb } from '../db';
import { findJobInvoice } from './findJobInvoice';

/**
 * The producer sends only identifiers; the worker discovers the PO/GR and
 * assembles the MatchInput server-side (buildMatchInputForInvoice). This removes
 * the producer-supplied-MatchInput trust boundary the previous contract had.
 */
export interface MatchInvoiceJob {
  restaurantId: string;
  invoiceId: string;
  /**
   * Set by receiving.submitReceipt: the receipt is now counted, so a run made
   * before the count (gr_lines empty → every line "short") must be replaced.
   * Without it the job stays idempotent (an already-matched invoice is skipped).
   */
  rematch?: boolean;
  /**
   * The PO of the receipt the invoice was scanned on (receiving.submitReceipt).
   * It wins over a PO an earlier run discovered: the receiver counted THIS
   * order. Still subject to the assembler's same-supplier / ±window checks.
   */
  poId?: string;
  /** G-09: the window-close match of a held lone page (settle-aware, see windowCloseGate). */
  g09Window?: boolean;
  g09Attempt?: number;
}

const CLEAN: MatchOutput = { status: 'clean', totalDiscrepancyAmount: 0, discrepancies: [] };

/* ── G-08 hold ───────────────────────────────────────────────────────────────
 * The engine pairs lines only by product / SKU, so an unlinked line (a "זה אותו
 * מוצר?" question) on the invoice or on its order would be reported MISSING +
 * UNORDERED — a false leak. OCR holds such an invoice ('parsed', raw.reviewReasons
 * 'unlinked'); this job holds a first match whose order still has unlinked
 * name-only lines ('unlinkedPo'), and releases either hold here — AFTER every
 * answer has committed — once nothing is left unlinked.
 * ───────────────────────────────────────────────────────────────────────── */

/** Reasons only a person's answer clears; any other reason keeps the human hold. */
const LINK_HOLD_REASONS = sql`array['unlinked', 'unlinkedPo']`;

/**
 * Release an invoice held ONLY for questions (the shared rule, @restomatch/api
 * releaseQuestionHolds); returns the receipt's order (raw.scanGrId) to pin to.
 */
async function releaseLinkHold(
  db: Database,
  restaurantId: string,
  invoiceId: string,
): Promise<{ released: boolean; pinPoId: string | null }> {
  const [rel] = await releaseQuestionHolds(db, restaurantId, [invoiceId]);
  if (!rel) {
    // Held for another reason too: prune the answered question reasons (round 3).
    await pruneAnsweredReasons(db, restaurantId, [invoiceId]);
    return { released: false, pinPoId: null };
  }
  if (!rel.scanGrId) return { released: true, pinPoId: null };
  const [pin] = (await db.execute(sql`
    select po_id from goods_receipts where id = ${rel.scanGrId}::uuid and restaurant_id = ${restaurantId}
  `)) as unknown as Array<{ po_id: string | null }>;
  return { released: true, pinPoId: pin?.po_id ?? null };
}

/** Hold a first match for the order's open questions (raw.reviewReasons += 'unlinkedPo'). */
async function holdForOrderQuestions(db: Database, restaurantId: string, invoiceId: string, poId: string) {
  await db.execute(sql`
    update invoices i
       set status = 'parsed',
           ocr_payload = coalesce(i.ocr_payload, '{}'::jsonb) || jsonb_build_object(
             'heldPoId', ${poId}::text,
             'raw', coalesce(i.ocr_payload -> 'raw', '{}'::jsonb) || jsonb_build_object(
               'reviewReasons',
               (select coalesce(jsonb_agg(distinct x), '[]'::jsonb) from (
                  select jsonb_array_elements_text(coalesce(i.ocr_payload -> 'raw' -> 'reviewReasons', '[]'::jsonb)) as x
                  union select 'unlinkedPo') u)))
     where i.restaurant_id = ${restaurantId} and i.id = ${invoiceId}::uuid
       and i.status not in ('approved', 'paid')
  `);
}

export interface MatchJobOutcome {
  result: MatchOutput;
  /** The new run, or null when the job had nothing to do. */
  persisted: Awaited<ReturnType<typeof persistMatchRun>> | null;
  /** True when this run replaced an earlier run of the same invoice. */
  replaced: boolean;
  /**
   * AU-04 A1: on a re-match, the finding identities of THIS run that the replaced
   * run did not have (open OR decided there), and the roles their open rows route
   * to. Empty on a first match and when the re-match found nothing new.
   */
  newFindings?: { keys: string[]; roles: UserRole[] };
  /** Why nothing ran (logs/tests). */
  skipped?:
    | 'ocr_pending'
    | 'already_matched'
    | 'awaiting_review'
    | 'no_lines'
    | 'settled'
    | 'po_rejected'
    | 'receipt_open'
    | 'claim_in_progress'
    /** G-09 (round 12 #7): the invoice was "checked together" into another meanwhile — its lines are matched with the carrier's. */
    | 'included'
    /** G-09 (round 13 #2): the carrier's group changed between the build and the save. */
    | 'group_changed';
}

/**
 * The match-invoice job without its notifications (tested directly).
 *
 *  • an invoice still in OCR is a no-op — the OCR job matches it when it lands
 *    (covers a receipt submitted before its invoice finished reading);
 *  • a plain job on an already-matched invoice is a no-op (idempotent retries);
 *  • a `rematch` replaces the earlier run against the same PO and keeps the
 *    people's decisions on findings that still exist (as match.runForInvoice);
 *  • a `rematch` of a never-matched invoice honours the OCR gate: an invoice the
 *    OCR held for a human (low confidence → 'parsed', or a possible duplicate)
 *    still waits for that human.
 */
export async function matchInvoiceForJob(
  db: Database,
  data: MatchInvoiceJob,
): Promise<MatchJobOutcome> {
  const out = await matchInvoiceOnce(db, data);
  // G-09 (rounds 12–14 #9/#8/N3): a group re-match the answer (or its undo) stamped is done
  // once a run was SAVED — or the skip is permanent (signed off / paid, the invoice is itself
  // included in another, nothing to match): retrying those would only starve the sweep. A
  // passing skip (a receipt still open, an order question, the group changed meanwhile) or
  // a throw keeps the stamp: the sweep retries it.
  if (out.persisted || (out.skipped && PERMANENT_SKIPS.has(out.skipped))) {
    await db.execute(sql`
      update invoices set ocr_payload = jsonb_set(ocr_payload, '{raw}', (ocr_payload -> 'raw') - ${REMATCH_PENDING_KEY})
       where id = ${data.invoiceId}::uuid and restaurant_id = ${data.restaurantId}
         and jsonb_typeof(ocr_payload -> 'raw') = 'object' and (ocr_payload -> 'raw') ? ${REMATCH_PENDING_KEY}`);
  }
  return out;
}

/** G-09 (round 14 N3): skips no retry can change — they clear a pending group re-match. */
const PERMANENT_SKIPS: ReadonlySet<NonNullable<MatchJobOutcome['skipped']>> = new Set(['settled', 'included', 'no_lines']);

async function matchInvoiceOnce(db: Database, data: MatchInvoiceJob): Promise<MatchJobOutcome> {
  const { restaurantId, invoiceId } = data;
  const [inv] = await db
    .select({ status: invoices.status, ocrPayload: invoices.ocrPayload })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId)))
    .limit(1);
  if (!inv || inv.status === 'ocr_pending') {
    return { result: CLEAN, persisted: null, replaced: false, skipped: 'ocr_pending' };
  }

  const [priorRun] = await db
    .select({ id: matchRuns.id, poId: matchRuns.poId })
    .from(matchRuns)
    .where(and(eq(matchRuns.invoiceId, invoiceId), eq(matchRuns.restaurantId, restaurantId)))
    .orderBy(desc(matchRuns.runAt))
    .limit(1);
  if (priorRun && !data.rematch) {
    return { result: CLEAN, persisted: null, replaced: false, skipped: 'already_matched' };
  }
  // G-08 hold: an invoice held only for questions is released here, after the
  // answers committed (two concurrent answers can't strand it), and its match
  // stays pinned to the order of the receipt it was scanned on.
  let pinPoId: string | null = null;
  if (!priorRun && inv.status === 'parsed') {
    const rel = await releaseLinkHold(db, restaurantId, invoiceId);
    if (rel.released) {
      inv.status = 'matched';
      pinPoId = rel.pinPoId;
    }
  }
  // G-09 (round 13 #3): an invoice "checked together" into another is never matched on its
  // own — whatever brought it here (its hold released, a re-read, a receipt) changed the
  // carrier's document: the CARRIER is matched again (stamped first, so it is never lost).
  const carrierId = (inv.ocrPayload as { raw?: { paidWith?: { invoiceId?: unknown } } } | null)?.raw?.paidWith?.invoiceId;
  if (typeof carrierId === 'string') {
    // Round 14 (N3): never a carrier already signed off or paid (its re-match is skipped for
    // good) — nor one itself included elsewhere.
    const stamped = (await db.execute(sql`
      update invoices
         set ocr_payload = jsonb_set(ocr_payload, ${`{raw,${REMATCH_PENDING_KEY}}`}::text[], to_jsonb(now()), true), updated_at = now()
       where id = ${carrierId}::uuid and restaurant_id = ${restaurantId} and jsonb_typeof(ocr_payload -> 'raw') = 'object'
         and status not in ('approved', 'paid') and not coalesce((ocr_payload -> 'raw') ? 'paidWith', false)
       returning id`)) as unknown as Array<{ id: string }>;
    if (stamped.length > 0) {
      try {
        await enqueueMatchInvoice({ restaurantId, invoiceId: carrierId, rematch: true });
      } catch (err) {
        console.warn(`[match-invoice] carrier re-match for invoice=${carrierId} not enqueued (the sweep retries it)`, err);
      }
    }
    return { result: CLEAN, persisted: null, replaced: false, skipped: 'included' };
  }
  // A person already signed this invoice off (a receipt submit never rewrites
  // its match — only match.runForInvoice, a manager action, may), or the OCR
  // held a never-matched invoice for a human. Shared with the dock slip.
  // A never-matched invoice a person / a Re-run held for a receipt's count
  // (raw.heldForReceipts) goes through only for THAT receipt — decided below,
  // once the receipt this job matches against is known.
  const heldFor = heldForReceipts(inv.ocrPayload);
  if (data.rematch) {
    const hold = rematchHoldReason(inv, Boolean(priorRun));
    if (hold && !(hold === 'awaiting_review' && heldFor.length > 0)) {
      return { result: CLEAN, persisted: null, replaced: false, skipped: hold };
    }
  }

  // Discover the PO + assemble the 3-way MatchInput (tolerances/vat/baselines
  // resolved from the restaurant inside the assembler). The receipt's PO first,
  // else a re-match stays on the PO it was matched against.
  // The receipt's PO is the order the receiver COUNTED: strict (no nearer
  // order displaces it — the same rule as match.runForInvoice's scan pin).
  const built = await buildMatchInputForInvoice(db, restaurantId, invoiceId, {
    pinnedPoId: data.poId ?? priorRun?.poId ?? pinPoId ?? linkPinPoIdOf(inv.ocrPayload), // G-08 round 9: the question hold's order
    strictPin: Boolean(data.poId),
  });
  if (!built) return { result: CLEAN, persisted: null, replaced: false, skipped: 'no_lines' };
  // The payload is not a trust boundary. A job's poId names the order that was
  // counted for this invoice: if the matcher wouldn't pair the invoice with it
  // (other supplier, outside the window, a sibling PO preferred), don't fall back
  // to some other order — skip.
  if (data.rematch && rematchHoldReason(inv, Boolean(priorRun), built.grId)) {
    return { result: CLEAN, persisted: null, replaced: false, skipped: 'awaiting_review' };
  }
  // Goods that came without an order, not confirmed yet: no fallback either. The invoice is an arrival with no order.
  if (data.poId && built.poId !== data.poId && built.input.invoiceLines.length > 0 && !built.walkInWaiting) {
    console.warn(`[match-invoice] invoice=${invoiceId} does not pair with the job's po=${data.poId} — skipping`);
    return { result: CLEAN, persisted: null, replaced: false, skipped: 'po_rejected' };
  }
  // Never match against a receipt that is still being counted (every line would
  // read "received 0"). Takes the receipt lock, so the job a submit enqueues
  // waits for that submit to commit.
  if (built.grId) {
    const grId = built.grId;
    const open = await db.transaction((tx) =>
      receiptStillOpen(tx as unknown as Database, restaurantId, grId),
    );
    if (open) return { result: CLEAN, persisted: null, replaced: false, skipped: 'receipt_open' };
  }

  // G-08 hold (M-4, after the receipt check): a first match waits while its order still has unlinked
  // name-only lines (a WhatsApp / text order) — the question is in the mapper.
  // Round 7 HIGH: a RE-match waits too (an undo re-opened an order line): the
  // prior run and its decisions stay until the question is answered — never a
  // run that reads the unlinked order line as MISSING + the invoice line as UNORDERED.
  if (built.poId && (await orderQuestionCount(db, restaurantId, built.poId)) > (built.namePaired ?? 0)) {
    if (!priorRun) await holdForOrderQuestions(db, restaurantId, invoiceId, built.poId);
    return { result: CLEAN, persisted: null, replaced: false, skipped: 'awaiting_review' };
  }

  // Per-restaurant approval-routing thresholds (settings.approvalThresholds).
  const [restaurant] = await db
    .select({ settings: restaurants.settings })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  const rules = buildRules(resolveApprovalThresholds(restaurant?.settings?.approvalThresholds));
  const result = runMatch(built.input);

  let newFindingsOut: { keys: string[]; roles: UserRole[] } | undefined;
  // G-09 (rounds 13/14 #2, M3, m12): the carrier's group as it stands NOW, under the row
  // lock below — and whether a page of it is on hold for a person (the answer's own rule).
  // Only when this input HAS a group: an invoice without one pays nothing (a cheap check
  // of its own row that no group appeared meanwhile — never a scan).
  const builtGroup = [...(built.groupMemberIds ?? [])].sort();
  const carrierOfSql = sql`(case when jsonb_typeof(i.ocr_payload -> 'raw' -> 'carrierOf') = 'array' then i.ocr_payload -> 'raw' -> 'carrierOf' else '[]'::jsonb end)`;
  // CASE: the subquery runs only when this row records a group (no group ⇒ no scan at all)
  const groupNow = sql`(case when jsonb_array_length(${carrierOfSql}) = 0 then '[]'::jsonb else
        (select coalesce(jsonb_agg(m.id::text order by m.id::text), '[]'::jsonb) from invoices m
          where m.restaurant_id = i.restaurant_id
            and m.id = any(array(select jsonb_array_elements_text(${carrierOfSql}))::uuid[])
            and m.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId' = i.id::text) end) as group_now`;
  const groupNowSql =
    builtGroup.length === 0
      ? sql`${groupNow}, false as group_held, false as group_lines_short`
      : sql`${groupNow},
            exists (select 1 from invoices m
                     where m.restaurant_id = i.restaurant_id
                       and m.id = any(${sql`array[${sql.join(builtGroup.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`})
                       and ${pageOnHoldSql('m', sql`array[${sql.join([invoiceId, ...builtGroup].map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`, sql`${invoiceId}::uuid`)}) as group_held,
            -- round 16 (#2): the document's lines fall short of the carrier's printed total
            -- (a line under-read / dropped since the answer): its match would read the
            -- misread as a TOTAL_MISMATCH leak — wait for a person instead
            (i.total_excl_vat is not null and
             (select coalesce(sum(il.line_total), 0) from invoice_lines il join invoices li on li.id = il.invoice_id
               where li.restaurant_id = i.restaurant_id
                 and li.id = any(${sql`array[${sql.join([invoiceId, ...builtGroup].map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`}))
               + ${sql.raw(String(GROUP_LINES_SHORT_TOLERANCE_ILS))} < i.total_excl_vat) as group_lines_short`;
  const persisted = await db.transaction(async (rawTx) => {
    const tx = rawTx as unknown as Database;
    // K: a retake (registerInvoice) may have sent the invoice back to OCR while
    // this job was matching the OLD read. Under the invoice row lock (the retake
    // takes it too): an invoice being read again gets no run.
    // G-08 hold (rounds 2–6), decided INSIDE this tx under the same row lock:
    //   - never persist a run over an unlinked (question) line of an invoice held
    //     for questions — first match or re-match: the prior run and its
    //     decisions stay until the question is answered (round 6 HIGH);
    //   - the same for a HAND-ENTERED invoice (#216: raw.ocrFailed / manualLines):
    //     a hand line typed with no product never went through the OCR link hold,
    //     yet it is the same question — match.runForInvoice refuses it
    //     (invoice.unlinkedLines), so this job must not persist a run over it
    //     either (one rule whether the receipt was open or closed when it was typed);
    //   - the invoice was put back on hold meanwhile ('parsed' with a question
    //     reason — a re-hold, or an order hold set while this job waited on the
    //     lock) → skip. This is THE race guard: the checks above ran before the
    //     lock and may be stale;
    //   - the run seen at the start is gone (deleted by a re-hold) → skip — a
    //     belt-and-braces check for a re-match; it never fires on a first match.
    //   ONE row lock, FOR NO KEY UPDATE (round 7, #216 and G-08): still serialises
    //   edits / re-holds / re-matches / retakes of this invoice, but lets a claim's
    //   FK (KEY SHARE) through — a plain FOR UPDATE deadlocks with the claims-tracker sync.
    //   The lock is taken in its OWN statement first: under READ COMMITTED a
    //   statement that waits for a row lock keeps the snapshot it started with, so
    //   its has_run subquery would miss a run a match.runForInvoice committed while
    //   this job waited. The flags below are read by a NEW statement — a fresh
    //   snapshot that sees everything committed before the lock was granted.
    await tx.execute(sql`
      select 1 from invoices where id = ${invoiceId}::uuid and restaurant_id = ${restaurantId}
       for no key update
    `);
    const [race] = (await tx.execute(sql`
      select i.status,
             exists (select 1 from match_runs mr where mr.invoice_id = i.id and mr.restaurant_id = i.restaurant_id) as has_run,
             exists (select 1 from invoice_lines il where il.invoice_id = i.id and il.product_id is null
           and not (coalesce(i.ocr_payload -> 'chargeLineIds', '[]'::jsonb) ? il.id::text)) as unlinked,
             (coalesce(i.ocr_payload ? 'linkReleasedAt', false)
               or coalesce(i.ocr_payload -> 'raw' -> 'reviewReasons', '[]'::jsonb) ?| ${LINK_HOLD_REASONS}) as link_held,
             (coalesce(i.ocr_payload -> 'raw' -> 'ocrFailed' = 'true'::jsonb, false)
               or coalesce(i.ocr_payload -> 'raw' -> 'manualLines' = 'true'::jsonb, false)) as hand_entered,
             coalesce(i.ocr_payload -> 'raw' -> 'reviewReasons', '[]'::jsonb) ?| ${LINK_HOLD_REASONS} as question_reason,
             coalesce((i.ocr_payload -> 'raw') ? 'paidWith', false) as included,
             (${creditNoteDocumentSql('i')} or ${creditNoteRecordedSql('i')} or ${recordedDeliveryNoteSql('i')}) as credit_document,
             ${groupNowSql}
        from invoices i where i.id = ${invoiceId}::uuid and i.restaurant_id = ${restaurantId}
       for no key update
    `)) as unknown as Array<{
      status: string;
      has_run: boolean;
      unlinked: boolean;
      link_held: boolean;
      hand_entered: boolean;
      question_reason: boolean;
      included: boolean;
      credit_document: boolean;
      group_now: string[];
      group_held: boolean;
      group_lines_short: boolean;
    }>;
    if (!race || race.status === 'ocr_pending') return 'ocr_pending' as const;
    // G-09 (round 12 #7): "checked together" into another invoice while this job was
    // matching (the answer takes this row lock too) — never a second run for its lines.
    if (race.included) return 'included' as const;
    // A supplier's credit note waits for a person on the credits desk, and one that is recorded
    // stays a credit: a run would turn it into a purchase with a leak.
    if (race.credit_document) return 'awaiting_review' as const;
    // G-09 (round 13 #2): the group this input was built from changed meanwhile (an undo, a
    // new answer): never persist a run of a stale document. The pending stamp stays — the
    // change that moved the group re-matches it (or the sweep does).
    if (builtGroup.length !== race.group_now.length || builtGroup.some((id, k) => id !== race.group_now[k])) return 'group_changed' as const;
    // Round 14 (M3): a page of the document put on hold for a person since the answer
    // (a failed re-read, a supplier mismatch, a link) — its lines wait, the whole match waits.
    if (race.group_held) return 'awaiting_review' as const;
    if (race.group_lines_short) return 'awaiting_review' as const;
    if ((race.link_held || race.hand_entered) && race.unlinked) return 'awaiting_review' as const;
    if (race.status === 'parsed' && race.question_reason) return 'awaiting_review' as const;
    if (priorRun && !race.has_run) return 'awaiting_review' as const;
    // The other direction: no run at the start, one now — a match.runForInvoice
    // (manager Re-run) committed after this job's prior-run read. Its run stands;
    // persisting this one too would be a SECOND run for the invoice (match_runs has
    // no unique key on invoice_id): the leak counted twice, every finding twice in
    // approvals, and a notification for the duplicate. Skip like any already-matched job.
    if (!priorRun && race.has_run) return 'already_matched' as const;
    let prior: Awaited<ReturnType<typeof loadPriorDecisions>> | undefined;
    let priorIdentities: string[] | null = null;
    if (priorRun) {
      // Claims on the run being replaced (round 7): bare ones go, a claim in
      // progress is money history — skip (visible: the invoice keeps its run and
      // the tracker shows the claim), never fail on the claim → finding FK.
      // Lock order as everywhere: the invoice row (above) → recovery.
      await lockRecovery(tx, restaurantId);
      try {
        await releaseClaimsForRematch(tx, restaurantId, invoiceId);
      } catch (err) {
        if ((err as { code?: string }).code !== 'CONFLICT') throw err;
        // Say so on the invoice (round 8): the page and the dock slip show that
        // the count's result was not applied — never a silent stale ₪.
        await tx.execute(sql`
          UPDATE invoices
             SET ocr_payload = coalesce(ocr_payload, '{}'::jsonb) || jsonb_build_object('raw',
                   (CASE WHEN jsonb_typeof(ocr_payload -> 'raw') = 'object' THEN ocr_payload -> 'raw' ELSE '{}'::jsonb END)
                     || jsonb_build_object('rematchBlocked', jsonb_build_object(
                          'grId', ${built.grId}::text, 'at', now(), 'reason', 'claim_in_progress')))
           WHERE id = ${invoiceId} AND restaurant_id = ${restaurantId}`);
        return 'claim_in_progress' as const;
      }
      prior = await loadPriorDecisions(tx, restaurantId, invoiceId);
      // AU-04 A1: the replaced run's finding identities (open AND decided), read
      // before the delete — "new" is measured against them, never against
      // rolesNeedingNotification (which re-lists every undecided carry-over).
      priorIdentities = await findingIdentitiesOf(tx, restaurantId, { invoiceId });
      await tx
        .delete(matchRuns)
        .where(and(eq(matchRuns.invoiceId, invoiceId), eq(matchRuns.restaurantId, restaurantId)));
    }
    const out = await persistMatchRun(
      tx,
      { restaurantId, invoiceId, poId: built.poId, grId: built.grId },
      built.input,
      result,
      rules,
      prior,
    );
    // W2-04 rebind: the claims released above come back for the re-applied
    // accepted decisions, under their ORIGINAL decider (shared with match.runForInvoice).
    if (priorRun) await rebindDecidedClaims(tx, restaurantId, out.matchRunId);
    if (priorIdentities) {
      const now = await findingRowsOf(tx, restaurantId, out.matchRunId);
      const fresh = new Set(newFindingKeys(priorIdentities, now.map((r) => r.key)));
      // Only NEW findings someone has to decide count: an auto-approved new row is
      // not "3 new findings" in the message, and alone it sends nothing.
      const actionable = now.filter((r) => fresh.has(r.key) && r.open && r.role && ALERT_ROLES.includes(r.role));
      const keys = [...new Set(actionable.map((r) => r.key))];
      const roles = [...new Set(actionable.map((r) => r.role as UserRole))];
      newFindingsOut = { keys, roles };
      // Enqueued in THIS transaction, atomic with the run: a retry after commit reads
      // the committed run (no new identities) and must not be the only chance to send.
      // A NEW send (main is silent on a re-match) → behind `rematchAlerts`, default OFF.
      if (keys.length > 0 && roles.length > 0 && briefOptionOn(restaurant?.settings, 'rematchAlerts')) {
        await notifyNewFindingsOnRematch(tx, { restaurantId, invoiceId, matchRunId: out.matchRunId, newFindings: newFindingsOut });
      }
    }
    return out;
  });
  if (typeof persisted === 'string') {
    if (persisted === 'claim_in_progress') {
      console.warn(`[match-invoice] invoice=${invoiceId} keeps its run — a credit claim on it is in progress`);
    }
    return { result: CLEAN, persisted: null, replaced: false, skipped: persisted };
  }
  return { result, persisted, replaced: Boolean(priorRun), ...(newFindingsOut ? { newFindings: newFindingsOut } : {}) };
}

/** Only deciders hear a match alert — never the receiver or the chef. */
const ALERT_ROLES: readonly UserRole[] = ['owner', 'manager', 'bookkeeper'];

type FindingRow = { key: string; open: boolean; role: UserRole | null };

async function findingRowsOf(tx: Database, restaurantId: string, matchRunId: string): Promise<FindingRow[]> {
  const rows = await tx
    .select({
      type: discrepancies.type,
      poLineId: discrepancies.poLineId,
      invoiceLineId: discrepancies.invoiceLineId,
      grLineId: discrepancies.grLineId,
      status: discrepancies.resolutionStatus,
      role: discrepancies.requiresRole,
      invoiceId: matchRuns.invoiceId,
    })
    .from(discrepancies)
    .innerJoin(matchRuns, eq(matchRuns.id, discrepancies.matchRunId))
    .where(and(eq(discrepancies.matchRunId, matchRunId), eq(discrepancies.restaurantId, restaurantId)));
  return rows.map((r) => ({
    key: findingIdentity({ invoiceId: r.invoiceId ?? '', type: r.type, poLineId: r.poLineId, invoiceLineId: r.invoiceLineId, grLineId: r.grLineId }),
    open: r.status === 'open',
    role: r.role,
  }));
}

async function findingIdentitiesOf(tx: Database, restaurantId: string, by: { invoiceId: string }): Promise<string[]> {
  const rows = await tx
    .select({
      type: discrepancies.type,
      poLineId: discrepancies.poLineId,
      invoiceLineId: discrepancies.invoiceLineId,
      grLineId: discrepancies.grLineId,
    })
    .from(discrepancies)
    .innerJoin(matchRuns, and(eq(matchRuns.id, discrepancies.matchRunId), eq(matchRuns.restaurantId, restaurantId)))
    .where(and(eq(matchRuns.invoiceId, by.invoiceId), eq(discrepancies.restaurantId, restaurantId)));
  return rows.map((r) => findingIdentity({ invoiceId: by.invoiceId, ...r }));
}

// Env-gated provider selection: real WhatsApp Cloud when
// WHATSAPP_PHONE_NUMBER_ID + WHATSAPP_ACCESS_TOKEN are set, else the mock.
// Push has no real provider yet (always mock).
const whatsapp = createWhatsAppNotifier();
const push = createPushNotifier();
// Real Resend email when RESEND_API_KEY is set, else dev/console EmailNotifier.
const email = createEmailNotifier();

/**
 * The branch-aware deep link of every approval notification (ia-nav-09):
 * `/dashboard/go?r=<restaurantId>&to=/dashboard/approvals?invoice=<id>`.
 */
export function approvalsGoLink(
  restaurantId: string,
  invoiceId: string | null,
  base = appBaseUrl(),
): string {
  const to = invoiceId ? `/dashboard/approvals?invoice=${invoiceId}` : '/dashboard/approvals';
  return `${base}/dashboard/go?r=${encodeURIComponent(restaurantId)}&to=${encodeURIComponent(to)}`;
}

/** Σ claimable agorot of one invoice: `claimableLines(computeInvoiceLeak(id))`. */
export async function invoiceClaimAgorot(
  db: Database,
  restaurantId: string,
  invoiceId: string,
): Promise<number> {
  return (await invoiceClaim(db, restaurantId, invoiceId)).agorot;
}

/**
 * The invoice's claimable ₪ on the BEFORE-VAT basis only (a duplicate's incl.
 * VAT or a VAT amount is never added into it), and whether it still waits for
 * its PO link (then there is nothing to claim yet, and the copy says so).
 */
export async function invoiceClaim(
  db: Database,
  restaurantId: string,
  invoiceId: string,
): Promise<{ agorot: number; inclAgorot: number; pendingLink: boolean }> {
  const inv = await computeInvoiceLeak(db, restaurantId, invoiceId);
  if (!inv) return { agorot: 0, inclAgorot: 0, pendingLink: false };
  const lines = claimableLines(inv);
  const sum = (basis: string) =>
    lines.filter((c) => c.basis === basis).reduce((n, c) => n + Math.round(c.amount * 100), 0);
  // The duplicate's claim is on the incl.-VAT basis: named on its own, never added in.
  return { agorot: sum('excl'), inclAgorot: sum('incl'), pendingLink: inv.pendingLink };
}

/**
 * The ₪ an approval names, each VAT basis as its OWN labelled figure (never
 * summed): the before-VAT claim, a duplicate invoice's incl.-VAT claim, and a
 * VAT amount (a VAT_MISMATCH finding). Null when there is nothing to claim.
 */
export function claimFigure(exclAgorot: number, inclAgorot: number, vatAgorot = 0): string | null {
  const ils = (a: number) => formatIlsAgorot(a, { maximumFractionDigits: 2 });
  const parts: string[] = [];
  if (exclAgorot > 0) parts.push(ils(exclAgorot));
  if (inclAgorot > 0) parts.push(`${ils(inclAgorot)} כולל מע״מ (חשבונית כפולה)`);
  if (vatAgorot > 0) parts.push(`${ils(vatAgorot)} מע״מ (פער במע״מ)`);
  return parts.length ? parts.join(' + ') : null;
}

/**
 * What the approval alert says about ONE invoice (Train C B1): the SAME rows and
 * ₪ as its `?invoice=` queue — `awaitingDecision` (scope all, owner view), so an
 * auto-approved info row or the ₪0 QTY_SHORT twin is never counted, and the ₪ is
 * the letters' claims rule, per VAT basis.
 */
export async function invoiceAlert(
  db: Database,
  restaurantId: string,
  invoiceId: string,
): Promise<{ count: number; figure: string | null; pendingLink: boolean }> {
  const a = await awaitingDecision(
    db,
    { session: { restaurantId, role: 'owner' } },
    { scope: 'all', filters: { invoiceIds: [invoiceId] } },
  );
  const ag = (v: number | undefined) => Math.round((v ?? 0) * 100);
  const figure = claimFigure(ag(a.ils?.excl), ag(a.ils?.incl), ag(a.ils?.vat));
  return { count: a.count, figure, pendingLink: figure == null && a.pendingLink.count > 0 };
}

/** Push / WhatsApp body: "N פערים · ₪X לבקשת זיכוי" + the link. No baked ₪ template string. */
export function approvalSummary(
  count: number,
  figure: string | null,
  link: string,
  opts: { pendingLink?: boolean } = {},
): string {
  const gaps = count === 1 ? 'פער אחד' : `${count} פערים`;
  const tail = figure
    ? ` בחשבונית · ${figure} לבקשת זיכוי`
    : opts.pendingLink
      ? ' בחשבונית · ממתינה לקישור להזמנה'
      : ' לבדיקה בחשבונית';
  return `${gaps}${tail}\n${link}`;
}

export function startMatchInvoiceWorker() {
  return makeWorker<MatchInvoiceJob>('match-invoice', processMatchInvoice);
}

/** The match-invoice job: run by the worker loop (above) and by the serverless runner (handlers.ts). */
export async function processMatchInvoice(job: WorkerJob<MatchInvoiceJob>): Promise<MatchOutput> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const db = jobDb(url);
  const { restaurantId, invoiceId } = job.data;

  // Tenant guard: job payloads are not a trust boundary — verify the invoice
  // actually belongs to the payload's restaurant before any write. Re-read
  // briefly first, in case the producer enqueued before its commit.
  const invoice = await findJobInvoice(db, restaurantId, invoiceId);
  if (!invoice) {
    throw new Error(
      `[match-invoice] invoice=${invoiceId} not found in restaurant=${restaurantId} — refusing to match`,
    );
  }

  // G-09 window — a held lone page's window-close match re-settles its cluster
  // first: a sibling still being read re-schedules it (bounded), so page 1 gets
  // no run that would block the merge (api/documents/settle.ts windowCloseGate).
  if (job.data.g09Window) {
    const gate = await windowCloseGate(db, { restaurantId, invoiceId, attempt: job.data.g09Attempt ?? 0 });
    if (gate !== 'match') {
      console.log(`[match-invoice] invoice=${invoiceId} — G-09 window: ${gate}`);
      return CLEAN;
    }
  }
  // end G-09 window
  const { result, persisted, replaced, skipped } = await matchInvoiceForJob(db, job.data);
  if (!persisted) {
    console.log(`[match-invoice] invoice=${invoiceId} — nothing to do (${skipped})`);
    return result;
  }

  // Fire notifications to each role needing attention. WhatsApp is a paid
  // feature (whatsapp_alerts) — gate it on entitlements. Push is always on.
  // A re-match after the count replaces a run whose people were already told;
  // only a first match notifies (the approvals queue shows the fresh numbers).
  // ₪ = what this invoice can actually claim (the letters' rule), never the
  // engine's raw Σ|Δ|; formatted once by the server money util. The link is
  // the branch-aware go-link to this invoice's approval page (W2-04).
  // TODO(W2-04): count and ₪ per recipient role (a manager sees manager-routed rows); today the owner's whole-invoice view.
  const alert =
    !replaced && persisted.rolesNeedingNotification.length > 0 ? await invoiceAlert(db, restaurantId, invoiceId) : null;
  // Nothing open / decidable on this invoice (auto-approved or info only): send NOTHING —
  // no push, no billed WhatsApp, no e-mail saying "0 פערים" (R4-1).
  if (alert && alert.count > 0) {
    const ent = await getEntitlements(db, restaurantId);
    const whatsappAllowed = ent.active && ent.features.includes('whatsapp_alerts');
    const link = approvalsGoLink(restaurantId, invoiceId);
    const summary = approvalSummary(alert.count, alert.figure, link, { pendingLink: alert.pendingLink });
    for (const role of persisted.rolesNeedingNotification) {
      if (whatsappAllowed) {
        await whatsapp.send(db, {
          restaurantId,
          channel: 'whatsapp',
          target: `role:${role}`,
          subject: 'דרושה החלטה לחשבונית',
          body: summary,
          relatedEntityType: 'match_run',
          relatedEntityId: persisted.matchRunId,
        });
        if (ent.billingAccountId) {
          await recordUsage(db, ent.billingAccountId, 'whatsapp_sends');
        }
      }
      await push.send(db, {
        restaurantId,
        channel: 'push',
        target: `role:${role}`,
        subject: 'דרושה החלטה',
        body: summary,
        relatedEntityType: 'match_run',
        relatedEntityId: persisted.matchRunId,
      });
    }

    // Email the REAL mailbox of each manager-tier recipient — the
    // "we caught a ₪ leak, decide now" moment. (WhatsApp/push above use the
    // symbolic role: target; email needs concrete addresses.) Idempotent at
    // the job level: an already-matched invoice skips this whole block.
    const recipients = await recipientsForRestaurant(
      db,
      restaurantId,
      persisted.rolesNeedingNotification,
    );
    if (recipients.length > 0) {
      const [sup] = await db
        .select({ name: suppliers.name })
        .from(invoices)
        .innerJoin(suppliers, eq(suppliers.id, invoices.supplierId))
        .where(eq(invoices.id, invoiceId))
        .limit(1);
      // Which item and why (UI-14): each role reads only the gaps it may see, in the order of its own queue.
      for (const role of new Set(recipients.map((r) => r.role))) {
        const gaps = await openGapsByName(db, { session: { restaurantId, role } }, invoiceId);
        if (gaps.length === 0) continue;
        const rendered = approvalNeededEmail({
          supplierName: sup?.name ?? 'ספק',
          // The queue's count (open decidable rows, no ₪0 twin); ₪ only when there is ₪ to claim.
          discrepancyCount: gaps.length,
          gaps,
          atRiskIls: null,
          claimableIls: alert.figure,
          pendingLink: alert.pendingLink,
          invoiceUrl: link,
          approvalsUrl: link,
        });
        for (const r of recipients) {
          if (r.role !== role) continue;
          await email.send(db, {
            restaurantId,
            channel: 'email',
            target: r.email,
            subject: rendered.subject,
            body: rendered.text,
            html: rendered.html,
            relatedEntityType: 'match_run',
            relatedEntityId: persisted.matchRunId,
          });
        }
      }
    }
  }

  // AU-04 A1 · a RE-match that found something NEW was told inside the match
  // transaction (matchInvoiceForJob → notifyNewFindingsOnRematch); W2-04's
  // first-match alert above is untouched.

  console.log(
    `[match-invoice] restaurant=${restaurantId} invoice=${invoiceId} ` +
      `status=${result.status} discrepancies=${persisted.discrepancyCount} ` +
      `deltaAgorot=${Math.round(result.totalDiscrepancyAmount * 100)} ` +
      `notifications=${persisted.rolesNeedingNotification.length}`,
  );

  return result;
}

/**
 * AU-04 A1: tell the roles the NEW findings route to — once per (invoice, new
 * identity set, person). A replay, or an auto re-match that adds nothing, sends nothing.
 */
async function notifyNewFindingsOnRematch(
  db: Database,
  a: { restaurantId: string; invoiceId: string; matchRunId: string; newFindings: { keys: string[]; roles: UserRole[] } },
): Promise<void> {
  const [inv] = await db
    .select({ number: invoices.invoiceNumber, supplierName: suppliers.name })
    .from(invoices)
    .innerJoin(suppliers, eq(suppliers.id, invoices.supplierId))
    .where(and(eq(invoices.id, a.invoiceId), eq(invoices.restaurantId, a.restaurantId)))
    .limit(1);
  // The invoice's claimable ₪ (the letters' rule, before VAT), never the engine Σ|Δ|.
  const leak = await invoiceClaimAgorot(db, a.restaurantId, a.invoiceId);
  const msgOf = (locale: 'he' | 'en') =>
    matchAlertBrief({
      restaurantId: a.restaurantId,
      baseUrl: appBaseUrl(),
      locale,
      invoiceId: a.invoiceId,
      invoiceRef: inv?.number?.trim() || a.invoiceId.slice(0, 8),
      supplierName: inv?.supplierName ?? 'ספק',
      newKeys: a.newFindings.keys,
      leakAgorot: leak > 0 ? leak : null,
    });
  const probe = msgOf('he');
  if (!probe) return;
  await sendBrief(db, {
    restaurantId: a.restaurantId,
    now: new Date(),
    // The identity-set hash is in the event: never the run id alone.
    event: `au:A1:${probe.dedupeSuffix.split(':').pop()}`,
    audience: { roles: a.newFindings.roles },
    entity: { type: 'match_run', id: a.matchRunId },
    perishable: false,
    payload: { automationId: 'A1', invoiceId: a.invoiceId },
    build: ({ locale }) => msgOf(locale),
  });
}
