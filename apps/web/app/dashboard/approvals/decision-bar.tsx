'use client';

import { useRef } from 'react';
import { useLocale, useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { Button } from '@/lib/components/Button';
import { cn } from '@/lib/components/cn';
import { Money } from '@/lib/components/money/Money';
import { CutName } from '@/lib/components/desk/CutName';
import { UndoToast } from '@/lib/components/desk/UndoToast';
import { useActionBarHeight } from '@/lib/components/desk/useActionBarHeight';
import { basisText } from '@/lib/invoices/words';
import { DecidedBarContent } from './decided';
import { barKindOf, batchBasisBlock, claimNoteOf, decisionBlockOf } from './desk-facts';
import { decisionAmount, hintText, ilsText, itemName } from './desk-text';
import type { DeskController, DeskMode, How, QueueItem } from './desk-types';
import type { GapDecision } from './gap-decision/view';
import { GapActions, GapNotes, GapReasons, variantOf, type DecisionBlockText } from './gap-decision/views';
import { BULK_CAP_AGOROT, groupByInvoice, groupPrimary } from './groups';
import { BAR_FOOT } from './phone-head';
import { Template } from './rich-message';
import { UNDO_FAILED_MS, UNDO_VISIBLE_MS } from './undo-window';
import { canEscalate, displayName } from './vocab';

export type { DecisionBlockText };

/**
 * The approvals desk's decision bar (DS3-04 spec §4.5) and the evidence's "approve the whole invoice" (§4.4, §5.8).
 * Views only: every click is an intent on the controller (`c.claim`, `c.openReasons`, `c.pay`, …), which keeps calling
 * the same procedures with the same inputs (§5.4). The bar's buttons, notes and reasons question are the exported
 * decision's views (INV-04 S9, `gap-decision/views.tsx`), drawn for the desk's current gap: the desk is their first
 * user, and the invoice screen draws the same ones. One filled primary per viewport: the variant's primary steps down
 * to secondary while the BatchBar shows its filled approve (R13); "שלמו כפי שחויב", the paying action, is always
 * secondary. Key caps are drawn only while single keys are on (`singleKeys` = usePrefs().singleKeys); narrow and the
 * landing hide them by CSS.
 */

export interface DecisionBarProps {
  c: DeskController;
  mode: DeskMode;
  singleKeys: boolean;
  wide: boolean;
  viewerRole: string | null;
  /** #190 one prop away: when set, a role="note" block (`data-testid="dq-page-question"`, #190's own testid) with a
   *  LinkButton replaces claim + pay; the quiet escalate stays (#190's server refuses every decision except an
   *  escalation during a page question, P13). */
  blocked?: DecisionBlockText | null;
  /** UI-13: which gap the buttons act on (`BarItemLine`), said right above them where the bar stands over the page. */
  about?: React.ReactNode;
}

/** Two literal class maps (§4.0): the desk switches at xl; the landing ('single') is the narrow view, unprefixed. */
// Below 1024 px the bar is FIXED above the bottom nav (the field-mode pattern of the receiver's ActionBar): sticky
// cannot lift it above its own section's top, so with a tall page head it hung below the screen, the pay-as-billed
// button under the nav. EvidencePanel reserves its published height (--rm-actionbar-h). From 1024 px it stays sticky.
// Fixed, it spans the window by its insets, so it takes no negative margin there: one hung its buttons over both edges
// of a tablet. Its side padding is the page's own, so the buttons stand under the edges of what is decided; the
// landing's column is 36rem wide (its page), and its bar is as wide as that column where it is not fixed.
const BAR: Record<DeskMode, string> = {
  desk: 'flex flex-wrap items-center gap-2.5 border-t border-line-rule bg-surface xl:min-h-[4.5rem] xl:px-7 xl:py-3.5 xl:group-data-[density=compact]/desk:min-h-[3.75rem] xl:group-data-[density=compact]/desk:px-6 xl:group-data-[density=compact]/desk:py-2.5 max-xl:sticky max-lg:fixed max-lg:inset-x-0 max-xl:bottom-[calc(var(--rm-bottomnav-h,0px)+var(--consent-h,0px))] max-xl:z-action-bar lg:max-xl:-mx-8 max-xl:mt-4 max-xl:gap-2 max-sm:px-4 sm:max-lg:px-6 lg:max-xl:px-8 max-xl:py-3 max-xl:[&_[data-kbd]]:hidden',
  single:
    'sticky max-lg:fixed max-lg:inset-x-0 bottom-[calc(var(--rm-bottomnav-h,0px)+var(--consent-h,0px))] z-action-bar mt-4 flex flex-wrap items-center gap-2 border-t border-line-rule bg-surface max-lg:px-[max(1rem,calc(50%-18rem))] lg:px-4 py-3 [&_[data-kbd]]:hidden',
};
const NEXT_LINE: Record<DeskMode, string> = {
  desk: 'num text-caption text-fg-tertiary max-xl:w-full max-xl:text-center',
  single: 'num w-full text-center text-caption text-fg-tertiary',
};
const SPACER: Record<DeskMode, string> = {
  desk: 'flex-1 max-xl:hidden',
  single: 'hidden',
};

/** pointer click (detail ≥ 1) · keyboard-activated button (detail 0). */
const howOf = (e: React.MouseEvent): How => (e.detail === 0 ? 'keyboard' : 'pointer');

/** The claim note under the calculation (§4.4 ClaimNote) shows on claim rows whose claim differs from |Δ|: the bar's
 *  primary is described by it. One rule for both places. */
export function claimNoteShown(g: QueueItem): boolean {
  return barKindOf(g) === 'claimPay' && claimNoteOf(g) != null;
}

/**
 * The desk's current gap as the exported decision (INV-04 S9): its view from the controller's data and the
 * controller's own intents, which run the export's runner and intents with the desk's hooks (use-desk.ts). Pure.
 */
export function gapDecisionOf(c: DeskController, viewerRole: string | null): GapDecision | null {
  const g = c.current;
  if (!g) return null;
  const state = c.currentState;
  const canAct = g.canAct !== false;
  return {
    row: g,
    state,
    result: c.rows.find((v) => v.row.id === g.id)?.result ?? null,
    inFlight: false,
    asking: c.asking && c.asking.id === g.id ? { origin: c.asking.origin } : null,
    escalating: c.escalateFor && c.escalateFor.row.id === g.id ? { origin: c.escalateFor.origin } : null,
    note: c.note,
    elsewhereText: c.elsewhereText,
    blocked: decisionBlockOf(g),
    canAct,
    canEscalate: state !== 'elsewhere' && canEscalate(g.requiredRole, viewerRole) && canAct,
    barKind: barKindOf(g),
    claim: c.claim,
    openReasons: c.openReasons,
    closeReasons: c.closeReasons,
    pay: c.pay,
    requestEscalate: c.requestEscalate,
    retry: c.retry,
    hideElsewhere: c.hideElsewhere,
  };
}

export function DecisionBar({ c, mode, singleKeys, wide, viewerRole, blocked = null, about = null }: DecisionBarProps) {
  const t = useT(approvals);
  const barRef = useRef<HTMLDivElement>(null);
  // At the desk (≥1280) the toast lives in the queue column; below 1280 and on the landing it is the bar's first child.
  const placement: 'queue' | 'bar' = mode === 'desk' && wide ? 'queue' : 'bar';
  const d = gapDecisionOf(c, viewerRole);
  // INV-04 slice 7: a gap picked from "הוחלט היום": its result, when and by which role; no button (SPEC §5.3).
  const decided = c.current ? null : (c.decided ?? null);
  const shown = d != null || decided != null || (c.undo != null && placement === 'bar');
  // The sticky bar publishes its height so focus scrolling keeps controls clear of it (W1-01 "focus not obscured").
  useActionBarHeight(barRef, shown && (mode === 'single' || !wide));
  if (!shown) return null;

  const variant = d ? variantOf(d, blocked) : null;
  const asking = d != null && d.asking != null && variant !== 'conflict' && variant !== 'readOnly' && !blocked;
  const primaryVariant = wide && c.selection.ids.size > 0 ? 'secondary' : 'primary';

  return (
    <div
      ref={barRef}
      data-record=""
      data-testid="decision-bar"
      data-pane="decision"
      data-variant={variant ?? (decided ? 'decided' : undefined)}
      className={about ? cn(BAR[mode], BAR_FOOT) : BAR[mode]}
    >
      {placement === 'bar' && c.undo ? (
        <UndoToast
          text={c.undo.text}
          undoLabel={t('undo.action')}
          capAt={c.undo.capAt}
          visibleMs={UNDO_VISIBLE_MS}
          failedMs={UNDO_FAILED_MS}
          failed={c.undo.failed}
          busy={c.undo.busy}
          instant={c.undo.instant}
          keyHint={false}
          placement="bar"
          // The toast hands no event: its button is the pointer path (Z is the keyboard's).
          onUndo={() => c.undoLast('pointer')}
          onExpire={c.expireUndo}
        />
      ) : null}
      {decided ? <DecidedBarContent row={decided} timeZone={c.summary.timeZone} /> : null}
      {d ? <GapNotes d={d} /> : null}
      {/* Only above buttons that decide: not on another role's gap, a page question or a gap decided elsewhere. */}
      {variant === 'claim' || variant === 'duplicate' || variant === 'review' || variant === 'link' ? about : null}
      {d == null ? null : asking ? (
        <GapReasons d={d} layout={mode} singleKeys={singleKeys} />
      ) : (
        <>
          <GapActions
            d={d}
            layout={mode}
            singleKeys={singleKeys}
            blocked={blocked}
            primary={primaryVariant}
            claimDescribedBy={claimNoteShown(d.row) ? 'desk-claim-note' : undefined}
          />
          <span aria-hidden="true" className={SPACER[mode]} />
          {variant !== 'blocked' && variant !== 'conflict' && variant !== 'readOnly' ? (
            <p data-testid="desk-next-line" className={NEXT_LINE[mode]}>
              {hintText(t, c.summary, d.row, viewerRole)}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

/**
 * UI-13 · "הפער 38.70 ₪ לפני מע״מ · עגבניות שרי": the gap the bar's buttons act on, in one line above them. Only under
 * 1024 px, where the bar is fixed and the gap scrolls behind it. The amount is the row's own; a name too long is cut at
 * a word. An invoice-level gap has no item: its invoice, else its supplier.
 */
export function BarItemLine({ g }: { g: QueueItem }) {
  const t = useT(approvals);
  const locale = useLocale();
  const amount = decisionAmount(g, 'delta');
  const name =
    itemName(locale, g) ||
    (g.invoiceNumber ? t('card.invoice', { number: g.invoiceNumber }) : displayName(locale, g.supplierName, g.supplierNameEn));
  return (
    <p data-testid="desk-item-line" className="flex w-full flex-wrap items-baseline gap-x-1 text-body-sm text-fg-secondary lg:hidden">
      <span className="whitespace-nowrap">
        {amount ? (
          <Template
            text={t('desk.about.amount')}
            values={{ amount: <Money agorot={Number(amount.agorot)} context="line" />, basis: <>{basisText(amount.basis, locale)}</> }}
          />
        ) : (
          t('desk.about.noAmount')
        )}
        {' ·'}
      </span>{' '}
      <CutName name={name} lines={1} className="min-w-0 flex-1 basis-24 font-medium text-fg" />
    </p>
  );
}

/**
 * "Approve the whole invoice" (§4.4 GroupApprove, §5.8): in the evidence foot of an open gap whose invoice has ≥ 2
 * loaded open rows. A secondary action (`group-approve`, "לפני מע״מ" beside it, outside the button) when no row is a
 * block or a VAT gap (R6) and the group primary is allowed (all actionable, ₪ > 0, ≤ the cap); else one line says
 * why (`group-why`). The approval is optimistic in the controller (R11).
 */
export function GroupApprove({ c }: { c: DeskController }) {
  const t = useT(approvals);
  const locale = useLocale();
  const g = c.current;
  if (!g || c.currentState !== 'open' || g.canAct === false || !g.invoiceId || c.siblings.length < 2) return null;
  const invoiceId = g.invoiceId;
  // Only the invoice's gaps the viewer may decide (INV-04: the desk lists every open gap, others' read-only).
  const group = groupByInvoice(c.live.filter((r) => r.canAct !== false)).find((x) => x.invoiceId === invoiceId);
  if (!group) return null;
  const why = (text: React.ReactNode) => (
    <p data-testid="group-why" className="text-caption text-fg-secondary">
      {text}
    </p>
  );
  let action: React.ReactNode = null;
  if (group.rows.some((r) => r.severity === 'block')) {
    action = why(t('desk.groupWhyBlock'));
  } else if (group.rows.some((r) => batchBasisBlock(r) != null)) {
    action = why(t('desk.groupWhyVat'));
  } else {
    const primary = groupPrimary(group);
    if (primary.ok) {
      action = (
        <>
          <Button
            variant="secondary"
            size="md"
            data-testid="group-approve"
            disabled={c.selection.busy}
            onClick={(e) => c.approveInvoice(invoiceId, howOf(e))}
          >
            <Template text={t('desk.groupApprove')} values={{ amount: <Money agorot={group.claimAgorot} context="line" /> }} />
          </Button>
          <span className="text-caption text-fg-tertiary">{t('summary.atRiskBasis')}</span>
        </>
      );
    } else if (primary.why === 'overCap') {
      action = why(<Template text={t('desk.groupWhyOverCap')} values={{ cap: ilsText(locale, BULK_CAP_AGOROT) }} />);
    }
  }
  return (
    <div data-testid="desk-group" className="mt-3 flex flex-wrap items-center gap-2.5">
      <p data-testid="desk-group-more" className="num text-caption text-fg-secondary">
        {t('desk.group.more', { count: c.siblings.length - 1 })}
      </p>
      {action}
    </div>
  );
}
