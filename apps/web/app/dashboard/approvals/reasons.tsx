'use client';

import { useLocale, useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { Money } from '@/lib/components/money/Money';
import { costOf } from './desk-facts';
import { qtyText } from './desk-text';
import type { DeskMode, How, QueueItem, ReasonsDraft } from './desk-types';
import { ReasonsQuestion } from './reasons-question';
import { Template } from './rich-message';
import { displayName, waiveReasons, type WaiveReason } from './vocab';

export interface ReasonsRowProps {
  g: QueueItem;
  mode: DeskMode;
  /** usePrefs().singleKeys. "חזרה" keeps its Esc cap either way: Escape always works. */
  singleKeys: boolean;
  onPick: (code: WaiveReason, reason: string, how: How) => void;
  onBack: () => void;
  /** INV-04 (optional, with `onDraft`): the draft held outside the row ("אחר" open, its words). A host with no queue keeps
   *  it in its store, so a view of the gap mounted again shows the question as typed. Without them the row keeps its
   *  own state, as before. */
  draft?: ReasonsDraft;
  onDraft?: (draft: ReasonsDraft) => void;
}

/**
 * The reasons row before paying as billed (DS3-04 spec §4.5): it replaces the decision bar's content. The cost line
 * says what paying costs ("תשלמו ל{ספק} ₪X …", the amount with its basis), then the question, the product's reason
 * chips for the type (the same `reasonCode`s; chips are buttons, never a change handler), "אחר" with its text, and
 * "חזרה". DOM order cost → question → chips → "חזרה", so the first chip is the first button (W1-07:228); the
 * controller moves focus there (§5.3) — the row never focuses anything on mount. Escape closes it from any control
 * inside (its own handler stops the event, so the desk's keys do not see it).
 */
export function ReasonsRow({ g, mode, onPick, onBack, draft, onDraft }: ReasonsRowProps) {
  const t = useT(approvals);
  const locale = useLocale();
  const cost = costOf(g);
  const supplier = displayName(locale, g.supplierName, g.supplierNameEn);
  // The cost sentence with its amount left as {amount}: Template puts the <Money> in its place (one text node).
  const costLine = t(`desk.cost.${cost.form}`, {
    supplier: supplier.trim() ? supplier : t('desk.cost.supplierFallback'),
    qty: cost.qty4 != null ? qtyText(locale, cost.qty4, cost.unit ?? null) : '',
  });

  return (
    <ReasonsQuestion
      codes={waiveReasons(g.type)}
      mode={mode}
      onPick={onPick}
      onBack={onBack}
      draft={draft}
      onDraft={onDraft}
      cost={
        <Template
          text={costLine}
          values={{
            amount: (
              <b className="font-semibold text-fg">
                <Money agorot={Number(cost.amountAgorot)} context="line" />
              </b>
            ),
          }}
        />
      }
    />
  );
}
