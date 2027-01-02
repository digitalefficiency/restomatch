import { confirmedCopySql } from '@restomatch/charts';
import { eq, inArray, restaurants, sql, suppliers, type Database } from '@restomatch/db';
import type { AgorotByBasis } from '../invoices/holding';
import { isNeverClaimable, vatBasisOf, type VatBasis } from '../lib/claims';
import { featureEnabled } from '../lib/features';
import { dayFormat } from '../lib/time';
import { discrepancyDecidableSql, INVOICE_PAST_INTAKE, statusInSql } from '../lifecycle/predicates';
import { deliveryNoteCoverage, readConsolidatedRaw } from '../match/consolidated';
import { consolidatedReads, type ConsolidatedReads } from '../match/consolidatedReads';
import { closedReceiptSql } from '../match/receiptTruth';
import { mailtoLink, waMeLink } from '../briefs/links';
import { calendarDaysBetween, chaseClockFrom } from '../recovery/overdue';
import { listClaims } from '../recovery/service';
import { ilsToAgorot } from '../reports/money';
import { monthOffsetOf, monthWindow } from '../routers/close';
import { receiptCountsSql } from '../receiving/walkInRules';
import type { AllocationStage } from '../vat/caseState';
import { vatAtRisk } from '../vat/vatAtRisk';

/**
 * AU-18 (catalogue A23) · what is missing for one restaurant and one Israel month, per supplier:
 * delivery notes nobody billed, invoices with no delivery note, invoices that need an allocation
 * number and have none, credits asked for that did not come back.
 *
 * "Missing" is not a loss and not a leak: nothing here enters a leak figure, each amount keeps its
 * own VAT basis and no two bases are added. Reads only.
 *
 * Which notes are billed: `match/consolidated.ts`, the month close's own rule, so both screens show
 * one number. (`ledger/coverage.ts` has a function of the same name that calls a note billed when an
 * invoice was checked against its ORDER only, which would hide it here: see missing-docs.test.ts.)
 */

const DEFAULT_TZ = 'Asia/Jerusalem';
/** As the month close: the last 24 months, never a future one. */
export const MAX_MONTHS_BACK = 24;
export const MISSING_DOCS_ID = 'A23';
/** Asked of the supplier and not finished. A `claimed` row has no letter yet, so the supplier owes no answer. */
const ASKED_STATUSES: ReadonlySet<string> = new Set(['letter_sent', 'acknowledged', 'disputed', 'credited']);

export interface MissingNote {
  grId: string;
  poId: string | null;
  number: string | null;
  poRef: string | null;
  /** YYYY-MM-DD in the restaurant's zone (every `day` here). */
  day: string;
  /** Received × order price, before VAT. */
  valueExclAgorot: number;
}
export interface InvoiceWithoutNote {
  invoiceId: string;
  invoiceNumber: string | null;
  /** Null when no date was read from the invoice. */
  day: string | null;
  totalInclAgorot: number;
}
export interface MissingAllocation {
  invoiceId: string;
  invoiceNumber: string | null;
  day: string;
  /** VAT only. */
  vatAgorot: number;
  stage: AllocationStage;
  requestedAt: string | null;
  daysLeft: number;
}
export interface OwedCredit {
  claimId: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  owedAgorot: number;
  basis: VatBasis;
  /** Whole days since it was asked. */
  days: number;
}
export interface CreditsOwed {
  count: number;
  owed: AgorotByBasis;
  oldestDays: number;
  claims: OwedCredit[];
}
export interface MissingDocsSupplier {
  supplierId: string | null;
  name: string | null;
  nameEn: string | null;
  openItems: number;
  notesWithoutInvoice: MissingNote[];
  invoicesWithoutNote: InvoiceWithoutNote[];
  missingAllocation: MissingAllocation[];
  creditsOwed: CreditsOwed | null;
}
export interface MissingDocsReport {
  /** 'YYYY-MM' on the restaurant's wall clock. */
  month: string;
  /** False while the month still runs. */
  closed: boolean;
  openItems: number;
  /** A part is null when the restaurant does not have it (its flag is off): unknown, never zero. */
  totals: {
    notes: { count: number; valueExclAgorot: number } | null;
    invoices: { count: number; totalInclAgorot: number };
    allocation: { count: number; vatAgorot: number } | null;
    credits: { count: number; owed: AgorotByBasis } | null;
  };
  /** Most open items first. */
  suppliers: MissingDocsSupplier[];
}

const noAgorot = (): AgorotByBasis => ({ excl: 0, incl: 0, vat: 0 });
const sum = <T>(rows: readonly T[], of: (row: T) => number) => rows.reduce((t, r) => t + of(r), 0);

const dayIn = (at: Date | string, tz: string): string => dayFormat(tz).format(new Date(at));

/** The calendar month before `now` on the wall clock of `tz`, 'YYYY-MM'. */
export function previousMonth(now: Date, tz: string): string {
  const [y, m] = dayIn(now, tz).split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** Is 'YYYY-MM' one the report can show (this month or one of the last 24)? */
export function monthInRange(month: string, tz: string, now: Date): boolean {
  const offset = monthOffsetOf(month, tz, now);
  return offset <= 0 && offset >= -MAX_MONTHS_BACK;
}

export async function missingDocsReport(db: Database, restaurantId: string, month: string, now: Date = new Date()): Promise<MissingDocsReport> {
  const [r] = await db
    .select({ tz: restaurants.timezone, settings: restaurants.settings })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  const tz = r?.tz ?? DEFAULT_TZ;
  const { start, end } = monthWindow(month, tz);
  const on = (key: 'supplierLedger' | 'vatAtRisk' | 'recovery') => featureEnabled(r?.settings, key);

  const notes = on('supplierLedger') ? await notesWithoutInvoice(db, restaurantId, start, end, tz) : null;
  const invoices = await invoicesWithoutNote(db, restaurantId, start, end, tz);
  const allocation = on('vatAtRisk') ? await missingAllocation(db, restaurantId, start, end, tz, now) : null;
  const credits = on('recovery') ? await creditsOwed(db, restaurantId, end, tz, now) : null;

  const bySupplier = new Map<string, MissingDocsSupplier>();
  const of = (supplierId: string | null): MissingDocsSupplier => {
    const key = supplierId ?? '';
    let s = bySupplier.get(key);
    if (!s) {
      s = { supplierId, name: null, nameEn: null, openItems: 0, notesWithoutInvoice: [], invoicesWithoutNote: [], missingAllocation: [], creditsOwed: null };
      bySupplier.set(key, s);
    }
    return s;
  };
  for (const { supplierId, ...row } of notes ?? []) of(supplierId).notesWithoutInvoice.push(row);
  for (const { supplierId, ...row } of invoices) of(supplierId).invoicesWithoutNote.push(row);
  for (const { supplierId, ...row } of allocation ?? []) of(supplierId).missingAllocation.push(row);
  for (const { supplierId, ...row } of credits ?? []) {
    const s = of(supplierId);
    const owed = (s.creditsOwed ??= { count: 0, owed: noAgorot(), oldestDays: 0, claims: [] });
    owed.claims.push(row);
    owed.count += 1;
    owed.owed[row.basis] += row.owedAgorot;
    owed.oldestDays = Math.max(owed.oldestDays, row.days);
  }

  const ids = [...bySupplier.values()].flatMap((s) => (s.supplierId ? [s.supplierId] : []));
  const names = ids.length
    ? await db
        .select({ id: suppliers.id, name: suppliers.name, nameEn: suppliers.nameEn })
        .from(suppliers)
        .where(sql`${eq(suppliers.restaurantId, restaurantId)} AND ${inArray(suppliers.id, ids)}`)
    : [];
  const nameOf = new Map(names.map((n) => [n.id, n]));
  const list = [...bySupplier.values()].map((s) => {
    const n = s.supplierId ? nameOf.get(s.supplierId) : undefined;
    return {
      ...s,
      name: n?.name ?? null,
      nameEn: n?.nameEn ?? null,
      openItems: s.notesWithoutInvoice.length + s.invoicesWithoutNote.length + s.missingAllocation.length + (s.creditsOwed?.count ?? 0),
    };
  });
  list.sort(
    (a, b) =>
      b.openItems - a.openItems ||
      (a.name ?? '\uffff').localeCompare(b.name ?? '\uffff', 'he') ||
      (a.supplierId ?? '').localeCompare(b.supplierId ?? ''),
  );

  const owedTotal = noAgorot();
  for (const c of credits ?? []) owedTotal[c.basis] += c.owedAgorot;
  return {
    month,
    closed: now.getTime() >= end.getTime(),
    openItems: sum(list, (s) => s.openItems),
    totals: {
      notes: notes && { count: notes.length, valueExclAgorot: sum(notes, (n) => n.valueExclAgorot) },
      invoices: { count: invoices.length, totalInclAgorot: sum(invoices, (i) => i.totalInclAgorot) },
      allocation: allocation && { count: allocation.length, vatAgorot: sum(allocation, (a) => a.vatAgorot) },
      credits: credits && { count: credits.length, owed: owedTotal },
    },
    suppliers: list,
  };
}

type OfSupplier<T> = T & { supplierId: string | null };

/** The close's own list (`routers/close.ts` uncoveredNotes), with its rows. The parity test holds the two together. */
async function notesWithoutInvoice(db: Database, rid: string, start: Date, end: Date, tz: string): Promise<Array<OfSupplier<MissingNote>>> {
  const ids = (await db.execute(sql`
    SELECT DISTINCT po.supplier_id AS id
    FROM goods_receipts gr
    JOIN purchase_orders po ON po.id = gr.po_id AND po.restaurant_id = ${rid}::uuid
    WHERE gr.restaurant_id = ${rid}::uuid
      AND gr.received_at >= ${start.toISOString()}::timestamptz
      AND gr.received_at < ${end.toISOString()}::timestamptz
      AND po.supplier_id IS NOT NULL AND ${receiptCountsSql('po')}
  `)) as unknown as Array<{ id: string }>;
  const reads = consolidatedReads(db, rid);
  const rows = await Promise.all(ids.map(({ id }) => notesWithoutInvoiceOf(db, rid, id, start, end, tz, reads)));
  return rows.flat().sort(byDayThenReceipt);
}
const byDayThenReceipt = (a: MissingNote, b: MissingNote) => a.day.localeCompare(b.day) || a.grId.localeCompare(b.grId);

async function notesWithoutInvoiceOf(
  db: Database,
  rid: string,
  supplierId: string,
  start: Date,
  end: Date,
  tz: string,
  reads?: ConsolidatedReads,
): Promise<Array<OfSupplier<MissingNote>>> {
  return (await deliveryNoteCoverage(db, rid, supplierId, start, end, reads))
    .filter((n) => n.state === 'not_invoiced')
    .map((n) => ({
      supplierId,
      grId: n.grId,
      poId: n.poId,
      number: n.number,
      poRef: n.poRef,
      day: dayIn(n.receivedAt, tz),
      valueExclAgorot: ilsToAgorot(n.receivedValueIls),
    }));
}

/**
 * Checked invoices of the month whose latest check found no delivery note: an arrival nobody ordered
 * that nobody decided yet, or an order nobody received. Not a consolidated invoice (it covers many
 * notes), not a copy of another invoice, not a page that is counted inside another one.
 * A line missing on an invoice (MISSING_ON_INVOICE) is a line, not a document, and is not here.
 */
async function invoicesWithoutNote(db: Database, rid: string, start: Date, end: Date, tz: string): Promise<Array<OfSupplier<InvoiceWithoutNote>>> {
  const rows = (await db.execute(sql`
    SELECT i.id, i.invoice_number, i.supplier_id, i.invoice_date, i.total_incl_vat::float8 AS total, i.ocr_payload AS payload
    FROM invoices i
    JOIN LATERAL (
      SELECT mr.id, mr.po_id, mr.gr_id FROM match_runs mr
      WHERE mr.invoice_id = i.id AND mr.restaurant_id = i.restaurant_id
      ORDER BY mr.run_at DESC LIMIT 1
    ) mr ON true
    WHERE i.restaurant_id = ${rid}::uuid
      AND ${statusInSql(sql`i.status`, INVOICE_PAST_INTAKE)}
      AND COALESCE(i.invoice_date, i.created_at) >= ${start.toISOString()}::timestamptz
      AND COALESCE(i.invoice_date, i.created_at) < ${end.toISOString()}::timestamptz
      AND i.total_incl_vat > 0
      AND mr.gr_id IS NULL
      AND CASE WHEN mr.po_id IS NULL
        THEN EXISTS (
          SELECT 1 FROM discrepancies d
          WHERE d.match_run_id = mr.id AND d.restaurant_id = i.restaurant_id
            AND d.type = 'UNORDERED_ARRIVAL' AND ${discrepancyDecidableSql(sql`d.resolution_status`)})
        ELSE NOT EXISTS (
          SELECT 1 FROM goods_receipts gr
          WHERE gr.po_id = mr.po_id AND gr.restaurant_id = i.restaurant_id AND ${closedReceiptSql('gr')})
        END
      AND NOT ${confirmedCopySql('i')}
      AND NOT EXISTS (
        SELECT 1 FROM discrepancies d
        WHERE d.match_run_id = mr.id AND d.restaurant_id = i.restaurant_id
          AND d.type = 'DUPLICATE_INVOICE' AND d.resolution_status <> 'rejected')
      AND NOT EXISTS (
        SELECT 1 FROM invoices c
        WHERE c.restaurant_id = i.restaurant_id
          AND c.id::text = i.ocr_payload -> 'raw' -> 'paidWith' ->> 'invoiceId'
          AND NOT COALESCE((c.ocr_payload -> 'raw') ? 'paidWith', false))
    ORDER BY COALESCE(i.invoice_date, i.created_at), i.id
  `)) as unknown as Array<{
    id: string;
    invoice_number: string | null;
    supplier_id: string | null;
    invoice_date: string | Date | null;
    total: number;
    payload: unknown;
  }>;
  return rows
    .filter((i) => readConsolidatedRaw(i.payload) === null)
    .map((i) => ({
      supplierId: i.supplier_id,
      invoiceId: i.id,
      invoiceNumber: i.invoice_number,
      day: i.invoice_date ? dayIn(i.invoice_date, tz) : null,
      totalInclAgorot: ilsToAgorot(Number(i.total)),
    }));
}

/** `vatAtRisk()` for the month's days: the one rule for which invoice needs a number. */
async function missingAllocation(db: Database, rid: string, start: Date, end: Date, tz: string, now: Date, supplierId?: string): Promise<Array<OfSupplier<MissingAllocation>>> {
  const res = await vatAtRisk(db, rid, 'all', { now, supplierId, from: dayIn(start, tz), to: dayIn(new Date(end.getTime() - 1), tz) });
  return res.rows
    .map((v) => ({
      supplierId: v.supplierId,
      invoiceId: v.invoiceId,
      invoiceNumber: v.invoiceNumber,
      day: v.invoiceDate,
      vatAgorot: ilsToAgorot(v.vatAtRisk),
      stage: v.stage,
      requestedAt: v.requestedAt,
      daysLeft: v.daysLeft,
    }))
    .sort((a, b) => a.day.localeCompare(b.day) || a.invoiceId.localeCompare(b.invoiceId));
}

/** Credits asked for by the month's end and still open now, oldest first. Never an undecided gap. */
async function creditsOwed(db: Database, rid: string, end: Date, tz: string, now: Date): Promise<Array<OfSupplier<OwedCredit>>> {
  const claims = await listClaims(db, rid, { now, limit: null });
  return claims
    .filter(
      (c) =>
        ASKED_STATUSES.has(c.status) &&
        c.outstandingAgorot > 0 &&
        !isNeverClaimable(c.discrepancyType) &&
        new Date(chaseClockFrom(c)).getTime() < end.getTime(),
    )
    .map((c) => ({
      supplierId: c.supplierId,
      claimId: c.id,
      invoiceId: c.invoiceId,
      invoiceNumber: c.invoiceNumber,
      owedAgorot: c.outstandingAgorot,
      basis: vatBasisOf(c.discrepancyType),
      days: calendarDaysBetween(chaseClockFrom(c), now.toISOString(), tz),
    }))
    .sort((a, b) => b.days - a.days || a.claimId.localeCompare(b.claimId));
}

export interface MissingDocsDraft {
  supplierId: string;
  /** Hebrew, whatever the screen's language: it goes to an Israeli supplier. '' when there is nothing to ask. */
  text: string;
  /** Open the person's OWN WhatsApp or mail with the text filled in. The server sends nothing. */
  waHref: string | null;
  mailtoHref: string | null;
}

export const dayText = (day: string) => day.split('-').reverse().join('.');
/** '2026-11' → '11/2026' */
export const monthText = (month: string) => month.split('-').reverse().join('/');

/** What to ask one supplier for this month; null when the supplier is not this restaurant's. */
export async function missingDocsSupplierDraft(
  db: Database,
  restaurantId: string,
  supplierId: string,
  month: string,
  now: Date = new Date(),
): Promise<MissingDocsDraft | null> {
  const [s] = await db
    .select({ id: suppliers.id, name: suppliers.name, email: suppliers.contactEmail, whatsapp: suppliers.contactWhatsapp, restaurant: restaurants.name, tz: restaurants.timezone, settings: restaurants.settings })
    .from(suppliers)
    .innerJoin(restaurants, eq(restaurants.id, suppliers.restaurantId))
    .where(sql`${eq(suppliers.id, supplierId)} AND ${eq(suppliers.restaurantId, restaurantId)}`)
    .limit(1);
  if (!s) return null;
  // The report's own rows, read for this supplier alone.
  const tz = s.tz ?? DEFAULT_TZ;
  const { start, end } = monthWindow(month, tz);
  const notes = featureEnabled(s.settings, 'supplierLedger') ? (await notesWithoutInvoiceOf(db, restaurantId, s.id, start, end, tz)).sort(byDayThenReceipt) : [];
  // A corrected invoice helps only while its VAT can still be deducted.
  const numbers = featureEnabled(s.settings, 'vatAtRisk') ? (await missingAllocation(db, restaurantId, start, end, tz, now, s.id)).filter((a) => a.daysLeft >= 0) : [];
  if (notes.length + numbers.length === 0) return { supplierId, text: '', waHref: null, mailtoHref: null };

  const parts: string[] = [`שלום ${s.name},`, '', `אנחנו סוגרים את חודש ${monthText(month)} ונשמח לעזרתכם.`];
  if (notes.length > 0) {
    parts.push(
      '',
      notes.length === 1 ? 'לתעודת המשלוח הזו עוד לא הגיעה חשבונית:' : 'לתעודות המשלוח האלה עוד לא הגיעה חשבונית:',
      ...notes.map((n) => `• תעודה ${n.number ? `${n.number} ` : ''}מיום ${dayText(n.day)}${!n.number && n.poRef ? ` (הזמנה ${n.poRef})` : ''}`),
      'נשמח לקבל חשבונית, או חשבונית מרכזת.',
    );
  }
  if (numbers.length > 0) {
    parts.push(
      '',
      numbers.length === 1 ? 'החשבונית הזו הגיעה בלי מספר הקצאה תקין:' : 'החשבוניות האלה הגיעו בלי מספר הקצאה תקין:',
      ...numbers.map((a) => `• חשבונית ${a.invoiceNumber ? `${a.invoiceNumber} ` : ''}מיום ${dayText(a.day)}`),
      numbers.length === 1 ? 'נשמח לקבל חשבונית מתוקנת עם מספר הקצאה.' : 'נשמח לקבל חשבוניות מתוקנות עם מספר הקצאה.',
    );
  }
  parts.push('', 'תודה רבה,', s.restaurant);
  const text = parts.join('\n');
  return {
    supplierId,
    text,
    waHref: waMeLink(s.whatsapp, text),
    mailtoHref: mailtoLink(s.email, `מסמכים חסרים לחודש ${monthText(month)} · ${s.restaurant}`, text),
  };
}
