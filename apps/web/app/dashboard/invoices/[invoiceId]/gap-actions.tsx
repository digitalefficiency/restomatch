'use client';

import { LinkButton } from '@/lib/components';
import { cn } from '@/lib/components/cn';
import { useLocale, useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import type { DecisionRecord, QueueRow } from '@/lib/invoices/types';
import { notYoursText } from '@/lib/invoices/words';
import type { Screen } from './screen-controller';

/**
 * Where the screen acts on a gap (WORKPLAN S7):
 * - `card`: once in every gap card, a decided gap's included;
 * - `dock` (the phone's dock), `dialog` (the foot of the whole-screen dialog), `bar` (the pinned amount
 *   bar's button): once per screen each, for the screen's current gap;
 * - `message`: for no gap, where a message about a decision stands (on a phone above the dock, at a
 *   desk at the foot of the data pane, and inside the whole-screen dialog above its foot).
 */
export type GapSlot = 'card' | 'dock' | 'dialog' | 'bar' | 'message';

export interface GapActionsProps {
  /** The gap's row of `approvals.myQueue({ scope: 'all', invoiceIds })`; null once decided, and in `message`. */
  gap: QueueRow | null;
  /** The decided finding's result from `invoices.detail`; null while the gap is open, and in `message`. */
  decided: DecisionRecord | null;
  slot: GapSlot;
  /** The restaurant's enabled features (`enabledFeatures()` on the page), as plain strings. */
  features: readonly string[];
  /** The screen's services (screen-controller.ts). */
  screen: Screen;
}

/** The desk's address for one gap (S8): `?invoice=` narrows the desk to the invoice, `&sel=` picks the gap. */
export function deskHrefOf(gap: Pick<QueueRow, 'id' | 'invoiceId'>): string {
  const p = new URLSearchParams();
  if (gap.invoiceId) p.set('invoice', gap.invoiceId);
  p.set('sel', gap.id);
  return `/dashboard/approvals?${p.toString()}`;
}

/**
 * INV-01: one button that opens the desk on this gap ("להחלטה") for a role that may decide it (the
 * server's `canAct` of the queue row), or the sentence that the decision is with another role for a role
 * that may not. No decision is written from this screen in this package: INV-05 changes this one file
 * (one import and one branch) to mount the desk's own decision here, with these five props unchanged.
 */
export function GapActions({ gap, decided, slot, features, screen }: GapActionsProps) {
  void features; // read by INV-05 (the switch-off key `decideOnInvoice`)
  const t = useT(invoices);
  const locale = useLocale();
  const gapId = gap?.id ?? decided?.gapId ?? undefined;

  if (slot === 'message') {
    return <div data-testid="gap-actions" data-slot="message" />;
  }

  if (slot === 'bar') {
    // INV-01: "לפרטי הפער" for every role. The card it returns to holds a button to the desk, not a
    // decision; "להחלטה" in the bar arrives with INV-05 (SPEC §4.5).
    return (
      <div data-testid="gap-actions" data-slot="bar" data-gap={gapId}>
        <button
          type="button"
          data-testid="gap-bar-button"
          onClick={() => screen.toTop()}
          className="inline-flex min-h-8 items-center rounded-control px-2 text-sub font-medium text-primary transition-colors duration-micro ease-standard hover:bg-surface-hover [@media(pointer:coarse)]:min-h-11"
        >
          {t('screen.actions.detailsButton')}
        </button>
      </div>
    );
  }

  // A decided gap: the card and the dialog's foot draw the result themselves; there is no dock for it.
  if (!gap) return null;

  if (!gap.canAct) {
    if (slot === 'dock') return null; // the phone's dock is absent for a role that may not decide
    return (
      <div data-testid="gap-actions" data-slot={slot} data-gap={gap.id}>
        <p data-testid="gap-readonly" className="text-sub text-muted">
          {notYoursText(gap.routing, slot === 'dialog' ? 'short' : 'full', locale)}
        </p>
      </div>
    );
  }

  const testId = slot === 'card' ? 'cockpit-decide' : slot === 'dock' ? 'cockpit-decide-dock' : 'cockpit-decide-dialog';
  // A page of the invoice waits in the inbox (G-09): the server refuses the decision until it is
  // answered, and the one filled button on the screen is the page question's own (its note heads the
  // data). This button stays, quiet.
  const quiet = gap.pageQuestion === true;
  return (
    <div data-testid="gap-actions" data-slot={slot} data-gap={gap.id}>
      <LinkButton
        href={deskHrefOf(gap)}
        data-testid={testId}
        variant={slot === 'card' || quiet ? 'secondary' : 'primary'}
        fullWidth={slot === 'dock'}
        className={cn(
          // 44 px targets under a 1024 px window (a phone or a tablet), whatever the pointer says.
          'max-lg:min-h-11',
          // One filled button per viewport: in a card the button is filled only on the current gap's
          // card at a desk (the card says so with data-current); on a phone the dock's is the filled one.
          slot === 'card' &&
            !quiet &&
            'lg:group-data-[current=true]/card:border-transparent lg:group-data-[current=true]/card:bg-primary-bold lg:group-data-[current=true]/card:text-on-bold lg:group-data-[current=true]/card:hover:bg-primary-bold-hover',
        )}
      >
        {t('screen.actions.decideButton')}
      </LinkButton>
    </div>
  );
}
