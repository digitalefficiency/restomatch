import { createHash, randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { and, auditLog, desc, eq, goodsReceipts, inArray, purchaseOrders, sql, type Database, type UserRole } from '@restomatch/db';
import { recordAudit } from '../audit';
import { canonicalJson } from '../lifecycle/kernel';
import {
  loadConsolidatedContext,
  notesOf,
  productKey,
  proposalOf,
  type ConsolidatedContext,
  type ConsolidatedProposal,
  type ConsolidatedReviewItem,
  type DeliveryNoteData,
} from './consolidated';
import {
  MAX_FITTING_SETS,
  RESIDUAL_CAUSES,
  explainResidual,
  noteSetInput,
  noteValueAgorot,
  proposeNoteSets,
  type NoteSet,
  type NoteSetProposal,
  type NoteSetResult,
  type OutsideReason,
  type Residual,
  type ResidualCause,
} from './consolidatedPropose';

/**
 * AU-09 · the proposal a person checks, and the record that they did. The record is an audit row and
 * nothing else: it links no note, closes no gap, approves and pays nothing, and no leak, claim,
 * ledger or pay-run figure reads it. `latestSetChoice` is what a later package may read.
 */

/** As `approvals.reopen`: the screen offers 10 s, the server takes a late tap. */
export const SET_UNDO_WINDOW_MS = 15_000;

// ── What was checked, so that a change shows ─────────────────────────────────

interface Stamp {
  /** Sorted. */
  grIds: string[];
  subtotalAgorot: number;
  gapAgorot: number;
  /** The invoice's lines: product, text, quantity, unit, price, amount (not their row ids). */
  linesHash: string;
  /** The notes' goods, prices and other invoices that bill them, and the named notes with no closed receipt. */
  notesHash: string;
}

const sha = (v: unknown) => createHash('sha256').update(canonicalJson(v)).digest('hex');
const ag = (v: number) => Math.round(v * 100);
const sorted = (rows: unknown[]) => rows.map((r) => canonicalJson(r)).sort();

function stampOf(ctx: ConsolidatedContext, notes: readonly DeliveryNoteData[]): Stamp {
  const subtotalAgorot = ag(ctx.subtotalIls);
  return {
    grIds: notes.map((n) => n.grId).sort(),
    subtotalAgorot,
    gapAgorot: subtotalAgorot - notes.reduce((s, n) => s + noteValueAgorot(n), 0),
    linesHash: sha(
      sorted(ctx.lines.map((l) => [l.productId, l.supplierSku ?? null, ctx.lineTexts.get(l.id) ?? null, l.qtyBilled, l.unit, l.unitPriceBilled, l.lineTotal])),
    ),
    notesHash: sha({
      notes: sorted(
        notes.map((n) => [
          n.grId,
          n.number,
          n.alreadyBilledOn?.invoiceId ?? null,
          sorted(n.lines.map((l) => [l.productId ?? l.supplierSku ?? productKey(l), l.qtyReceived, l.unit, l.poPrice])),
        ]),
      ),
      // An invoice that lists its notes covers all of them: one found since, or gone, is a change.
      listed: ctx.listedNumbers.length > 0 ? ctx.windows.flatMap((w) => w.notes.map((n) => n.grId)).sort() : [],
      noReceipt: [...ctx.missingNoteNumbers, ...ctx.pendingNoteNumbers].sort(),
    }),
  };
}
/** What the screen showed, as one token: a check is recorded only for what is still so. */
const seenOf = (s: Stamp) => sha(s);

// ── The record ────────────────────────────────────────────────────────────────

/** The last check of a consolidated invoice's notes, as recorded (server-side: it holds a user id). */
export interface ConsolidatedSetChoice {
  choiceId: string;
  invoiceId: string;
  /** Sorted. */
  grIds: string[];
  chosenBy: string | null;
  /** The role they held when they checked it: what screens show, never a name. */
  chosenByRole: UserRole | null;
  chosenAt: Date;
  /** What the product had proposed then. `none`: no set covered the invoice, and a person checked it all the same. */
  result: NoteSetResult;
  subtotalAgorot: number;
  /** The gap they saw and its parts, signed agorot before VAT. */
  residual: { gapAgorot: number; parts: Record<ResidualCause, number>; notInSystem: number };
  /** False when the notes, the subtotal, the lines or the gap are not today what they checked. */
  upToDate: boolean;
}

interface ChoiceRow extends Stamp {
  choiceId: string;
  role: UserRole | null;
  result: NoteSetResult;
  residual: ConsolidatedSetChoice['residual'];
}

async function lastRecord(db: Database, restaurantId: string, invoiceId: string) {
  const [row] = await db
    .select({ action: auditLog.action, userId: auditLog.userId, before: auditLog.before, after: auditLog.after, at: auditLog.at })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.restaurantId, restaurantId),
        eq(auditLog.entityType, 'invoice'),
        eq(auditLog.entityId, invoiceId),
        inArray(auditLog.action, ['consolidated.set_chosen', 'consolidated.set_undone']),
      ),
    )
    .orderBy(desc(auditLog.at), desc(auditLog.id))
    .limit(1);
  return row ?? null;
}

/**
 * The check that stands for this invoice: null when nobody checked it, or the last check was taken
 * back. `upToDate` compares it with the invoice and the notes as they are now; a caller that acts on a
 * check must require it. `loaded` saves the read when the caller has the context already.
 */
export async function latestSetChoice(
  db: Database,
  restaurantId: string,
  invoiceId: string,
  loaded?: ConsolidatedContext | null,
): Promise<ConsolidatedSetChoice | null> {
  const row = await lastRecord(db, restaurantId, invoiceId);
  if (!row || row.action !== 'consolidated.set_chosen') return null;
  const was = row.after as ChoiceRow;
  const ctx = loaded === undefined ? await loadConsolidatedContext(db, restaurantId, invoiceId) : loaded;
  const today = ctx ? notesOf(ctx, was.grIds) : null;
  const { grIds, subtotalAgorot, gapAgorot, linesHash, notesHash } = was;
  return {
    choiceId: was.choiceId,
    invoiceId,
    grIds,
    chosenBy: row.userId,
    chosenByRole: was.role,
    chosenAt: row.at,
    result: was.result,
    subtotalAgorot,
    residual: was.residual,
    upToDate: !!ctx && !!today && seenOf(stampOf(ctx, today.notes)) === seenOf({ grIds, subtotalAgorot, gapAgorot, linesHash, notesHash }),
  };
}

// ── The proposal ──────────────────────────────────────────────────────────────

export interface SetOption extends Omit<NoteSet, 'qtyMisfit'> {
  /** Null for notes the search did not propose (every open note, or a person's own pick). */
  qtyMisfit: number | null;
  notes: Array<{ grId: string; number: string | null; receivedAt: string; valueAgorot: number }>;
  residual: Residual;
  /** Sent back with the check (`chooseSet`). */
  seen: string;
}

/** The check as screens get it: a role and a date, no user id. */
export interface SetChoiceView {
  choiceId: string;
  role: UserRole | null;
  at: string;
  upToDate: boolean;
}

export interface ConsolidatedSetProposal {
  mode: NoteSetProposal['mode'];
  result: NoteSetResult;
  /** At most three, the best first. */
  sets: SetOption[];
  /** More sets fit, or may fit, than are returned. */
  more: boolean;
  /**
   * What the screen compares with: the notes a person checked, when that check still holds; else the
   * one set that fits; else every open note of the period, as before (also while two sets fit: a
   * guess between them is not shown as the answer).
   */
  shown: SetOption;
  chosen: ConsolidatedProposal;
  flags: { otherMonth: ConsolidatedReviewItem[]; billedTwice: ConsolidatedReviewItem[]; notInSystem: number };
  proposalStatus: ConsolidatedProposal['status'];
  choice: SetChoiceView | null;
}

/** The proposals of the windows an invoice may bill, as one: a monthly invoice bills one of them, never a mix. */
export function mergeWindows(all: readonly NoteSetProposal[]): NoteSetProposal {
  if (all.length === 1) return all[0]!;
  const sets: NoteSet[] = [];
  for (const s of all.flatMap((p) => p.sets)) if (!sets.some((x) => x.grIds.join() === s.grIds.join())) sets.push(s);
  sets.sort((a, b) => a.qtyMisfit - b.qtyMisfit || Math.abs(a.valueGapAgorot) - Math.abs(b.valueGapAgorot));
  const truncated = all.some((p) => p.truncated);
  const tied = sets.filter((s) => s.qtyMisfit === sets[0]!.qtyMisfit).length;
  return {
    mode: all[0]!.mode,
    result: sets.length === 0 ? 'none' : tied > 1 ? 'ambiguous' : 'exact',
    sets: sets.slice(0, MAX_FITTING_SETS),
    searched: all.reduce((n, p) => n + p.searched, 0),
    truncated,
    more: all.some((p) => p.more) || sets.length > MAX_FITTING_SETS,
  };
}

function searchOf(ctx: ConsolidatedContext): NoteSetProposal {
  return mergeWindows(
    ctx.windows.map((w) =>
      proposeNoteSets(
        noteSetInput({
          subtotalAgorot: ag(ctx.subtotalIls),
          lines: ctx.lines,
          lineTexts: ctx.lineTexts,
          notes: w.notes,
          listedNumbers: ctx.listedNumbers,
          namedNumbers: ctx.namedNumbers,
        }),
      ),
    ),
  );
}

function optionOf(
  ctx: ConsolidatedContext,
  grIds: readonly string[],
  outside: ReadonlyMap<string, OutsideReason>,
): { option: SetOption; proposal: ConsolidatedProposal } | null {
  const found = notesOf(ctx, grIds);
  if (!found) return null;
  const proposal = ctx.build(found.window, found.notes);
  const stamp = stampOf(ctx, found.notes);
  return {
    proposal,
    option: {
      grIds: found.notes.map((n) => n.grId),
      qtyMisfit: null,
      valueGapAgorot: stamp.gapAgorot,
      notes: found.notes.map((n) => ({ grId: n.grId, number: n.number, receivedAt: n.receivedAt.toISOString(), valueAgorot: noteValueAgorot(n) })),
      residual: explainResidual(proposal, {
        lines: ctx.lines,
        notes: found.notes,
        lineNotes: ctx.lineNotes,
        lineTexts: ctx.lineTexts,
        outside,
        noReceipt: new Set([...ctx.missingNoteNumbers, ...ctx.pendingNoteNumbers]),
        notInSystem: ctx.missingNoteNumbers.size,
      }),
      seen: seenOf(stamp),
    },
  };
}

/** Null when the invoice is not a consolidated one (or has no supplier or no lines). */
export async function consolidatedSetProposal(db: Database, restaurantId: string, invoiceId: string): Promise<ConsolidatedSetProposal | null> {
  const ctx = await loadConsolidatedContext(db, restaurantId, invoiceId);
  if (!ctx) return null;
  const found = searchOf(ctx);
  const outside = await ctx.outsideNotes();
  const sets = found.sets.flatMap((s) => {
    const o = optionOf(ctx, s.grIds, outside);
    return o ? [{ ...o, option: { ...o.option, qtyMisfit: s.qtyMisfit } }] : [];
  });
  const choice = await latestSetChoice(db, restaurantId, invoiceId, ctx);
  const open = proposalOf(ctx)!;
  const shown =
    (choice?.upToDate ? optionOf(ctx, choice.grIds, outside) : null) ??
    (found.result === 'exact' ? sets[0] : null) ??
    optionOf(ctx, open.deliveryNotes.map((n) => n.grId), outside)!;
  const review = shown.proposal.reviewItems ?? [];
  return {
    mode: found.mode,
    result: found.result,
    sets: sets.map((s) => s.option),
    more: found.more,
    shown: shown.option,
    chosen: shown.proposal,
    flags: {
      otherMonth: review.filter((r) => r.flag === 'note_other_month'),
      billedTwice: review.filter((r) => r.flag === 'note_billed_twice'),
      notInSystem: ctx.missingNoteNumbers.size,
    },
    proposalStatus: shown.proposal.status,
    choice: choice && viewOf(choice),
  };
}

const viewOf = (c: ConsolidatedSetChoice): SetChoiceView => ({
  choiceId: c.choiceId,
  role: c.chosenByRole,
  at: c.chosenAt.toISOString(),
  upToDate: c.upToDate,
});

// ── The two presses ───────────────────────────────────────────────────────────

interface Actor {
  restaurantId: string;
  userId: string;
  role: UserRole;
}

/** One check at a time per invoice (released at commit or rollback). */
const lockInvoice = (db: Database, restaurantId: string, invoiceId: string) =>
  db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`au09:${restaurantId}:${invoiceId}`}, 0))`);

/**
 * Records that a person checked this invoice against these notes. Every note must be this
 * restaurant's (else NOT_FOUND), this supplier's (else BAD_REQUEST) and still open to the invoice,
 * and the invoice and the notes must be as the person saw them (`seen`), else CONFLICT. Writes one
 * audit row. The same check again returns the one that stands (`recorded: false`: not this press's to undo).
 */
export async function chooseSet(
  db: Database,
  actor: Actor,
  input: { invoiceId: string; grIds: readonly string[]; seen: string },
): Promise<SetChoiceView & { recorded: boolean }> {
  const { restaurantId } = actor;
  const { invoiceId } = input;
  await lockInvoice(db, restaurantId, invoiceId);
  const ctx = await loadConsolidatedContext(db, restaurantId, invoiceId);
  if (!ctx) throw new TRPCError({ code: 'BAD_REQUEST', message: 'not a consolidated invoice' });

  const ids = [...new Set(input.grIds)];
  const rows = await db
    .select({ id: goodsReceipts.id, supplierId: purchaseOrders.supplierId })
    .from(goodsReceipts)
    .leftJoin(purchaseOrders, and(eq(purchaseOrders.id, goodsReceipts.poId), eq(purchaseOrders.restaurantId, restaurantId)))
    .where(and(eq(goodsReceipts.restaurantId, restaurantId), inArray(goodsReceipts.id, ids)));
  if (rows.length !== ids.length) throw new TRPCError({ code: 'NOT_FOUND', message: 'goods receipt not found' });
  if (rows.some((r) => r.supplierId !== ctx.supplierId)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: "a delivery note of another supplier" });
  }
  const picked = optionOf(ctx, ids, await ctx.outsideNotes());
  if (!picked || picked.option.seen !== input.seen) {
    throw new TRPCError({ code: 'CONFLICT', message: 'the invoice or its delivery notes changed' });
  }

  const standing = await latestSetChoice(db, restaurantId, invoiceId, ctx);
  const stamp = stampOf(ctx, notesOf(ctx, ids)!.notes);
  if (standing?.upToDate && standing.grIds.join() === stamp.grIds.join()) return { ...viewOf(standing), recorded: false };

  const proposed = searchOf(ctx);
  const { residual } = picked.option;
  const after: ChoiceRow & Record<string, unknown> = {
    ...stamp,
    choiceId: randomUUID(),
    role: actor.role,
    automationId: 'A14',
    mode: proposed.mode,
    result: proposed.result,
    // The product's one proposal is what the person confirmed (the package's own measure).
    matchedProposal: proposed.result === 'exact' && [...proposed.sets[0]!.grIds].sort().join() === stamp.grIds.join(),
    residual: {
      gapAgorot: residual.gapAgorot,
      parts: Object.fromEntries(RESIDUAL_CAUSES.map((c) => [c, residual.parts[c].agorot])) as Record<ResidualCause, number>,
      notInSystem: residual.notInSystem,
    },
  };
  await recordAudit(db, { restaurantId, userId: actor.userId, action: 'consolidated.set_chosen', entityType: 'invoice', entityId: invoiceId, after });
  const made = await lastRecord(db, restaurantId, invoiceId);
  return { choiceId: after.choiceId, role: actor.role, at: made!.at.toISOString(), upToDate: true, recorded: true };
}

/**
 * Takes a check back: a compensating row, after which nothing is checked. Only the person who
 * checked, only inside the window, only the check that stands. Asked twice, it answers the same.
 */
export async function undoSetChoice(db: Database, actor: Actor, input: { invoiceId: string; choiceId: string }): Promise<{ undone: true }> {
  const { restaurantId } = actor;
  await lockInvoice(db, restaurantId, input.invoiceId);
  const last = await lastRecord(db, restaurantId, input.invoiceId);
  if (last?.action === 'consolidated.set_undone' && last.userId === actor.userId && (last.before as { choiceId?: string } | null)?.choiceId === input.choiceId) {
    return { undone: true };
  }
  if (last?.action !== 'consolidated.set_chosen' || (last.after as ChoiceRow).choiceId !== input.choiceId) {
    throw new TRPCError({ code: 'CONFLICT', message: 'nothing to undo' });
  }
  if (last.userId !== actor.userId) throw new TRPCError({ code: 'FORBIDDEN', message: 'only the person who checked can undo it' });
  if (last.at.getTime() < Date.now() - SET_UNDO_WINDOW_MS) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'the undo window has passed' });
  }
  await recordAudit(db, {
    restaurantId,
    userId: actor.userId,
    action: 'consolidated.set_undone',
    entityType: 'invoice',
    entityId: input.invoiceId,
    before: { choiceId: input.choiceId },
    after: { role: actor.role, automationId: 'A14' },
  });
  return { undone: true };
}
