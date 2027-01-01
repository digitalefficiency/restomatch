import { createHash, randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { and, auditLog, eq, goodsReceipts, inArray, invoices, purchaseOrders, sql, type Database, type UserRole } from '@restomatch/db';
import { recordAudit } from '../audit';
import { localDateKey } from '../contracts/core';
import { canonicalJson } from '../lifecycle/kernel';
import { CONSOLIDATED_COVERS_NOTES } from '../lifecycle/predicates';
import {
  ROUNDING_AGOROT,
  loadConsolidatedContext,
  notGoodsOf,
  notesOf,
  productKey,
  proposalOf,
  type ConsolidatedContext,
  type ConsolidatedProposal,
  type ConsolidatedReviewItem,
  type DeliveryNoteData,
  type OtherInvoice,
  type OutsideNote,
} from './consolidated';
import { loadOtherBills, standingChecks, type OtherBills } from './consolidatedBillers';
import { consolidatedReads, type ConsolidatedReads } from './consolidatedReads';
import { residualWithNoteSums } from './consolidatedNoteSums';
import {
  MAX_FITTING_SETS,
  RESIDUAL_CAUSES,
  byMisfit,
  explainResidual,
  noteSetInput,
  proposeNoteSets,
  resultOf,
  type NoteSet,
  type NoteSetProposal,
  type NoteSetResult,
  type Residual,
  type ResidualCause,
} from './consolidatedPropose';

/**
 * AU-09 · the proposal a person checks, and the record that they did. The record is an audit row and
 * nothing else: it links no note, closes no gap, approves and pays nothing, and no leak, claim,
 * ledger or pay-run figure reads it. No right depends on it either: a
 * payment on hold is released by the owner or management, with all of this in front of them, whatever
 * `clean` and `upToDate` say.
 */

// ── What was checked, so that a change shows ─────────────────────────────────

interface Stamp {
  /** Sorted. */
  grIds: string[];
  subtotalAgorot: number;
  gapAgorot: number;
  /** All that decides what is paid: the three totals and every line, charge lines too (not their row ids). */
  paidHash: string;
  /** The notes' goods, prices and other invoices that bill them, and the named notes with no closed receipt. */
  notesHash: string;
}

const sha = (v: unknown) => createHash('sha256').update(canonicalJson(v)).digest('hex');
const ag = (v: number) => Math.round(v * 100);
const sorted = (rows: unknown[]) => rows.map((r) => canonicalJson(r)).sort();

const isNamed = (ctx: ConsolidatedContext, n: DeliveryNoteData) =>
  n.number != null && (ctx.listedNumbers.includes(n.number) || ctx.namedNumbers.includes(n.number));

function stampOf(ctx: ConsolidatedContext, notes: readonly DeliveryNoteData[]): Stamp {
  const subtotalAgorot = ag(ctx.subtotalIls);
  return {
    grIds: notes.map((n) => n.grId).sort(),
    subtotalAgorot,
    gapAgorot: subtotalAgorot - notes.reduce((s, n) => s + ctx.valueOf(n), 0),
    paidHash: sha({ totals: ctx.paid.totals, lines: sorted(ctx.paid.lines) }),
    notesHash: sha({
      notes: sorted(
        notes.map((n) => [
          n.grId,
          n.number,
          n.alreadyBilledOn?.invoiceId ?? null,
          sorted(n.lines.map((l) => [l.productId ?? l.supplierSku ?? productKey(l), l.qtyReceived, l.unit, l.poPrice])),
        ]),
      ),
      // An invoice covers every note it lists or names: one found since, or gone, is a change.
      named: [...new Set(ctx.windows.flatMap((w) => w.notes.filter((n) => isNamed(ctx, n)).map((n) => n.grId)))].sort(),
      noReceipt: [...ctx.missingNoteNumbers, ...ctx.pendingNoteNumbers].sort(),
      // Only where notes are compared by their sum: a check of any other invoice keeps its token.
      ...(ctx.printed.size > 0 ? { printed: sorted([...ctx.printed].map(([number, p]) => [number, p.agorot])) } : {}),
    }),
  };
}
/** What the screen showed, as one token: a check is recorded only for what is still so. */
const seenOf = (s: Stamp) => sha(s);

/** ₪ of lines marked "not a product" that no order of the notes carries: in and out apart. */
type NotGoods = ReturnType<typeof notGoodsOf>;

// ── The record ────────────────────────────────────────────────────────────────

/**
 * What was checked, as the server found it when it recorded it. `exact`: the one set that fits ·
 * `option`: one of the sets it offered to choose from · `none`: any other notes, or all that was
 * found when a number has no note to compare.
 */
export type CheckedResult = 'exact' | 'option' | 'none';

/** What a person should still look at, beside the gap: note numbers (null: a month-total line). */
export interface SetReview {
  billedTwice: Array<string | null>;
  otherMonth: Array<string | null>;
  notInSystem: string[];
  /** Received, and not closed yet. */
  beingCounted: string[];
  /** The search was cut: other sets may fit. */
  cut: boolean;
  /** Numbers of other month invoices of the same time whose notes nobody knows: one may bill these. */
  sameMonth: Array<string | null>;
  /** Lines marked "not a product" that are not ₪0: nothing compares them. */
  notGoods: NotGoods;
}

/** The last check of a consolidated invoice's notes (server-side: it holds a user id). */
export interface ConsolidatedSetChoice {
  choiceId: string;
  invoiceId: string;
  /** Sorted. */
  grIds: string[];
  chosenBy: string | null;
  /** The role they held when they checked it: what screens show, never a name. */
  chosenByRole: UserRole | null;
  chosenAt: Date;
  /** As they are now (as recorded, when the notes are no longer open to the invoice). */
  result: CheckedResult;
  review: SetReview;
  /**
   * The system has nothing left to ask now, whatever was true at the press: these notes are the one set
   * that fits, there is no gap and no part of one beyond rounding, nothing to review, no finding on the
   * invoice itself (totals or VAT that do not add up), and the invoice still waits for a check (it is
   * not matched, approved, paid, or being read again).
   *
   * It is not "nothing is wrong", and no right may depend on it. It cannot see that one of these notes
   * is billed on an ordinary invoice which the matcher paired to nothing, or to one note of two; on a
   * month invoice whose numbers are on no receipt; or on an invoice more than 30 days away.
   */
  clean: boolean;
  subtotalAgorot: number;
  /** The gap they saw and its parts, signed agorot before VAT. */
  residual: { gapAgorot: number; parts: Record<ResidualCause, number>; notInSystem: number };
  /**
   * False when the notes, a total, a line or the gap are not today what they checked; when a note is
   * billed, or checked, on another invoice too; and when the invoice is now disputed, a duplicate,
   * superseded or credited.
   */
  upToDate: boolean;
}

interface ChoiceRow extends Stamp {
  choiceId: string;
  role: UserRole | null;
  /** These three as they were at the press: history, never an answer. */
  result: CheckedResult;
  review: SetReview;
  clean: boolean;
  residual: ConsolidatedSetChoice['residual'];
}

// ── A delivery is billed once ────────────────────────────────────────────────

/** A note of a window that another invoice bills: by its match run, by an earlier list, or by a standing check. */
interface TakenNote {
  note: DeliveryNoteData;
  by: OtherInvoice;
  checked: boolean;
}
/** `free`: the context without the taken notes. All that AU-09 proposes, compares and records is on it. */
interface OpenNotes {
  ctx: ConsolidatedContext;
  free: ConsolidatedContext;
  taken: ReadonlyMap<string, TakenNote>;
  bills: OtherBills;
}

async function openNotesOf(reads: ConsolidatedReads, ctx: ConsolidatedContext): Promise<OpenNotes> {
  const checks = await standingChecks(reads, ctx.otherInvoices.map((o) => o.invoiceId));
  const checkedOn = new Map<string, OtherInvoice>();
  for (const { disputed, ...by } of ctx.otherInvoices) if (!disputed) for (const grId of checks.get(by.invoiceId) ?? []) checkedOn.set(grId, by);
  const taken = new Map<string, TakenNote>();
  for (const note of ctx.windows.flatMap((w) => w.notes)) {
    const checked = checkedOn.get(note.grId);
    const by = checked ?? note.alreadyBilledOn;
    if (by) taken.set(note.grId, { note, by, checked: !!checked });
  }
  return { ctx, taken, bills: await loadOtherBills(reads, ctx, checks), free: { ...ctx, windows: ctx.windows.map((w) => ({ ...w, notes: w.notes.filter((n) => !taken.has(n.grId)) })) } };
}

/**
 * The check that stands for this invoice: null when nobody checked it, or the last check was taken
 * back. All it says of the invoice is worked out from the invoice and the notes as they are now, by the
 * same function as the press. `loaded` saves the read when the caller has it already.
 */
export async function latestSetChoice(
  db: Database,
  restaurantId: string,
  invoiceId: string,
  loaded?: Loaded | null,
  reads: ConsolidatedReads = consolidatedReads(db, restaurantId),
): Promise<ConsolidatedSetChoice | null> {
  const row = await reads.lastCheck(invoiceId);
  if (!row || row.action !== 'consolidated.set_chosen') return null;
  const was = row.after as ChoiceRow;
  const now = loaded ?? (await loadSets(db, restaurantId, invoiceId, reads));
  const picked = now?.ctx.active ? compare(now, was.grIds) : null;
  const verdict = now && picked ? verdictOf(now, picked) : { result: was.result, review: was.review, clean: false };
  const { grIds, subtotalAgorot, gapAgorot, paidHash, notesHash } = was;
  return {
    choiceId: was.choiceId,
    invoiceId,
    grIds,
    chosenBy: row.userId,
    chosenByRole: was.role,
    chosenAt: row.at,
    ...verdict,
    subtotalAgorot,
    residual: was.residual,
    upToDate: picked?.option.seen === seenOf({ grIds, subtotalAgorot, gapAgorot, paidHash, notesHash }),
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
   * one set that was found; else every open note of the period (also while two sets fit: a guess
   * between them is not shown as the answer). Never a note that another invoice bills.
   */
  shown: SetOption;
  /**
   * The line-by-line comparison under it: with the same notes, unless the invoice leans on a note that
   * another one bills, or of another month. Then it is today's read, unchanged: without that note its
   * goods would read "not received", and a letter would ask the supplier for them.
   */
  chosen: ConsolidatedProposal;
  flags: {
    otherMonth: ConsolidatedReviewItem[];
    /** With the invoice that bills each. `noteNumber` null: a month-total line, a note with no number (its day is given), or the invoice's own number. */
    billedTwice: ConsolidatedReviewItem[];
    /** Other month invoices of the same time whose notes nobody knows. */
    sameMonth: OtherInvoice[];
    notGoods: NotGoods;
    notInSystem: number;
    /** Notes of the period left out because a person checked another invoice against them. */
    checkedElsewhere: number;
  };
  /** The server takes a check now: the invoice is open, and there are notes to check. */
  canCheck: boolean;
  /** There is a check, and it can still be taken back. */
  canUndo: boolean;
  proposalStatus: ConsolidatedProposal['status'];
  choice: SetChoiceView | null;
}

/**
 * The proposals of the windows an invoice may bill, as one: a monthly invoice bills one of them, never
 * a mix. A window that has more of the notes the lines name is the better one.
 */
export function mergeWindows(windows: readonly NoteSetProposal[]): NoteSetProposal {
  if (windows.length === 1) return windows[0]!;
  const absent = Math.min(...windows.map((p) => p.absent));
  const all = windows.filter((p) => p.absent === absent);
  const sets: NoteSet[] = [];
  for (const s of all.flatMap((p) => p.sets)) if (!sets.some((x) => x.grIds.join() === s.grIds.join())) sets.push(s);
  sets.sort((a, b) => byMisfit(a, b) || Math.abs(a.valueGapAgorot) - Math.abs(b.valueGapAgorot));
  const truncated = all.some((p) => p.truncated);
  return {
    mode: all[0]!.mode,
    result: resultOf(sets, truncated, absent),
    sets: sets.slice(0, MAX_FITTING_SETS),
    searched: all.reduce((n, p) => n + p.searched, 0),
    truncated,
    more: all.some((p) => p.more) || sets.length > MAX_FITTING_SETS,
    absent,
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
          lineNotes: ctx.lineNotes,
          // Goods of a note that is billed by its sum are on no line.
          notes: w.notes.map((n) => (n.number && ctx.printed.has(n.number) ? { ...n, lines: [] } : n)),
          listedNumbers: ctx.listedNumbers,
          namedNumbers: ctx.namedNumbers,
        }),
      ),
    ),
  );
}

/** One read of the invoice, as all of AU-09 needs it. */
interface Loaded extends OpenNotes {
  found: NoteSetProposal;
  outside: ReadonlyMap<string, OutsideNote>;
}
async function loadSets(db: Database, restaurantId: string, invoiceId: string, reads: ConsolidatedReads = consolidatedReads(db, restaurantId)): Promise<Loaded | null> {
  const ctx = await loadConsolidatedContext(db, restaurantId, invoiceId, reads);
  return ctx && loadedOf(await openNotesOf(reads, ctx));
}
const loadedOf = (open: OpenNotes): Loaded => ({ ...open, found: searchOf(open.free), outside: open.ctx.outsideNotes });

interface Compared {
  option: SetOption;
  proposal: ConsolidatedProposal;
  review: { billedTwice: ConsolidatedReviewItem[]; otherMonth: ConsolidatedReviewItem[]; sameMonth: OtherInvoice[]; notGoods: NotGoods };
}

/** The invoice against these notes; null when they are not all open to it. */
function compare({ free, taken, outside, bills }: Loaded, grIds: readonly string[]): Compared | null {
  const found = notesOf(free, grIds);
  if (!found) return null;
  const bySum = (n: DeliveryNoteData) => n.number != null && free.printed.has(n.number);
  const elsewhere = new Map(
    [...[...taken.values()].map((t) => [t.note, t.by] as const), ...found.notes.flatMap((n) => (bills.byNote.has(n.grId) ? [[n, bills.byNote.get(n.grId)!] as const] : []))]
      .filter(([n]) => bySum(n))
      .map(([n, otherInvoice]) => [n.number!, { why: 'billedTwice' as const, otherInvoice, receivedOn: localDateKey(n.receivedAt, free.timeZone) }]),
  );
  const proposal = free.build(found.window, found.notes, elsewhere);
  const stamp = stampOf(free, found.notes);
  const byLine = new Set(free.lineNotes.values());
  const twice = [...taken.values()].filter((t) => isNamed(free, t.note));
  const byLines = explainResidual(proposal, {
    lines: free.lines,
    notes: found.notes.filter((n) => !bySum(n)),
    lineNotes: free.lineNotes,
    lineTexts: free.lineTexts,
    outside: new Map([...[...outside].map(([n, o]) => [n, o.why] as const), ...twice.map((t) => [t.note.number!, 'billedTwice'] as const)]),
    twice: twice.filter((t) => !byLine.has(t.note.number!) && !bySum(t.note)).map((t) => t.note),
    notInSystem: free.missingNoteNumbers.size,
  });
  const residual = residualWithNoteSums(byLines, proposal);

  /** Null when no line of the gap is this note's: its ₪ is not known here, and is never ₪0. */
  const amountOf = (cause: 'billedTwice' | 'otherMonth', number: string) =>
    residual.parts[cause].lines.filter((l) => l.noteNumber === number).reduce((s, l) => s + l.agorot, 0) / 100 || null;
  const billedOn = new Map([
    ...[...outside].flatMap(([n, o]) => (o.why === 'billedTwice' ? [[n, o.otherInvoice] as const] : [])),
    ...twice.map((t) => [t.note.number!, t.by] as const),
  ]);
  const items = (flag: ConsolidatedReviewItem['flag'], more: ConsolidatedReviewItem[]) => {
    const own = new Set(more.map((m) => m.noteNumber));
    return [...more, ...(proposal.reviewItems ?? []).filter((r) => r.flag === flag && (r.noteNumber == null || !own.has(r.noteNumber)))];
  };
  const twiceItem = (noteNumber: string | null, otherInvoice: OtherInvoice | null, more: Partial<ConsolidatedReviewItem> = {}): ConsolidatedReviewItem => ({
    flag: 'note_billed_twice', tier: 'T2', noteNumber, amountIls: null, otherInvoice, blocksMatched: true, ...more,
  });
  return {
    proposal,
    review: {
      billedTwice: items(
        'note_billed_twice',
        [
          ...[...billedOn].map(([number, by]) => twiceItem(number, by, { amountIls: amountOf('billedTwice', number) })),
          // Notes among those compared that another invoice asks for too.
          ...found.notes.flatMap((n) => {
            const by = bills.byNote.get(n.grId);
            return by && !(n.number && billedOn.has(n.number)) ? [twiceItem(n.number, by, n.number ? {} : { receivedOn: localDateKey(n.receivedAt, free.timeZone) })] : [];
          }),
          ...(bills.sameNumber ? [twiceItem(null, bills.sameNumber)] : []),
        ],
      ),
      sameMonth: bills.sameMonth,
      notGoods: notGoodsOf(free, found.notes),
      otherMonth: items(
        'note_other_month',
        [...outside].flatMap(([noteNumber, o]) =>
          o.why === 'otherMonth' && !proposal.reviewItems?.some((r) => r.flag === 'note_other_month' && r.noteNumber === noteNumber)
            ? [{ flag: 'note_other_month', tier: 'warn', noteNumber, amountIls: amountOf('otherMonth', noteNumber), otherInvoice: null, receivedOn: o.receivedOn, blocksMatched: true }]
            : [],
        ),
      ),
    },
    option: {
      grIds: found.notes.map((n) => n.grId),
      qtyMisfit: null,
      valueGapAgorot: stamp.gapAgorot,
      notes: found.notes.map((n) => ({ grId: n.grId, number: n.number, receivedAt: n.receivedAt.toISOString(), valueAgorot: free.valueOf(n) })),
      residual,
      seen: seenOf(stamp),
    },
  };
}

/** A check is taken only while the invoice waits for one: read, and not decided, disputed or void. */
const takesCheck = (ctx: ConsolidatedContext) => ctx.status === 'parsed' && ctx.active;

const isSettled = (status: string) => (CONSOLIDATED_COVERS_NOTES as readonly string[]).includes(status);

/** Subtotal + VAT is the total to pay, but for cash rounding. No finding says so when it is not. */
function addsUp(ctx: ConsolidatedContext): boolean {
  const [excl, vat, incl] = ctx.paid.totals;
  return excl != null && vat != null && incl != null && isRounding(ag(Number(excl)) + ag(Number(vat)) - ag(Number(incl)));
}

const isRounding = (agorot: number) => Math.abs(agorot) <= ROUNDING_AGOROT;

/**
 * What a check of these notes is worth, now. The one place that says so: the press records its answer as
 * history, and every later read asks again.
 */
function verdictOf({ free, found }: Loaded, { option, proposal, review: items }: Compared): Pick<ConsolidatedSetChoice, 'result' | 'review' | 'clean'> {
  const ids = [...option.grIds].sort().join();
  const offered = found.sets.findIndex((x) => [...x.grIds].sort().join() === ids);
  const result: CheckedResult =
    found.result === 'exact' ? (offered === 0 ? 'exact' : offered > 0 ? 'option' : 'none') : found.result === 'ambiguous' && offered >= 0 ? 'option' : 'none';
  const review: SetReview = {
    billedTwice: items.billedTwice.map((r) => r.noteNumber),
    otherMonth: items.otherMonth.map((r) => r.noteNumber),
    notInSystem: [...free.missingNoteNumbers].sort(),
    beingCounted: [...free.pendingNoteNumbers].sort(),
    cut: found.truncated,
    sameMonth: items.sameMonth.map((o) => o.invoiceNumber),
    notGoods: items.notGoods,
  };
  const { residual } = option;
  // A sum printed for a whole note may be off by an agora for each line that was rounded.
  const sums = proposal.noteSums ?? [];
  const slack = Math.max(ROUNDING_AGOROT, sums.length > 0 ? notesOf(free, option.grIds)!.notes.reduce((t, n) => t + n.lines.length, 0) : 0);
  const clean =
    sums.every((r) => r.state === 'fits' || r.state === 'no_sum') &&
    !free.vatOff &&
    takesCheck(free) &&
    result === 'exact' &&
    !review.cut &&
    !review.notGoods &&
    review.billedTwice.length + review.otherMonth.length + review.notInSystem.length + review.beingCounted.length + review.sameMonth.length === 0 &&
    (proposal.reviewItems ?? []).length + (proposal.pendingNotes ?? []).length === 0 &&
    Math.abs(residual.gapAgorot) <= slack &&
    Math.abs(residual.parts.unexplained.restAgorot) <= slack &&
    RESIDUAL_CAUSES.every((c) => residual.parts[c].lines.every((l) => isRounding(l.agorot))) &&
    // A finding of ₪0 is not rounding: its ₪ is not known.
    proposal.findings.every((f) => f.severity === 'info' || (f.type !== 'DUPLICATE_INVOICE' && f.deltaAmount !== 0 && isRounding(ag(f.deltaAmount)))) &&
    // Every line compared is a line of this invoice (none of another page of its document).
    free.lines.every((l) => free.lineTexts.has(l.id)) &&
    addsUp(free);
  return { result, review, clean };
}

/** Null when the invoice is not a consolidated one (or has no supplier or no lines). */
export async function consolidatedSetProposal(db: Database, restaurantId: string, invoiceId: string): Promise<ConsolidatedSetProposal | null> {
  const loaded = await loadSets(db, restaurantId, invoiceId);
  if (!loaded) return null;
  const { ctx, free, taken, found } = loaded;
  const sets = found.sets.flatMap((s) => {
    const c = compare(loaded, s.grIds);
    return c ? [{ ...c, option: { ...c.option, qtyMisfit: s.qtyMisfit } }] : [];
  });
  const choice = await latestSetChoice(db, restaurantId, invoiceId, loaded);
  const standing = standingOf(loaded, choice);
  const shown = shownOf(loaded, standing, sets[0]);
  const leansOnTaken = [...taken.values()].some((t) => isNamed(ctx, t.note));
  // Notes compared by their sum say for each what it is: the same answer above and below.
  const asToday = ctx.printed.size === 0 && (leansOnTaken || loaded.outside.size > 0 || (taken.size > 0 && !standing && found.result !== 'exact'));
  const chosen = asToday ? proposalOf(ctx)! : shown.proposal;
  return {
    mode: found.mode,
    result: found.result,
    sets: sets.map((s) => s.option),
    more: found.more,
    shown: shown.option,
    chosen,
    flags: {
      ...shown.review,
      notInSystem: ctx.missingNoteNumbers.size,
      checkedElsewhere: [...taken.values()].filter((t) => t.checked).length,
    },
    canCheck: takesCheck(ctx) && (shown.option.grIds.length > 0 || sets.length > 0),
    canUndo: choice != null && !isSettled(ctx.status),
    proposalStatus: chosen.status,
    choice: choice && viewOf(choice),
  };
}

const standingOf = (loaded: Loaded, choice: ConsolidatedSetChoice | null): Compared | null => (choice?.upToDate ? compare(loaded, choice.grIds) : null);

/** What the screen compares with (`ConsolidatedSetProposal.shown`). `first`: the best set that was found. */
function shownOf(loaded: Loaded, standing: Compared | null, first: Compared | undefined): Compared {
  return (
    standing ??
    (loaded.found.result !== 'ambiguous' ? first : null) ??
    compare(loaded, proposalOf(loaded.free)!.deliveryNotes.map((n) => n.grId))!
  );
}

/**
 * For the release for payment (`consolidatedRelease.ts`): whether the notes the panel shows leave nothing
 * to ask, and a token of all of it. Another note, sum, line, other invoice or state gives another token.
 * Null when the invoice cannot be compared (no supplier or no lines).
 */
export async function shownComparison(db: Database, restaurantId: string, invoiceId: string): Promise<ShownComparison | null> {
  return (await shownComparisons(db, restaurantId, [invoiceId])).get(invoiceId) ?? null;
}
export interface ShownComparison {
  seen: string;
  fits: boolean;
  gapAgorot: number;
}

/** `shownComparison` of many invoices. Step by step for all of them, so that each step asks the database once. */
export async function shownComparisons(db: Database, restaurantId: string, invoiceIds: readonly string[]): Promise<Map<string, ShownComparison>> {
  const reads = consolidatedReads(db, restaurantId);
  const contexts = (await Promise.all(invoiceIds.map((id) => loadConsolidatedContext(db, restaurantId, id, reads)))).flatMap((ctx) => ctx ?? []);
  const open = await Promise.all(contexts.map((ctx) => openNotesOf(reads, ctx)));
  const shown = await Promise.all(
    open.map(async (notes) => {
      const loaded = loadedOf(notes);
      const choice = await latestSetChoice(db, restaurantId, loaded.ctx.invoiceId, loaded, reads);
      return [loaded.ctx.invoiceId, shownNow(loaded, choice)] as const;
    }),
  );
  return new Map(shown);
}

function shownNow(loaded: Loaded, choice: ConsolidatedSetChoice | null): ShownComparison {
  const best = loaded.found.result === 'ambiguous' ? undefined : loaded.found.sets[0];
  const shown = shownOf(loaded, standingOf(loaded, choice), (best && compare(loaded, best.grIds)) ?? undefined);
  const { result, review, clean } = verdictOf(loaded, shown);
  return {
    seen: sha({ shown: shown.option.seen, result, review, clean, status: loaded.ctx.status, active: loaded.ctx.active }),
    fits: clean,
    gapAgorot: shown.option.residual.gapAgorot,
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

/**
 * One check at a time per supplier (released at commit or rollback): two invoices of one supplier can
 * want the same note, and the second press must see what the first recorded.
 */
export async function lockSupplier(db: Database, restaurantId: string, invoiceId: string): Promise<string | null> {
  const [inv] = await db
    .select({ supplierId: invoices.supplierId })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId)))
    .limit(1);
  const supplierId = inv?.supplierId ?? null;
  await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`au09:${restaurantId}:${supplierId ?? invoiceId}`}, 0))`);
  return supplierId;
}
/** Rows written under the lock carry the time it was held: `now()` is when the transaction began, before the wait. */
export const HELD_AT = sql`clock_timestamp()`;

/**
 * Records that a person checked this invoice against these notes. Every note must be this
 * restaurant's (else NOT_FOUND), this supplier's (else BAD_REQUEST) and still open to the invoice (not
 * billed or checked on another), the invoice must be one the screen offers the mark on, and it and the
 * notes must be as the person saw them (`seen`), else CONFLICT. Writes one
 * audit row. The same check again returns the one that stands (`recorded: false`: not this press's to undo).
 */
export async function chooseSet(
  db: Database,
  actor: Actor,
  input: { invoiceId: string; grIds: readonly string[]; seen: string },
): Promise<SetChoiceView & { recorded: boolean }> {
  const { restaurantId } = actor;
  const { invoiceId } = input;
  const supplierId = await lockSupplier(db, restaurantId, invoiceId);
  const loaded = await loadSets(db, restaurantId, invoiceId);
  if (!loaded) throw new TRPCError({ code: 'BAD_REQUEST', message: 'not a consolidated invoice' });
  const { free, found } = loaded;
  // The lock is the supplier's: an invoice moved to another one meanwhile is not under it.
  if (free.supplierId !== supplierId) throw new TRPCError({ code: 'CONFLICT', message: 'the invoice changed' });

  const ids = [...new Set(input.grIds)];
  const rows = await db
    .select({ id: goodsReceipts.id, supplierId: purchaseOrders.supplierId })
    .from(goodsReceipts)
    .leftJoin(purchaseOrders, and(eq(purchaseOrders.id, goodsReceipts.poId), eq(purchaseOrders.restaurantId, restaurantId)))
    .where(and(eq(goodsReceipts.restaurantId, restaurantId), inArray(goodsReceipts.id, ids)));
  if (rows.length !== ids.length) throw new TRPCError({ code: 'NOT_FOUND', message: 'goods receipt not found' });
  if (rows.some((r) => r.supplierId !== supplierId)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: "a delivery note of another supplier" });
  }
  if (!takesCheck(free)) throw new TRPCError({ code: 'CONFLICT', message: 'the invoice no longer takes a check' });
  const picked = compare(loaded, ids);
  if (!picked || picked.option.seen !== input.seen) {
    throw new TRPCError({ code: 'CONFLICT', message: 'the invoice or its delivery notes changed' });
  }

  const standing = await latestSetChoice(db, restaurantId, invoiceId, loaded);
  const stamp = stampOf(free, notesOf(free, ids)!.notes);
  if (standing?.upToDate && standing.grIds.join() === stamp.grIds.join()) return { ...viewOf(standing), recorded: false };

  // What they chose, decided here and not by what the screen sent.
  const verdict = verdictOf(loaded, picked);
  const { residual } = picked.option;
  const after: ChoiceRow & Record<string, unknown> = {
    ...stamp,
    choiceId: randomUUID(),
    role: actor.role,
    automationId: 'A14',
    mode: found.mode,
    proposed: found.result,
    ...verdict,
    // The product's one proposal is what the person confirmed (the package's own measure).
    matchedProposal: verdict.result === 'exact',
    residual: {
      gapAgorot: residual.gapAgorot,
      parts: Object.fromEntries(RESIDUAL_CAUSES.map((c) => [c, residual.parts[c].agorot])) as Record<ResidualCause, number>,
      notInSystem: residual.notInSystem,
    },
  };
  await recordAudit(db, { restaurantId, userId: actor.userId, action: 'consolidated.set_chosen', entityType: 'invoice', entityId: invoiceId, after, at: HELD_AT });
  const [mine] = await db
    .select({ at: auditLog.at })
    .from(auditLog)
    .where(and(eq(auditLog.restaurantId, restaurantId), eq(auditLog.entityId, invoiceId), inArray(auditLog.action, ['consolidated.set_chosen', 'consolidated.set_undone']), sql`${auditLog.after}->>'choiceId' = ${after.choiceId}`))
    .limit(1);
  return { choiceId: after.choiceId, role: actor.role, at: mine!.at.toISOString(), upToDate: true, recorded: true };
}

/**
 * Takes the check that stands back: a compensating row with the role, after which nothing is checked. By
 * anyone who may check, whenever they see it is wrong; not once the invoice is matched, approved or paid.
 * Asked twice, it answers the same.
 */
export async function undoSetChoice(db: Database, actor: Actor, input: { invoiceId: string; choiceId: string }): Promise<{ undone: true }> {
  const { restaurantId } = actor;
  // Lock order, everywhere: invoice rows in id order, recovery, supplier, receipt.
  // Held to the end: an approval at the same moment waits, or is seen here.
  const [inv] = await db
    .select({ status: invoices.status })
    .from(invoices)
    .where(and(eq(invoices.id, input.invoiceId), eq(invoices.restaurantId, restaurantId)))
    .for('share');
  await lockSupplier(db, restaurantId, input.invoiceId);
  const last = await consolidatedReads(db, restaurantId).lastCheck(input.invoiceId);
  if (last?.action === 'consolidated.set_undone' && (last.before as { choiceId?: string } | null)?.choiceId === input.choiceId) {
    return { undone: true };
  }
  if (last?.action !== 'consolidated.set_chosen' || (last.after as ChoiceRow).choiceId !== input.choiceId) {
    throw new TRPCError({ code: 'CONFLICT', message: 'nothing to undo' });
  }
  if (!inv || isSettled(inv.status)) throw new TRPCError({ code: 'CONFLICT', message: 'the invoice is already decided' });
  await recordAudit(db, {
    restaurantId,
    userId: actor.userId,
    action: 'consolidated.set_undone',
    entityType: 'invoice',
    entityId: input.invoiceId,
    before: { choiceId: input.choiceId },
    after: { role: actor.role, automationId: 'A14' },
    at: HELD_AT,
  });
  return { undone: true };
}
