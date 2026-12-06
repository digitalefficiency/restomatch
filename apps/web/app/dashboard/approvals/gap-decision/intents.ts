/**
 * INV-04 · the intents of one gap's decision (WORKPLAN S9), taken out of the desk's queue controller (DS3-04
 * `use-desk.ts`: claim / openReasons / closeReasons / pay / requestEscalate / sendEscalation / retry / hideElsewhere)
 * so that the desk's bar and every view of the invoice screen act through one implementation. Each reads the store at
 * the moment of the action, decides only the gap it was made for, and runs the decision through the host's `decide`
 * (the runner with the host's hooks). The host adds what is its own: the desk moves focus and `?sel=`, the invoice
 * screen opens the question in the card. Pure of React.
 */
import { barKindOf, decisionBlockOf } from '../desk-facts';
import { askingRow, howOr, isOpenRow } from '../desk-state';
import type { How, Origin, QueueItem } from '../desk-types';
import { canEscalate, type WaiveReason } from '../vocab';
import type { DecisionArgs, DecisionDeps } from './runner';

export interface IntentHost {
  /** Runs one decision (the runner with this host's hooks). Returns whether it was sent. */
  decide(args: DecisionArgs): boolean;
  /** Key 1 on a row that is linked to its order, not decided (P11a): the desk opens the invoice screen. */
  onLink?(row: QueueItem): void;
}

/** The gap `id` when it can be decided now: loaded in the store, open, the viewer may decide it (`canAct`: the desk
 *  lists the other roles' gaps too, read-only), and not held by a page question (#190). */
export function decidableRow(deps: Pick<DecisionDeps, 'store'>, id: string): QueueItem | null {
  const s = deps.store.getState();
  const row = s.items.find((x) => x.id === id);
  if (!row || !isOpenRow(s, id) || row.canAct === false || decisionBlockOf(row)) return null;
  return row;
}

/**
 * The variant's primary (DS3-04 claim()): a row linked to its order opens the invoice (no decision); a review row is
 * "סמנו כנבדק" (reject with the fixed reason 'reviewed'); a duplicate holds the copy (approve); every other gap asks
 * for the credit (approve with the claim the decider saw).
 */
export function claimGap(deps: DecisionDeps, host: IntentHost, id: string, how: How, origin: Origin): void {
  const cur = decidableRow(deps, id);
  if (!cur) return;
  const { t } = deps;
  switch (barKindOf(cur)) {
    case 'link':
      host.onLink?.(cur);
      return;
    case 'review':
      host.decide({
        row: cur,
        action: { procedure: 'reject', reason: t('decision.reviewed'), reasonCode: 'reviewed' },
        doneLabel: t('decision.reviewedDone'),
        amountKind: 'delta',
        how,
        origin,
      });
      return;
    case 'duplicate':
      host.decide({ row: cur, action: { procedure: 'approve' }, doneLabel: t('decision.duplicateHeld'), amountKind: 'delta', how, origin });
      return;
    default:
      host.decide({ row: cur, action: { procedure: 'approve' }, doneLabel: t('decision.approved'), amountKind: 'claim', how, origin });
  }
}

/** "שלמו כפי שחויב" opens the reasons question (only the variants that pay as billed). Returns whether it opened. */
export function openReasonsFor(deps: DecisionDeps, id: string, origin: Origin): boolean {
  const cur = decidableRow(deps, id);
  if (!cur) return false;
  const kind = barKindOf(cur);
  if (kind !== 'claimPay' && kind !== 'duplicate') return false;
  deps.store.dispatch({ type: 'ask/open', id: cur.id, origin });
  return deps.store.getState().asking?.id === cur.id;
}

/** Closes the question. Returns what was open (the desk returns focus by its origin), or null. */
export function closeReasons(deps: Pick<DecisionDeps, 'store'>): { id: string; origin: Origin } | null {
  const asking = deps.store.getState().asking;
  if (!asking) return null;
  deps.store.dispatch({ type: 'ask/close' });
  return asking;
}

/**
 * A reason picked: pay as billed (reject with the reason's words and its code). Decides the gap the question is open
 * for and nothing else (R9); with `id`, only when the question is open for that gap.
 */
export function payAsBilled(deps: DecisionDeps, host: IntentHost, code: WaiveReason, reason: string, how: How, id?: string): void {
  const s = deps.store.getState();
  const row = askingRow(s);
  if (!row || !s.asking || decisionBlockOf(row)) return;
  if (id !== undefined && row.id !== id) return;
  host.decide({
    row,
    action: { procedure: 'reject', reason, reasonCode: code },
    doneLabel: deps.t('decision.rejected'),
    amountKind: 'delta',
    how,
    origin: s.asking.origin,
  });
}

/**
 * "העבירו לבעלים" opens the pass-on sheet where the product offers it (vocab.canEscalate: any role but the owner, on
 * a gap it may decide that is not the owner's). Returns whether it opened.
 */
export function requestEscalate(deps: DecisionDeps, id: string, origin: Origin): boolean {
  const s = deps.store.getState();
  const cur = s.items.find((x) => x.id === id);
  if (!cur || !isOpenRow(s, id)) return false;
  if (!canEscalate(cur.requiredRole, deps.viewerRole) || cur.canAct === false) return false;
  deps.store.dispatch({ type: 'escalate/open', id: cur.id, origin });
  return true;
}

/** The sheet's send: the sheet closes and the gap is passed on with its note (escalate { discrepancyId, note }). */
export function sendEscalation(deps: DecisionDeps, host: IntentHost, note: string | undefined, how?: How): void {
  const s = deps.store.getState();
  const e = s.escalateFor;
  deps.store.dispatch({ type: 'escalate/close', why: e ? 'sent' : undefined });
  if (!e) return;
  const row = s.items.find((x) => x.id === e.id);
  if (row) {
    host.decide({
      row,
      action: { procedure: 'escalate', note },
      doneLabel: deps.t('decision.escalated'),
      amountKind: 'delta',
      how: howOr(how, 'keyboard'),
      origin: e.origin,
    });
  }
}

/** Closes the pass-on sheet without sending. */
export function closeEscalate(deps: Pick<DecisionDeps, 'store'>): void {
  deps.store.dispatch({ type: 'escalate/close' });
}

/** "נסו שוב" (the bar's alert after an error): the same decision again. */
export function retryDecision(deps: DecisionDeps, host: IntentHost, id: string, how?: How): void {
  const s = deps.store.getState();
  const cur = s.items.find((x) => x.id === id);
  const r = cur ? s.retry[cur.id] : undefined;
  if (cur && r) host.decide({ row: cur, action: r.action, doneLabel: r.doneLabel, amountKind: r.amountKind, how: howOr(how, 'keyboard'), origin: 'bar' });
}

/** "הסתירו" on a gap decided elsewhere: it leaves the view. Returns whether it was hidden. */
export function hideElsewhere(deps: Pick<DecisionDeps, 'store'>, id: string): boolean {
  if (!deps.store.getState().elsewhere.has(id)) return false;
  deps.store.dispatch({ type: 'elsewhere/hide', id });
  return true;
}
