'use client';

/**
 * INV-04 · the views of one gap's decision (WORKPLAN S9): the buttons in a layout that sits in the desk's bar, on the
 * single-invoice landing, inside a card or in a phone's dock; the notes of a refusal; the reasons question; the undo
 * message and the pass-on sheet of a host with no queue. Moved out of the desk's bar (DS3-04 `decision-bar.tsx`), so
 * the desk and the invoice screen draw one set: the desk's bar is built from them, markup unchanged. Pure views: a
 * `GapDecision` (or `GapMessage`) and layout props in, markup out; every press is an intent on it. One filled
 * primary per viewport: "שלמו כפי שחויב", the paying action, is never filled; the host may step the primary down
 * (the desk does while a selection's filled approve shows).
 */
import { useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { Button, LinkButton } from '@/lib/components/Button';
import { Money } from '@/lib/components/money/Money';
import { UndoToast } from '@/lib/components/desk/UndoToast';
import { useLocale } from '@/lib/i18n/client';
import { amountBasisOf, barKindOf, claimNoteOf } from '../desk-facts';
import { basisText, ilsText } from '../desk-text';
import type { DeskMode, How, QueueItem, ReasonsDraft } from '../desk-types';
import { ReasonsRow } from '../reasons';
import { Template } from '../rich-message';
import { EscalateSheet } from '../sheets';
import { UNDO_FAILED_MS, UNDO_VISIBLE_MS } from '../undo-window';
import type { GapDecision, GapDecisionView, GapMessage } from './view';
import { blockText, readOnlySentence, type DecisionBlockText, type DecisionHostKind } from './words';

export type { DecisionBlockText };

/**
 * Where the buttons sit. 'desk' and 'single' are DS3-04's two class maps (the desk switches at xl; the landing is the
 * narrow view, unprefixed). 'card': inside a gap card (a row of buttons; stacked and 44 px tall on a phone). 'dock': a
 * phone's dock above the bottom bar (the landing's form). No layout positions itself: the dock's or the dialog's
 * container is the host's.
 *
 * Pinned to the foot of a window (the desk below 1280 px, the landing, the dock) the decision has one form: its two
 * buttons side by side, 48 px, sharing the row, so the bar leaves the gap itself in sight. One goes under the other only
 * when the amount does not let them, and a label takes two lines only when large text does not.
 */
export type GapLayout = DeskMode | 'card' | 'dock';

export type GapVariant = 'claim' | 'duplicate' | 'review' | 'link' | 'conflict' | 'blocked' | 'readOnly';

const PAIR: Record<GapLayout, string> = {
  desk: 'flex flex-wrap gap-2.5 max-xl:flex-auto max-xl:gap-2',
  single: 'flex flex-auto flex-wrap gap-2',
  card: 'flex flex-wrap gap-2.5 max-sm:w-full max-sm:flex-col max-sm:gap-2',
  dock: 'flex flex-auto flex-wrap gap-2',
};
/** The bar's buttons (Button merges with cnMerge: an override of its size class is safe). */
const BTN: Record<GapLayout, string> = {
  desk: 'max-xl:min-h-12 max-xl:max-w-full max-xl:flex-auto max-xl:flex-wrap max-xl:px-2 xl:group-data-[density=compact]/desk:min-h-10',
  single: 'min-h-12 max-w-full flex-auto flex-wrap px-2',
  card: 'max-sm:min-h-12 max-sm:w-full',
  dock: 'min-h-12 max-w-full flex-auto flex-wrap px-2',
};
/** A page question's one button: beside its sentence, and under it over the whole width on a phone. */
const PAGE_BTN: Record<GapLayout, string> = {
  desk: 'max-xl:min-h-12 max-sm:w-full xl:group-data-[density=compact]/desk:min-h-10',
  single: 'min-h-12 max-sm:w-full',
  card: 'max-sm:min-h-12 max-sm:w-full',
  dock: 'min-h-12 max-sm:w-full',
};
/** The quiet pass-on: after the pair on the same row, and a row of its own on a phone. */
const ESC: Record<GapLayout, string> = {
  desk: 'max-xl:min-h-11 max-sm:w-full',
  single: 'min-h-11 max-sm:w-full',
  card: 'max-sm:min-h-11 max-sm:w-full',
  dock: 'min-h-11 max-sm:w-full',
};
/** The reasons question's own two class maps (reasons.tsx): a card reads the desk's, a dock the landing's. */
const REASONS_MODE: Record<GapLayout, DeskMode> = { desk: 'desk', single: 'single', card: 'desk', dock: 'single' };

/** An error box: a word in the danger colour on its subtle fill, never a ₪ (a money figure is never red). */
const ALERT_BOX =
  'flex w-full flex-wrap items-center gap-2 rounded-control border border-danger-subtle bg-danger-subtle px-3 py-2 text-body-sm text-danger';

/** pointer click (detail ≥ 1) · keyboard-activated button (detail 0). */
export const howOfClick = (e: { detail: number }): How => (e.detail === 0 ? 'keyboard' : 'pointer');

/** The undo toast hands its click event, or nothing: no pointer detail reads as the keyboard (queue.tsx, the same). */
function howOfToast(e: unknown): How {
  const detail = (e as { detail?: unknown } | null | undefined)?.detail;
  return typeof detail === 'number' && detail > 0 ? 'pointer' : 'keyboard';
}

/** Which buttons the gap shows: decided elsewhere → the conflict note; a gap the viewer may not decide → its sentence
 *  (INV-04 slice 3); a page question → the block; else its kind. */
export function variantOf(
  d: Pick<GapDecisionView, 'state' | 'barKind' | 'canAct'>,
  blocked: DecisionBlockText | null,
): GapVariant {
  if (d.state === 'elsewhere') return 'conflict';
  if (!d.canAct) return 'readOnly';
  if (blocked) return 'blocked';
  return d.barKind === 'claimPay' ? 'claim' : d.barKind;
}

/** The claim note under the calculation (§4.4 ClaimNote) shows on claim rows whose claim differs from |Δ|: the claim
 *  button is described by it. One rule for both places. */
export function claimNoteShown(d: Pick<GapDecisionView, 'row' | 'barKind'>): boolean {
  return d.barKind === 'claimPay' && claimNoteOf(d.row) != null;
}

export interface GapActionsProps {
  d: GapDecision;
  layout: GapLayout;
  /** usePrefs().singleKeys: the key caps 1, 2, 3 are drawn only while single keys are on (narrow hides them by CSS). */
  singleKeys: boolean;
  /** The words of a #190 page question; default `blockText(d.blocked, t)`. */
  blocked?: DecisionBlockText | null;
  /** The claim button's variant: 'secondary' while the host shows another filled primary. Default 'primary'. */
  primary?: 'primary' | 'secondary';
  /** The id of the element that describes the claim (the desk's claim note, `GapClaimNote`), when it is on the page. */
  claimDescribedBy?: string;
  /** Which parts: the pair (and the conflict's or the block's note), the quiet pass-on, or both (default). A host that
   *  docks the pair on a phone draws the pass-on alone in its card. */
  parts?: 'pair' | 'escalate' | 'both';
  /** 'queue' (the desk, default) or 'screen' (a host with no queue): there, a gap decided elsewhere reads the role's
   *  sentence with no "הסתירו" (the host reads the server again), and a gap that waits for its order link draws only
   *  "שלמו כפי שחויב" (the desk's link leads to this very screen). */
  host?: DecisionHostKind;
  /** A gap the viewer may not decide: its sentence in full (default), or short (a whole-screen dialog's foot). */
  readOnlyForm?: 'full' | 'short';
}

/** A #190 page question in place of claim + pay: its badge, its sentence and the link to decide the page (DS3-04). */
function PageQuestionNote({
  blocked,
  layout,
  primary,
}: {
  blocked: DecisionBlockText;
  layout: GapLayout;
  primary: 'primary' | 'secondary';
}) {
  return (
    <div role="note" data-testid="dq-page-question" className="flex w-full flex-wrap items-center gap-x-3 gap-y-2">
      <div className="min-w-0 flex-1">
        <p className="text-body-sm font-medium text-fg">{blocked.title}</p>
        <p className="text-body-sm text-fg-secondary">{blocked.body}</p>
      </div>
      <LinkButton variant={primary} size="lg" href={blocked.href} data-desk-primary="" className={PAGE_BTN[layout]}>
        {blocked.cta}
      </LinkButton>
    </div>
  );
}

/**
 * The gap's buttons (DS3-04 §4.5): the variant's pair, then the quiet "העבירו לבעלים" where it is offered. Decided
 * elsewhere: the role's sentence and "הסתירו". A page question (#190): its note and the link in place of claim + pay;
 * the pass-on stays (the server refuses every decision but a pass-on while a page question is open, P13). A gap the
 * viewer may not decide (INV-04 slice 3, SPEC §2.7): the sentence "ההחלטה אצל {the role}, ואין צורך בפעולה מצדכם." in
 * place of every button, no pass-on; under a page question its note too (the "kept" form: the page is decided in the
 * inbox, whoever decides the gap). A double click is one decision: the second click event (detail 2) is ignored.
 */
export function GapActions({
  d,
  layout,
  singleKeys,
  blocked: given,
  primary = 'primary',
  claimDescribedBy,
  parts = 'both',
  host = 'queue',
  readOnlyForm = 'full',
}: GapActionsProps) {
  const t = useT(approvals);
  const locale = useLocale();
  if (d.state == null || d.state === 'done') return null;
  const blocked = given === undefined ? blockText(d.blocked, t) : given;
  const variant = variantOf(d, blocked);
  if (variant === 'readOnly') {
    // The pass-on part alone (a host that docks the pair) has nothing to draw: the sentence is the pair's place.
    if (parts === 'escalate') return null;
    return (
      <>
        {blocked ? <PageQuestionNote blocked={blocked} layout={layout} primary={primary} /> : null}
        <p data-testid="gap-readonly" className="w-full text-body-sm text-fg-secondary">
          {readOnlySentence(d.row, readOnlyForm, locale)}
        </p>
      </>
    );
  }
  const g = d.row;
  const kbd = (key: string) => (singleKeys ? key : undefined);
  const escalateAllowed = parts !== 'pair' && variant !== 'conflict' && d.canEscalate;
  const pairShown = parts !== 'escalate';
  const onClaim = (e: React.MouseEvent) => {
    if (e.detail <= 1) d.claim(howOfClick(e), 'bar');
  };
  const onPay = (e: React.MouseEvent) => {
    if (e.detail <= 1) d.openReasons(howOfClick(e), 'bar');
  };
  const onEscalate = (e: React.MouseEvent) => {
    if (e.detail <= 1) d.requestEscalate('bar');
  };

  let pair: React.ReactNode = null;
  if (!pairShown) {
    pair = null;
  } else if (variant === 'claim') {
    const note = claimNoteOf(g);
    pair = (
      <div data-testid="decide-pair" className={PAIR[layout]}>
        <Button
          variant={primary}
          size="lg"
          kbd={kbd('1')}
          data-testid="decide-approve"
          data-desk-primary=""
          aria-describedby={claimDescribedBy}
          className={BTN[layout]}
          onClick={onClaim}
        >
          {g.claimed ? (
            // A claimed row asks nothing new: its own label, no {amount} (G-14 Q3 round 8, item 2).
            t('decision.approveClaimed')
          ) : note?.kind === 'none' ? (
            // R5: a ₪0 claim (a pending order link, the cap used up) is never printed; the input stays seenClaimAgorot 0.
            t('desk.actions.claim')
          ) : (
            <Template text={t('decision.approve')} values={{ amount: <Money agorot={g.claimAgorot} context="line" /> }} />
          )}
        </Button>
        <Button variant="secondary" size="lg" kbd={kbd('2')} data-testid="decide-reject" className={BTN[layout]} onClick={onPay}>
          {t('decision.reject')}
        </Button>
      </div>
    );
  } else if (variant === 'duplicate') {
    pair = (
      <div data-testid="decide-pair" className={PAIR[layout]}>
        <Button
          variant={primary}
          size="lg"
          kbd={kbd('1')}
          data-testid="decide-approve"
          data-desk-primary=""
          className={BTN[layout]}
          onClick={onClaim}
        >
          {t('decision.duplicateApprove')}
        </Button>
        <Button variant="secondary" size="lg" kbd={kbd('2')} data-testid="decide-reject" className={BTN[layout]} onClick={onPay}>
          {t('decision.duplicateReject')}
        </Button>
      </div>
    );
  } else if (variant === 'review') {
    pair = (
      <div data-testid="decide-pair" className={PAIR[layout]}>
        <Button
          variant="secondary"
          size="lg"
          kbd={kbd('1')}
          data-testid="decide-review"
          data-desk-primary=""
          className={BTN[layout]}
          onClick={onClaim}
        >
          {t('decision.reviewed')}
        </Button>
      </div>
    );
  } else if (variant === 'link') {
    // The link is no decision: key 1 opens the invoice, as before (P11a). Paying without an order is one (owner 01.01.2027).
    pair = (
      <div data-testid="decide-pair" className={PAIR[layout]}>
        {host === 'queue' ? (
          <LinkButton
            variant="secondary"
            size="lg"
            href={g.invoiceId ? `/dashboard/invoices/${g.invoiceId}` : '/dashboard/invoices'}
            kbd={kbd('1')}
            data-testid="decide-link"
            data-desk-primary=""
            className={BTN[layout]}
          >
            {t('decision.link')}
          </LinkButton>
        ) : null}
        <Button
          variant="secondary"
          size="lg"
          kbd={kbd('2')}
          data-testid="decide-reject"
          data-desk-primary={host === 'screen' ? '' : undefined}
          className={BTN[layout]}
          onClick={onPay}
        >
          {t('decision.reject')}
        </Button>
      </div>
    );
  } else if (variant === 'blocked' && blocked) {
    pair = <PageQuestionNote blocked={blocked} layout={layout} primary={primary} />;
  } else if (variant === 'conflict') {
    pair = (
      <>
        <p role="status" data-testid="row-note" className="min-w-0 flex-1 text-body-sm text-fg">
          {d.elsewhereText}
        </p>
        {host === 'queue' ? (
          <Button variant="ghost" size="sm" data-testid="row-hide" className="touch-target" onClick={() => d.hideElsewhere()}>
            {t('card.hide')}
          </Button>
        ) : null}
      </>
    );
  }

  return (
    <>
      {pair}
      {escalateAllowed ? (
        <Button variant="ghost" size="md" kbd={kbd('3')} data-testid="decide-escalate" className={ESC[layout]} onClick={onEscalate}>
          {t('decision.escalate')}
        </Button>
      ) : null}
    </>
  );
}

/** The gap's notes (DS3-04 §4.5 BarNotes): a status line, or an alert box with no amount in red. */
export function GapNotes({ d }: { d: GapDecision }) {
  const t = useT(approvals);
  const locale = useLocale();
  const note = d.note;
  if (!note) return null;
  switch (note.kind) {
    case 'amountChanged':
      return (
        <p role="status" className="w-full text-body-sm text-fg">
          <Template
            text={t('desk.amountChanged', { basis: basisText(t, amountBasisOf(d.row.type)) })}
            values={{ amount: ilsText(locale, note.amountAgorot) }}
          />
        </p>
      );
    case 'escalatedToYou':
      return (
        <p role="status" className="w-full text-body-sm text-fg">
          {t('desk.escalatedToYou')}
        </p>
      );
    case 'error':
      // The primary stays enabled (not aria-busy): "נסו שוב" repeats the same decision (W1-04:346-349).
      return (
        <div role="alert" className={ALERT_BOX}>
          <span>{t('card.error')}</span>
          <Button variant="ghost" size="sm" onClick={(e) => d.retry(howOfClick(e))}>
            {t('card.retry')}
          </Button>
        </div>
      );
    case 'forbidden':
      return (
        <div role="alert" className={ALERT_BOX}>
          <span>{t('card.forbidden')}</span>
        </div>
      );
    case 'batchError':
      return (
        <div role="alert" className={ALERT_BOX}>
          <span>{note.text}</span>
        </div>
      );
    default:
      return null;
  }
}

export interface GapReasonsProps {
  d: GapDecision;
  layout: GapLayout;
  singleKeys: boolean;
}

/**
 * The reasons question before paying as billed (DS3-04 §4.5 ReasonsRow): what paying costs, "למה לשלם כפי שחויב?",
 * the product's reasons for the gap's kind, "אחר" with its required words, and "חזרה". A pick decides this gap only.
 * Escape closes it. Draw it where the question belongs (the desk: in place of the bar's buttons; the invoice screen:
 * in the card), only while `d.asking`.
 */
export function GapReasons({ d, layout, singleKeys }: GapReasonsProps) {
  if (!d.asking) return null;
  // A host with no queue keeps the draft in its store (a remounted view shows it as typed); the desk's row keeps its own.
  const held = d.draftReasons ? { draft: d.asking.draft ?? NO_DRAFT, onDraft: d.draftReasons } : {};
  return (
    <ReasonsRow
      g={d.row}
      mode={REASONS_MODE[layout]}
      singleKeys={singleKeys}
      onPick={(code, reason, how) => d.pay(code, reason, how)}
      onBack={() => d.closeReasons()}
      {...held}
    />
  );
}

/** The question's draft before anything is typed. */
const NO_DRAFT: ReasonsDraft = { otherOpen: false, text: '' };

/**
 * The claim note (DS3-04 §4.4 ClaimNote): on a claim whose credit differs from the gap's |Δ| (the invoice's cap, or a
 * ₪0 claim), why the button names another figure. Give it an `id` and hand the same id to `GapActions`'
 * `claimDescribedBy`, so the button is described by it.
 */
export function GapClaimNote({ row, id }: { row: QueueItem; id: string }) {
  const t = useT(approvals);
  const note = claimNoteOf(row);
  if (!note || barKindOf(row) !== 'claimPay') return null;
  return (
    <p id={id} data-testid="desk-claim-note" className="mt-2 text-caption text-fg-secondary">
      {note.kind === 'capped' ? (
        <Template
          text={t('desk.claim.capped', { basis: basisText(t, amountBasisOf(row.type)) })}
          values={{
            claim: <Money agorot={note.claimAgorot} context="line" />,
            delta: <Money agorot={note.deltaAgorot} context="line" />,
          }}
        />
      ) : (
        t('desk.claim.none')
      )}
    </p>
  );
}

/** What a host may hand to its `toTop(focus)` or focus after a change, found inside its own container (`root`): the
 *  first reason, the "אחר" field, "שלמו כפי שחויב", the variant's primary, or "בטלו". Null when it is not drawn there. */
export function focusTargetIn(
  root: ParentNode | null | undefined,
  target: 'firstReason' | 'otherField' | 'pay' | 'primary' | 'undo',
): HTMLElement | null {
  if (!root) return null;
  const selector = {
    firstReason: '[data-reason-chip]',
    otherField: '[data-testid="waive-reasons"] textarea',
    pay: '[data-testid="decide-reject"]',
    primary: '[data-desk-primary]',
    undo: '[data-testid="approvals-undo-button"]',
  }[target];
  const el = root.querySelector(selector);
  return el instanceof HTMLElement ? el : null;
}

export interface GapUndoMessageProps {
  m: GapMessage;
  /** 'bar': the toast sits in a bar or a dock (the desk's narrow and landing placement). */
  placement?: 'queue' | 'bar';
  /** The Z cap beside "בטלו" (single keys on and a host with the Z key). Default false. */
  keyHint?: boolean;
}

/**
 * The undo message of a host with no queue (the desk draws the same UndoToast itself): the decision's words, "בטלו",
 * and the line of the time left — visible for 10 s, never offered after the 12 s cap, held while hovered or focused.
 * One at a time: the store's last decision.
 */
export function GapUndoMessage({ m, placement = 'bar', keyHint = false }: GapUndoMessageProps) {
  const t = useT(approvals);
  const u = m.undo;
  // One message per store: only the presenting view of no gap draws it; when that view leaves, the next one continues
  // its clock (`handed`, the pause included, else the 10 s from `startedAt`), and the 12 s cap never moves.
  if (!u || !m.present) return null;
  return (
    <UndoToast
      text={u.text}
      undoLabel={t('undo.action')}
      capAt={u.capAt}
      visibleMs={UNDO_VISIBLE_MS}
      failedMs={UNDO_FAILED_MS}
      failed={u.failed}
      busy={u.busy}
      instant={u.instant}
      keyHint={keyHint}
      placement={placement}
      startedAt={u.shownAt}
      handed={m.undoClock ?? null}
      onClock={m.noteUndoClock}
      // The toast hands its click event to onUndo: a keyboard-activated "בטלו" (detail 0) never animates.
      onUndo={(e?: unknown) => m.undoLast(howOfToast(e))}
      onExpire={(info) => m.expireUndo(info)}
    />
  );
}

/**
 * The pass-on sheet ("העבירו לבעלים": four note chips and an optional note; the owners are notified by the server),
 * for the gap whose sheet is open in the store. A fresh sheet per gap: its chips and note never carry over.
 */
export function GapEscalateSheet({ m, host = 'screen' }: { m: GapMessage; host?: DecisionHostKind }) {
  const t = useT(approvals);
  if (!m.present) return null;
  return (
    <EscalateSheet
      key={m.escalateFor?.row.id ?? 'none'}
      open={m.escalateFor != null}
      t={t}
      description={host === 'screen' ? t('desk.escalateDescriptionNoQueue') : undefined}
      // The store closes the sheet as it sends (the decision is optimistic), so it is never busy while open.
      busy={false}
      onClose={() => m.closeEscalate()}
      onSend={(note) => m.escalate(note)}
    />
  );
}
