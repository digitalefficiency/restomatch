'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { translateUnit } from '@restomatch/translate/units';
import { cn } from '@/lib/components/cn';
import { StatusChip } from '@/lib/components/feedback';
import { Money } from '@/lib/components/money';
import type { Locale } from '@/lib/i18n/config';
import { formatNumber, formatPercent } from '@/lib/i18n/format';
import { useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { invoices } from '@/lib/i18n/messages/invoices';
import { ddmmyyyyHHmm } from '@/lib/invoices/state';
import type { DecisionRecord, DetailFinding, DetailLine, GapRole, QueueRow } from '@/lib/invoices/types';
import {
  amountText,
  basisText,
  decisionReasonText,
  gapLine,
  gapOfQueueRow,
  levelText,
  resultText,
  roleWord,
} from '@/lib/invoices/words';
import { discrepancyLabel } from '../../approvals/vocab';
import { GapActions } from './gap-actions';
import type { Screen } from './screen-controller';
import { arithmeticOf, evidenceOf, templateParts, type Arithmetic, type Evidence } from './screen-model';

export interface CardData {
  id: string;
  /** The gap's queue row while it is open; null once decided. */
  row: QueueRow | null;
  /** The person's decision once decided (`invoices.detail`); null while open. */
  decision: DecisionRecord | null;
  finding: DetailFinding | null;
  line: DetailLine | null;
}

/**
 * INV-01 · the gap card, "הפער וההחלטה" (SPEC §4.5): the gap's kind and level, the item, the numbers
 * that disagree side by side, the amount with its VAT basis and its arithmetic, the one line of with
 * whom, how long and why (INV-00's words), and the action (gap-actions.tsx). A decided gap stays as a
 * calm card with the result, the stamp, the role and the reason, and the effect line, read from
 * `invoices.detail`, so it is the same after a reload. No decision is written from this card.
 */
export function GapCard({
  card,
  viewer,
  current,
  locale,
  now,
  timeZone,
  showMoney,
  features,
  screen,
}: {
  card: CardData;
  viewer: GapRole | null;
  current: boolean;
  locale: Locale;
  now: Date;
  timeZone: string;
  showMoney: boolean;
  features: readonly string[];
  screen: Screen;
}) {
  const t = useT(invoices);
  const ta = useT(approvals);
  const { row, decision, finding, line } = card;
  const open = row != null;
  const type = row?.type ?? finding?.type ?? '';
  const severity = (row?.severity ?? finding?.severity ?? 'warn') as 'block' | 'warn' | 'info';
  const mine = open && viewer != null && row.waitingOn === viewer;
  const ev = finding ? evidenceOf(line, finding, row?.orderedUnit ?? finding.orderedUnit) : null;
  // A gap with no amount (none recorded, or zero) prints no amount: never ₪0.
  const delta = showMoney && finding?.deltaAgorot ? Math.abs(finding.deltaAgorot) : null;
  const basis = finding?.basis ?? 'excl';
  const math = arithmeticOf(ev, line, delta);
  const item = line?.name ?? row?.productName ?? row?.lineDescription ?? finding?.productName ?? null;

  return (
    <section
      role="group"
      aria-label={t('screen.card.aria.label')}
      tabIndex={-1}
      data-gap-card={card.id}
      data-current={current ? 'true' : undefined}
      data-testid="gap-card"
      className={cn(
        'group/card space-y-3 rounded-card bg-surface p-4 shadow-e1 outline-offset-4',
        !open
          ? 'border border-line-rule'
          : mine
            ? // the viewer's own card: a 2 px ink outline (SPEC §2.3), kept as the system's highlight in forced colours
              'ring-2 ring-fg forced-colors:outline forced-colors:outline-2 forced-colors:outline-[color:Highlight]'
            : severity === 'block'
              ? 'border border-danger-subtle'
              : 'border border-warn-subtle',
      )}
    >
      <div className="space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-title-sm text-ink">{discrepancyLabel(ta, type)}</h2>
          <span className="flex-1" />
          {open ? (
            <StatusChip
              tone={severity === 'block' ? 'danger' : 'warn'}
              emphasis={severity === 'block' ? 'bold' : 'subtle'}
              label={levelText(severity, locale)}
            />
          ) : null}
        </div>
        {item ? <p className="text-body-sm text-muted">{item}</p> : null}
      </div>

      <div data-gap-evidence className="space-y-3 rounded-control bg-surface-2 p-3">
        {ev ? <EvidencePair ev={ev} locale={locale} decided={!open} /> : null}
        {delta != null ? (
          <p data-testid="gap-amount" className={cn('flex flex-wrap items-baseline gap-x-2 gap-y-1 border-line-rule', ev && 'border-t pt-3')}>
            <span className="text-sub text-muted">{t('screen.card.amount')}</span>
            <Money agorot={delta} context="line" className={cn('text-title-sm', open ? 'text-ink' : 'text-muted')} />
            <span className="text-sub text-muted">{basisText(basis, locale)}</span>
            {math ? <ArithmeticText math={math} locale={locale} /> : null}
          </p>
        ) : null}
      </div>
      {ev?.kind === 'price' ? <p className="text-caption text-muted">{t('screen.card.pricesBasis')}</p> : null}

      {open ? (
        <p data-testid="gap-line" className="text-body-sm text-ink">
          {gapLine(gapOfQueueRow(row, viewer ?? 'owner'), now, locale, timeZone)}
        </p>
      ) : decision ? (
        <Decided decision={decision} locale={locale} timeZone={timeZone} />
      ) : null}

      <GapActions gap={row} decided={open ? null : decision} slot="card" features={features} screen={screen} />
    </section>
  );
}

function qtyText(q: number | null, unit: string | null, locale: Locale): string | null {
  if (q == null) return null;
  const n = formatNumber(q, locale, { maximumFractionDigits: 3 });
  const u = unit ? (locale === 'en' ? (translateUnit(unit) ?? unit) : unit) : '';
  return u ? `${n} ${u}` : n;
}

/** The numbers that disagree, side by side: the two in one ink outline (each screen keeps its drawing: SPEC §8 point 14). */
export function EvidencePair({ ev, locale, decided }: { ev: Evidence; locale: Locale; decided: boolean }) {
  const t = useT(invoices);
  const pair = cn('grid grid-cols-2 gap-x-4 gap-y-1 rounded-control px-3 py-2', decided ? 'border border-line' : 'border border-fg bg-surface');
  const cell = (label: string, value: React.ReactNode, strong: boolean) => (
    <div className="min-w-0">
      <dt className="text-caption text-muted">{label}</dt>
      <dd className={cn('num text-body-sm', strong ? 'font-semibold text-ink' : 'text-muted')}>{value}</dd>
    </div>
  );
  if (ev.kind === 'qty') {
    const diff = ev.diff;
    const received = cell(t('cockpit.received'), ev.notCounted ? t('cockpit.notCounted') : qtyText(ev.received, ev.unit, locale), !decided);
    // The two the engine compared share the ink outline; the third stands beside it.
    const billedVsReceived = ev.compare === 'billed';
    const words = billedVsReceived
      ? diff != null && diff > 0
        ? 'screen.card.billedMore'
        : 'screen.card.billedLess'
      : diff != null && diff > 0
        ? 'screen.card.receivedMore'
        : 'screen.card.receivedLess';
    return (
      <div data-testid="gap-evidence" data-kind="qty" data-compare={ev.compare} className="flex flex-wrap items-start gap-3">
        <dl className="px-1 py-2">
          {billedVsReceived
            ? cell(t('cockpit.ordered'), qtyText(ev.ordered, ev.unit, locale), false)
            : cell(t('cockpit.billed'), qtyText(ev.billed, ev.billedUnit, locale), false)}
        </dl>
        <div className="min-w-0 space-y-1">
          <dl className={pair}>
            {billedVsReceived ? (
              <>
                {received}
                {cell(t('cockpit.billed'), qtyText(ev.billed, ev.billedUnit, locale), !decided)}
              </>
            ) : (
              <>
                {cell(t('cockpit.ordered'), qtyText(ev.ordered, ev.unit, locale), !decided)}
                {received}
              </>
            )}
          </dl>
          {diff != null && diff !== 0 ? (
            <p data-testid="gap-diff" className="text-sub font-medium text-ink">
              {t(words, { qty: qtyText(Math.abs(diff), ev.unit, locale) ?? '' })}
            </p>
          ) : null}
        </div>
      </div>
    );
  }
  return (
    <div data-testid="gap-evidence" data-kind="price" className="flex flex-wrap items-start gap-3">
      <div className="min-w-0 space-y-1">
        <dl className={pair}>
          {cell(t('cockpit.expected'), ev.expected != null ? <Money value={ev.expected} context="unit" /> : null, !decided)}
          {cell(t('cockpit.invoicePrice'), ev.actual != null ? <Money value={ev.actual} context="unit" /> : null, !decided)}
        </dl>
        {ev.rise != null && ev.rise !== 0 ? (
          <p data-testid="gap-diff" className="text-sub font-medium text-ink">
            {t(ev.rise > 0 ? 'screen.card.higherBy' : 'screen.card.lowerBy', { pct: formatPercent(Math.abs(ev.rise), locale, 1) })}
          </p>
        ) : null}
      </div>
      <dl className="border-s border-line px-3 py-2">{cell(t('screen.card.quantity'), qtyText(ev.qty, ev.unit, locale), false)}</dl>
    </div>
  );
}

/**
 * The gap in one line, for the foot of the whole-screen dialog (SPEC §4.4): the two numbers the engine
 * compared ("חויבו 9.5 ק״ג, התקבלו 6.5 ק״ג"; "הוזמנו 10 ק״ג, התקבלו 13 ק״ג"; "מחיר צפוי ₪11.50, בחשבונית
 * ₪12.90"). Nothing for a gap with no pair, or with one of the two unknown.
 */
export function GapLine({ ev, locale }: { ev: Evidence | null; locale: Locale }) {
  const t = useT(invoices);
  if (!ev) return null;
  let key: 'screen.dialog.line.billed' | 'screen.dialog.line.received' | 'screen.dialog.line.price';
  let slots: Record<string, React.ReactNode>;
  if (ev.kind === 'qty') {
    const received = qtyText(ev.received, ev.unit, locale);
    const other = ev.compare === 'billed' ? qtyText(ev.billed, ev.billedUnit, locale) : qtyText(ev.ordered, ev.unit, locale);
    if (received == null || other == null) return null;
    key = ev.compare === 'billed' ? 'screen.dialog.line.billed' : 'screen.dialog.line.received';
    slots = { received, [ev.compare === 'billed' ? 'billed' : 'ordered']: other };
  } else {
    if (ev.expected == null || ev.actual == null) return null;
    key = 'screen.dialog.line.price';
    slots = {
      expected: <Money value={ev.expected} context="unit" />,
      actual: <Money value={ev.actual} context="unit" />,
    };
  }
  const tpl = t(key, Object.fromEntries(Object.keys(slots).map((k) => [k, `{${k}}`])));
  return (
    <p data-testid="doc-dialog-gap-line" className="text-sub text-ink">
      {templateParts(tpl).map((p, i) =>
        'text' in p ? (
          <span key={i}>{p.text}</span>
        ) : typeof slots[p.slot] === 'string' ? (
          <span key={i} className="num">
            {slots[p.slot]}
          </span>
        ) : (
          <span key={i}>{slots[p.slot]}</span>
        ),
      )}
    </p>
  );
}

/** "3 ק״ג × ₪12.90", only when it gives the gap's own amount (screen-model.ts `arithmeticOf`). */
function ArithmeticText({ math, locale }: { math: Arithmetic; locale: Locale }) {
  const t = useT(invoices);
  const tpl = t('screen.card.arithmetic', { qty: '{qty}', price: '{price}' });
  return (
    <span data-testid="gap-arithmetic" className="ms-auto text-sub text-muted">
      {templateParts(tpl).map((p, i) =>
        'text' in p ? (
          <span key={i}>{p.text}</span>
        ) : p.slot === 'qty' ? (
          <span key={i} className="num">
            {qtyText(math.qty, math.unit, locale)}
          </span>
        ) : (
          <Money key={i} value={math.unitPrice} context="unit" className="text-muted" />
        ),
      )}
    </span>
  );
}

/** A decided gap: a tick and the result; the stamp (when · the role · the reason); the effect line. */
function Decided({ decision, locale, timeZone }: { decision: DecisionRecord; locale: Locale; timeZone: string }) {
  const t = useT(invoices);
  const result = resultText(decision.result, locale);
  const stamp = [ddmmyyyyHHmm(decision.at, locale, timeZone), decision.role ? roleWord(decision.role, 'bare', locale) : null, decisionReasonText(decision, locale)]
    .filter(Boolean)
    .join(' · ');
  const effect =
    decision.result === 'credit' && decision.amountAgorot > 0
      ? t('screen.card.effect.credit', { amount: amountText(decision.amountAgorot, decision.basis, locale) })
      : decision.result === 'as_billed'
        ? t('screen.card.effect.asBilled')
        : null;
  return (
    <div data-testid="gap-decided" className="space-y-1">
      {result ? (
        <p className="flex items-center gap-2 text-body-sm font-semibold text-ink">
          <Check className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
          {result}
        </p>
      ) : null}
      {stamp ? <p className="text-sub text-muted">{stamp}</p> : null}
      {effect ? <p className="text-sub text-ink">{effect}</p> : null}
    </div>
  );
}

/**
 * The pinned amount (a desk; SPEC §4.5): once the numbers of the current gap's card have left the data
 * pane, a bar stays at the pane's head with the amount and the item, and a quiet button that takes the
 * pane back to the card. Its words are hidden from a screen reader (the card says it all); the button
 * takes the focus with no jump; the bar is not removed while it holds the focus.
 */
export function PinnedBar({
  pane,
  cardId,
  text,
  row,
  decision,
  features,
  screen,
}: {
  /**
   * Where the card scrolls: the data pane at a desk with a document (null until it is mounted), or
   * `'page'` at a desk with none, where the page itself scrolls under the shell's sticky top bar.
   */
  pane: HTMLElement | null | 'page';
  cardId: string;
  text: string;
  row: QueueRow | null;
  decision: DecisionRecord | null;
  features: readonly string[];
  screen: Screen;
}) {
  const [stuck, setStuck] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const el = pane === 'page' ? null : pane;
  const ready = pane === 'page' || pane != null;
  // The top edge the card's numbers scroll past: the pane's, or the bottom of the shell's top bar.
  const topEdge = useCallback(
    () => (el ? el.getBoundingClientRect().top : parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--chrome-header-h')) || 0),
    [el],
  );
  const evidenceOf = useCallback(
    () => (el ?? document).querySelector(`[data-gap-card="${CSS.escape(cardId)}"] [data-gap-evidence]`),
    [el, cardId],
  );

  useEffect(() => {
    if (!ready) return;
    const evidence = evidenceOf();
    if (!evidence) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return;
        const top = el ? (entry.rootBounds?.top ?? topEdge()) : topEdge();
        const on = !entry.isIntersecting && entry.boundingClientRect.bottom < top + 6;
        if (!on && bar.current?.contains(document.activeElement)) return;
        setStuck(on);
      },
      { root: el, rootMargin: el ? '0px' : `-${Math.round(topEdge())}px 0px 0px 0px`, threshold: 0 },
    );
    io.observe(evidence);
    return () => io.disconnect();
  }, [ready, el, evidenceOf, topEdge]);

  // The lines' head stays under the bar while it is shown (SPEC §4.7): the pane learns its height.
  useEffect(() => {
    if (!el) return;
    el.style.setProperty('--inv-pin-h', stuck && bar.current ? `${bar.current.offsetHeight}px` : '0px');
  }, [el, stuck]);
  useEffect(
    () => () => {
      el?.style.removeProperty('--inv-pin-h');
    },
    [el],
  );

  return (
    <div className="sticky z-10 h-0" style={{ top: el ? 0 : 'var(--chrome-header-h, 0px)' }} data-testid="gap-pinned">
      <div
        ref={bar}
        hidden={!stuck}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            // Released once the focus leaves it, if the card is back in sight.
            const evidence = evidenceOf();
            if (evidence && evidence.getBoundingClientRect().bottom >= topEdge() + 6) setStuck(false);
          }
        }}
        className={cn('items-center gap-3 rounded-b-card border border-t-0 border-line-rule bg-surface px-3 py-1.5 shadow-e2', stuck ? 'flex' : 'hidden')}
      >
        <span aria-hidden="true" className="min-w-0 flex-1 truncate text-sub text-ink">
          {text}
        </span>
        <GapActions gap={row} decided={decision} slot="bar" features={features} screen={screen} />
      </div>
    </div>
  );
}
