/**
 * Pure rules of the ₪-back tracker screen (unit-tested). Money is integer
 * agorot, as the recovery router returns it; formatting stays at display.
 */

import { amountBasisOf, type AmountBasis } from '../approvals/desk-facts';

export type RecoveryStatus =
  | 'claimed'
  | 'letter_sent'
  | 'acknowledged'
  | 'credited'
  | 'recovered'
  | 'disputed'
  | 'written_off';

/**
 * The allowed moves come from the SERVER (`recovery.list` → `next[]`, from
 * packages/api lifecycle.ts): this screen never mirrors the transition table.
 */
export interface NextEdge {
  to: RecoveryStatus;
  requiresReason: boolean;
  terminal: boolean;
  undoable: boolean;
}

/**
 * Ask recovery.list for EVERY claim (packages/api MAX_CLAIMS) — screens that sum
 * claims (letters, banner, tab counts) must never sum a 200-row first page.
 */
export const ALL_CLAIMS = 5000;

/** Waiting on the supplier (the countdown runs) — packages/api AWAITING_SUPPLIER. */
export const AWAITING: readonly RecoveryStatus[] = ['claimed', 'letter_sent', 'acknowledged'];
export const CLOSED: readonly RecoveryStatus[] = ['recovered', 'written_off'];
/** Claims still asking the supplier for money (no credit note yet) — packages/api ASKING_STATUSES. */
export const ASKING: readonly RecoveryStatus[] = ['claimed', 'letter_sent', 'acknowledged', 'disputed'];

/**
 * G-14 Q3 R5-4 · a claim the invoice cap leaves at ₪0 before anything came back (still asking,
 * nothing credited, capped share below its stored amount, nothing owed). It shows "₪0 · of ₪X
 * (cap reached)", is not "to send" (not listed for sending, never batch-sent), gets no step button
 * and is never auto-written off. A claim credited its full capped share is not capped away.
 * Twin of packages/api recovery/cappedAway isCappedAway; both run CAPPED_AWAY_CASES.
 */
export function isCappedAway(c: {
  status: RecoveryStatus;
  outstandingAgorot: number;
  amountAgorot: number;
  creditedAgorot: number;
  cappedAgorot?: number;
}): boolean {
  return (
    ASKING.includes(c.status) &&
    c.creditedAgorot === 0 &&
    c.outstandingAgorot <= 0 &&
    (c.cappedAgorot ?? c.amountAgorot) < c.amountAgorot
  );
}

/** What a claim stands for on the desk's basis: its capped share, never below what came back (api cappedAgorot). */
export function basisOf(c: { amountAgorot: number; cappedAgorot?: number }): number {
  return c.cappedAgorot ?? c.amountAgorot;
}

/** Moves that need a deliberate confirm (they end the claim): never a deferred one-tap. */
export const CONFIRMED_MOVES: readonly RecoveryStatus[] = ['written_off', 'recovered'];

/** The one primary step per status. `credit` = open the credit-note form (not a bare status flip). */
export type NextStep = { kind: 'move'; to: RecoveryStatus } | { kind: 'credit' } | null;
export function nextStep(status: RecoveryStatus): NextStep {
  switch (status) {
    case 'claimed':
      return { kind: 'move', to: 'letter_sent' };
    case 'letter_sent':
    case 'acknowledged':
    case 'disputed':
      return { kind: 'credit' };
    case 'credited':
      return { kind: 'move', to: 'recovered' };
    case 'written_off':
      return { kind: 'move', to: 'claimed' };
    default:
      return null;
  }
}

const tos = (next: ReadonlyArray<NextEdge | RecoveryStatus>): RecoveryStatus[] => next.map((e) => (typeof e === 'string' ? e : e.to));

/** The moves left for the ⋯ menu: the server's allowed moves except the primary step. */
export function menuMoves(status: RecoveryStatus, next: ReadonlyArray<NextEdge | RecoveryStatus>): RecoveryStatus[] {
  const primary = nextStep(status);
  return tos(next).filter((s) => !(primary?.kind === 'move' && primary.to === s));
}

/** Moves valid for EVERY selected claim (one batch call can then never half-fail on the lifecycle). */
export function batchMoves(nexts: ReadonlyArray<ReadonlyArray<NextEdge | RecoveryStatus>>): RecoveryStatus[] {
  if (nexts.length === 0) return [];
  const [first, ...rest] = nexts.map(tos);
  return first!.filter((to) => rest.every((n) => n.includes(to)));
}

/**
 * Largest-remainder (Hamilton) rounding of agorot parts to whole shekels, so the
 * printed parts add up to the printed whole: Σ round(parts) === round(Σ parts).
 */
export function hamiltonShekels(partsAgorot: ReadonlyArray<number>): number[] {
  const total = partsAgorot.reduce((s, v) => s + v, 0);
  const target = Math.round(total / 100);
  const floors = partsAgorot.map((v) => Math.floor(v / 100));
  let left = target - floors.reduce((s, v) => s + v, 0);
  const order = partsAgorot
    .map((v, i) => ({ i, rem: v / 100 - Math.floor(v / 100) }))
    .sort((a, b) => b.rem - a.rem || a.i - b.i);
  const out = [...floors];
  for (const { i } of order) {
    if (left <= 0) break;
    out[i]! += 1;
    left -= 1;
  }
  return out;
}

export interface FunnelInput {
  claimedAgorot: number;
  creditedAgorot: number;
  recoveredAgorot: number;
  outstandingAgorot: number;
  disputedAgorot: number;
  writtenOffAgorot: number;
}

export type FunnelPart = 'returned' | 'credited' | 'open' | 'disputed' | 'writtenOff';
export interface Funnel {
  /** Agorot per part; the parts partition what was claimed. */
  agorot: Record<FunnelPart, number>;
  /** Whole shekels per part (Hamilton) — they sum to `totalShekels`. */
  shekels: Record<FunnelPart, number>;
  totalAgorot: number;
  totalShekels: number;
  /** Stages נדרש → זוכה → הוחזר in whole shekels, from the same rounded parts. */
  stages: { claimed: number; credited: number; returned: number };
}

/**
 * נדרש = הוחזר + זוכה (טרם הוחזר) + פתוח + במחלוקת + ויתרנו. Every claimed agora
 * is in exactly one part: credited covers recovered, outstanding covers disputed,
 * written-off covers the shortfall of a claim recovered for less than asked.
 */
export function funnelOf(s: FunnelInput): Funnel {
  const agorot: Record<FunnelPart, number> = {
    returned: s.recoveredAgorot,
    credited: Math.max(0, s.creditedAgorot - s.recoveredAgorot),
    open: Math.max(0, s.outstandingAgorot - s.disputedAgorot),
    disputed: s.disputedAgorot,
    writtenOff: s.writtenOffAgorot,
  };
  const keys = Object.keys(agorot) as FunnelPart[];
  const rounded = hamiltonShekels(keys.map((k) => agorot[k]));
  const shekels = Object.fromEntries(keys.map((k, i) => [k, rounded[i]!])) as Record<FunnelPart, number>;
  const totalAgorot = keys.reduce((sum, k) => sum + agorot[k], 0);
  const totalShekels = rounded.reduce((a, b) => a + b, 0);
  return {
    agorot,
    shekels,
    totalAgorot,
    totalShekels,
    stages: { claimed: totalShekels, credited: shekels.returned + shekels.credited, returned: shekels.returned },
  };
}

/**
 * Days to wait for the supplier's answer after the letter (or the claim) — owner
 * decision 31.10: a week. The value is @restomatch/api CLAIM_ANSWER_DAYS (= the
 * reminder job's OVERDUE_DAYS); this module runs in the browser, which cannot import
 * the server package, so a unit test locks the two equal.
 */
export const ANSWER_DAYS = 7;
/** The countdown turns amber in the second half of the window (≤ 3 of 7 days left). */
export const ANSWER_WARN_DAYS = Math.floor(ANSWER_DAYS / 2);

function israelDay(iso: string): number {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(new Date(iso))
    .split('-')
    .map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d) / 86_400_000;
}

export type Countdown =
  /** Not sent yet: whole days the request waits to be sent. Nobody was asked, so nobody is late. */
  | { tone: 'neutral'; daysToSend: number }
  | { tone: 'neutral' | 'warn'; daysLeft: number; dueIso: string }
  | { tone: 'danger'; daysLate: number; dueIso: string };

/**
 * The chip beside a request's status. The count for an answer starts only when the letter was sent
 * (letterSentAt + ANSWER_DAYS; an acknowledged request with no letter date counts from claimedAt, as
 * the server's chase rule does). A request still to send says how long it waits to be sent
 * (letterSentAt of a reopened one is the day it was reopened). Null when not waiting on the supplier.
 */
export function countdownOf(
  c: { status: RecoveryStatus; letterSentAt: string | null; claimedAt: string },
  nowIso: string,
): Countdown | null {
  if (!AWAITING.includes(c.status)) return null;
  const from = c.letterSentAt ?? c.claimedAt;
  if (c.status === 'claimed') return { tone: 'neutral', daysToSend: Math.max(0, israelDay(nowIso) - israelDay(from)) };
  const dueIso = new Date(new Date(from).getTime() + ANSWER_DAYS * 86_400_000).toISOString();
  const left = israelDay(from) + ANSWER_DAYS - israelDay(nowIso);
  if (left < 0) return { tone: 'danger', daysLate: -left, dueIso };
  return { tone: left <= ANSWER_WARN_DAYS ? 'warn' : 'neutral', daysLeft: left, dueIso };
}

/**
 * AU-03 · the browser mirror of packages/api `isAwaitingChase`
 * (recovery/overdue.ts) — SAME signature and rule; this module runs in the
 * browser and cannot import the server package, so a parity test
 * (__tests__/logic.test.ts) runs every OVERDUE_BOUNDARY_CASES case and the
 * status / option / outstanding / type cases through both and requires them
 * to agree. A claim is awaiting a chase when its letter went out — status
 * letter_sent or acknowledged (acknowledged only with `chaseAcknowledged`,
 * default on), something is outstanding, its type is never one the owner does
 * not ask back, and MORE than ANSWER_DAYS whole Israel days passed since the
 * letter (or the claim). Membership is per claim — never by a supplier's
 * latest letter (a fresh letter must not hide older waiting claims).
 */
export const NEVER_CLAIMABLE_TYPES_WEB = ['PRICE_LOWER', 'UNORDERED_ARRIVAL', 'MISSING_ON_INVOICE', 'QTY_SHORT'] as const;
export interface ChaseClaimWeb {
  status: string;
  outstandingAgorot: number;
  letterSentAt: string | null;
  claimedAt: string;
  discrepancyType?: string | null;
}
export function isAwaitingChaseWeb(c: ChaseClaimWeb, nowIso: string, opts: { chaseAcknowledged?: boolean } = {}): boolean {
  const chaseAck = opts.chaseAcknowledged ?? true;
  // Only a sent letter is chased (letter_sent, acknowledged); an unsent request (claimed) never is.
  if (c.status !== 'letter_sent' && c.status !== 'acknowledged') return false;
  if (c.status === 'acknowledged' && !chaseAck) return false;
  if (!(c.outstandingAgorot > 0)) return false;
  if (c.discrepancyType && (NEVER_CLAIMABLE_TYPES_WEB as readonly string[]).includes(c.discrepancyType)) return false;
  return israelDay(nowIso) - israelDay(c.letterSentAt ?? c.claimedAt) > ANSWER_DAYS;
}

/**
 * The two T2 queues of the banner (and the home rows): letters never sent, and
 * sent letters with no reply past the answer window. "Waiting" is the 08:30
 * digest's rule (AU-03, one predicate, per claim) and equals the digest's
 * "אין תשובה" section to the agora. An acknowledged claim did answer: it is not
 * "waiting" here (the digest lists it under its own heading, AD5) unless a
 * caller passes `chaseAcknowledged: true`.
 */
export function followUps(
  claims: ReadonlyArray<{
    status: RecoveryStatus;
    outstandingAgorot: number;
    letterSentAt: string | null;
    claimedAt: string;
    supplierName?: string | null;
    discrepancyType?: string | null;
  }>,
  nowIso: string,
  opts: { chaseAcknowledged?: boolean } = {},
): { unsent: { count: number; agorot: number }; waiting: { count: number; agorot: number } } {
  const unsent = { count: 0, agorot: 0 };
  const waiting = { count: 0, agorot: 0 };
  for (const c of claims) {
    if (c.outstandingAgorot <= 0) continue;
    if (c.status === 'claimed') {
      unsent.count += 1;
      unsent.agorot += c.outstandingAgorot;
    } else if (isAwaitingChaseWeb(c, nowIso, { chaseAcknowledged: opts.chaseAcknowledged ?? false })) {
      waiting.count += 1;
      waiting.agorot += c.outstandingAgorot;
    }
  }
  return { unsent, waiting };
}

/**
 * The ₪ a closing confirm names: "הכסף חזר" names the money that CAME BACK
 * (Σ credited), a write-off names what is given up (Σ still owed).
 */
export function confirmAgorot(
  claims: ReadonlyArray<{ creditedAgorot: number; outstandingAgorot: number; amountAgorot?: number }>,
  to: 'recovered' | 'written_off',
): number {
  // A write-off names what the desk will book (round 7): what is still owed — or, for a claim with
  // nothing credited (it stops being a live claim), its whole stored amount, which the desk then
  // counts as written off (a capped-away claim shows ₪0 owed but books its stored ₪; owner question
  // with N1). "The money came back" names Σ credited.
  return claims.reduce(
    (s, c) =>
      s + (to === 'recovered' ? c.creditedAgorot : c.creditedAgorot === 0 && c.amountAgorot != null ? c.amountAgorot : c.outstandingAgorot),
    0,
  );
}

/** Claims grouped by supplier (phone cards), largest outstanding first. */
/**
 * Claims grouped per supplier for the desk, RANKED by what waiting costs:
 * Σ(owed agorot × days overdue) first (the server's `daysOverdue`, from the
 * shared overdue constant — never a day count of this screen), then owed ₪.
 * A supplier owing ₪0 (fully credited) never leads the open list.
 */
export function bySupplier<
  T extends { supplierId: string | null; supplierName: string | null; outstandingAgorot: number; daysOverdue?: number },
>(claims: ReadonlyArray<T>): Array<{ key: string; claims: T[]; outstandingAgorot: number; urgency: number }> {
  const m = new Map<string, { key: string; claims: T[]; outstandingAgorot: number; urgency: number }>();
  for (const c of claims) {
    const key = c.supplierId ?? c.supplierName ?? '—';
    const g = m.get(key) ?? { key, claims: [], outstandingAgorot: 0, urgency: 0 };
    g.claims.push(c);
    g.outstandingAgorot += c.outstandingAgorot;
    g.urgency += c.outstandingAgorot * Math.max(0, c.daysOverdue ?? 0);
    m.set(key, g);
  }
  return [...m.values()].sort(
    (a, b) =>
      Number(b.outstandingAgorot > 0) - Number(a.outstandingAgorot > 0) ||
      b.urgency - a.urgency ||
      b.outstandingAgorot - a.outstandingAgorot ||
      a.key.localeCompare(b.key),
  );
}

/**
 * DISPLAY-ONLY preview of the server's incl. → excl. VAT conversion
 * (packages/api recovery/service.ts `exclVatAgorot`: integer agorot, half-up,
 * the supplier's rate in basis points), so the credit form can show ✓ at 0
 * before submit. The server converts again and is the only one that books.
 */
export function previewExclAgorot(printedAgorot: number, vat: 'incl' | 'excl', rateBp: number): number {
  if (vat === 'excl') return printedAgorot;
  const den = 10_000 + rateBp;
  return Math.floor((2 * printedAgorot * 10_000 + den) / (2 * den));
}

/** The desk's period filter (acceptance 11). TODO(W2-09b): swap for `resolveWindow` once it lands. */
export type Period = 'all' | 'month' | 'last' | 'd90';
export const PERIODS: readonly Period[] = ['all', 'month', 'last', 'd90'];

/**
 * The window of a period in Israel calendar days, as [fromDay, toDay) day
 * numbers (days since the epoch, like israelDay); null = no filter.
 * month = this calendar month to today · last = the previous calendar month ·
 * d90 = the last 90 days including today.
 */
export function periodWindow(p: Period, nowIso: string): { from: number; to: number } | null {
  if (p === 'all') return null;
  const today = israelDay(nowIso);
  if (p === 'd90') return { from: today - 89, to: today + 1 };
  const d = new Date(today * 86_400_000);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const startOf = (yy: number, mm: number) => Date.UTC(yy, mm, 1) / 86_400_000;
  return p === 'month' ? { from: startOf(y, m), to: today + 1 } : { from: startOf(y, m - 1), to: startOf(y, m) };
}

/** A claim is in the period when it was claimed, credited or recovered inside it. */
export function inPeriod(
  c: { claimedAt: string; creditedAt: string | null; recoveredAt: string | null },
  w: { from: number; to: number } | null,
): boolean {
  if (!w) return true;
  return [c.claimedAt, c.creditedAt, c.recoveredAt].some((iso) => {
    if (!iso) return false;
    const day = israelDay(iso);
    return day >= w.from && day < w.to;
  });
}

/** DS3-09 · where a request stands, as the credits desk shows it: one row of four stages. */
export type Stage = 'send' | 'wait' | 'approved' | 'returned';
export const STAGES: readonly Stage[] = ['send', 'wait', 'approved', 'returned'];

interface StageClaim {
  status: RecoveryStatus;
  outstandingAgorot: number;
  amountAgorot: number;
  creditedAgorot: number;
  cappedAgorot?: number;
  discrepancyType?: string | null;
}

/**
 * The stage of one request; null once it was closed without a credit (only "מה קרה" shows those).
 * A capped-away request has nothing to send, so it waits with the ones already out (R5-4).
 */
export function stageOf(c: StageClaim): Stage | null {
  switch (c.status) {
    case 'claimed':
      return isCappedAway(c) ? 'wait' : 'send';
    case 'letter_sent':
    case 'disputed':
      return 'wait';
    case 'acknowledged':
    case 'credited':
      return 'approved';
    case 'recovered':
      return 'returned';
    default:
      return null;
  }
}

/**
 * What a request adds to its stage: still owed while it is asked, the credit once the supplier gave
 * one. A partly credited request still owes the rest, which stays in the open figure above the stages.
 */
export function stageAgorot(c: StageClaim): number {
  return c.status === 'credited' || c.status === 'recovered' ? c.creditedAgorot : c.outstandingAgorot;
}

/** What a sum of requests is counted in: one basis, or 'mixed' when its requests are on several. */
export type SumBasis = AmountBasis | 'mixed';
/** A duplicate invoice is asked back incl. VAT and a VAT gap is VAT itself, so a sum is "before VAT" only when all of it is. */
export function sumBasis<T extends { discrepancyType?: string | null }>(claims: ReadonlyArray<T>, agorotOf: (c: T) => number): SumBasis {
  const bases = new Set(claims.filter((c) => agorotOf(c) !== 0).map((c) => amountBasisOf(c.discrepancyType ?? '')));
  return bases.size > 1 ? 'mixed' : ([...bases][0] ?? 'excl');
}

export interface StageTotal {
  count: number;
  agorot: number;
  basis: SumBasis;
}

export function stageTotals(claims: ReadonlyArray<StageClaim>): Record<Stage, StageTotal> {
  const out = Object.fromEntries(
    STAGES.map((s) => [s, { count: 0, agorot: 0, basis: sumBasis(claims.filter((c) => stageOf(c) === s), stageAgorot) }]),
  ) as Record<Stage, StageTotal>;
  for (const c of claims) {
    const s = stageOf(c);
    if (!s) continue;
    out[s].count += 1;
    out[s].agorot += stageAgorot(c);
  }
  return out;
}

/** Requests the supplier answered "נבדוק יחד": they stand in `wait`, but they wait for us, not for an answer. */
export function checkingCount(claims: ReadonlyArray<Pick<StageClaim, 'status'>>): number {
  return claims.filter((c) => c.status === 'disputed').length;
}

/** The one thing to do next with a supplier's requests, most pressing first. */
export type SupplierStep = 'letter' | 'remind' | 'confirm' | 'credit' | null;
export function supplierStep(
  claims: ReadonlyArray<StageClaim & { letterSentAt: string | null; claimedAt: string; discrepancyType?: string | null }>,
  nowIso: string,
): SupplierStep {
  if (claims.some((c) => c.status === 'claimed' && c.outstandingAgorot > 0)) return 'letter';
  if (claims.some((c) => isAwaitingChaseWeb(c, nowIso, { chaseAcknowledged: false }))) return 'remind';
  if (claims.some((c) => c.status === 'credited')) return 'confirm';
  if (claims.some((c) => ASKING.includes(c.status) && c.outstandingAgorot > 0)) return 'credit';
  return null;
}

/** Whole Israel days a request waits: for its letter, or for the answer since the letter went out. */
export function waitingDays(c: { status: RecoveryStatus; letterSentAt: string | null; claimedAt: string }, nowIso: string): number | null {
  if (!ASKING.includes(c.status)) return null;
  return Math.max(0, israelDay(nowIso) - israelDay(c.letterSentAt ?? c.claimedAt));
}
