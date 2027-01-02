'use client';

/**
 * The approvals desk's queue side (DS3-04 spec §2.9, §4.3, §4.9, §5.1, §5.7): the queue column with its head
 * sentence, one grid per group of who decides (INV-04 slice 2: the viewer's own group first, then the other roles,
 * each gap a row), the BatchBar (desk at ≥ 1280 px only), the undo toast in its queue placement and the keys legend.
 *
 * Views only: everything renders from the controller (`DeskController`, use-desk.ts) and calls its intents. No tRPC,
 * no store read: what single keys draw arrives as the `singleKeys` prop (usePrefs().singleKeys, read in list.tsx);
 * the key handlers that ask `singleKeysEnabled()` live in use-desk-keys.ts and are passed in (`onRowsKeyDown`).
 * No view here moves focus: DeskView applies the controller's focus intents.
 */
import { createContext, useContext, useEffect, useRef } from 'react';
import { Keyboard } from 'lucide-react';
import { useLocale, useT } from '@/lib/i18n/client';
import type { Locale } from '@/lib/i18n/config';
import { formatNumber } from '@/lib/i18n/format';
import { approvals } from '@/lib/i18n/messages/approvals';
import type { he as approvalsHe } from '@/lib/i18n/messages/approvals/he';
import type { Translator } from '@/lib/i18n/translate';
import {
  amountText,
  countInvoicesText,
  mayDecideTooText,
  openAmountText,
  readOnlyText,
  reasonText,
  roleWord,
  waitText,
  withWhom,
} from '@/lib/invoices/words';
import { IconButton } from '@/lib/components/Button';
import { Kbd } from '@/lib/components/Kbd';
import { LoadMore } from '@/lib/components/LoadMore';
import { cn } from '@/lib/components/cn';
import { CutName } from '@/lib/components/desk/CutName';
import { UndoToast } from '@/lib/components/desk/UndoToast';
import { StatusDot } from '@/lib/components/feedback/StatusChip';
import { Money } from '@/lib/components/money/Money';
import { BatchBar } from '@/lib/components/table/BatchBar';
import { DecidedSection } from './decided';
import { batchBasisBlock, deltaAgorot, tierOf } from './desk-facts';
import { serverOpenTotal } from './desk-groups';
import { keysAllowed, keysAskingSrText, keysSrText, midSentence, rowKind, rowTitle, sentenceCase, type KeysAllowed } from './desk-text';
import type { DeskController, DeskGroupView, DeskMode, How, QueueItem, QueueRowView } from './desk-types';
import { HEAD_LINES } from './phone-head';
import { Template } from './rich-message';
import { RowSub } from './row-sub';
import { UNDO_FAILED_MS, UNDO_VISIBLE_MS } from './undo-window';

type T = Translator<typeof approvalsHe>;

/* ───────────────────────────── the render's clock ───────────────────────────── */

/**
 * "Today" for this render (#418; moved from list.tsx:92-99 so the views can read it): the server passes its clock
 * (`nowMs`), so the day counts in the server HTML and on hydration come from ONE instant (never a render near Israel
 * midnight or a cached page hydrated later). `ApprovalsList` wraps the desk in `<NowProvider value={nowMs}>`.
 */
const NowCtx = createContext<number | null>(null);
// The repo's React types need the Provider cast (as lib/components/feedback/LiveRegion.tsx).
export const NowProvider = NowCtx.Provider as unknown as React.ComponentType<{
  value: number | null;
  children: React.ReactNode;
}>;

/** The render's "today" from the server's clock; undefined without a provider (the day helpers then use now). */
export function useRenderNow(): Date | undefined {
  const ms = useContext(NowCtx);
  return ms != null ? new Date(ms) : undefined;
}

/* ───────────────────────────── classes (literal maps: Tailwind sees every class) ───────────────────────────── */

const QUEUE: Record<DeskMode, string> = {
  desk: 'flex flex-col xl:min-h-0 xl:w-[22rem] xl:shrink-0 xl:border-e xl:border-line-rule 2xl:w-[24.25rem]',
  single: 'flex flex-col',
};

const HEAD: Record<DeskMode, string> = {
  desk: 'pb-3 xl:px-5 xl:pt-4 xl:pb-3 xl:group-data-[density=compact]/desk:pt-3',
  single: 'pb-3',
};

/** Forced colours: a solid outline on the focus dial (§4 FC_OUTLINE). */
const FC_OUTLINE =
  'forced-colors:[outline:var(--focus-width)_solid_Highlight] forced-colors:[outline-offset:calc(var(--focus-width)*-1)]';

/** Two lines: 53 px regular (7 + 20 + 18 + 8) / 43 px compact (4 + 18 + 16 + 5); each line of the reason adds 18 / 16,
 *  and so does a second line that wraps. The dials follow `data-density` on the root. */
const ROW =
  'relative flex items-start rounded-control ps-1 pe-3 pt-[var(--decision-row-pt)] pb-[var(--decision-row-pb)] transition-colors duration-micro ease-standard';

/** The current gap: the info-sub fill and the start rail on the `--rail-w` dial (D13). */
const ROW_CURRENT = cn(
  'bg-surface-selected before:absolute before:inset-y-2.5 before:start-0 before:w-[var(--rail-w)] before:rounded-pill before:bg-info-dot',
  FC_OUTLINE,
);

/** A done row's result rises in after a pointer decision (§4.10); key and keyboard decisions never animate. */
const RESULT_MOTION =
  'motion-safe:transition-[opacity,transform] motion-safe:duration-short motion-safe:ease-enter [@starting-style]:opacity-0 [@starting-style]:translate-y-1';

/** pointer click (`detail` ≥ 1) or a keyboard-activated button (`detail` 0, or no event). */
function howOfClick(e: unknown): How {
  const detail = (e as { detail?: unknown } | null | undefined)?.detail;
  return typeof detail === 'number' && detail > 0 ? 'pointer' : 'keyboard';
}

/* ───────────────────────────── the column ───────────────────────────── */

/**
 * The queue column (§4.3). At the desk: the head, the BatchBar while a selection exists, the rows (≥ 1280 px; INV-04:
 * the groups by who decides, then "הוחלט היום"), the undo toast (wide) and the keys legend (≥ 1024 px). On the landing (`single`): the head only. Below 1280 px the
 * rows, the BatchBar and its basis line are not shown: one gap at a time (§4.8, §5.7).
 */
export function QueueColumn({
  c,
  mode,
  singleKeys,
  wide,
  onRowsKeyDown,
  viewerRole = null,
}: {
  c: DeskController;
  mode: DeskMode;
  /** usePrefs().singleKeys: what is DRAWN (the legend, the toast's Z cap, `#desk-keys-sr`). */
  singleKeys: boolean;
  wide: boolean;
  onRowsKeyDown: React.KeyboardEventHandler<HTMLElement>;
  /** INV-04 slice 10: the legend says what the current row allows (key 3 where `canEscalate` allows it). */
  viewerRole?: string | null;
}) {
  const t = useT(approvals);
  const locale = useLocale();
  const today = useRenderNow();
  const keys = keysAllowed(c, viewerRole);
  const desk = mode === 'desk';
  const undo = c.undo;
  const selection = c.selection;
  return (
    <section aria-labelledby="desk-queue-h" data-desk-queue="" className={QUEUE[mode]}>
      <h2 id="desk-queue-h" className="sr-only">
        {t('desk.sr.queue')}
      </h2>
      <p id="desk-keys-sr" className="sr-only">
        {/* The same keys as the legend: while the question is open, only Esc. */}
        {c.asking ? keysAskingSrText(t) : singleKeys ? keysSrText(t, locale, keys) : t('desk.sr.keysOff')}
      </p>
      <p id="desk-batch-block-sr" className="sr-only">
        {t('desk.batchBlock')}
      </p>
      <p id="desk-batch-vat-sr" className="sr-only">
        {t('desk.batchVat')}
      </p>
      <QueueHead c={c} mode={mode} />
      {desk && selection.ids.size > 0 ? (
        <>
          <BatchBar
            className="hidden xl:flex xl:mx-2 xl:mb-1"
            count={selection.rows.length}
            sum={{ kind: 'sum', sumAgorot: selection.sumAgorot, unknownCount: 0 }}
            notes={selection.note ? [selection.note] : []}
            actions={[
              {
                id: 'approve',
                label: t('desk.batchApprove'),
                // Not a filled primary (one filled primary per viewport); the decision bar's claim steps down
                // to secondary while a selection exists (R13).
                primary: false,
                disabled: selection.disabled,
                disabledReason: selection.reason ?? undefined,
                // BatchBar hands its click event to onRun: a keyboard-activated approve (detail 0) does not animate
                // the bulk undo toast (§4.10).
                onRun: (e?: unknown) => c.approveChecked(howOfClick(e)),
              },
            ]}
            onClear={() => c.clearChecked()}
          />
          <p data-testid="desk-batch-basis" className="hidden text-caption text-fg-tertiary xl:mx-2 xl:mb-1 xl:block">
            {t('desk.batchBasis')}
          </p>
        </>
      ) : null}
      {desk ? (
        <div
          data-record=""
          data-testid="approvals-list"
          data-desk-rows=""
          // The rows scroll: the one global focus outline is drawn inside each cell (DS3-00 hook), never clipped.
          data-focus="inset"
          onKeyDown={onRowsKeyDown}
          className="hidden xl:block xl:min-h-0 xl:flex-1 xl:overflow-y-auto xl:px-2 xl:pb-2 xl:pt-1.5"
        >
          {c.groups.map((g) => (
            <GroupSection key={g.role} g={g} c={c} selectable={desk} />
          ))}
          <LoadMore onClick={() => c.loadMore()} loading={c.loadingMore} hasMore={c.hasMore} />
          {/* INV-04 slice 7: "הוחלט היום" after the open groups and their next page. */}
          {c.decidedGroup ? <DecidedSection g={c.decidedGroup} c={c} today={today} /> : null}
        </div>
      ) : null}
      {desk && wide && undo ? (
        <UndoToast
          placement="queue"
          text={undo.text}
          undoLabel={t('undo.action')}
          capAt={undo.capAt}
          visibleMs={UNDO_VISIBLE_MS}
          failedMs={UNDO_FAILED_MS}
          failed={undo.failed}
          busy={undo.busy}
          instant={undo.instant}
          keyHint={singleKeys}
          // The toast hands its click event to onUndo: a keyboard-activated "בטלו" (detail 0) never animates.
          onUndo={(e?: unknown) => c.undoLast(howOfClick(e))}
          onExpire={(info) => c.expireUndo(info)}
        />
      ) : null}
      {/* Nothing to walk and nothing to undo: no keys to teach (the calm empty state stays calm). */}
      {desk && (c.live.length > 0 || c.undo != null || (c.decidedGroup?.rows.length ?? 0) > 0) ? (
        <KeysLegend singleKeys={singleKeys} asking={c.asking != null} keys={keys} onOpenHelp={() => c.setKeysOpen(true)} />
      ) : null}
    </section>
  );
}

/* ───────────────────────────── the head ───────────────────────────── */

/**
 * The queue head (§4.3): ONE sentence from the (optimistic) server summary, never from the loaded rows: the count,
 * the claimable ₪ before VAT and, when any, the blockers. `summary-count` exists only when the count is ≥ 2 (the
 * `=1` branch reads "פער אחד") and `summary-claimable` only when the ₪ is > 0; `data-count`, `data-blockers` and
 * `data-claimable-agorot` carry the figures in every state (P12). No count-up (SPEC §8).
 */
export function QueueHead({ c, mode }: { c: DeskController; mode: DeskMode }) {
  const t = useT(approvals);
  const locale = useLocale();
  const summary = c.summary;
  // INV-04 slice 5 (SPEC §5.2): line 1 is what is with the viewer (the own routing's count and open ₪ from
  // `byRouting`, never a sum of the loaded rows); line 2 the invoices with an open gap. The server's "you may decide"
  // figures stay on line 1 as data (`data-count`, `data-blockers`, `data-claimable-agorot`: demo-path and W1-05 read
  // them), never printed: the head prints no ₪ that is not with the viewer.
  const own = summary.byRouting.find((e) => e.mine);
  const open = serverOpenTotal(summary);
  const ownCount = own?.count ?? 0;
  const amount = own && ownCount > 0 ? openAmountText(own.openAgorot, locale) : null;
  const gaps =
    own && ownCount > 0 ? (
      <b className="font-medium text-fg">
        <Template
          text={t('desk.head.gaps', { count: ownCount })}
          values={{
            n: (
              <bdi data-testid="summary-count" className="num">
                {formatNumber(ownCount, locale)}
              </bdi>
            ),
          }}
        />
      </b>
    ) : null;
  const invoices = summary.invoices;
  return (
    <div data-testid="approvals-summary" className={cn(HEAD[mode], HEAD_LINES)}>
      <p
        data-testid="approvals-summary-line"
        data-count={Math.max(0, Math.trunc(summary.count))}
        data-blockers={Math.max(0, Math.trunc(summary.blockers))}
        data-claimable-agorot={Math.round(summary.claimableIls * 100)}
        data-mine-count={ownCount}
        className="text-body-sm text-fg-secondary"
      >
        {own && ownCount > 0 ? (
          <Template
            text={t(amount ? 'desk.head.mine' : 'desk.head.mineNoSum')}
            values={{
              gaps,
              // INV-00's "With you" is a label; inside the English sentence it starts lower-case ("3 gaps with you").
              who: midSentence(withWhom({ role: own.role, mine: true }, locale), locale),
              // One text node: the basis words with their amounts.
              amount: amount ? (
                <b data-testid="summary-mine-amount" className="font-medium text-fg">
                  {amount}
                </b>
              ) : null,
            }}
          />
        ) : open > 0 ? (
          t('desk.head.noneMine')
        ) : (
          t('desk.head.empty')
        )}
      </p>
      {/* UI-13: none while no gap is open. After the last decision this count moves only with the refresh. */}
      {open > 0 && invoices.count > 0 ? (
        <p data-testid="approvals-summary-invoices" data-count={invoices.count} className="mt-1 text-caption text-fg-tertiary">
          <Template
            text={t('desk.head.invoices')}
            values={{
              invoices: countInvoicesText(invoices.count, locale),
              amount: <b className="font-medium text-fg-secondary">{amountText(invoices.totalInclVatAgorot, 'incl', locale)}</b>,
            }}
          />
        </p>
      ) : null}
    </div>
  );
}

/* ───────────────────────────── groups and rows ───────────────────────────── */

/** What an empty own group says will arrive there (SPEC §5.5; the role word is INV-00's). */
function emptyOwnLine(t: T, role: DeskGroupView['role'], locale: Locale): string {
  if (role === 'manager') return t('desk.group.emptyManager', { role: roleWord('manager', 'to', locale) });
  if (role === 'bookkeeper') return t('desk.group.emptyBookkeeper');
  return t('empty.clearDescription');
}

/**
 * One group of who decides (INV-04 slice 2; SPEC §5.2): "אצלכם" for the viewer's own routing, else "אצל הבעלים" /
 * "אצל הניהול" / "אצל הנהלת החשבונות" (INV-00's words, `withWhom`), with the server's count of the gaps routed there
 * and their open ₪ on each VAT basis (`openAmountText`, never ₪0) — the server's, never a sum of the loaded rows. No
 * dot on a group's head. ONE `role="grid"` per group with rows (Q1): rows of two gridcells, one tab stop for the whole
 * queue (the roving row). INV-04 slices 3 and 4: another role's group says at the head's end "לקריאה בלבד" when the
 * viewer may decide none of it, "גם אתם רשאים להחליט" when the viewer may (the owner; INV-00's words); an empty own group has a head, no grid, and one line on what will arrive there (the
 * owner: "פערים חדשים יופיעו כאן."; the manager: what is sent to management; the bookkeeper: an invoice that looks
 * like a duplicate).
 */
export function GroupSection({ g, c, selectable }: { g: DeskGroupView; c: DeskController; selectable: boolean }) {
  const t = useT(approvals);
  const locale = useLocale();
  const headingId = `desk-group-${g.role}-h`;
  const amount = g.count > 0 ? openAmountText(g.openAgorot, locale) : null;
  const note = g.mine ? null : g.canAct ? mayDecideTooText(locale) : readOnlyText(locale);
  const emptyLine = g.mine && g.count === 0 && g.rows.length === 0 ? emptyOwnLine(t, g.role, locale) : null;
  return (
    <section
      aria-labelledby={headingId}
      data-testid={`desk-group-${g.role}`}
      data-count={g.count}
      data-open-excl={g.openAgorot.excl}
      data-open-incl={g.openAgorot.incl}
      data-open-vat={g.openAgorot.vat}
      data-mine={g.mine ? 'true' : 'false'}
      data-can-act={g.canAct ? 'true' : 'false'}
    >
      <h3
        id={headingId}
        className="flex flex-wrap items-baseline gap-x-1.5 px-3 pb-0.5 pt-2.5 text-caption text-fg-tertiary xl:group-data-[density=compact]/desk:pt-2 xl:group-data-[density=compact]/desk:pb-px"
      >
        <span className="font-medium text-fg-secondary">{withWhom({ role: g.role, mine: g.mine }, locale)}</span>
        <span className="num">{formatNumber(g.count, locale)}</span>
        {amount ? <span>{amount}</span> : null}
        {note ? (
          <span data-testid="desk-group-note" className="ms-auto">
            {note}
          </span>
        ) : null}
      </h3>
      {emptyLine ? (
        <p data-testid="desk-group-empty" className="px-3 pb-2 text-body-sm text-fg-tertiary">
          {emptyLine}
        </p>
      ) : null}
      {g.rows.length > 0 ? (
        <div role="grid" aria-labelledby={headingId} aria-describedby="desk-keys-sr" data-group-grid={g.role}>
          {g.rows.map((v) => (
            <QueueRow key={v.row.id} v={v} c={c} selectable={selectable} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

/**
 * The row's due line (§4.3): due today or later → "לתשלום עד {date}"; past due → "באיחור מ־{date}"; no due date →
 * how long it has waited. Plain tertiary text: no second T2 mark per row (no DeadlineChip). Days count from the
 * render's one clock (#418).
 */
/** How long the gap has waited where it is (SPEC §5.2, §8.13): "מהיום", "יום אחד", "3 ימים", from `since` on the
 *  restaurant's calendar and the render's one clock (server HTML and hydration agree, #418). */
function waitLineOf(locale: Locale, row: QueueItem, today: Date | undefined, timeZone: string): string {
  return waitText(new Date(row.since), today ?? new Date(), locale, timeZone);
}

/** Why the gap is with its role (SPEC §2.2): INV-00's phrase as a line of its own, or null when the owner has not read
 *  one for its rule (no line then). English starts upper-case: the phrases are written to follow "because". */
function whyLineOf(t: T, locale: Locale, row: QueueItem): string | null {
  const reason = reasonText({ reason: row.reason, passedOn: row.passedOn }, locale);
  if (!reason) return null;
  return t('desk.row.why', { reason: locale === 'en' ? sentenceCase(reason) : reason });
}

/**
 * One gap in the queue (§4.3): `role="row"` with the bulk checkbox cell (desk only; disabled for block and VAT rows
 * with the reason, R6/R20) and the focusable summary cell (`data-row-id`, roving tabindex). The current gap is
 * `aria-current` (D13: fill + start rail); a done row lives exactly as long as its undo (Q4): result in place of the
 * due line, `aria-disabled`, a click does nothing. Money is ink (tertiary when done), never red.
 */
export function QueueRow({ v, c, selectable }: { v: QueueRowView; c: DeskController; selectable: boolean }) {
  const t = useT(approvals);
  const locale = useLocale();
  const today = useRenderNow();
  const rowRef = useRef<HTMLDivElement>(null);
  const { row, state, current } = v;
  const id = row.id;
  const open = state === 'open';

  // §5.1: the current row scrolls into the queue's view (nearest, never moving focus). A hidden row (below 1280 px)
  // has no box, so nothing scrolls there.
  useEffect(() => {
    if (current) rowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const title = rowTitle(t, locale, row);
  // The third line: why the gap is where it is, once and never cut; a decided gap keeps only its kind.
  const why = open ? whyLineOf(t, locale, row) : null;
  const kind = rowKind(t, locale, row, why);
  const tier = tierOf(row);
  const dotTone = open && tier === 'block' ? 'leak' : open && tier === 'warn' ? 'warn' : 'neutral';
  // R6: a block row and a VAT gap never join a batch (the server would still accept the VAT gap).
  const noBatch: 'block' | 'vat' | null = row.severity === 'block' ? 'block' : batchBasisBlock(row);
  const noBatchText = noBatch === 'block' ? t('desk.batchBlock') : noBatch === 'vat' ? t('desk.batchVat') : undefined;
  const noBatchId = noBatch === 'block' ? 'desk-batch-block-sr' : noBatch === 'vat' ? 'desk-batch-vat-sr' : undefined;
  const absAgorot = deltaAgorot(row) ?? 0n; // exact (R8): never Number() on the NUMERIC string

  return (
    <div
      ref={rowRef}
      role="row"
      data-testid="approval-row"
      data-row=""
      data-id={id}
      data-severity={row.severity}
      data-state={state}
      data-invoice-number={row.invoiceNumber ?? ''}
      className={cn(ROW, current ? ROW_CURRENT : open ? 'hover:bg-surface-hover' : '')}
    >
      <div role="gridcell" className="flex w-6 shrink-0 justify-center pt-0.5">
        {selectable && open && row.canAct !== false ? (
          // A disabled <input> shows no tooltip in most browsers: the reason sits on the label (R20).
          <label className="flex size-6 items-center justify-center [@media(pointer:coarse)]:size-11" title={noBatchText}>
            <input
              type="checkbox"
              tabIndex={-1}
              data-row-check=""
              data-testid="card-select"
              className="size-4 accent-primary-bold"
              checked={v.checked}
              disabled={noBatch !== null}
              onChange={() => c.toggleChecked(id)}
              aria-label={t('desk.select', { name: title })}
              aria-describedby={noBatchId}
            />
          </label>
        ) : null}
      </div>
      <div
        role="gridcell"
        tabIndex={v.roving ? 0 : -1}
        data-row-id={id}
        data-testid="card-evidence"
        aria-current={current ? 'true' : undefined}
        aria-disabled={open ? undefined : 'true'}
        onClick={() => {
          if (open) c.select(id);
        }}
        onFocus={() => {
          if (open && !current) c.select(id);
        }}
        className="grid min-w-0 flex-1 cursor-pointer grid-cols-[0.5rem_minmax(0,1fr)_auto] items-start gap-x-2.5 rounded-control"
      >
        <StatusDot tone={dotTone} size="md" className="mt-1.5 forced-color-adjust-none" />
        <span className="min-w-0">
          {/* Two lines at most; the picked row, by a touch as by the mouse or the keys, says the whole name (UI-13). */}
          <CutName name={title} lines={2} whole={current} className={cn('text-row-title', open ? 'font-medium text-fg' : 'font-normal text-fg-secondary')} />
          <RowSub row={row} className={open ? 'text-fg-secondary' : 'text-fg-tertiary'} />
        </span>
        {/* Under the amount column too: a phrase that needs the width takes it, and a longer one wraps. */}
        {kind || why ? (
          <span data-testid="row-reason" className="col-span-2 col-start-2 row-start-2 text-row-sub text-fg-tertiary">
            {kind ? <span data-testid="row-kind">{why ? `${kind}. ` : kind}</span> : null}
            {why ? <span data-testid="row-why">{why}</span> : null}
          </span>
        ) : null}
        {/* The column's own line metrics are the row title's: an inline-block in a block takes the inherited
            16/24 strut otherwise, and the column would outgrow title + sub-line (38 / 34 px of the row, R17/P14). */}
        <span className="col-start-3 row-start-1 text-end text-row-title">
          {absAgorot > 0n ? (
            <span
              data-testid="card-amount"
              className={cn('inline-block min-w-[4.9em] text-right text-row-title', !open && 'text-fg-tertiary')}
            >
              {/* leading-none: the split ₪ (12 px) on the digits' baseline would add ~1 px to the line under the
                  inherited row-title line-height (a 44 px compact row); the strut alone sets the line. */}
              <Money agorot={Number(absAgorot)} context="line" split quietParts={open} className="leading-none" />
            </span>
          ) : null}
          {/* .num: the dates of the due lines stand in a column (§11.1). font-normal: not the title's weight. */}
          <span className="num block whitespace-nowrap text-caption font-normal text-fg-tertiary">
            {open ? (
              waitLineOf(locale, row, today, c.summary.timeZone)
            ) : (
              <b className={cn('font-medium text-fg-secondary', c.motion === 'next' && RESULT_MOTION)}>{v.result}</b>
            )}
          </span>
        </span>
      </div>
    </div>
  );
}

/* ───────────────────────────── the keys legend ───────────────────────────── */

/** DS3-04's legend (J K, 1, 2, Z) for a caller that hands no row facts. */
const DS3_KEYS: KeysAllowed = { decide: 'claimPay', escalate: false, undo: true };

/**
 * The keys legend at the queue's foot (§4.3; desk mode, from 1024 px as today's keys button, P11d). The caps and
 * words are `aria-hidden` (the grids are described by `#desk-keys-sr`); the help button sits outside that wrapper
 * (axe aria-hidden-focus). Keys off → one sentence; asking → only Esc.
 */
export function KeysLegend({
  singleKeys,
  asking,
  keys = DS3_KEYS,
  onOpenHelp,
}: {
  singleKeys: boolean;
  asking: boolean;
  /** INV-04 slice 10: what the current row allows (`keysAllowed`); DS3-04's full legend without it. */
  keys?: KeysAllowed;
  onOpenHelp: () => void;
}) {
  const t = useT(approvals);
  const locale = useLocale();
  const k = keys;
  return (
    <div
      data-testid="desk-keys-legend"
      className="hidden flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line-rule px-3.5 py-2.5 text-caption text-fg-secondary lg:flex max-xl:mb-3 max-xl:px-0"
    >
      <div aria-hidden="true" className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {asking ? (
          <span className="inline-flex items-center gap-1">
            <Kbd>Esc</Kbd>
            {t('desk.legend.asking')}
          </span>
        ) : !singleKeys ? (
          <span>{t('desk.legend.keysOff')}</span>
        ) : (
          <>
            <span className="inline-flex items-center gap-1">
              <Kbd>J</Kbd>
              <Kbd>K</Kbd>
              {t('desk.legend.move')}
            </span>
            {k.decide === 'claimPay' || k.decide === 'duplicate' ? (
              <>
                <span className="inline-flex items-center gap-1">
                  <Kbd>1</Kbd>
                  {t(k.decide === 'duplicate' ? 'desk.legend.hold' : 'desk.legend.claim')}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Kbd>2</Kbd>
                  {t(k.decide === 'duplicate' ? 'desk.legend.payDuplicate' : 'desk.legend.pay')}
                </span>
              </>
            ) : k.decide === 'review' || k.decide === 'link' ? (
              <>
                <span className="inline-flex items-center gap-1">
                  <Kbd>1</Kbd>
                  {t(k.decide === 'review' ? 'decision.reviewed' : 'decision.link')}
                </span>
                {k.decide === 'link' ? (
                  <span className="inline-flex items-center gap-1">
                    <Kbd>2</Kbd>
                    {t('desk.legend.pay')}
                  </span>
                ) : null}
              </>
            ) : null}
            {k.escalate ? (
              <span className="inline-flex items-center gap-1">
                <Kbd>3</Kbd>
                {roleWord('owner', 'to', locale)}
              </span>
            ) : null}
            {k.undo ? (
              <span className="inline-flex items-center gap-1">
                <Kbd>Z</Kbd>
                {t('desk.legend.undo')}
              </span>
            ) : null}
          </>
        )}
      </div>
      <IconButton
        label={t('desk.keysTitle')}
        icon={<Keyboard className="h-4 w-4" aria-hidden="true" />}
        size="sm"
        className="ms-auto"
        onClick={() => onOpenHelp()}
        data-testid="approvals-keys-open"
      />
    </div>
  );
}
