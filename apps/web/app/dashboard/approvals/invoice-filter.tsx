'use client';

/**
 * INV-04 slice 2 · the desk opened on one invoice (`?invoice=`, where "להחלטה" of the other screens lands; SPEC §5.5):
 * the filter is visible and is cleared in one press. The chip names the invoice ("חשבונית 1042", the number isolated)
 * from the first loaded row of that invoice, or says "מוצג לפי הסינון" alone when none is loaded (all of them decided,
 * or an id that matches nothing). Its one button, "ניקוי הסינון", replaces the address with the same one minus
 * `invoice` (`sel`, the view keys and `d` stay), read from the browser at the press: the desk writes `sel` there. It is never folded into the phone's filters
 * disclosure, which hides the toolbar on a phone (filters.tsx).
 *
 * Focus after a clear: the page's route focus reacts to the pathname only (lib/nav/useRouteFocus.ts), and the desk
 * remounts under its new filters (page.tsx keys it by them), so the pressed button is gone and focus would fall to
 * body. The chip stays mounted across the same-route navigation (it renders nothing without an invoice), so it hands
 * focus over once the page renders the new filters: the desk's roving row (wide), else the decision bar's primary,
 * the empty state, the gap's heading, else the page's h1. The empty state's "ניקוי הסינון" (`ClearFilterButton`)
 * clears the same way, and the chip, still mounted, hands focus over for it too. The handoff answers its own clear only
 * (`handoffDue`): never once the page was left (the chip disarms it as it unmounts), and never for a navigation that
 * superseded the clear and kept a key it dropped (a toolbar filter keeps `invoice`).
 */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { X } from 'lucide-react';
import { Button } from '@/lib/components/Button';
import { useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { PAGE_H1_SELECTOR } from '@/lib/nav/useRouteFocus';
import { clearedHref } from './filter-href';
import { Template } from './rich-message';

/** A clear asked for (the keys it drops and when); the next filters the page renders consume it. */
export interface PendingClear {
  drop: readonly string[];
  at: number;
}
let pending: PendingClear | null = null;
/** A clear whose page has not rendered by then (a lost request) never steals focus later. */
const PENDING_MS = 10_000;

/**
 * Whether a clear's focus handoff is due when the page renders new filters: asked within PENDING_MS, and the address
 * (`search`, as the browser has it now) holds none of the keys it dropped. A navigation that superseded the clear (a
 * toolbar filter, which keeps `invoice`) renders new filters too and hands nothing over. Pure.
 */
export function handoffDue(asked: PendingClear | null, search: string, now: number): boolean {
  if (!asked || now - asked.at > PENDING_MS) return false;
  const left = new URLSearchParams(search);
  return !asked.drop.some((k) => left.has(k));
}

/** There and usable: connected, not disabled, not hidden by `display: none` (as desk-view.tsx). */
function usable(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.isConnected) return false;
  if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return false;
  return el.getClientRects().length > 0;
}

const TARGETS = [
  '[data-desk] [data-row-id][tabindex="0"]',
  '[data-desk] [data-desk-primary]',
  '[data-desk] [data-desk-empty]',
  '[data-desk] [data-desk-heading]',
] as const;

/** Focus after a clear, never body: the first usable target, else the page's h1 (made focusable as RouteFocus does). */
export function focusAfterClear(doc: Document = document): HTMLElement | null {
  for (const sel of TARGETS) {
    const el = doc.querySelector(sel);
    if (usable(el)) {
      el.focus({ preventScroll: true });
      if (doc.activeElement === el) return el;
    }
  }
  const h1 = doc.querySelector<HTMLElement>(PAGE_H1_SELECTOR);
  if (!h1) return null;
  if (!h1.hasAttribute('tabindex')) h1.setAttribute('tabindex', '-1');
  h1.focus({ preventScroll: true });
  return doc.activeElement === h1 ? h1 : null;
}

/** Clears the given address keys from the address as it is now (the desk wrote `sel` in the browser since the server
 *  rendered the page), then hands focus over once the page renders the new filters. */
function useClear(): (drop: readonly string[]) => void {
  const router = useRouter();
  return (drop) => {
    const href = clearedHref(window.location.search, drop, window.location.pathname);
    pending = { drop, at: Date.now() };
    router.replace(href, { scroll: false });
  };
}

export function InvoiceFilter({
  invoiceId,
  invoiceNumber,
  filterKey,
  label,
  clearLabel,
}: {
  /** The `?invoice=` the desk is narrowed to; null renders nothing (the chip stays mounted for the focus handoff). */
  invoiceId: string | null;
  /** That invoice's number, from its first loaded row; null when none is loaded. */
  invoiceNumber: string | null;
  /** The filters the page rendered (the desk's remount key): a change after a clear hands focus over. */
  filterKey: string;
  /** views:filteredNote, "מוצג לפי הסינון": the group's name, and its text when no number is known. */
  label: string;
  /** views:toolbar.clearFilters, "ניקוי הסינון". */
  clearLabel: string;
}) {
  const t = useT(approvals);
  const clear = useClear();
  // A clear whose page was left before it rendered never fires on a later mount of the chip.
  useEffect(
    () => () => {
      pending = null;
    },
    [],
  );
  useEffect(() => {
    const asked = pending;
    pending = null;
    if (handoffDue(asked, window.location.search, Date.now())) focusAfterClear();
  }, [filterKey]);
  if (!invoiceId) return null;
  return (
    <div
      role="group"
      aria-label={label}
      data-testid="desk-invoice-filter"
      data-invoice-id={invoiceId}
      className="mb-3 inline-flex max-w-full flex-wrap items-center gap-x-2 self-start rounded-full border border-line bg-surface ps-4 pe-1 text-body-sm text-fg"
    >
      <span className="min-w-0 truncate py-2">
        {invoiceNumber ? <Template text={t('card.invoice')} values={{ number: invoiceNumber }} /> : label}
      </span>
      <button
        type="button"
        onClick={() => clear(['invoice'])}
        data-testid="desk-invoice-filter-clear"
        className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 font-medium text-fg-secondary outline-none hover:bg-surface-sunken hover:text-fg focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
      >
        <X className="h-4 w-4" aria-hidden="true" />
        {clearLabel}
      </button>
    </div>
  );
}

/** The empty state's way out ("ניקוי הסינון", SPEC §5.5): the same clear, every filter at once (`drop`, page.tsx). */
export function ClearFilterButton({ drop, label }: { drop: readonly string[]; label: string }) {
  const clear = useClear();
  return (
    <Button variant="secondary" size="sm" className="touch-target" onClick={() => clear(drop)} data-testid="approvals-empty-clear">
      {label}
    </Button>
  );
}
