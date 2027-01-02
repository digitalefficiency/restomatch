import { owedAgorot } from '../recovery/owed';
import { computeCappedIssues, computeLeakReport, readClosedLeakMonth, readLeakMonthClose, type LeakMonthClose } from '@restomatch/charts';
import { and, eq, isNull, monthlyReports, restaurants, sql, type Database } from '@restomatch/db';
import { bidiName } from '../notifications/copy';
import { EMAIL_COLORS as C, renderEmail, ilsSpan, type RenderedEmail } from '../notifications/templates';
import { isFeatureOn } from '../lib/featureGate';
import { localDateKeyInTz } from '../lib/time';
import { computeRecoverySummary, returnedInMonth, syncClaims } from '../recovery/service';
import { formatIlsAgorot, formatPct, ilsToAgorot, type ReportLocale } from './money';

/**
 * Owner G-14 Q2 (21.11): the monthly report shows no "נתפס לפני תשלום" until H-03 (the real
 * paid_at) is deployed — today's figure is the old "not marked paid yet" rule.
 */
export const SHOW_CAUGHT = false;

/**
 * The monthly "one number" report: last month's leak in ₪ and % of spend,
 * what was caught, claimed and actually returned, the top 3 suppliers and the
 * top 3 issues, plus next actions. All money is INTEGER AGOROT in the
 * snapshot; ₪ strings exist only in the renderers below.
 *
 * Numbers come from the same SQL as the dashboard (charts leak-report → the
 * hero), so the email, WhatsApp text, PDF and dashboard always agree. A closed
 * month's first part comes from its closing, never computed again.
 */

export interface MonthlyReportSupplier {
  name: string;
  nameEn: string | null;
  leakAgorot: number;
  leakPct: number | null;
}

export interface MonthlyReportIssue {
  type: string;
  count: number;
  amountAgorot: number;
}

export type NextActionCode =
  | 'chaseOverdue'
  | 'decideOpen'
  | 'sendClaims'
  | 'linkPending'
  | 'finishCounts'
  | 'answerQuestions'
  | 'talkToSupplier'
  | 'allClear';

export interface NextAction {
  code: NextActionCode;
  params: Record<string, string | number>;
}

export interface MonthlyReportData {
  version: 1;
  /** 'YYYY-MM' of the reported month. */
  month: string;
  restaurantName: string;
  leakAgorot: number;
  spendAgorot: number;
  leakPct: number | null;
  caughtAgorot: number;
  claimedAgorot: number;
  /** Money actually back this month (claims that reached `recovered` in the month). */
  returnedAgorot: number;
  /** Still owed by suppliers on claims for THIS month's invoices (as of generation). */
  outstandingAgorot: number;
  /**
   * false = the `recovery` feature was off when generated: no claims are
   * tracked, so returned/outstanding are not "₪0 owed" but unknown and the
   * renderers hide them. Absent (older snapshots) = tracked.
   */
  recoveryTracked?: boolean;
  invoiceCount: number;
  /** Invoices checked against an order: too few, and the share of the purchases is not shown (absent in older snapshots). */
  checkedInvoiceCount?: number;
  invoicesWithLeak: number;
  pendingLinkCount: number;
  /** G-08: invoices held for a "זה אותו מוצר?" question (absent in older snapshots). */
  awaitingQuestionCount?: number;
  topSuppliers: MonthlyReportSupplier[];
  topIssues: MonthlyReportIssue[];
  nextActions: NextAction[];
  generatedAt: string;
  /**
   * The month's gaps are closed (charts leak-month.ts): the leak, the purchases it is a percent of, the
   * counts, the suppliers and the issues are as they were at `at`. What was asked, came back and is still
   * owed, and the next steps, are as of `generatedAt`. Absent = all of it is as of `generatedAt`.
   */
  closed?: { at: string; corrections: number; correctionsAgorot: number };
}

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** 'YYYY-MM' of the month before `now` in the restaurant's timezone. */
export function previousMonthKey(now: Date, tz = 'Asia/Jerusalem'): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit' }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === 'year')!.value);
  const m = Number(parts.find((p) => p.type === 'month')!.value);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** Whole months between `month` and the local month containing `now` (≤ 0). */
function monthOffsetOf(month: string, now: Date, tz: string): number {
  const mm = MONTH_RE.exec(month);
  if (!mm) throw new Error(`invalid month "${month}"`);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit' }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === 'year')!.value);
  const m = Number(parts.find((p) => p.type === 'month')!.value);
  return (Number(mm[1]) - y) * 12 + (Number(mm[2]) - m);
}

type Row = Record<string, unknown>;
const rowsOf = (res: unknown): Row[] => (Array.isArray(res) ? (res as Row[]) : ((res as { rows?: Row[] }).rows ?? []));

/** What suppliers still owe on claims raised for THIS month's invoices (month-scoped, like the rest of the report). */
async function outstandingForMonth(db: Database, restaurantId: string, lo: string, hi: string): Promise<number> {
  // G-14 Q3 R5-2: "still owed" on the one basis — each open claim's capped share less credited
  // (recovery/owed.ts, = the tracker's outstanding), never Σ stored (amount − credited).
  const res = await db.execute(sql`
    SELECT c.discrepancy_id, c.credited_agorot, GREATEST(0, c.amount_agorot - c.credited_agorot) AS outstanding,
           mr.invoice_id AS finding_invoice_id
    FROM recovery_claims c
    JOIN invoices i ON i.id = c.invoice_id AND i.restaurant_id = ${restaurantId}
    JOIN discrepancies d ON d.id = c.discrepancy_id AND d.restaurant_id = ${restaurantId}
    LEFT JOIN match_runs mr ON mr.id = d.match_run_id AND mr.restaurant_id = ${restaurantId}
    WHERE c.restaurant_id = ${restaurantId}
      AND c.status IN ('claimed','letter_sent','acknowledged','credited','disputed')
      AND COALESCE(i.invoice_date, i.created_at) >= ${lo}::timestamptz
      AND COALESCE(i.invoice_date, i.created_at) < ${hi}::timestamptz
  `);
  return (await owedAgorot(db, restaurantId, rowsOf(res) as never)).reduce((a, x) => a + x, 0);
}

/** Leak share at which a supplier earns a "talk to them" action (the North Star 1.5%). */
const SUPPLIER_ALERT_PCT = 0.015;

export async function computeMonthlyReport(
  db: Database,
  restaurantId: string,
  month: string,
  opts: { now?: Date } = {},
): Promise<MonthlyReportData> {
  const now = opts.now ?? new Date();
  const [r] = await db
    .select({ name: restaurants.name, timezone: restaurants.timezone })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  const tz = r?.timezone ?? 'Asia/Jerusalem';
  const closed = await readClosedLeakMonth(db, restaurantId, month);
  const today = await computeLeakReport(db, restaurantId, month, { live: true });
  const report = closed?.report ?? today;
  // Claims are materialised lazily (tracker views, the 08:30 reminders job);
  // this job runs at 07:45 on the 10th and its snapshot is frozen once sent, so
  // sync first or every discrepancy accepted since the last sync is missing
  // from "still owed" / sendClaims for good.
  const recoveryTracked = await isFeatureOn(db, restaurantId, 'recovery');
  if (recoveryTracked) await syncClaims(db, restaurantId);
  const [returned, recovery, issues, owedThisMonth] = await Promise.all([
    returnedInMonth(db, restaurantId, { monthOffset: monthOffsetOf(month, now, tz), now }),
    computeRecoverySummary(db, restaurantId, now),
    closed?.issues ?? computeCappedIssues(db, restaurantId, report.hero.monthStart, report.hero.monthEnd),
    outstandingForMonth(db, restaurantId, report.hero.monthStart, report.hero.monthEnd),
  ]);

  const close = closed ? await readLeakMonthClose(db, restaurantId, month, now) : null;

  const topSuppliers = report.bySupplier
    .filter((s) => s.leakIls > 0)
    .slice(0, 3)
    .map((s) => ({
      name: s.supplierName ?? '—',
      nameEn: s.supplierNameEn,
      leakAgorot: ilsToAgorot(s.leakIls),
      leakPct: s.leakPct,
    }));
  const topIssues = issues.slice(0, 3);

  const nextActions: NextAction[] = [];
  if (recovery.overdueCount > 0) {
    nextActions.push({ code: 'chaseOverdue', params: { count: recovery.overdueCount, agorot: recovery.overdueAgorot } });
  }
  if (today.status.stillOpenCount > 0) {
    nextActions.push({
      code: 'decideOpen',
      params: { count: today.status.stillOpenCount, agorot: ilsToAgorot(today.status.stillOpenIls) },
    });
  }
  const unsent = recovery.byStatus.claimed;
  if (unsent.count > 0) nextActions.push({ code: 'sendClaims', params: { count: unsent.count, agorot: unsent.agorot } });
  if (today.hero.pendingLinkCount > 0) {
    nextActions.push({ code: 'linkPending', params: { count: today.hero.pendingLinkCount } });
  }
  // Waiting for its delivery's count: in neither leak nor spend, and not "nothing open".
  if (report.hero.awaitingCountCount > 0) {
    nextActions.push({ code: 'finishCounts', params: { count: report.hero.awaitingCountCount } });
  }
  // G-08: held invoices are in neither leak nor spend — say how many wait for an answer.
  if (today.hero.awaitingQuestionCount > 0) {
    nextActions.push({ code: 'answerQuestions', params: { count: today.hero.awaitingQuestionCount } });
  }
  const loud = topSuppliers.find((s) => (s.leakPct ?? 0) >= SUPPLIER_ALERT_PCT);
  if (loud) {
    nextActions.push({
      code: 'talkToSupplier',
      params: { supplier: loud.name, supplierEn: loud.nameEn ?? loud.name, pct: loud.leakPct ?? 0 },
    });
  }
  if (nextActions.length === 0) nextActions.push({ code: 'allClear', params: {} });

  return {
    version: 1,
    month,
    restaurantName: r?.name ?? '',
    leakAgorot: ilsToAgorot(report.hero.leakIls),
    spendAgorot: ilsToAgorot(report.hero.spendIls),
    leakPct: report.hero.leakPct,
    caughtAgorot: ilsToAgorot(report.hero.caughtBeforePaymentIls),
    // The hero's claimed figure: accepted lines, capped per invoice (never Σ raw deltas).
    claimedAgorot: ilsToAgorot(today.hero.recoveredIls),
    returnedAgorot: returned.returnedAgorot,
    outstandingAgorot: owedThisMonth,
    recoveryTracked,
    invoiceCount: report.hero.invoiceCount,
    checkedInvoiceCount: report.hero.matchedInvoiceCount,
    invoicesWithLeak: report.hero.invoicesWithLeak,
    pendingLinkCount: report.hero.pendingLinkCount,
    awaitingQuestionCount: report.hero.awaitingQuestionCount,
    topSuppliers,
    topIssues,
    nextActions: nextActions.slice(0, 4),
    generatedAt: now.toISOString(),
    ...(close?.state === 'closed'
      ? { closed: { at: close.closedAt, corrections: close.corrections.length, correctionsAgorot: close.correctionsAgorot } }
      : {}),
  };
}

/**
 * Freeze a month's report (one row per restaurant-month). Re-running returns
 * the stored snapshot unless `refresh` is set — the cron job is idempotent.
 */
export async function ensureMonthlyReport(
  db: Database,
  restaurantId: string,
  month: string,
  opts: { now?: Date; refresh?: boolean } = {},
): Promise<{ id: string; data: MonthlyReportData; sentAt: Date | null; created: boolean }> {
  const monthDate = `${month}-01`;
  const [existing] = await db
    .select()
    .from(monthlyReports)
    .where(and(eq(monthlyReports.restaurantId, restaurantId), eq(monthlyReports.month, monthDate)))
    .limit(1);
  // A SENT snapshot is the record of what the owner received: never rewritten.
  if (existing && (!opts.refresh || existing.sentAt)) {
    return { id: existing.id, data: existing.snapshot as unknown as MonthlyReportData, sentAt: existing.sentAt, created: false };
  }
  const data = await computeMonthlyReport(db, restaurantId, month, opts);
  const [row] = await db
    .insert(monthlyReports)
    .values({ restaurantId, month: monthDate, snapshot: data as unknown as Record<string, unknown> })
    .onConflictDoUpdate({
      target: [monthlyReports.restaurantId, monthlyReports.month],
      set: { snapshot: data as unknown as Record<string, unknown>, generatedAt: sql`now()` },
      // Re-checked at write time: a send that landed since the read wins.
      setWhere: isNull(monthlyReports.sentAt),
    })
    .returning();
  if (!row) return ensureMonthlyReport(db, restaurantId, month, { ...opts, refresh: false });
  return { id: row.id, data, sentAt: row.sentAt, created: !existing };
}

/** The report as it went out (or is ready to): the stored row, never computed again. */
export interface SentMonthlyReport {
  data: MonthlyReportData;
  /** When it was prepared for sending (ISO). */
  generatedAt: string;
  /** When the first e-mail really left (ISO); null = not known to have left. */
  sentAt: string | null;
}

/**
 * The report for a month: `data` with the closed month's own numbers once it closed (else as of
 * now), `close` = is it closed and what was corrected since, and `sent` = the stored report, which
 * is only what the e-mail said and decides nothing. Read-only.
 */
export async function loadMonthlyReport(
  db: Database,
  restaurantId: string,
  month: string,
  opts: { now?: Date } = {},
): Promise<{ data: MonthlyReportData; close: LeakMonthClose; sent: SentMonthlyReport | null }> {
  const [[row], data, close] = await Promise.all([
    db
      .select({ snapshot: monthlyReports.snapshot, generatedAt: monthlyReports.generatedAt, sentAt: monthlyReports.sentAt })
      .from(monthlyReports)
      .where(and(eq(monthlyReports.restaurantId, restaurantId), eq(monthlyReports.month, `${month}-01`)))
      .limit(1),
    computeMonthlyReport(db, restaurantId, month, opts),
    readLeakMonthClose(db, restaurantId, month, opts.now),
  ]);
  const sent = row
    ? { data: row.snapshot as unknown as MonthlyReportData, generatedAt: row.generatedAt.toISOString(), sentAt: row.sentAt?.toISOString() ?? null }
    : null;
  return { data, close, sent };
}

/* ───────────────────────────── vocabulary ───────────────────────────── */

const ISSUE_LABELS: Record<ReportLocale, Record<string, string>> = {
  he: {
    PRICE_HIGHER: 'מחיר גבוה מהמצופה',
    PRICE_LOWER: 'מחיר נמוך מהמצופה',
    QTY_SHORT: 'חסר בכמות שהתקבלה',
    QTY_OVER: 'חיוב על יותר ממה שהתקבל',
    UNORDERED_ITEM: 'פריט בחשבונית ללא הזמנה',
    MISSING_ON_INVOICE: 'שורת הזמנה לא חויבה',
    UNIT_MISMATCH: 'אי-התאמת יחידות',
    UNORDERED_ARRIVAL: 'ממתינה לשיוך להזמנה',
    DUPLICATE_INVOICE: 'חשבונית כפולה',
    DATE_ANOMALY: 'תאריך לא צפוי',
    VAT_MISMATCH: 'אי-התאמת מע״מ',
    TOTAL_MISMATCH: 'סה״כ לא תואם לשורות',
  },
  en: {
    PRICE_HIGHER: 'Price above expected',
    PRICE_LOWER: 'Price below expected',
    QTY_SHORT: 'Short delivery',
    QTY_OVER: 'Billed for more than received',
    UNORDERED_ITEM: 'Item not on the order',
    MISSING_ON_INVOICE: 'Ordered line not billed',
    UNIT_MISMATCH: 'Unit mismatch',
    UNORDERED_ARRIVAL: 'Waiting for a PO link',
    DUPLICATE_INVOICE: 'Duplicate invoice',
    DATE_ANOMALY: 'Unexpected date',
    VAT_MISMATCH: 'VAT mismatch',
    TOTAL_MISMATCH: 'Total does not match lines',
  },
};

export function issueLabel(type: string, locale: ReportLocale): string {
  return ISSUE_LABELS[locale][type] ?? type;
}

const COPY = {
  he: {
    title: 'הדוח החודשי',
    oneNumber: (amount: string, pct: string | null) => `${amount} דלפו בחודש שעבר${pct ? ` · ${pct} מהרכש` : ''}`,
    leak: 'דליפה',
    ofSpend: 'מהרכש',
    spend: 'רכש שנבדק',
    caught: 'נתפס לפני תשלום',
    claimed: 'הוחלט לבקש מהספקים',
    returned: 'חזר בפועל',
    outstanding: 'זיכויים פתוחים (על חשבוניות החודש)',
    topSuppliers: '3 הספקים המובילים בדליפה',
    topSupplier: 'הספק המוביל בדליפה',
    topIssues: '3 הבעיות הנפוצות',
    nextActions: 'הצעדים הבאים',
    noLeak: 'לא נמצאה דליפה החודש',
    cta: 'פתיחת הדוח המלא',
    closedOn: (date: string) => `פערי החודש נסגרו ב־${date}`,
    corrections: (count: number, amount: string) => `תיקונים מאז הסגירה (${count}): ${amount}`,
    asOf: (date: string) => `מה שהתבקש וחזר נכון ל־${date}`,
    action: {
      chaseOverdue: (p: Params, f: Fmt) => `לתזכר ${p.count === 1 ? 'בקשת זיכוי אחת' : `${p.count} בקשות זיכוי`} באיחור (${f.ils(p.agorot ?? 0)})`,
      decideOpen: (p: Params, f: Fmt) => `להחליט על ${p.count === 1 ? 'פער פתוח אחד' : `${p.count} פערים פתוחים`} (${f.ils(p.agorot ?? 0)})`,
      sendClaims: (p: Params, f: Fmt) => `לשלוח ${p.count === 1 ? 'בקשת זיכוי על פער אחד' : `בקשות זיכוי על ${p.count} פערים`} (${f.ils(p.agorot ?? 0)})`,
      linkPending: (p: Params) => `לשייך ${p.count === 1 ? 'חשבונית ממתינה אחת' : `${p.count} חשבוניות ממתינות`} להזמנה`,
      finishCounts: (p: Params) => `לסיים ספירת סחורה ${p.count === 1 ? 'לחשבונית אחת שמחכה' : `ל־${p.count} חשבוניות שמחכות`}`,
      answerQuestions: (p: Params) => `לענות על "זה אותו מוצר?" — ${p.count === 1 ? 'חשבונית אחת מחכה' : `${p.count} חשבוניות מחכות`} לשאלה`,
      talkToSupplier: (p: Params, f: Fmt, share = true) => `לשוחח עם ${p.supplier}${share ? ` — דליפה של ${f.pct(Number(p.pct))} מהרכש` : ''}`,
      allClear: () => 'אין משימות פתוחות — כל הכבוד',
    },
  },
  en: {
    title: 'Monthly report',
    oneNumber: (amount: string, pct: string | null) => `${amount} leaked last month${pct ? ` · ${pct} of spend` : ''}`,
    leak: 'Leak',
    ofSpend: 'of spend',
    spend: 'Checked spend',
    caught: 'Caught before payment',
    claimed: 'Requested from suppliers',
    returned: 'Actually returned',
    outstanding: "Open credits (this month's invoices)",
    topSuppliers: 'Top 3 suppliers by leak',
    topSupplier: 'Top supplier by leak',
    topIssues: 'Top 3 issues',
    nextActions: 'Next actions',
    noLeak: 'No leak found this month',
    cta: 'Open the full report',
    closedOn: (date: string) => `The month's gaps closed on ${date}`,
    corrections: (count: number, amount: string) => `Corrections since the closing (${count}): ${amount}`,
    asOf: (date: string) => `Requested and returned as of ${date}`,
    action: {
      chaseOverdue: (p: Params, f: Fmt) => `Chase ${p.count === 1 ? '1 overdue credit request' : `${p.count} overdue credit requests`} (${f.ils(p.agorot ?? 0)})`,
      decideOpen: (p: Params, f: Fmt) => `Decide on ${p.count === 1 ? '1 open discrepancy' : `${p.count} open discrepancies`} (${f.ils(p.agorot ?? 0)})`,
      sendClaims: (p: Params, f: Fmt) => `Send ${p.count === 1 ? 'a credit request for 1 discrepancy' : `credit requests for ${p.count} discrepancies`} (${f.ils(p.agorot ?? 0)})`,
      linkPending: (p: Params) => `Link ${p.count === 1 ? '1 pending invoice to its order' : `${p.count} pending invoices to their orders`}`,
      finishCounts: (p: Params) => `Finish the delivery count for ${p.count === 1 ? '1 waiting invoice' : `${p.count} waiting invoices`}`,
      answerQuestions: (p: Params) => `Answer "Is this the same product?" — ${p.count === 1 ? '1 invoice is' : `${p.count} invoices are`} waiting for a question`,
      talkToSupplier: (p: Params, f: Fmt, share = true) => `Talk to ${p.supplierEn}${share ? ` — ${f.pct(Number(p.pct))} of spend leaked` : ''}`,
      allClear: () => 'Nothing open — well done',
    },
  },
} as const;

type Params = Record<string, string | number>;
interface Fmt {
  ils: (agorot: string | number) => string;
  pct: (r: number | null) => string;
}

export function reportCopy(locale: ReportLocale) {
  return COPY[locale];
}

export function reportFormatter(locale: ReportLocale): Fmt {
  return {
    ils: (a) => formatIlsAgorot(Number(a), { locale }),
    pct: (r) => formatPct(r, locale),
  };
}

export function monthLabel(month: string, locale: ReportLocale): string {
  const [y, m] = month.split('-').map(Number);
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'he-IL', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(y!, m! - 1, 15)));
}

export function supplierLabel(s: MonthlyReportSupplier, locale: ReportLocale): string {
  return locale === 'en' && s.nameEn ? s.nameEn : s.name;
}

/** `share: false` leaves the percent out (see showsReportPct). */
export function nextActionText(a: NextAction, locale: ReportLocale, share = true): string {
  const fn = COPY[locale].action[a.code] as (p: Params, f: Fmt, share?: boolean) => string;
  // The only words among an action's numbers are a supplier's name.
  const params = Object.fromEntries(Object.entries(a.params).map(([k, v]) => [k, typeof v === 'string' ? bidiName(v, locale) : v]));
  return fn(params, reportFormatter(locale), share);
}

/** The supplier's name in a line where its sum and share follow it. */
const supplierInLine = (s: MonthlyReportSupplier, locale: ReportLocale) => bidiName(supplierLabel(s, locale), locale);

/** Fewer checked invoices than this, and a percent says nothing (the web's `THIN_BASE_INVOICES`; a test holds them equal). */
export const REPORT_PCT_MIN_INVOICES = 5;

/**
 * Does the report quote a share of the purchases? The rule of the report's screen (`pctState`): never with nothing checked,
 * and never while few invoices were. A report closed before the count was kept stays as it was sent.
 */
export function showsReportPct(d: Pick<MonthlyReportData, 'spendAgorot' | 'leakPct' | 'checkedInvoiceCount'>): boolean {
  if (d.spendAgorot <= 0 || d.leakPct == null) return false;
  return d.checkedInvoiceCount == null || d.checkedInvoiceCount >= REPORT_PCT_MIN_INVOICES;
}

/** A change, with its sign: "+₪50" / "-₪50" (the same text as the negative amount, so both read alike in Hebrew). */
function formatIlsSigned(agorot: number, opts: { locale?: ReportLocale; maximumFractionDigits?: number } = {}): string {
  return agorot > 0 ? formatIlsAgorot(-agorot, opts).replace('-', '+') : formatIlsAgorot(agorot, opts);
}

/** dd.MM.yyyy, the restaurant's calendar day. */
function reportDay(iso: string): string {
  return localDateKeyInTz(new Date(iso), 'Asia/Jerusalem').split('-').reverse().join('.');
}

/** The lines a closed month adds to the e-mail, the WhatsApp text and the PDF; none while it is open. */
export function closedLines(d: MonthlyReportData, locale: ReportLocale): string[] {
  if (!d.closed) return [];
  const c = COPY[locale];
  return [
    `${c.closedOn(reportDay(d.closed.at))} · ${c.asOf(reportDay(d.generatedAt))}`,
    ...(d.closed.corrections > 0 ? [c.corrections(d.closed.corrections, formatIlsSigned(d.closed.correctionsAgorot, { locale }))] : []),
  ];
}

/* ───────────────────────────── renderers ───────────────────────────── */

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Email (he RTL / en LTR) through the shared brand frame (notifications/templates). */
export function monthlyReportEmail(
  data: MonthlyReportData,
  opts: { locale?: ReportLocale; reportUrl?: string } = {},
): RenderedEmail {
  const locale = opts.locale ?? 'he';
  const c = COPY[locale];
  const f = reportFormatter(locale);
  const align = locale === 'en' ? 'left' : 'right';
  const opp = locale === 'en' ? 'right' : 'left';
  const month = monthLabel(data.month, locale);
  const share = showsReportPct(data);
  const headline = c.oneNumber(f.ils(data.leakAgorot), share ? f.pct(data.leakPct) : null);
  const row = (label: string, value: string) =>
    `<tr><td style="padding:7px 0;border-bottom:1px solid ${C.line};color:${C.muted};font-size:14px;text-align:${align}">${esc(label)}</td>` +
    `<td style="padding:7px 0;border-bottom:1px solid ${C.line};font-size:15px;text-align:${opp};white-space:nowrap">${value}</td></tr>`;
  const list = (items: string[]) =>
    items.length
      ? `<ol style="margin:4px 0 10px;padding-${align}:20px">${items.map((i) => `<li style="margin:3px 0">${i}</li>`).join('')}</ol>`
      : `<p style="margin:4px 0 10px;color:${C.muted}">${esc(c.noLeak)}</p>`;
  const h2 = (t: string) => `<h2 style="margin:16px 0 4px;font-size:15px;font-weight:600;color:${C.ink};text-align:${align}">${esc(t)}</h2>`;

  const bodyHtml = `
    <p style="margin:0 0 8px;font-size:17px;font-weight:700">${ilsSpan(f.ils(data.leakAgorot))}${share ? ` · ${esc(f.pct(data.leakPct))} ${esc(c.ofSpend)}` : ''}</p>
    ${closedLines(data, locale).map((l) => `<p style="margin:0 0 4px;font-size:13px;color:${C.muted}">${esc(l)}</p>`).join('')}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0">
      ${row(c.spend, ilsSpan(f.ils(data.spendAgorot)))}
      ${SHOW_CAUGHT ? row(c.caught, ilsSpan(f.ils(data.caughtAgorot))) : ''}
      ${row(c.claimed, ilsSpan(f.ils(data.claimedAgorot)))}
      ${data.recoveryTracked === false ? '' : row(c.returned, ilsSpan(f.ils(data.returnedAgorot), data.returnedAgorot > 0 ? 'returned' : 'ink'))}
      ${data.recoveryTracked === false ? '' : row(c.outstanding, ilsSpan(f.ils(data.outstandingAgorot)))}
    </table>
    ${h2(c.topSuppliers)}
    ${list(data.topSuppliers.map((s) => `<strong>${esc(supplierInLine(s, locale))}</strong> — ${ilsSpan(f.ils(s.leakAgorot))}${share ? ` (${esc(f.pct(s.leakPct))})` : ''}`))}
    ${h2(c.topIssues)}
    ${list(data.topIssues.map((i) => `${esc(issueLabel(i.type, locale))} — ${ilsSpan(f.ils(i.amountAgorot))} · ${i.count}`))}
    ${h2(c.nextActions)}
    ${list(data.nextActions.map((a) => esc(nextActionText(a, locale, share))))}`;

  const html = renderEmail({
    locale,
    preview: headline,
    heading: `${c.title} · ${month}`,
    bodyHtml,
    cta: opts.reportUrl ? { label: c.cta, url: opts.reportUrl } : undefined,
  });

  const text = [
    `${c.title} · ${month} · ${data.restaurantName}`,
    '',
    headline,
    ...closedLines(data, locale),
    `${c.spend}: ${f.ils(data.spendAgorot)}`,
    ...(SHOW_CAUGHT ? [`${c.caught}: ${f.ils(data.caughtAgorot)}`] : []),
    `${c.claimed}: ${f.ils(data.claimedAgorot)}`,
    ...(data.recoveryTracked === false
      ? []
      : [`${c.returned}: ${f.ils(data.returnedAgorot)}`, `${c.outstanding}: ${f.ils(data.outstandingAgorot)}`]),
    '',
    `${c.topSuppliers}:`,
    ...data.topSuppliers.map((s, i) => `${i + 1}. ${supplierInLine(s, locale)} — ${f.ils(s.leakAgorot)}${share ? ` (${f.pct(s.leakPct)})` : ''}`),
    '',
    `${c.topIssues}:`,
    ...data.topIssues.map((x, i) => `${i + 1}. ${issueLabel(x.type, locale)} — ${f.ils(x.amountAgorot)}`),
    '',
    `${c.nextActions}:`,
    ...data.nextActions.map((a) => `• ${nextActionText(a, locale, share)}`),
    ...(opts.reportUrl ? ['', opts.reportUrl] : []),
  ].join('\n');

  return { subject: `${c.title} · ${month} — ${headline}`, html, text };
}

/** WhatsApp-length text (≤ 700 chars): the one number, money flow, top supplier, first action. */
export const WHATSAPP_MAX = 700;
export function monthlyReportWhatsApp(
  data: MonthlyReportData,
  opts: { locale?: ReportLocale; reportUrl?: string } = {},
): string {
  const locale = opts.locale ?? 'he';
  const c = COPY[locale];
  const f = reportFormatter(locale);
  const share = showsReportPct(data);
  const lines = [
    `*${c.title} · ${monthLabel(data.month, locale)}*`,
    c.oneNumber(f.ils(data.leakAgorot), share ? f.pct(data.leakPct) : null),
    ...closedLines(data, locale),
    (SHOW_CAUGHT ? `${c.caught}: ${f.ils(data.caughtAgorot)} · ` : '') +
      `${c.claimed}: ${f.ils(data.claimedAgorot)}` +
      (data.recoveryTracked === false ? '' : ` · ${c.returned}: ${f.ils(data.returnedAgorot)}`),
  ];
  const top = data.topSuppliers[0];
  if (top) lines.push(`${c.topSupplier}: ${supplierInLine(top, locale)} (${f.ils(top.leakAgorot)})`);
  const first = data.nextActions[0];
  if (first) lines.push(`➜ ${nextActionText(first, locale, share)}`);
  // Truncate the body, never the link (it goes last and must survive).
  const tail = opts.reportUrl ? `\n${opts.reportUrl}` : '';
  let text = lines.join('\n');
  const room = WHATSAPP_MAX - tail.length;
  if (text.length > room) text = `${text.slice(0, Math.max(0, room - 1))}…`;
  text += tail;
  return text;
}
