'use client';

/**
 * INV-04 slice 7 · "הוחלט היום" (SPEC §5.2, §5.3, §5.5; WORKPLAN INV-04 slice 7): today's decisions under the desk's
 * filters, for every finance role, read from INV-00's `approvals.decided` with the summary and kept apart from the paged
 * rows. A gap decided here stays a row in place while its undo lives (DS3-04 Q4); once it settles it is listed here with
 * its result and the role that decided it, and an undone decision leaves the list (the server's read). The rows are
 * picked and stepped through like any row; a picked one shows its evidence in grey and a bar with its result, never a
 * button. Views only: the controller hands the group and the picked gap (`use-desk.ts`, `desk-groups.ts`).
 */
import { useEffect, useRef } from 'react';
import { Check } from 'lucide-react';
import { useLocale, useT } from '@/lib/i18n/client';
import type { Locale } from '@/lib/i18n/config';
import { formatNumber } from '@/lib/i18n/format';
import { approvals } from '@/lib/i18n/messages/approvals';
import type { he as approvalsHe } from '@/lib/i18n/messages/approvals/he';
import type { Translator } from '@/lib/i18n/translate';
import { Button } from '@/lib/components/Button';
import { cn } from '@/lib/components/cn';
import { CutName } from '@/lib/components/desk/CutName';
import { StatusDot } from '@/lib/components/feedback/StatusChip';
import { Money } from '@/lib/components/money/Money';
import { ddmmyyyyHHmm } from '@/lib/invoices/state';
import {
  decidedByText,
  decidedWhenText,
  decisionReasonText,
  gapResultText,
  openAmountText,
  resultText,
} from '@/lib/invoices/words';
import { rowTitle } from './desk-text';
import type { DecidedGroupView, DecidedItem, DecidedRowView, DeskController } from './desk-types';
import { Template } from './rich-message';
import { RowSub } from './row-sub';

type T = Translator<typeof approvalsHe>;

/**
 * A decided row's result (SPEC §5.2; KNOWN-ISSUES "A row paid as billed drops the role"): a credit reads "נוסף לבקשת
 * הזיכוי"; paid as billed and "not a duplicate" read "הפער: שולם כפי שחויב" (INV-00's words: the amount beside it is the
 * gap's, nothing records a payment); a held copy and a gap marked as checked keep their own words.
 */
export function decidedResultText(row: Pick<DecidedItem, 'decision'>, locale: Locale): string {
  const r = row.decision.result;
  return (r === 'as_billed' || r === 'not_duplicate' ? gapResultText(r, locale) : resultText(r, locale)) ?? '';
}

/** "{result} · {role}": the role that decided ("בעלים, במקום הניהול" when the owner decided another role's gap), on
 *  every result; the result alone when no role was recorded (a decision carried through a re-match). */
function decidedLine(t: T, row: DecidedItem, locale: Locale): string {
  const result = decidedResultText(row, locale);
  const role = decidedByText(row.decision, locale);
  return role ? t('desk.decided.row', { result, role }) : result;
}

/**
 * Where the rows are not on screen (below 1280 px, and the one-invoice landing) "הוחלט היום" has no row to pick; with no
 * gap open, the empty evidence links to it (the owner, 31.12.2026), in the group head's words and count. The link picks
 * the newest decision: its evidence in grey, the focus on its title, prev / next then walking the decided gaps. Nothing
 * when nothing was decided today (no row in the group).
 */
export function DecidedLink({ g, c, today }: { g: DecidedGroupView; c: DeskController; today: Date | undefined }) {
  const locale = useLocale();
  const first = g.rows[0];
  const pick = c.focusHeading;
  if (!first || !pick) return null;
  return (
    <Button variant="tertiary" size="sm" className="min-h-11" data-testid="desk-decided-link" onClick={() => pick(first.row.id)}>
      {decidedWhenText(first.row.decision, today ?? new Date(), locale, c.summary.timeZone)}
      <span className="num">{formatNumber(g.count, locale)}</span>
    </Button>
  );
}

/** As the open groups' heads (queue.tsx `GroupSection`): the same type and spacing. */
const HEAD =
  'flex flex-wrap items-baseline gap-x-1.5 px-3 pb-0.5 pt-2.5 text-caption text-fg-tertiary xl:group-data-[density=compact]/desk:pt-2 xl:group-data-[density=compact]/desk:pb-px';

/**
 * "הוחלט היום" (INV-00's words, `decidedWhenText` of the newest decision: the read is today's), the count and ₪ of the
 * decisions (the server's, less the gaps still drawn in place among the open rows), then one row per decided gap,
 * newest first. No note on its head. One `role="grid"`, its cells in the desk's one roving tab stop. Nothing when no
 * decided gap is listed. `today` is the render's one clock (#418).
 */
export function DecidedSection({ g, c, today }: { g: DecidedGroupView; c: DeskController; today: Date | undefined }) {
  const locale = useLocale();
  const first = g.rows[0];
  if (!first) return null;
  const headingId = 'desk-group-decided-h';
  const amount = g.count > 0 ? openAmountText(g.amountAgorot, locale) : null;
  return (
    <section
      aria-labelledby={headingId}
      data-testid="desk-group-decided"
      data-count={g.count}
      data-amount-excl={g.amountAgorot.excl}
      data-amount-incl={g.amountAgorot.incl}
      data-amount-vat={g.amountAgorot.vat}
    >
      <h3 id={headingId} className={HEAD}>
        <span className="font-medium text-fg-secondary">
          {decidedWhenText(first.row.decision, today ?? new Date(), locale, c.summary.timeZone)}
        </span>
        <span className="num">{formatNumber(g.count, locale)}</span>
        {amount ? <span>{amount}</span> : null}
      </h3>
      <div role="grid" aria-labelledby={headingId} aria-describedby="desk-keys-sr" data-group-grid="decided">
        {g.rows.map((v) => (
          <DecidedRow key={v.row.id} v={v} c={c} />
        ))}
      </div>
    </section>
  );
}

/** As an open row (queue.tsx `QueueRow`): 53 / 43 px on the density dials, the current gap's fill and start rail. */
const ROW =
  'relative flex items-start rounded-control ps-1 pe-3 pt-[var(--decision-row-pt)] pb-[var(--decision-row-pb)] transition-colors duration-micro ease-standard';
const ROW_CURRENT =
  'bg-surface-selected before:absolute before:inset-y-2.5 before:start-0 before:w-[var(--rail-w)] before:rounded-pill before:bg-info-dot forced-colors:[outline:var(--focus-width)_solid_Highlight] forced-colors:[outline-offset:calc(var(--focus-width)*-1)]';

/**
 * A gap of "הוחלט היום" (SPEC §5.2): in calm grey — a grey dot, the item, "<supplier> · <invoice number>", the result
 * and the role that decided ("נוסף לבקשת הזיכוי · בעלים", "הפער: שולם כפי שחויב · ניהול"), and at the end the ₪ the
 * decision was about (the server's, as the head sums them; none for a gap with no ₪). Picked by a click, by focus or
 * by J/K, like any row; never decided again (no checkbox, no keys 1 / 2 / 3 on it).
 */
function DecidedRow({ v, c }: { v: DecidedRowView; c: DeskController }) {
  const t = useT(approvals);
  const locale = useLocale();
  const rowRef = useRef<HTMLDivElement>(null);
  const { row, current } = v;
  // §5.1: the picked row scrolls into the queue's view (nearest, never moving focus).
  useEffect(() => {
    if (current) rowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);
  const amount = row.decision.amountAgorot;
  return (
    <div
      ref={rowRef}
      role="row"
      data-testid="approval-decided-row"
      data-row=""
      data-id={row.id}
      data-state="decided"
      data-result={row.decision.result}
      className={cn(ROW, current ? ROW_CURRENT : 'hover:bg-surface-hover')}
    >
      <div role="gridcell" className="flex w-6 shrink-0 justify-center pt-0.5" />
      <div
        role="gridcell"
        tabIndex={v.roving ? 0 : -1}
        data-row-id={row.id}
        aria-current={current ? 'true' : undefined}
        onClick={() => c.select(row.id)}
        onFocus={() => {
          if (!current) c.select(row.id);
        }}
        className="grid min-w-0 flex-1 cursor-pointer grid-cols-[0.5rem_minmax(0,1fr)_auto] items-start gap-x-2.5 rounded-control"
      >
        <StatusDot tone="neutral" size="md" className="mt-1.5 forced-color-adjust-none" />
        <span className="min-w-0">
          <CutName name={rowTitle(t, locale, row)} lines={2} whole={current} className="text-row-title font-normal text-fg-secondary" />
          <RowSub row={row} className="text-fg-tertiary" />
          <span data-testid="decided-result" className="block truncate text-row-sub text-fg-secondary">
            {decidedLine(t, row, locale)}
          </span>
        </span>
        <span className="text-end text-row-title">
          {amount > 0 ? (
            <span data-testid="decided-amount" className="inline-block min-w-[4.9em] text-right text-row-title text-fg-tertiary">
              <Money agorot={amount} context="line" split className="leading-none" />
            </span>
          ) : null}
        </span>
      </div>
    </div>
  );
}

/**
 * The bar of a gap picked from "הוחלט היום" (SPEC §5.3): a tick in ink, never green (nothing is earned by deciding), the
 * result, and "25.10.2026 · 14:32 · בעלים · {reason}" — the time on the restaurant's clock, the role that decided, the
 * reason when one was given (typed words isolated). No button and no hint of what comes next.
 */
export function DecidedBarContent({ row, timeZone }: { row: DecidedItem; timeZone: string }) {
  const t = useT(approvals);
  const locale = useLocale();
  const d = row.decision;
  const when = ddmmyyyyHHmm(d.at, locale, timeZone);
  const role = decidedByText(d, locale);
  const reason = decisionReasonText(d, locale);
  const reasonNode = reason ? <bdi>{reason}</bdi> : null;
  const hint = role ? (
    reasonNode ? (
      <Template text={t('desk.decided.hint', { when, role })} values={{ reason: reasonNode }} />
    ) : (
      t('desk.decided.hintNoReason', { when, role })
    )
  ) : reasonNode ? (
    <Template text={t('desk.decided.hintNoRole', { when })} values={{ reason: reasonNode }} />
  ) : (
    when
  );
  return (
    <div data-testid="decided-bar" className="flex min-w-0 flex-1 items-start gap-2 text-body-sm">
      <Check className="mt-0.5 h-4 w-4 shrink-0 text-fg-secondary" aria-hidden="true" />
      <div className="min-w-0">
        <p data-testid="decided-bar-result" className="font-medium text-fg">
          {resultText(d.result, locale)}
        </p>
        <p data-testid="decided-bar-hint" className="text-fg-secondary">
          {hint}
        </p>
      </div>
    </div>
  );
}
