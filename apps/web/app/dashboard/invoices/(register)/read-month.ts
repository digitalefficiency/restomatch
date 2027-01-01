import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import type { Locale } from '@/lib/i18n/config';
import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator } from '@/lib/i18n/translate';
import { ddmmyyyy } from '@/lib/invoices/state';
import type { GapRole, InvoiceListOutput } from '@/lib/invoices/types';
import { AREA_TIME_ZONE } from '@/lib/invoices/words';
import { holdReasonKeys } from '../hold-reasons';
import type { ListData, UnreadReason } from './model';
import { monthName, pickRegisterMonth } from './month';
import type { LinesView } from './other-views';

type NeedsLines = inferRouterOutputs<AppRouter>['invoices']['needsLines'];

/** The list's two reads, as the page's own caller offers them and as the browser's client does (`use-month.ts`). */
export interface MonthSource {
  list: (input: { monthOffset: number }) => Promise<InvoiceListOutput>;
  needsLines: () => Promise<NeedsLines>;
}

export interface MonthAsked {
  /** `month` as it stands in the address. */
  month: string | null;
  /** The previous month is on screen, because this one was empty: it stays, also when an invoice has come in since. */
  fellBack?: boolean;
  viewer: GapRole;
  locale: Locale;
  /** The server's clock. */
  now: Date;
}

/** The month as it was read. */
export interface MonthRead {
  /** Null when the month could not be read. */
  list: ListData | null;
  /** The invoices to complete, of every month; null when they could not be read. */
  lines: LinesView | null;
  /** By invoice id: why it still waits for a person's reading. */
  unread: Readonly<Record<string, UnreadReason>>;
  /** How many documents came in and wait ("נכנסות"); null when the month could not be read. */
  intakeCount: number | null;
  monthOffset: number;
  monthLabel: string;
  /** The first days of a month opened the previous one, because this month is still empty. */
  fellBack: boolean;
  timeZone: string;
  /** The server's clock at this read: "10 ימים" reads the same in both. */
  nowMs: number;
}

/**
 * INV-02 · reads a month of the list, the same way for the page and for the browser. What could not be read is null in
 * its place, an error state with a retry inside the screen and never an empty month of ₪0; `onFailure` hears why the
 * month is missing.
 */
export async function readMonth(source: MonthSource, asked: MonthAsked, onFailure: (err: unknown) => void): Promise<MonthRead> {
  const { month, viewer, locale, now } = asked;
  // The invoices waiting for a person's reading (a failed or empty read, or a held one), of every
  // month, with their own error state: a failed read is never "none".
  const linesRead = source.needsLines().then(
    (v) => v,
    () => null,
  );
  const pick = (count: number) => pickRegisterMonth({ param: month ?? undefined, now, currentMonthCount: asked.fellBack ? 0 : count });
  let { monthOffset, fellBack } = pick(1);
  let read: InvoiceListOutput | null = null;
  try {
    const tried = monthOffset;
    const first = await source.list({ monthOffset });
    // The first days of a month: an empty current month opens the previous one, with a way back.
    ({ monthOffset, fellBack } = pick(first.rows.length));
    read = monthOffset === tried ? first : await source.list({ monthOffset });
    // That one is empty as well, as for a restaurant that has just started: then the present month stays.
    if (monthOffset !== tried && read.rows.length === 0) [read, monthOffset, fellBack] = [first, tried, false];
  } catch (err) {
    onFailure(err);
  }
  const timeZone = read?.timeZone ?? AREA_TIME_ZONE;
  const needsLines = await linesRead;
  return {
    list: read && { rows: read.rows, places: read.places, open: read.open, earlier: read.earlier, totalInclVatAgorot: read.totals.totalInclVatAgorot },
    lines: needsLines && linesView(needsLines, { viewer, locale, timeZone }),
    unread: Object.fromEntries((needsLines?.rows ?? []).map((r) => [r.id, r.reason])),
    intakeCount: read?.counts.intake ?? null,
    monthOffset,
    monthLabel: monthName(monthOffset, now, locale),
    fellBack,
    timeZone,
    nowMs: now.getTime(),
  };
}

/**
 * The month on screen after the browser has read it again. A part that could not be read stays as it was (`older`).
 *
 * Null when none of its invoices came back: then it is not this month of this branch. Another tab may have switched the
 * branch, or the calendar has moved on, and `?month=-2` counts from another month. The answer names neither, and the shell
 * above the list would still name the old branch: the page is to be loaded anew.
 */
export function readOver(shown: MonthRead, answer: MonthRead): { read: MonthRead; older: boolean } | null {
  if (!answer.list) return { read: shown, older: true };
  const before = new Set(shown.list?.rows.map((r) => r.id));
  const back = answer.list.rows.some((r) => before.has(r.id));
  if (shown.list && !back && before.size + answer.list.rows.length > 0) return null;
  const linesOlder = answer.lines == null && shown.lines != null;
  return {
    read: {
      ...answer,
      // The same month keeps its name, whatever this device's clock says by now.
      monthLabel: back ? shown.monthLabel : answer.monthLabel,
      lines: answer.lines ?? shown.lines,
      unread: linesOlder ? shown.unread : answer.unread,
    },
    older: linesOlder,
  };
}

/** "להשלמת שורות" in the words of the screen: why each invoice waits, and what its row offers. */
function linesView({ count, rows }: NeedsLines, { viewer, locale, timeZone }: Pick<MonthAsked, 'viewer' | 'locale'> & { timeZone: string }): LinesView {
  const t = createTranslator(locale, invoices);
  return {
    count,
    rows: rows.map((r) => {
      const held = r.reason === 'held';
      return {
        id: r.id,
        supplier: (locale === 'en' && r.supplierNameEn ? r.supplierNameEn : r.supplierName) ?? t('needsLines.noSupplier'),
        meta: [ddmmyyyy(r.invoiceDate, locale, timeZone), r.invoiceNumber ?? t('needsLines.noNumber')].filter(Boolean).join(' · '),
        held,
        reason: held ? null : t(`needsLines.reason.${r.reason}`),
        chips: holdReasonKeys(r.reviewReasons).map((k) => t(`needsLines.held.${k}`)),
        open: t(viewer === 'bookkeeper' ? 'needsLines.openReadOnly' : held ? 'needsLines.openHeld' : 'needsLines.open'),
      };
    }),
  };
}
