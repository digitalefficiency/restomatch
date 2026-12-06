'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight, FileWarning, FileX, Pencil, X } from 'lucide-react';
import type { Locale } from '@/lib/i18n/config';
import { formatNumber } from '@/lib/i18n/format';
import { useDir, useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { formatIls } from '@/lib/money';
import { trpc } from '@/lib/trpc/client';
import { cn } from '@/lib/components/cn';
import { Banner, StatusChip } from '@/lib/components/feedback';
import { Token } from '@/lib/components/money';
import { isTypingTarget, useMediaQuery } from '@/lib/components/desk';
import { InvoiceScanViewer, type ScanViewerCopy } from '@/lib/components/invoice';
import { DocumentFlow, type FlowNode } from '@/lib/components/documents';
import { singleKeysEnabled } from '@/lib/prefs';
import { useNavViewer } from '@/lib/nav/NavProvider';
import { orderGaps } from '@/lib/invoices/places';
import type { GapRole, InvoiceDetail, InvoiceHistory, QueueRow } from '@/lib/invoices/types';
import { AREA_TIME_ZONE, amountText, gapResultText, roleWord } from '@/lib/invoices/words';
import { STATE_TONE, ddmmyyyy, type InvoiceStateKey } from '../(register)/columns';
import { DocDialog } from './doc-dialog';
import { DocFrame, type FrameHandle, type FrameLayout } from './frame';
import { GapActions } from './gap-actions';
import { GapCard, PinnedBar, type CardData } from './gap-card';
import { LookFor } from './look-for';
import { PhoneWindow } from './phone-window';
import { createScreen, type ScreenController } from './screen-controller';
import { cardOrder, currentGapId, decidedGaps, decisionOf, findingOf, lookForOf, lineOfGap, steppingOn } from './screen-model';

export type { CockpitFrom } from './screen-model';

type Detail = InvoiceDetail;
type Line = Detail['lines'][number];
type Finding = Line['findings'][number];

/** Below this OCR line confidence a value carries "לבדיקה" (approvals-46). */
export const OCR_REVIEW_BELOW = 0.8;

export interface CockpitCopy {
  back: string;
  fromLabel: string;
  fromHref: string;
  col: { item: string; ordered: string; received: string; billed: string; expected: string; invoicePrice: string; gap: string };
  /** G-04 Q3: a closed receipt's line nobody counted — read-only, neutral, no ₪. */
  notCounted: string;
  source: Record<'po_price' | 'receipt' | 'invoice', string>;
  noGaps: string;
  headerFindings: string;
  review: string;
  lowConfidence: string;
  reconcileTemplate: string;
  reconcileUnknown: string;
  editMode: string;
  exitEdit: string;
  duplicateTemplate: string;
  prev: string;
  next: string;
  keysHint: string;
  flow: { label: string; po: string; gr: string; invoice: string; claim: string; missing: string };
  state: string | null;
  findingType: Record<string, string>;
  tolerance: Record<string, string>;
  resolution: Record<string, string>;
}

/** What `screen.refresh()` reads again: the cards, the history, the state word and the payment block. */
interface ScreenData {
  detail: Detail;
  /** The invoice's open gaps; null when they are not asked (a role that may not read the queue) or the read failed. */
  queue: QueueRow[] | null;
  /** The queue was asked and could not be read: the cards say so, never "no gap" (G-16). */
  queueFailed: boolean;
  history: InvoiceHistory | null;
  historyFailed: boolean;
}

/** A client read, with the server render it was read against (`fresh` is drawn only over that one). */
interface Fresh {
  base: ScreenData;
  data: ScreenData;
}

const fill = (tpl: string, vars: Record<string, string | number>) =>
  tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`));
const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-info';
const OPEN = new Set(['open', 'escalated']);

export function Cockpit({
  detail: initialDetail,
  queue: initialQueue = null,
  queueFailed: initialQueueFailed = false,
  history: initialHistory = null,
  historyFailed: initialHistoryFailed = false,
  loadFailed = false,
  retryHref,
  nowIso,
  skuByLine = {},
  features = [],
  title,
  supplierName,
  invoiceNumber,
  locale,
  fromParam = null,
  view,
  queueMonth = 0,
  copy: t,
  scan,
  showMoney,
  canRematch,
  notes,
  aside,
  editor,
  startEditing = false,
}: {
  detail: Detail;
  /** The invoice's open gaps: `approvals.myQueue({ scope: 'all', invoiceIds: [id] })` (finance roles; null otherwise). */
  queue?: QueueRow[] | null;
  /** The queue was asked for and its read failed. */
  queueFailed?: boolean;
  /** The invoice's story: `invoices.history` (finance roles; null otherwise). */
  history?: InvoiceHistory | null;
  historyFailed?: boolean;
  /** A read of the server's render failed: the partial-load banner, with a retry that loads the page again. */
  loadFailed?: boolean;
  retryHref: string;
  /** The server's clock at render: the first paint words the day as the server did (no hydration mismatch). */
  nowIso: string;
  /** The supplier's SKU per invoice line, as the reading stored it (`receiving.getInvoice`). */
  skuByLine?: Record<string, string | null>;
  /** The restaurant's enabled features, as plain strings (`enabledFeatures()` runs on the server). */
  features?: readonly string[];
  title: string;
  supplierName: string;
  invoiceNumber: string | null;
  locale: Locale;
  /** `from` exactly as the address has it (stepping exists only for `register`). */
  fromParam?: string | null;
  view: string | null;
  /** The register month the [ / ] queue steps through (the invoice's own month by default). */
  queueMonth?: number;
  copy: CockpitCopy;
  scan: { src: string; mimeType: string } | null;
  showMoney: boolean;
  canRematch: boolean;
  /** Notes drawn at the top of the data (G-09's page question). */
  notes?: React.ReactNode;
  aside: React.ReactNode;
  editor: React.ReactNode;
  /** Open in edit mode: the read failed, is still running, or found no lines — adding lines IS the job here (#216). */
  startEditing?: boolean;
}) {
  const router = useRouter();
  const tx = useT(invoices);
  const dir = useDir();
  const wide = useMediaQuery('(min-width: 1024px)');
  // What the server rendered, and what a client read drew over it. A newer server render (the reading
  // correction's `router.refresh()`, a new invoice) replaces any client read: `fresh` is drawn only over
  // the render it was read against. Nothing here is keyed by data, so the open editor stays open.
  const server = useMemo<ScreenData>(
    () => ({
      detail: initialDetail,
      queue: initialQueue,
      queueFailed: initialQueueFailed,
      history: initialHistory,
      historyFailed: initialHistoryFailed,
    }),
    [initialDetail, initialQueue, initialQueueFailed, initialHistory, initialHistoryFailed],
  );
  const [fresh, setFresh] = useState<Fresh | null>(null);
  const data = fresh && fresh.base === server ? fresh.data : server;
  const liveServer = useRef(server);
  liveServer.current = server;
  const d = data.detail;
  const queueRows = data.queue;
  const [editing, setEditing] = useState(startEditing);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dockHidden, setDockHidden] = useState(false);
  const [stepHeld, setStepHeld] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [said, setSaid] = useState('');
  const frameRef = useRef<FrameHandle>(null);
  const hasDoc = scan != null;
  const layout: FrameLayout = wide ? (hasDoc ? 'frame' : 'single') : 'phone';
  // The data pane (a desk with a document), for the pinned bar's observer; read once it is mounted.
  const [pane, setPane] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setPane(layout === 'frame' ? (frameRef.current?.dataPane ?? null) : null);
  }, [layout]);
  const dataTopRef = useRef<HTMLDivElement>(null);
  const utils = trpc.useUtils();
  // The first paint uses the server's clock; after it, this browser's.
  const [now, setNow] = useState(() => new Date(nowIso));
  useEffect(() => setNow(new Date()), []);

  const ils = (agorot: number | null) => (agorot == null ? null : formatIls(agorot / 100, { maximumFractionDigits: 2, locale }));
  const price = (v: number | null) => (v == null ? null : formatIls(v, { maximumFractionDigits: 2, locale }));
  const qty = (v: number | null) => (v == null ? null : formatNumber(v, locale, { maximumFractionDigits: 3 }));
  // G-04 Q3: a closed receipt's line nobody counted has no quantity check — say so
  // (neutral tag, no ₪), never a "received 0" that reads like a shortage.
  const receivedCell = (l: Line) =>
    l.notCounted ? (
      <span className="rounded bg-surface-2 px-1.5 py-0.5 text-xs font-medium text-muted" data-testid="line-not-counted">
        {t.notCounted}
      </span>
    ) : (
      <bdi>{qty(l.qtyReceived)}</bdi>
    );

  // English names (receiver legacy): filled in the background, never before the first paint (approvals-48).
  const ensureEnglish = trpc.receiving.ensureEnglish.useMutation();
  useEffect(() => {
    if (locale === 'en') ensureEnglish.mutate({ invoiceId: d.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per invoice
  }, [d.id, locale]);

  // ── The screen's services for gap-actions.tsx (S7) ───────────────────────────────────────────
  const drawn = useRef<Array<() => void>>([]);
  const [drawTick, setDrawTick] = useState(0);
  useEffect(() => {
    const waiting = drawn.current;
    drawn.current = [];
    for (const settle of waiting) settle();
  }, [drawTick]);
  const live = useRef({ layout, current: null as string | null, showMoney });
  const screenRef = useRef<ScreenController | null>(null);
  if (!screenRef.current) {
    screenRef.current = createScreen<Fresh>({
      closeDialog: () => setDialogOpen(false),
      scrollDataTop: () => {
        const pane = frameRef.current?.dataPane;
        if (live.current.layout === 'frame' && pane) pane.scrollTo({ top: 0 });
        else dataTopRef.current?.scrollIntoView({ block: 'start' });
      },
      currentCard: () =>
        live.current.current ? document.querySelector<HTMLElement>(`[data-gap-card="${CSS.escape(live.current.current)}"]`) : null,
      // The client's tRPC calls bypass the query cache (no 30-second staleness) and abort with `signal`.
      read: async (signal) => {
        const base = liveServer.current;
        const invoiceId = base.detail.id;
        const money = live.current.showMoney;
        const [detail, queue, history] = await Promise.all([
          utils.client.invoices.detail.query({ invoiceId }, { signal }),
          money ? utils.client.approvals.myQueue.query({ scope: 'all', invoiceIds: [invoiceId], limit: 100 }, { signal }) : null,
          money ? utils.client.invoices.history.query({ invoiceId }, { signal }) : null,
        ]);
        return { base, data: { detail, queue, queueFailed: false, history, historyFailed: false } };
      },
      draw: (next) =>
        new Promise<void>((resolve) => {
          drawn.current.push(resolve);
          setFresh(next);
          setDrawTick((n) => n + 1);
        }),
      setFailed: setRefreshFailed,
      setStepHeld,
      setDockHidden,
      announce: (text) => {
        // Cleared first, so the same words twice are spoken twice.
        setSaid('');
        requestAnimationFrame(() => setSaid(text));
      },
    });
  }
  const screen: ScreenController = screenRef.current;
  // A newer server render: the client read in flight never draws over it.
  useEffect(() => {
    screen.supersede();
  }, [server, screen]);

  // ── The screen's current gap (S7, SPEC §8 point 11) ──────────────────────────────────────────
  const current = currentGapId(d);
  live.current = { layout, current, showMoney };
  const currentRow = current ? (queueRows?.find((r) => r.id === current) ?? null) : null;
  const currentDecision = currentRow ? null : decisionOf(d, current);
  const currentFinding = findingOf(d, current);
  const skuMap = useMemo(() => new Map(Object.entries(skuByLine)), [skuByLine]);
  const lookFor = lookForOf(d, skuMap, current);
  const currentLine = lineOfGap(d, current);

  // ── The gap cards (SPEC §4.5): one per open gap of the desk's row set, decided ones after them ──
  const navRole = useNavViewer()?.role;
  const viewer: GapRole | null = navRole === 'owner' || navRole === 'manager' || navRole === 'bookkeeper' ? navRole : null;
  const kept = useRef<{ invoice: string; order: string[] } | null>(null);
  const refs = cardOrder(
    orderGaps(queueRows ?? [], viewer ?? 'owner').map((r) => r.id),
    showMoney ? decidedGaps(d) : [],
    kept.current?.invoice === d.id ? kept.current.order : null,
  );
  // The order the visit first drew is kept: a card decided in place does not jump until the next load.
  if (kept.current?.invoice !== d.id) kept.current = { invoice: d.id, order: refs.map((r) => r.id) };
  const gapCards: CardData[] = refs.map((c) => ({
    id: c.id,
    row: c.open ? (queueRows?.find((r) => r.id === c.id) ?? null) : null,
    decision: c.open ? null : decisionOf(d, c.id),
    finding: findingOf(d, c.id),
    line: lineOfGap(d, c.id),
  }));
  // The restaurant's own calendar; the area's zone when the payload carries none.
  const timeZone = d.timeZone ?? AREA_TIME_ZONE;

  // [ / ] step through the originating register tab (KeyboardEvent.code; inactive in inputs). Only
  // from the list (SPEC §4.3), never while the whole-screen dialog is open, while the stepping is held
  // (S7), or when single keys are switched off.
  const stepping = steppingOn(fromParam, showMoney);
  const queue = trpc.invoices.list.useQuery({ monthOffset: queueMonth }, { enabled: stepping, staleTime: 60_000 });
  const siblings = useMemo(() => {
    const rows = queue.data?.rows ?? [];
    const tab = view ?? 'review';
    const inTab = rows.filter((r) => (tab === 'noAllocation' ? !r.hasAllocation && r.state !== 'in_ocr' : r.tab === tab));
    const list = inTab.some((r) => r.id === d.id) ? inTab : rows;
    const i = list.findIndex((r) => r.id === d.id);
    const href = (id: string) =>
      `/dashboard/invoices/${id}?from=register${view ? `&view=${encodeURIComponent(view)}` : ''}${queueMonth ? `&month=${queueMonth}` : ''}`;
    return {
      prev: i > 0 ? href(list[i - 1]!.id) : null,
      next: i >= 0 && i < list.length - 1 ? href(list[i + 1]!.id) : null,
    };
  }, [queue.data, d.id, view, queueMonth]);
  const go = useCallback(
    (href: string | null) => {
      if (!href || screen.stepHeld()) return;
      router.push(href);
    },
    [router, screen],
  );
  useEffect(() => {
    if (!stepping) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
      if (dialogOpen || screen.stepHeld() || !singleKeysEnabled()) return;
      if (e.code === 'BracketLeft' && siblings.prev) go(siblings.prev);
      if (e.code === 'BracketRight' && siblings.next) go(siblings.next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepping, siblings, go, dialogOpen, screen]);

  const openFindings = [...d.lines.flatMap((l) => l.findings), ...d.headerFindings].filter((f) => OPEN.has(f.resolutionStatus));
  const flow: FlowNode[] = [
    { key: 'po', label: t.flow.po, href: d.match?.poId ? `/dashboard/orders/${d.match.poId}` : null },
    { key: 'gr', label: t.flow.gr, href: d.match?.grId && d.match.poId ? `/dashboard/receiving/${d.match.poId}` : null },
    { key: 'invoice', label: t.flow.invoice, href: null, current: true },
    {
      key: 'claim',
      label: t.flow.claim,
      href: d.state === 'claim_open' && d.supplierId ? `/dashboard/leaks/claims?sup=${d.supplierId}` : null,
    },
  ];
  const BackIcon = locale === 'he' ? ArrowRight : ArrowLeft;
  const tone = d.state ? STATE_TONE[d.state as InvoiceStateKey] : null;

  const reconcile = d.reconciliation
    ? fill(t.reconcileTemplate, {
        lines: d.reconciliation.linesMatchSubtotal ? '✓' : '✗',
        vat: d.vatRate != null ? formatNumber(d.vatRate * 100, locale, { maximumFractionDigits: 2 }) : '',
        vatOk: d.reconciliation.vatMatches ? '✓' : '✗',
      })
    : t.reconcileUnknown;

  const findingRow = (f: Finding) => (
    <li key={f.id} className="flex flex-wrap items-center gap-2 text-sm" data-testid="cockpit-finding">
      <StatusChip
        tone={OPEN.has(f.resolutionStatus) ? (f.severity === 'block' ? 'danger' : 'warn') : 'neutral'}
        emphasis={OPEN.has(f.resolutionStatus) ? 'bold' : 'subtle'}
        label={t.findingType[f.type] ?? f.type}
      />
      {showMoney && f.deltaAgorot != null ? <bdi className="font-semibold text-ink">{ils(Math.abs(f.deltaAgorot))}</bdi> : null}
      {f.toleranceUsed && t.tolerance[f.toleranceUsed] ? <span className="text-muted">{t.tolerance[f.toleranceUsed]}</span> : null}
      <span className="text-muted">· {t.resolution[f.resolutionStatus] ?? f.resolutionStatus}</span>
    </li>
  );

  const lowConf = (l: Line) => l.ocrConfidenceLine != null && l.ocrConfidenceLine < OCR_REVIEW_BELOW;
  const reviewMark = (
    <span className="ms-1 inline-flex rounded-full border border-warn/50 px-1.5 text-xs font-semibold text-warn" title={t.lowConfidence}>
      {t.review}
      <span className="sr-only"> · {t.lowConfidence}</span>
    </span>
  );
  const expectedCell = (l: Line) =>
    l.expectedPrice == null ? null : (
      <span className="inline-flex flex-col items-end">
        <bdi>{price(l.expectedPrice)}</bdi>
        <span className="text-xs text-muted">
          {l.expectedPriceSource ? t.source[l.expectedPriceSource] : ''}
          {l.expectedPriceAt ? ` · ${ddmmyyyy(l.expectedPriceAt, locale)}` : ''}
        </span>
      </span>
    );
  const lineGap = (l: Line) => {
    const s = l.findings.reduce((a, f) => a + Math.abs(f.deltaAgorot ?? 0), 0);
    return s > 0 ? s : null;
  };

  const table = (
    <div className="rounded-2xl border border-line bg-surface shadow-card" data-testid="cockpit-lines">
      <table className="w-full table-fixed text-sm">
        <caption className="sr-only">{t.col.item}</caption>
        <thead>
          <tr className="border-b border-line text-xs text-muted">
            <th scope="col" className="w-[28%] px-3 py-2 text-start font-medium">{t.col.item}</th>
            <th scope="col" className="px-2 py-2 text-right font-medium">{t.col.ordered}</th>
            <th scope="col" className="px-2 py-2 text-right font-medium">{t.col.received}</th>
            <th scope="col" className="px-2 py-2 text-right font-medium">{t.col.billed}</th>
            {showMoney ? (
              <>
                <th scope="col" className="px-2 py-2 text-right font-medium">{t.col.expected}</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">{t.col.invoicePrice}</th>
                <th scope="col" className="px-3 py-2 text-right font-medium">{t.col.gap}</th>
              </>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {d.lines.map((l) => {
            const flagged = l.findings.length > 0;
            return (
              <FragmentRows key={l.id}>
                <tr id={`line-${l.id}`} className={cn('scroll-mt-28 border-b border-line/60 align-top target:bg-surface-2', flagged && 'bg-warn-subtle/40')}>
                  <td className="break-words px-3 py-2 text-ink">
                    {l.name}
                    {lowConf(l) ? reviewMark : null}
                  </td>
                  <td className="px-2 py-2 text-right tabular-nums text-muted"><bdi>{qty(l.qtyOrdered)}</bdi></td>
                  <td className="px-2 py-2 text-right tabular-nums text-muted">{receivedCell(l)}</td>
                  <td className="px-2 py-2 text-right tabular-nums text-ink"><bdi>{qty(l.qtyBilled)}</bdi></td>
                  {showMoney ? (
                    <>
                      <td className="px-2 py-2 text-right tabular-nums">{expectedCell(l)}</td>
                      <td className="px-2 py-2 text-right tabular-nums text-ink"><bdi>{price(l.unitPriceBilled)}</bdi></td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums text-ink"><bdi>{ils(lineGap(l))}</bdi></td>
                    </>
                  ) : null}
                </tr>
                {flagged ? (
                  <tr className="border-b border-line/60 bg-warn-subtle/40">
                    <td colSpan={showMoney ? 7 : 4} className="px-3 pb-3">
                      <ul className="space-y-1">{l.findings.map(findingRow)}</ul>
                    </td>
                  </tr>
                ) : null}
              </FragmentRows>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  const cards = (
    <ul className="space-y-3" data-testid="cockpit-line-cards">
      {d.lines.map((l) => (
        <li key={l.id} id={`line-${l.id}`} className="rounded-2xl border border-line bg-surface p-4 shadow-card">
          <div className="flex items-start justify-between gap-3">
            <p className="min-w-0 break-words font-medium text-ink">
              {l.name}
              {lowConf(l) ? reviewMark : null}
            </p>
            {showMoney && lineGap(l) != null ? <bdi className="shrink-0 text-right font-semibold text-ink">{ils(lineGap(l))}</bdi> : null}
          </div>
          <dl className="mt-2 grid grid-cols-3 gap-2 text-xs">
            <div><dt className="text-muted">{t.col.ordered}</dt><dd className="text-right text-sm"><bdi>{qty(l.qtyOrdered)}</bdi></dd></div>
            <div><dt className="text-muted">{t.col.received}</dt><dd className="text-right text-sm">{receivedCell(l)}</dd></div>
            <div><dt className="text-muted">{t.col.billed}</dt><dd className="text-right text-sm"><bdi>{qty(l.qtyBilled)}</bdi></dd></div>
            {showMoney ? (
              <>
                <div className="col-span-2"><dt className="text-muted">{t.col.expected}</dt><dd className="text-right text-sm">{expectedCell(l)}</dd></div>
                <div><dt className="text-muted">{t.col.invoicePrice}</dt><dd className="text-right text-sm"><bdi>{price(l.unitPriceBilled)}</bdi></dd></div>
              </>
            ) : null}
          </dl>
          {l.findings.length ? <ul className="mt-2 space-y-1">{l.findings.map(findingRow)}</ul> : null}
        </li>
      ))}
    </ul>
  );

  // No stored document: one calm line, never an empty box that takes a third of the screen.
  const noDoc = (
    <p data-testid="cockpit-no-doc" className="flex items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2 text-sm text-muted">
      <FileX className="h-4 w-4 shrink-0" aria-hidden="true" />
      {tx('cockpit.noDoc')}
    </p>
  );

  const pdf = scan?.mimeType === 'application/pdf';
  const kind = pdf ? tx('screen.viewer.kind.pdf') : tx('screen.viewer.kind.image');
  const viewerCopy: ScanViewerCopy = {
    kindImage: tx('screen.viewer.kind.image'),
    kindPdf: tx('screen.viewer.kind.pdf'),
    kindPdfPages: tx('screen.viewer.kind.pdfPages', { page: '{page}', count: '{count}' }),
    toolbar: tx('screen.viewer.aria.toolbar'),
    zoomOut: tx('cockpit.zoomOut'),
    zoomIn: tx('cockpit.zoomIn'),
    size: tx('screen.viewer.aria.size'),
    fit: tx('screen.viewer.aria.fit'),
    turn: tx('screen.viewer.aria.turn'),
    full: tx('screen.viewer.aria.full'),
    openOriginal: tx('cockpit.openOriginal'),
    canvas: tx('screen.viewer.aria.canvas'),
    picture: tx('screen.viewer.aria.picture', { supplier: supplierName, number: invoiceNumber ?? '' }),
    frame: tx('screen.viewer.aria.frame'),
    cannotShow: tx('screen.viewer.cannotShow'),
  };

  // The gap in one line at the foot of the whole-screen dialog, and its amount with its VAT basis.
  const gapAmount =
    showMoney && currentFinding?.deltaAgorot && currentFinding.basis
      ? amountText(Math.abs(currentFinding.deltaAgorot), currentFinding.basis, locale)
      : null;

  const barText = currentRow
    ? gapAmount
      ? currentLine?.name
        ? tx('screen.bar.open', { amount: gapAmount, item: currentLine.name })
        : tx('screen.bar.openNoItem', { amount: gapAmount })
      : (currentLine?.name ?? '')
    : currentDecision && currentDecision.amountAgorot > 0
      ? tx('screen.bar.decided', {
          result: gapResultText(currentDecision.result, locale) ?? '',
          amount: amountText(currentDecision.amountAgorot, currentDecision.basis, locale),
        })
      : (currentDecision ? (gapResultText(currentDecision.result, locale) ?? '') : '');
  const decidedFoot = currentDecision
    ? [gapResultText(currentDecision.result, locale), currentDecision.role ? roleWord(currentDecision.role, 'bare', locale) : null]
        .filter(Boolean)
        .join(' · ')
    : null;

  // A queue that could not be read: one calm line in the cards' place, never "no gap" (G-16).
  const cardsSection = data.queueFailed ? (
    <p data-testid="gap-cards-failed" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card border border-line-rule bg-surface-2 px-3 py-2 text-sub text-muted">
      <span>{tx('screen.card.notLoaded')}</span>
      <button
        type="button"
        onClick={() => void screen.refresh()}
        className={cn('inline-flex min-h-8 items-center font-medium text-primary underline-offset-4 hover:underline [@media(pointer:coarse)]:min-h-11', FOCUS)}
      >
        {tx('cockpit.retry')}
      </button>
    </p>
  ) : showMoney && gapCards.length > 0 ? (
      <div className="space-y-3" data-testid="gap-cards">
        {gapCards.map((c) => (
          <GapCard
            key={c.id}
            card={c}
            viewer={viewer}
            current={c.id === current}
            locale={locale}
            now={now}
            timeZone={timeZone}
            showMoney={showMoney}
            features={features}
            screen={screen}
          />
        ))}
      </div>
    ) : null;

  const linesPane = (
    <div className="min-w-0 space-y-4">
      {d.duplicateOf ? (
        <p role="alert" data-testid="invoice-duplicate-notice" className="rounded-xl border border-danger/40 bg-danger-subtle px-3 py-2 text-sm font-semibold text-danger">
          {fill(t.duplicateTemplate, { number: d.duplicateOf.invoiceNumber })}
        </p>
      ) : null}
      <p className="text-sm text-muted" data-testid="cockpit-reconcile">{reconcile}</p>
      {wide ? table : cards}
      {d.headerFindings.length ? (
        <section className="rounded-2xl border border-line bg-surface p-4 shadow-card">
          <h2 className="mb-2 text-sm font-semibold text-ink">{t.headerFindings}</h2>
          <ul className="space-y-1">{d.headerFindings.map(findingRow)}</ul>
        </section>
      ) : null}
      {openFindings.length === 0 ? <p className="text-sm text-muted">{t.noGaps}</p> : null}
      {canRematch ? (
        <div className="space-y-3">
          <button
            type="button"
            aria-pressed={editing}
            onClick={() => setEditing((v) => !v)}
            className={cn('inline-flex h-10 items-center gap-2 rounded-lg border border-line-strong bg-surface px-3 text-sm font-semibold text-ink hover:bg-surface-2', FOCUS)}
            data-testid="cockpit-edit-toggle"
          >
            {editing ? <X className="h-4 w-4" aria-hidden="true" /> : <Pencil className="h-4 w-4" aria-hidden="true" />}
            {editing ? t.exitEdit : t.editMode}
          </button>
          {editing ? editor : null}
        </div>
      ) : null}
    </div>
  );

  // The file stored with the invoice could not be shown (its address could not be made, or expired
  // twice): one calm line and a retry; never "no file" for an invoice that has one.
  const cannotShow =
    d.hasImage && !scan ? (
      <p data-testid="viewer-cannot-show" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-control border border-line-rule bg-surface-2 px-3 py-2 text-sub text-muted">
        <span className="flex min-w-0 items-start gap-2">
          <FileWarning className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {tx('screen.viewer.cannotShow')}
        </span>
        <button
          type="button"
          onClick={() => router.refresh()}
          className={cn('inline-flex min-h-8 items-center font-medium text-primary underline-offset-4 hover:underline [@media(pointer:coarse)]:min-h-11', FOCUS)}
        >
          {tx('cockpit.retry')}
        </button>
      </p>
    ) : null;
  // A picture that does not load is most often a signed address that expired: one fresh server render
  // makes a new one (once per invoice; a second failure shows the calm line).
  const retried = useRef<string | null>(null);
  const onScanFailed = useCallback(() => {
    if (retried.current === d.id) return;
    retried.current = d.id;
    router.refresh();
  }, [d.id, router]);

  // The document's place in the data column: the phone's window, or the quiet line of a desk with no
  // document. At a desk with a document it has its own pane.
  const docSlot =
    layout === 'frame' ? null : scan ? (
      layout === 'phone' ? (
        <PhoneWindow key={scan.src} src={scan.src} pdf={pdf} kind={kind} lookFor={lookFor} onOpen={() => setDialogOpen(true)} onFailed={onScanFailed} />
      ) : null
    ) : (
      (cannotShow ?? noDoc)
    );

  // The data, in the same order at a desk and on a phone, in one element that every layout keeps: its
  // children hold their places (a null keeps a place), so nothing in it mounts again when the layout
  // changes. The page question's note heads it (pull request 190): above the gap card at a desk, under
  // the header on a phone.
  const dataColumn = (
    <div ref={dataTopRef} className="min-w-0 space-y-4 scroll-mt-20">
      {layout === 'frame' && !editing && current && gapCards.some((c) => c.id === current) ? (
        <PinnedBar
          pane={pane}
          cardId={current}
          text={barText}
          row={currentRow}
          decision={currentDecision}
          features={features}
          screen={screen}
        />
      ) : null}
      {notes}
      {docSlot}
      {cardsSection}
      {aside}
      {linesPane}
      {/* At a desk the message about a decision stands at the foot of the data pane (S7, `message`). */}
      {wide ? <GapActions gap={null} decided={null} slot="message" features={features} screen={screen} /> : null}
    </div>
  );

  const docPane = scan ? (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-card border border-line-rule bg-surface shadow-e1">
      <InvoiceScanViewer
        src={scan.src}
        mimeType={scan.mimeType}
        copy={viewerCopy}
        docKey={d.id}
        onOpenFull={() => setDialogOpen(true)}
        singleKeys={singleKeysEnabled}
        onFailed={onScanFailed}
        className="min-h-0 flex-1"
      />
      {lookFor ? <LookFor facts={lookFor} variant="line" className="shrink-0 border-t border-line-rule px-3 py-2" /> : null}
    </div>
  ) : null;

  // The phone's dock: never while the reading correction is open (it would cover the edit rows).
  const dock =
    !wide && !editing && currentRow && currentRow.canAct && !dockHidden ? (
      <section
        aria-label={tx('screen.dock.aria.label')}
        data-testid="gap-dock"
        className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line-rule bg-surface px-4 py-3 shadow-e2"
      >
        <p data-testid="gap-dock-caption" className="min-w-0 flex-[1_1_100%] text-sub text-ink">
          {gapAmount
            ? currentLine?.name
              ? tx('screen.gap.amountItem', { amount: gapAmount, item: currentLine.name })
              : tx('screen.gap.amount', { amount: gapAmount })
            : currentLine?.name}
        </p>
        <div className="min-w-0 flex-1">
          <GapActions gap={currentRow} decided={null} slot="dock" features={features} screen={screen} />
        </div>
      </section>
    ) : null;

  const announcer = (
    <p role="status" data-testid="invoice-announcer" className="sr-only">
      {said}
    </p>
  );
  const loadError = refreshFailed || loadFailed;

  return (
    <div className="pb-24 lg:pb-8">
      {loadError ? (
        // A read failed: "couldn't load" with a retry, never ₪0 or "nothing here" (G-16).
        <Banner
          tone="neutral"
          title={tx('cockpit.loadError')}
          className="mb-4"
          action={
            refreshFailed ? (
              <button type="button" onClick={() => void screen.refresh()} className="text-sm font-semibold text-primary underline underline-offset-4">
                {tx('cockpit.retry')}
              </button>
            ) : (
              <a href={retryHref} className="text-sm font-semibold text-primary underline underline-offset-4">
                {tx('cockpit.retry')}
              </a>
            )
          }
        />
      ) : null}
      <nav aria-label={t.back} className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
        <Link href={t.fromHref} className={cn('inline-flex items-center gap-1 font-semibold text-primary', FOCUS)} data-testid="cockpit-back">
          <BackIcon className="h-4 w-4" aria-hidden="true" />
          {t.fromLabel}
        </Link>
        {stepping ? (
          <span className="flex items-center gap-2">
            {siblings.prev ? (
              <Link
                href={siblings.prev}
                onClick={(e) => {
                  if (stepHeld) e.preventDefault();
                }}
                aria-disabled={stepHeld || undefined}
                className={cn('text-primary underline-offset-4 hover:underline', FOCUS)}
                aria-keyshortcuts="BracketLeft"
              >
                {t.prev}
              </Link>
            ) : null}
            {siblings.next ? (
              <Link
                href={siblings.next}
                onClick={(e) => {
                  if (stepHeld) e.preventDefault();
                }}
                aria-disabled={stepHeld || undefined}
                className={cn('text-primary underline-offset-4 hover:underline', FOCUS)}
                aria-keyshortcuts="BracketRight"
              >
                {t.next}
              </Link>
            ) : null}
          </span>
        ) : null}
      </nav>
      <header className="mb-4 space-y-2">
        <h1 className="text-2xl font-semibold text-ink" data-testid="cockpit-title">{title}</h1>
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
          {d.state && tone && t.state ? <StatusChip tone={tone.tone} emphasis={tone.emphasis} label={t.state} /> : null}
          {d.invoiceNumber ? <Token kind="invoice" value={d.invoiceNumber} /> : null}
          {d.invoiceDate ? <span>{ddmmyyyy(d.invoiceDate, locale)}</span> : null}
          {showMoney && d.totalInclVatAgorot != null ? <bdi className="font-semibold text-ink">{ils(d.totalInclVatAgorot)}</bdi> : null}
          {d.match?.poRef ? <Token kind="po" value={d.match.poRef} /> : null}
        </div>
        <DocumentFlow nodes={flow} label={t.flow.label} missing={t.flow.missing} />
      </header>
      <DocFrame ref={frameRef} layout={layout} dir={dir} data={dataColumn} doc={layout === 'frame' ? docPane : null} />
      {scan && (wide || !pdf) ? (
        // A phone's frame may not draw a PDF: there the window shows a calm line and the link instead.
        <DocDialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          title={title}
          src={scan.src}
          mimeType={scan.mimeType}
          docKey={d.id}
          viewerCopy={viewerCopy}
          lookFor={lookFor}
          narrow={!wide}
          singleKeys={singleKeysEnabled}
          onFailed={onScanFailed}
          live={dialogOpen ? announcer : null}
          message={dialogOpen ? <GapActions gap={null} decided={null} slot="message" features={features} screen={screen} /> : null}
          foot={
            current ? (
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                {gapAmount ? (
                  <p data-testid="doc-dialog-gap" className="text-sub text-ink">
                    {tx('screen.gap.amount', { amount: gapAmount })}
                  </p>
                ) : null}
                {decidedFoot ? (
                  <p data-testid="doc-dialog-decided" className="text-sub text-muted">
                    {decidedFoot}
                  </p>
                ) : null}
                <GapActions gap={currentRow} decided={currentDecision} slot="dialog" features={features} screen={screen} />
              </div>
            ) : null
          }
        />
      ) : null}
      {!wide ? (
        // On a phone the message stands directly above the dock (above the bottom bar when there is no
        // dock). The bar's height already holds the safe area; with the bar off, the safe area itself.
        <div
          className="sticky z-action-bar -mx-4 mt-4"
          style={{ bottom: 'calc(max(var(--rm-bottomnav-h, 0px), env(safe-area-inset-bottom)) + var(--consent-h, 0px))' }}
        >
          <GapActions gap={null} decided={null} slot="message" features={features} screen={screen} />
          {dock}
        </div>
      ) : null}
      {dialogOpen ? null : announcer}
      {stepping ? <p className="sr-only">{t.keysHint}</p> : null}
    </div>
  );
}

function FragmentRows({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
