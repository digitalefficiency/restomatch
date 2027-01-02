'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Eye, FileWarning, FileX, Pencil, X } from 'lucide-react';
import type { Locale } from '@/lib/i18n/config';
import { useDir, useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { trpc } from '@/lib/trpc/client';
import { cn } from '@/lib/components/cn';
import { Banner } from '@/lib/components/feedback';
import { isTypingTarget, useActionBarHeight, useMediaQuery } from '@/lib/components/desk';
import { InvoiceScanViewer, type ScanViewerCopy } from '@/lib/components/invoice';
import { InvoiceCopyQuestion } from '@/lib/components/invoice/CopyQuestion';
import { singleKeysEnabled, usePrefs } from '@/lib/prefs';
import { useNavViewer } from '@/lib/nav/NavProvider';
import { orderGaps, parseView } from '@/lib/invoices/places';
import { ddmmyyyy } from '@/lib/invoices/state';
import type { GapRole, InvoiceDetail, InvoiceHistory, QueueRow } from '@/lib/invoices/types';
import { AREA_TIME_ZONE, amountText, gapResultText, roleWord } from '@/lib/invoices/words';
import { DocDialog } from './doc-dialog';
import { DocFrame, type FrameHandle, type FrameLayout } from './frame';
import { GapActions } from './gap-actions';
import { GapCard, GapLine, PinnedBar, type CardData } from './gap-card';
import { InvoiceHeader, focusTitleAfterStep } from './header';
import { DocumentChain, HistorySection } from './history';
import { LookFor } from './look-for';
import { LinesSection } from './lines';
import { PaymentBlock } from './payment-block';
import { PhoneWindow } from './phone-window';
import { createScreen, type Focusable, type ScreenController } from './screen-controller';
import {
  cardOrder,
  chainOf,
  currentGapId,
  decidedGaps,
  decisionOf,
  dockShown,
  evidenceOf,
  findingOf,
  headerFacts,
  lineOfGap,
  lineRows,
  lookForOf,
  placeOf,
  stepAction,
  stepTarget,
  steppingOn,
} from './screen-model';

export type { CockpitFrom } from './screen-model';

type Detail = InvoiceDetail;

export { OCR_REVIEW_BELOW } from './lines';

export interface CockpitCopy {
  /** The top row's name for assistive technology ("חזרה"). */
  back: string;
  /** The back link's words by origin, and its address. */
  fromLabel: string;
  fromHref: string;
  editMode: string;
  exitEdit: string;
  duplicateTemplate: string;
  /** The previous and next invoice ("החשבונית הקודמת", "החשבונית הבאה"): the two icon buttons' names. */
  prev: string;
  next: string;
  keysHint: string;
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
  fieldMounted = false,
  paymentNotes = null,
  allocationField = null,
  consolidated = null,
  editor,
  startEditing = false,
  canFixNumber = false,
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
  /** The allocation field is mounted in `allocationField` (the feature `vatAtRisk`, a finance role). */
  fieldMounted?: boolean;
  /** Today's held-reasons note and VAT note, built on the server; the payment block draws them. */
  paymentNotes?: React.ReactNode;
  /** The named wrapper with the allocation field's one mount; the payment block ends with it. */
  allocationField?: React.ReactNode;
  /** A consolidated invoice's cross-match (the consolidated panel, kept): after the payment block. */
  consolidated?: React.ReactNode;
  editor: React.ReactNode;
  /** Open in edit mode: the read failed, is still running, or found no lines — adding lines IS the job here (#216). */
  startEditing?: boolean;
  /** Owner and management: may correct the invoice's number (the bookkeeper may not). */
  canFixNumber?: boolean;
}) {
  const router = useRouter();
  const tx = useT(invoices);
  const dir = useDir();
  const wide = useMediaQuery('(min-width: 1024px)');
  const prefs = usePrefs();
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
  // A focus asked for while the whole-screen dialog is still open (`closeDialog()` then `toTop(el)`):
  // the page behind is inert until the dialog closes, so the dialog puts the focus there when it does.
  const focusAfterDialog = useRef<Focusable | null>(null);
  const takeFocusAfterDialog = useCallback(() => {
    const target = focusAfterDialog.current;
    focusAfterDialog.current = null;
    return target;
  }, []);
  const screenRef = useRef<ScreenController | null>(null);
  if (!screenRef.current) {
    screenRef.current = createScreen<Fresh>({
      closeDialog: () => setDialogOpen(false),
      focus: (target) => {
        const dialog = document.querySelector<HTMLDialogElement>('dialog[data-testid="doc-dialog"]');
        const inside = dialog && target instanceof Node && dialog.contains(target);
        if (dialog?.open && !inside) focusAfterDialog.current = target;
        else target.focus({ preventScroll: true });
      },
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

  // After "נסו שוב": when what failed is drawn, the button is gone with its line, and the focus goes to the
  // current gap's card, else the title (SPEC §2.6: never left on the page's body); when it failed again,
  // the screen says so through its announcer (the banner is no live region).
  const afterRetry = useCallback(
    (button: HTMLElement) => {
      if (button.isConnected) {
        screen.say(tx('cockpit.loadError'));
        return;
      }
      const id = live.current.current;
      const card = id ? document.querySelector<HTMLElement>(`[data-gap-card="${CSS.escape(id)}"]`) : null;
      (card ?? document.querySelector<HTMLElement>('[data-testid="cockpit-title"]'))?.focus();
    },
    [screen, tx],
  );
  const retryRead = useCallback(
    async (e: React.MouseEvent<HTMLButtonElement>) => {
      const button = e.currentTarget;
      await screen.refresh();
      afterRetry(button);
    },
    [screen, afterRetry],
  );
  // The file's retry is a server render: the transition says when it has landed.
  const [refreshing, startRefresh] = useTransition();
  const fileRetry = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (refreshing || !fileRetry.current) return;
    const button = fileRetry.current;
    fileRetry.current = null;
    if (button.isConnected) return; // still not shown: the calm line and its button stay, with the focus
    const opener = document.querySelector<HTMLElement>('[data-testid="viewer-full"], [data-testid="doc-window-open"]');
    (opener ?? document.querySelector<HTMLElement>('[data-testid="cockpit-title"]'))?.focus();
  }, [refreshing]);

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

  // The place among the invoices and `[` / `]` (SPEC §4.3, S4): only from the list (`from=register`),
  // walking the place the person came from (`view`, `month`) in the list's order (INV-00's `places.ts`).
  // Silent while typing, while the whole-screen dialog is open and with single keys off; the keys and
  // the two buttons do nothing while the stepping is held (S7).
  const stepping = steppingOn(fromParam, showMoney);
  const list = trpc.invoices.list.useQuery({ monthOffset: queueMonth }, { enabled: stepping, staleTime: 60_000 });
  const place = useMemo(
    () => (stepping && list.data ? placeOf(list.data.rows, viewer ?? 'owner', parseView(view), d.id) : null),
    [stepping, list.data, viewer, view, d.id],
  );
  const stepHref = useCallback(
    (id: string) =>
      `/dashboard/invoices/${id}?from=register${view ? `&view=${encodeURIComponent(view)}` : ''}${queueMonth ? `&month=${queueMonth}` : ''}`,
    [view, queueMonth],
  );
  const step = useCallback(
    (to: 'prev' | 'next' | null) => {
      const id = stepTarget(to, place, screen.stepHeld());
      if (id) {
        focusTitleAfterStep();
        router.push(stepHref(id));
      }
      return id != null;
    },
    [place, screen, router, stepHref],
  );
  // No prefetch of the neighbours: `router.prefetch` keeps a full render of this dynamic page for five
  // minutes (Next's `staleTimes.static`), so a step could draw a gap decided on the desk meanwhile as
  // still open. A step shows `loading.tsx` and then the invoice as it is now.
  useEffect(() => {
    if (!stepping) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const to = stepAction(e, { typing: isTypingTarget(e.target), singleKeys: singleKeysEnabled(), dialogOpen });
      if (to && step(to)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stepping, step, dialogOpen]);

  const facts = headerFacts(d, now, locale, timeZone);
  // A page included in another invoice (pull request 190): one link to the invoice that is paid.
  const carrierId = d.includedIn?.invoiceId ?? null;
  const includedHref = carrierId
    ? `/dashboard/invoices/${carrierId}${fromParam ? `?from=${encodeURIComponent(fromParam)}${view ? `&view=${encodeURIComponent(view)}` : ''}${queueMonth ? `&month=${queueMonth}` : ''}` : ''}`
    : null;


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
  // AU-10: a paper ruled a copy says so, offers the way back, and nothing else (the page sends no notes for it).
  const cardsSection = d.confirmedCopy ? null : data.queueFailed ? (
    <p data-testid="gap-cards-failed" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card border border-line-rule bg-surface-2 px-3 py-2 text-sub text-muted">
      <span>{tx('screen.card.notLoaded')}</span>
      <button
        type="button"
        onClick={(e) => void retryRead(e)}
        className={cn('inline-flex min-h-8 items-center font-medium text-primary underline-offset-4 hover:underline max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11', FOCUS)}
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

  // The lines by the three documents (SPEC §4.7): every line with its gap state from the screen's own
  // gaps (the queue's open rows and the decided ones), so the ₪0 twin never tints a row.
  const rows = lineRows(
    d,
    new Map((queueRows ?? []).map((r) => [r.id, r.severity as 'block' | 'warn' | 'info'])),
    new Set(showMoney ? decidedGaps(d).map((g) => g.id) : []),
  );
  const dense = wide && prefs.appliedDensity === 'compact';
  const duplicateNotice = d.duplicateOf ? (
    <p role="alert" data-testid="invoice-duplicate-notice" className="rounded-control border border-danger-subtle bg-danger-subtle px-3 py-2 text-sub font-semibold text-ink">
      {fill(t.duplicateTemplate, { number: d.duplicateOf.invoiceNumber })}
    </p>
  ) : null;
  const linesAndEditor = (
    <>
      {d.lines.length > 0 ? (
        <LinesSection
          rows={rows}
          detail={d}
          showMoney={showMoney}
          wide={wide}
          framed={layout === 'frame'}
          dense={dense}
          symbolInHeads={dense && viewer === 'bookkeeper'}
          allByDefault={wide && viewer === 'bookkeeper'}
          locale={locale}
          timeZone={timeZone}
        />
      ) : null}
      {/* UI-14: nothing but the details to read, and nobody here to change them: they stand without a button that closes them. */}
      {canRematch && startEditing && !canFixNumber && d.lines.length === 0 ? (
        editor
      ) : canRematch ? (
        <div className="space-y-3">
          <button
            type="button"
            aria-pressed={editing}
            onClick={() => setEditing((v) => !v)}
            className={cn('inline-flex h-10 items-center gap-2 rounded-control border border-line-strong bg-surface px-3 text-body-sm font-semibold text-ink hover:bg-surface-2', FOCUS)}
            data-testid="cockpit-edit-toggle"
          >
            {editing ? <X className="h-4 w-4" aria-hidden="true" /> : canFixNumber ? <Pencil className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
            {editing ? t.exitEdit : t.editMode}
          </button>
          {editing ? editor : null}
        </div>
      ) : null}
    </>
  );
  // AU-10: the number on file belongs to another invoice; this one's is corrected where the details are.
  const fixNumber = () => {
    setEditing(true);
    requestAnimationFrame(() => document.getElementById('inv-num')?.focus());
  };
  const linesPane = (
    <div className="min-w-0 space-y-4">
      {showMoney ? (
        <InvoiceCopyQuestion
          invoiceId={d.id}
          onAnswered={() => router.refresh()}
          onFixNumber={canFixNumber ? fixNumber : undefined}
          // The question says it itself: the notice stands only for a copy nobody can answer about here.
          otherwise={d.confirmedCopy ? null : duplicateNotice}
        />
      ) : d.confirmedCopy ? null : (
        duplicateNotice
      )}
      {d.confirmedCopy ? null : linesAndEditor}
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
          onClick={(e) => {
            fileRetry.current = e.currentTarget;
            startRefresh(() => router.refresh());
          }}
          className={cn('inline-flex min-h-8 items-center font-medium text-primary underline-offset-4 hover:underline max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11', FOCUS)}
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

  // The pinned bar's place at the head of the data (a desk only).
  const pinned = !editing && current != null && gapCards.some((c) => c.id === current);
  // The document's place in the data column: the phone's window, or the quiet line of a desk with no
  // document. At a desk with a document it has its own pane.
  const docSlot =
    layout === 'frame' ? null : scan ? (
      layout === 'phone' ? (
        // Hidden by CSS at a desk too: the first paint follows the server's phone snapshot.
        // Hidden at the head of the data, it leaves no space above what follows, as a desk has none there.
        <div className={cn('lg:hidden', !notes && !pinned && 'lg:[&+*]:!mt-0')}>
          <PhoneWindow key={scan.src} src={scan.src} pdf={pdf} kind={kind} lookFor={lookFor} onOpen={() => setDialogOpen(true)} onFailed={onScanFailed} />
        </div>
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
      {layout !== 'phone' && pinned ? (
        <PinnedBar
          // At a desk with a document the card scrolls in the data pane; with none, in the page itself.
          pane={layout === 'frame' ? pane : 'page'}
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
      <PaymentBlock
        detail={d}
        payBy={facts.payBy}
        fieldMounted={fieldMounted}
        releases={features.includes('consolidatedMatch')}
        notes={paymentNotes}
        field={allocationField}
        showMoney={showMoney}
        locale={locale}
      />
      {consolidated}
      {linesPane}
      {layout === 'phone' && !d.confirmedCopy ? (
        // Hidden by CSS at a desk too, as the phone's window is.
        <div className="lg:hidden">
          <DocumentChain nodes={chainOf(d, now, locale, timeZone)} />
        </div>
      ) : null}
      {showMoney && !d.confirmedCopy ? <HistorySection history={data.history} failed={data.historyFailed} locale={locale} timeZone={timeZone} /> : null}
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
    currentRow && dockShown({ wide, editing, canAct: currentRow.canAct, hidden: dockHidden }) ? (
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

  // The foot publishes its height as `--rm-actionbar-h` while the dock shows (the product's scroll padding
  // keeps a focused control above it: W1-01 "focus not obscured").
  const phoneFootRef = useRef<HTMLDivElement>(null);
  useActionBarHeight(phoneFootRef, !wide && dock != null);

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
              <button
                type="button"
                onClick={(e) => void retryRead(e)}
                className="inline-flex min-h-6 items-center text-sm font-semibold text-primary underline underline-offset-4 max-lg:min-h-11"
              >
                {tx('cockpit.retry')}
              </button>
            ) : (
              <a href={retryHref} className="inline-flex min-h-6 items-center text-sm font-semibold text-primary underline underline-offset-4 max-lg:min-h-11">
                {tx('cockpit.retry')}
              </a>
            )
          }
        />
      ) : null}
      <InvoiceHeader
        back={{ href: t.fromHref, label: t.fromLabel, name: t.back }}
        stepping={stepping}
        place={place}
        held={stepHeld}
        onStep={(to) => void step(to)}
        number={invoiceNumber}
        supplier={supplierName}
        fallbackTitle={title}
        state={d.state}
        worstSeverity={d.holding?.worstSeverity ?? null}
        confirmedCopy={d.confirmedCopy}
        creditNote={d.creditNote}
        deliveryNoteRecorded={d.deliveryNote?.number != null}
        includedHref={includedHref}
        facts={facts}
        invoiceDate={ddmmyyyy(d.invoiceDate, locale, timeZone)}
        showMoney={showMoney}
        locale={locale}
        dir={dir}
        prevLabel={t.prev}
        nextLabel={t.next}
      />
      <DocFrame ref={frameRef} layout={layout} hasDoc={hasDoc} dir={dir} data={dataColumn} doc={layout === 'frame' ? docPane : null} />
      {scan && (wide || !pdf) ? (
        // A phone's frame may not draw a PDF: there the window shows a calm line and the link instead.
        <DocDialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
          title={
            invoiceNumber ? (
              <>
                <bdi dir="ltr" className="num">
                  {invoiceNumber}
                </bdi>
                {` · ${supplierName}`}
              </>
            ) : (
              title
            )
          }
          src={scan.src}
          mimeType={scan.mimeType}
          docKey={d.id}
          viewerCopy={viewerCopy}
          lookFor={lookFor}
          narrow={!wide}
          singleKeys={singleKeysEnabled}
          onFailed={onScanFailed}
          takeFocus={takeFocusAfterDialog}
          live={dialogOpen ? announcer : null}
          message={dialogOpen ? <GapActions gap={null} decided={null} slot="message" features={features} screen={screen} /> : null}
          foot={
            current ? (
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                {/* The gap in one line, then its amount (SPEC §4.4); the action last. */}
                <GapLine ev={currentFinding ? evidenceOf(currentLine, currentFinding, currentRow?.orderedUnit ?? null) : null} locale={locale} />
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
          ref={phoneFootRef}
          // `lg:hidden`: never at a desk, also in the first paint, which follows the server's phone snapshot.
          className="sticky z-action-bar -mx-4 mt-4 lg:hidden"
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
