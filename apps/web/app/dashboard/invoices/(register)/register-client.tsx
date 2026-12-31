'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, useTransition } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { flushSync } from 'react-dom';
import { Banner, Button, startPrint, useAnnounce } from '@/lib/components';
import { downloadText, parseTableState, updateTableUrl, useTableUrlState, type Density, type TableUrlState } from '@/lib/components/table';
import { useLocale, useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { parseView, viewPlaces, type ViewParam } from '@/lib/invoices/places';
import type { GapRole } from '@/lib/invoices/types';
import { isOnline, probe } from '@/lib/net/online';
import { singleKeysEnabled, useIsNarrow, usePrefs } from '@/lib/prefs';
import { COLUMN_IDS, columnsShown, registerColumns } from './columns';
import { listCsv } from './export';
import { countLine, supplierOptions, type SupplierOption } from './filter';
import { listTotals } from './gaps';
import { headlineAction, headlineOf } from './headline';
import { invoiceHref, monthHref } from './links';
import { ListBar } from './list-bar';
import { ListHead, ListLead } from './list-head';
import { ListTable, Pager, ShowAll } from './list-table';
import { PHONE_ROWS, listView, monthRows, pageOf } from './list-view';
import type { ListData, RegisterRow, RowContext, UnreadReason } from './model';
import { ExtraView, type LinesView, type MoreLists } from './other-views';
import { PlaceCards } from './place-cards';
import { cardPressed, placeCards, type CardId } from './places-view';
import { rowActionOf } from './row-keys';
import { SummaryPane, SummarySheet } from './summary';

const NO_ROWS: readonly RegisterRow[] = [];
/** A pause in the typing, or in the arrows on the closed supplier filter, before the count is read out. */
const TYPING_PAUSE_MS = 600;
/** A held arrow carries the summary along: what it passes is not read from the server (the desk's `DETAIL_SETTLE_MS`). */
const READ_SETTLE_MS = 120;
/** Nor is every invoice it passes written in the address (`useOpenId`). */
const ADDRESS_SETTLE_MS = 300;

/** The value once it has held still for `ms` (the first value at once). */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    const timer = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, settled, ms]);
  return settled;
}

/** At once: `html` scrolls smoothly (globals.css), and a held arrow or a quick Enter would leave the focus out of sight. */
function focusInSight(el: HTMLElement | null | undefined) {
  el?.focus({ preventScroll: true });
  el?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
}

/** The shared print scope (`PrintButton`), also for a print that the browser starts: the shell prints its phone bar over the last lines. */
const PRINT_SCOPE = 'invoices';
const printOnlyTheList = () =>
  startPrint(
    {
      root: document.documentElement,
      querySelectorAll: (selector) => document.querySelectorAll(selector),
      addEventListener: (type, clear) => window.addEventListener(type, clear),
      removeEventListener: (type, clear) => window.removeEventListener(type, clear),
      print: () => {},
    },
    PRINT_SCOPE,
  );

/** While the page is being printed. Drawn at once: the browser takes the page right after `beforeprint`. */
function usePrinting(): boolean {
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const start = () => {
      flushSync(() => setPrinting(true));
      printOnlyTheList();
    };
    const end = () => setPrinting(false);
    window.addEventListener('beforeprint', start);
    window.addEventListener('afterprint', end);
    return () => {
      window.removeEventListener('beforeprint', start);
      window.removeEventListener('afterprint', end);
    };
  }, []);
  return printing;
}

/**
 * Under the sheet the page is longer by its height, so that the last rows can stand above it too. An element and not
 * a padding: with reduced motion (globals.css) a changed padding is measured only a frame later.
 */
const SHEET_ROOM = <div aria-hidden="true" className="h-[72dvh]" />;

/**
 * The list and, at a desk, the summary beside it. The pane runs from the shell's header to the foot of the window, so
 * it takes back the column's top padding. A banner of the shell (its only `<p>` before the page) keeps its place: the
 * pane then starts under it, with a line.
 */
const SCREEN = 'lg:flex lg:[&:not(p~*)>section]:-mt-8 lg:[p~&>section]:border-t';

/** By the server's clock: when each render of the month was first on screen (`useFreshOnReturn`). */
const firstShown = new Map<number, number>();

/**
 * Back and Forward bring the page from the router's cache, as it was before a gap was decided on
 * the desk: a render that was on screen before is read again. A press that changes the address
 * during that read drops it, and the old render stays: it is then asked for once more.
 */
function useFreshOnReturn(nowMs: number) {
  const router = useRouter();
  const [reading, startReading] = useTransition();
  const tries = useRef(0);
  useEffect(() => {
    const first = firstShown.get(nowMs);
    if (first == null) {
      firstShown.set(nowMs, performance.now());
      tries.current = 0;
      return;
    }
    if (reading || tries.current === 5 || performance.now() - first < 1_000) return;
    let here = true;
    // Asked first: when a refresh cannot reach the server, the browser's error page takes the list's place.
    void probe().then((answers) => {
      if (!here || !answers) return;
      tries.current += 1;
      startReading(() => router.refresh());
    });
    return () => {
      here = false;
    };
  }, [nowMs, reading, router]);
}

/**
 * What the list was filtered by: it is not in the address, and Back should bring it with the rows. Kept by render of the
 * month, and by address for a Back that has to read the month anew: a `router.refresh()` on another screen (a page that
 * was answered, a reading that was corrected) empties the router's cache. A link to that address starts without it.
 */
const filters = new Map<number | string, { query: string; supplier: SupplierOption | null }>();
const address = () => window.location.pathname + window.location.search;
/** Where Back or Forward has just led, until the list is on screen there. */
let returnedTo: string | null = null;
if (typeof window !== 'undefined') window.addEventListener('popstate', () => (returnedTo = address()));

const filterOf = (nowMs: number) =>
  filters.get(nowMs) ?? (returnedTo != null && returnedTo === address() ? filters.get(returnedTo) : undefined);

const onBackAndForward = (notify: () => void) => {
  window.addEventListener('popstate', notify);
  return () => window.removeEventListener('popstate', notify);
};
const monthInAddress = () => new URLSearchParams(window.location.search).get('month');

/**
 * The list's state in the address, always of the month that is on screen. `useTableUrlState` reads `location`, and a
 * change of month reaches the two at different moments:
 * - a link: the router writes the address while it commits the new page, after its render. That render takes the
 *   router's own, and every page of the server reads `location` once more, before the paint.
 * - Back: `location` and the router change first, and the last month stays until the other one is there (`leaving`).
 *   It keeps its last state, or it would be drawn under the other month's place: no rows, and the page too short for
 *   its scroll position.
 */
function useListUrl(month: string | null, nowMs: number): { url: TableUrlState; leaving: boolean } {
  const params = useSearchParams();
  const [url] = useTableUrlState();
  const [, readAgain] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => readAgain(), [nowMs]);
  const ours = useSyncExternalStore(onBackAndForward, monthInAddress, () => month) === month;
  const [last, setLast] = useState(url);
  if (ours && last !== url) setLast(url);
  if (ours) return { url, leaving: false };
  if (params.get('month') !== month) return { url: last, leaving: true };
  return { url: parseTableState(new URLSearchParams(params.toString())), leaving: false };
}

/**
 * The invoice whose summary is open: the address's `sel`, and while the arrows carry the summary along, the one they
 * have reached. The address follows once they rest: Safari lets a page change its address 100 times in 10 seconds and
 * then throws, and each change of ours is two (the router repeats it).
 */
function useOpenId(sel: string | null, monthPending: boolean): { sel: string | null; carry: (id: string | null) => void } {
  const [run, setRun] = useState<{ from: string | null; to: string } | null>(null);
  if (run && run.from !== sel) setRun(null);
  useEffect(() => {
    // A change of the address takes back a page that is on its way: none while a month is.
    if (!run || monthPending) return;
    const write = () => updateTableUrl({ sel: run.to });
    const timer = window.setTimeout(write, ADDRESS_SETTLE_MS);
    // Before a press on a link too: the way back leads to the summary that was open.
    document.addEventListener('click', write, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('click', write, true);
    };
  }, [run, monthPending]);
  return {
    sel: run && run.from === sel ? run.to : sel,
    carry: (id) => setRun(id == null || id === sel ? null : { from: sel, to: id }),
  };
}

export interface RegisterClientProps {
  /** Null when the month could not be read. */
  list: ListData | null;
  /** The invoices to complete, of every month; null when they could not be read. */
  lines: LinesView | null;
  /** By invoice id: why it still waits for a person's reading. */
  unread: Readonly<Record<string, UnreadReason>>;
  /** How many documents came in and wait ("נכנסות"); null with no intake channel on. */
  intake: MoreLists['intake'];
  viewer: GapRole;
  /** `month` as it stood in the address this page was read for. */
  monthParam: string | null;
  monthOffset: number;
  monthLabel: string;
  /** The first days of a month opened the previous one, because this month is still empty. */
  fellBack: boolean;
  timeZone: string;
  /** The server's clock at this render: "10 ימים" reads the same in both. */
  nowMs: number;
}

/**
 * INV-02 · the invoices list. The address holds the place (`view`), the open summary (`sel`), the
 * page, the columns and the density; the search and the supplier live here. Nothing is written to
 * the address on load. One tab stop in the rows; the focus never falls to the page.
 */
export function RegisterClient({
  list,
  lines,
  unread,
  intake,
  viewer,
  monthParam,
  monthOffset,
  monthLabel,
  fellBack,
  timeZone,
  nowMs,
}: RegisterClientProps) {
  const t = useT(invoices);
  const locale = useLocale();
  const router = useRouter();
  const announce = useAnnounce();
  const prefs = usePrefs();
  // Paper is as narrow as a phone, and a desk's print would turn into one: a print has no sheet and no first eight.
  const printing = usePrinting();
  const narrow = useIsNarrow() && !printing;
  const { url, leaving } = useListUrl(monthParam, nowMs);
  // Pending from a press on another month (`asked`), or on "נסו שוב": the screen answers before the server does.
  const [stepping, startMonth] = useTransition();
  const [asked, setAsked] = useState<number | null>(null);
  const nextMonth = stepping ? asked : null;
  const monthPending = stepping || leaving;
  const { sel, carry } = useOpenId(url.sel, monthPending);
  useFreshOnReturn(nowMs);
  const [query, setQuery] = useState(() => filterOf(nowMs)?.query ?? '');
  const [supplier, setSupplier] = useState(() => filterOf(nowMs)?.supplier ?? null);
  useEffect(() => {
    returnedTo = null;
    for (const key of [nowMs, address()]) filters.set(key, { query, supplier });
  }, [nowMs, query, supplier, url]);
  const [allOnPhone, setAllOnPhone] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const summaryRef = useRef<HTMLHeadingElement | null>(null);

  const parsed = parseView(url.view);
  const view: ViewParam | null = parsed === 'intake' && !intake ? null : parsed;
  const extra = view === 'lines' || view === 'intake' ? view : null;
  const more: MoreLists = { lines: lines ? lines.count : null, intake };

  const ctx = useMemo<RowContext>(
    () => ({ viewer, now: new Date(nowMs), timeZone, locale, unread }),
    [viewer, nowMs, timeZone, locale, unread],
  );
  const month = useMemo(() => (list ? monthRows(list.rows, viewer) : NO_ROWS), [list, viewer]);
  const {
    shown,
    whole,
    open,
    window: page,
  } = useMemo(
    () => listView({ month, view, filter: { query, supplier: supplier?.id ?? null }, sel, page: url.page }),
    [month, view, query, supplier, sel, url.page],
  );
  const totals = useMemo(() => listTotals(shown), [shown]);

  // A phone draws the first eight rows, and all of them once asked (or when the open one is further down).
  // Paper holds every row, over their sum.
  const openIndex = open ? shown.indexOf(open) : -1;
  const phoneAll = allOnPhone || printing || openIndex >= PHONE_ROWS;
  const paged = !narrow && !printing;
  const rows = paged ? shown.slice(page.start, page.end) : phoneAll ? shown : shown.slice(0, PHONE_ROWS);
  const firstIndex = paged ? page.start : 0;
  // The one tab stop: the open row, else the last one visited, else the first.
  const tabStop = open?.id ?? (rows.some((r) => r.id === activeId) ? activeId : (rows[0]?.id ?? null));

  const density: Density = url.density ?? prefs.tableDensity;
  const columns = columnsShown(url.cols);
  const count = {
    desk: countLine({ shown: shown.length, total: month.length, whole }, locale),
    phone: countLine({ shown: shown.length, total: month.length, whole, phoneRows: phoneAll ? null : PHONE_ROWS }, locale),
  };

  /* ── Focus, after the change is on screen ─────────────────────────────────────────────────── */

  // In state and not in a ref: React may run the effects of the render before only now, after the press, and they would take it.
  const [step, setStep] = useState<{ run: () => void } | null>(null);
  /** Runs once the change made with it is on screen, also when nothing else changed. */
  const afterRender = useCallback((run: () => void) => setStep({ run }), []);
  // An effect of a parent runs after its children's: a sheet has opened by now.
  useEffect(() => {
    step?.run();
  }, [step]);

  const rowEl = useCallback(
    (id: string) => rootRef.current?.querySelector<HTMLElement>(`tr[data-row-id="${CSS.escape(id)}"]`) ?? null,
    [],
  );
  const focusRow = useCallback(
    (id: string | null) => {
      focusInSight((id ? rowEl(id) : null) ?? rootRef.current?.querySelector<HTMLElement>('tr[data-row-id][tabindex="0"]'));
    },
    [rowEl],
  );

  // The row of an open summary stays in sight. Beside the pane, which takes room from the table, it
  // stays where it was; over the sheet it goes to the top (`SHEET_ROOM` makes the page long enough).
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const holdInPlace = (id: string | null) => {
    const el = id ? rowEl(id) : null;
    anchor.current = el && id ? { id, top: el.getBoundingClientRect().top } : null;
  };
  const openId = open?.id ?? null;
  useLayoutEffect(() => {
    const held = anchor.current;
    anchor.current = null;
    const el = rowEl(held?.id ?? openId ?? '');
    if (!el) return;
    if (!held) {
      // Never `return` it: a scroll method returns a Promise in new browsers, and React would call that as a cleanup.
      el.scrollIntoView({ block: narrow ? 'start' : 'nearest', behavior: 'instant' });
      return;
    }
    const moved = el.getBoundingClientRect().top - held.top;
    if (Math.abs(moved) >= 1) window.scrollBy({ top: moved, behavior: 'instant' });
  }, [openId, narrow, rowEl]);

  /* ── The summary ──────────────────────────────────────────────────────────────────────────── */

  const settledId = useSettled(openId, READ_SETTLE_MS);
  const openSummary = (row: RegisterRow, into: boolean) => {
    setActiveId(row.id);
    if (!narrow && !open) holdInPlace(row.id);
    carry(null);
    updateTableUrl({ sel: row.id });
    if (into) afterRender(() => summaryRef.current?.focus({ preventScroll: true }));
  };
  const closeSummary = () => {
    const id = openId;
    if (!id) return;
    if (openIndex >= PHONE_ROWS) setAllOnPhone(true);
    if (!narrow) holdInPlace(id);
    setActiveId(id);
    // The page on screen followed the open row: the address takes it over, or the row would leave with the summary.
    updateTableUrl(!narrow && page.page !== url.page ? { sel: null, page: page.page } : { sel: null });
    afterRender(() => focusRow(id));
  };

  const onRowClick = (row: RegisterRow, e: React.MouseEvent<HTMLElement>) => {
    // The second press of a double click: the rows have moved since the first, and it may be on another invoice.
    if (e.defaultPrevented || e.detail > 1) return;
    const byPointer = e.detail > 0;
    // The end of a text selection inside the row copies; it does not open. A press on the name always opens.
    const selection = byPointer && !(e.target as Element).closest('button') ? window.getSelection() : null;
    if (selection && !selection.isCollapsed && e.currentTarget.contains(selection.anchorNode)) return;
    // A press on the name focused its button: the focus belongs to the row.
    if (byPointer) e.currentTarget.focus({ preventScroll: true });
    // A click with no pointer (a screen reader's "activate") reads on from the summary, like Enter.
    openSummary(row, !byPointer);
  };

  /** The key that opened the summary, until it is let go: its repeats land on the summary's title. */
  const heldKey = useRef<string | null>(null);

  /** From the row at `at` to another one, with the focus and an open summary. */
  const moveFrom = (at: number, action: 'next' | 'prev' | 'first' | 'last') => {
    // On a phone the rows end at the last one drawn; at a desk ↑ ↓ cross a page's edge.
    const last = (narrow ? rows.length : shown.length) - 1;
    const next = action === 'first' ? 0 : action === 'last' ? last : Math.min(last, Math.max(0, at + (action === 'next' ? 1 : -1)));
    const to = shown[next];
    if (!to) return;
    if (next !== at) {
      setActiveId(to.id);
      if (open) carry(to.id);
      else if (!narrow && (next < page.start || next >= page.end)) updateTableUrl({ page: pageOf(next) });
    }
    afterRender(() => focusRow(to.id));
  };

  const onRowsKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    const target = e.target instanceof Element ? e.target.closest('tr[data-row-id]') : null;
    const at = shown.findIndex((r) => r.id === target?.getAttribute('data-row-id'));
    const row = shown[at];
    if (!row) return;
    const action = rowActionOf(e, singleKeysEnabled());
    if (!action || (action === 'close' && !open)) return;
    e.preventDefault();
    if (action === 'close') return closeSummary();
    if (action === 'open') {
      heldKey.current = e.code;
      return openSummary(row, true);
    }
    if (action === 'openTab') {
      window.open(invoiceHref(row, view, monthOffset), '_blank', 'noopener');
      return;
    }
    moveFrom(at, action);
  };

  /**
   * With a summary open: Escape from anywhere on the screen (a card, the summary, plain text), and ↑ ↓ from the page's
   * title, where the shell puts the focus after Back from the invoice. A menu and the sheet have their own keys.
   */
  const onRootKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.repeat && e.code === heldKey.current) return e.preventDefault();
    const from = e.target as Element;
    if (!open || e.defaultPrevented || e.nativeEvent.isComposing || from.closest('dialog')) return;
    const action = rowActionOf(e, singleKeysEnabled());
    const steps = from.tagName === 'H1' && (action === 'next' || action === 'prev');
    if (!steps && action !== 'close') return;
    e.preventDefault();
    if (steps) moveFrom(openIndex, action);
    else closeSummary();
  };
  // A page just loaded with a summary (`sel`) has the focus nowhere: its keys do not come through the root.
  useEffect(() => {
    if (!open || narrow) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target === document.body && !e.defaultPrevented && !e.isComposing && rowActionOf(e, false) === 'close') closeSummary();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  });

  // The control that had the focus may go away with the change it made (a month's link, a list's button, "נסו שוב").
  // The focus then goes on to the same control where it is drawn now (`data-fk`), the summary, the row, or what is
  // pressed: a card, or the button of the list on screen. The title is the last resort: the shell draws no ring on it.
  const lastFocus = useRef<{ el: HTMLElement; key: string | null } | null>(null);
  useEffect(() => {
    const last = lastFocus.current;
    if (!last || last.el.isConnected || document.activeElement !== document.body) return;
    lastFocus.current = null;
    const same = last.key ? rootRef.current?.querySelector<HTMLElement>(`[data-fk="${last.key}"]`) : null;
    const next = same ?? (openId ? summaryRef.current : activeId ? rowEl(activeId) : null);
    const pressed = rootRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    focusInSight(next ?? pressed ?? rootRef.current?.querySelector<HTMLElement>('h1'));
  });

  /** Every form of the screen has this root. */
  const root = {
    ref: rootRef,
    'data-testid': 'invoice-register',
    'data-print-root': PRINT_SCOPE,
    // A press on plain text focuses the screen and not the shell around it: Escape is still heard.
    tabIndex: -1,
    onKeyDown: onRootKeyDown,
    onKeyUp: () => {
      heldKey.current = null;
    },
    onFocus: (e: React.FocusEvent<HTMLElement>) => {
      lastFocus.current = { el: e.target, key: e.target.dataset.fk ?? null };
    },
  };

  /* ── What the list shows ──────────────────────────────────────────────────────────────────── */

  const showView = (next: ViewParam | null) => {
    setActiveId(null);
    updateTableUrl({ view: next, page: 1, sel: null });
  };
  const pickCard = (id: CardId) => {
    if (cardPressed(id, view) && (id === 'all' || viewPlaces(view)?.length === 1) && !url.sel) return;
    showView(id === 'all' ? null : id);
  };
  /** A search or a supplier changed: the first page, and no summary of a row that may be gone. */
  const refilter = () => {
    setActiveId(null);
    // Another month on its way comes with its first page and no summary; a change of the address would take it back.
    if (leaving || nextMonth != null) return;
    if (url.page > 1) updateTableUrl({ page: 1, sel: null });
    else if (url.sel) updateTableUrl({ sel: null });
  };
  const search = (value: string) => {
    setQuery(value);
    refilter();
  };
  const pickSupplier = (next: SupplierOption | null) => {
    setSupplier(next);
    refilter();
  };
  const clearFilter = () => {
    setQuery('');
    setSupplier(null);
    refilter();
    // On a phone the search would open the keyboard: the first row instead.
    afterRender(() => (narrow ? focusRow(null) : searchRef.current?.focus()));
  };
  const showMonth = () => {
    showView(null);
    afterRender(() => focusRow(null));
  };
  const goToPage = (next: number) => {
    setActiveId(null);
    updateTableUrl({ page: next, sel: null });
    afterRender(() => focusRow(null));
  };
  const toggleAll = () => {
    const all = !phoneAll;
    setAllOnPhone(all);
    const ninth = shown[PHONE_ROWS];
    if (all && ninth) setActiveId(ninth.id);
    afterRender(() => (all && ninth ? focusRow(ninth.id) : focusInSight(moreRef.current)));
  };
  // Another month: the search, the supplier, the columns and the density stay, the rest starts over.
  const hrefOf = (offset: number) => monthHref(offset, url);
  const goToMonth = (offset: number) => {
    // The shell already says that there is no connection; the router would leave the list for the browser's error page.
    if (!isOnline()) return;
    setAsked(offset);
    startMonth(() => router.push(hrefOf(offset), { scroll: false }));
  };
  /** "נסו שוב". The server is asked for a sign of life first, as after Back (`useFreshOnReturn`). */
  const readAgain = () => {
    setAsked(null);
    startMonth(async () => {
      if (await probe()) startMonth(() => router.refresh());
    });
  };
  const [monthShown, setMonthShown] = useState(monthOffset);
  if (monthShown !== monthOffset) {
    setMonthShown(monthOffset);
    setAllOnPhone(false);
    setActiveId(null);
  }

  // What changed is said once it stands: a card or a month at once, a search or a supplier after a pause.
  const failed = extra === 'lines' ? !lines : !extra && !list;
  const counted = extra ? null : ((narrow ? count.phone : count.desk) ?? t('list.empty.nothing'));
  const said = failed ? t('register.error') : counted;
  const filterNow = JSON.stringify([supplier?.id ?? null, query]);
  // What could not be read is said each time it fails.
  const shownNow = JSON.stringify([monthOffset, view, filterNow, failed ? nowMs : null]);
  const announced = useRef({ shownNow, monthOffset, filterNow });
  useEffect(() => {
    const before = announced.current;
    if (before.shownNow === shownNow) return;
    const text = said && before.monthOffset !== monthOffset ? `${monthLabel}. ${said}` : said;
    // Compared with what was last said, not last drawn: a render on the way to this one does not swallow the month's name.
    const say = () => {
      announced.current = { shownNow, monthOffset, filterNow };
      if (text) announce(text);
    };
    const timer = window.setTimeout(say, before.filterNow === filterNow ? 0 : TYPING_PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [shownNow, monthOffset, monthLabel, filterNow, said, announce]);

  const suppliers = useMemo(() => {
    const options = supplierOptions(month, locale);
    // Another month may have none of its invoices: the filter in force stays in the list.
    return supplier && !options.some((o) => o.id === supplier.id) ? [...options, supplier] : options;
  }, [month, locale, supplier]);

  const exportCsv = () => {
    const { filename, text } = listCsv({
      rows: shown,
      columns,
      ctx,
      period: monthLabel,
      view,
      filters: [supplier ? (supplier.name ?? t('needsLines.noSupplier')) : '', query.trim()].filter(Boolean),
      generatedAt: new Date(),
    });
    downloadText(filename, text);
  };

  /* ── Drawing ──────────────────────────────────────────────────────────────────────────────── */

  if (extra) {
    return (
      <div {...root} aria-busy={monthPending || undefined} className={monthPending ? 'opacity-60' : undefined}>
        <ExtraView view={extra} lines={lines} more={more} onView={showView} onRetry={readAgain} />
      </div>
    );
  }

  const head = (
    <ListHead
      // A second press on an arrow counts from the month the first one asked for, also before it is here.
      monthOffset={nextMonth ?? monthOffset}
      monthLabel={monthLabel}
      fellBack={fellBack}
      pending={monthPending}
      hrefOf={hrefOf}
      onMonth={goToMonth}
      search={list ? { value: query, onChange: search, ref: searchRef } : null}
    />
  );

  if (!list) {
    return (
      <div {...root}>
        {head}
        <div aria-busy={monthPending || undefined} className={monthPending ? 'mt-4 opacity-60' : 'mt-4'}>
          <Banner
            tone="danger"
            title={t('register.error')}
            action={
              <Button variant="secondary" size="sm" className="max-lg:min-h-11" onClick={readAgain}>
                {t('register.retry')}
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  const summary = open
    ? {
        row: open,
        ctx,
        invoiceHref: invoiceHref(open, view, monthOffset),
        read: settledId === open.id,
        headingRef: summaryRef,
        onRefresh: readAgain,
        onClose: closeSummary,
      }
    : null;

  return (
    <div {...root} data-visible-total={totals.totalAgorot ?? 0} className={SCREEN}>
      <div className="min-w-0 flex-1">
        {head}
        <ListLead text={headlineOf(month, list.open, locale)} action={headlineAction(month, list.open, viewer)} />
        <PlaceCards cards={placeCards(list, viewer, locale)} view={view} summaryOpen={summary != null} onPick={pickCard} />
        <ListBar
          count={count}
          view={view}
          onView={showView}
          more={more}
          summaryOpen={summary != null}
          columns={registerColumns(ctx)}
          columnsShown={columns}
          onColumns={(ids) => updateTableUrl({ cols: COLUMN_IDS.every((id) => ids.includes(id)) ? null : ids })}
          density={density}
          onDensity={(d) => updateTableUrl({ density: d })}
          onExport={exportCsv}
          suppliers={suppliers}
          supplier={supplier}
          onSupplier={pickSupplier}
        />
        <ListTable
          rows={rows}
          firstIndex={firstIndex}
          totals={totals}
          ctx={ctx}
          columns={columns}
          density={density}
          figuresOnly={viewer === 'bookkeeper' && density === 'compact'}
          openId={openId}
          tabStop={tabStop}
          phoneAll={phoneAll}
          busy={monthPending}
          empty={whole || month.length === 0 ? null : query.trim() !== '' || supplier ? 'filter' : 'view'}
          onClearFilter={clearFilter}
          onWholeMonth={showMonth}
          onRowClick={onRowClick}
          onRowFocus={setActiveId}
          onKeyDown={onRowsKeyDown}
        />
        {shown.length > PHONE_ROWS ? <ShowAll buttonRef={moreRef} total={shown.length} open={phoneAll} onToggle={toggleAll} /> : null}
        {page.pages > 1 ? <Pager page={page} total={shown.length} onPage={goToPage} /> : null}
        {summary && narrow ? SHEET_ROOM : null}
      </div>
      {summary && !narrow ? <SummaryPane key={summary.row.id} {...summary} /> : null}
      {narrow ? <SummarySheet summary={summary} onClose={closeSummary} /> : null}
    </div>
  );
}
