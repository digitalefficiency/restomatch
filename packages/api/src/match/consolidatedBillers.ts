import { and, auditLog, desc, eq, inArray, invoiceLines, invoices, isNull, matchRuns, ne, or, sql, type Database } from '@restomatch/db';
import { addCalendarDaysInTz } from '../lib/time';
import { scanOwnerReceipt } from '../receiving/matchTriggers';
import { normalizeInvoiceNumber, readChargeLineIds } from './buildMatchInput';
import {
  INVOICE_PAYLOAD,
  NUMBER_MATCH_DAYS,
  ROUNDING_AGOROT,
  billingCalendar,
  datedAround,
  isVoid,
  listedNumbersIn,
  loadDeliveryNotes,
  periodsNear,
  readConsolidatedRaw,
  type ConsolidatedContext,
  type DeliveryNoteData,
  type OtherInvoice,
} from './consolidated';
import { noteValueAgorot } from './consolidatedPropose';
import { deliveryNoteNumbersIn } from './receiptTruth';

/**
 * AU-09 · who else asks for the money of a delivery note. For a person's check only: today's comparison
 * and its `alreadyBilledOn` read none of this. Wider than they are on purpose: a disputed invoice counts
 * (the supplier still asks), and which of the two was read in first does not matter.
 */
export interface OtherBills {
  /** By note id: the other invoice that bills it. */
  byNote: ReadonlyMap<string, OtherInvoice>;
  /** Another invoice with the same number, however it is written. */
  sameNumber: OtherInvoice | null;
  /** Other month invoices of the same month, whose notes nobody knows: none of them add up to what it bills. */
  sameMonth: OtherInvoice[];
}

/** The checks that stand: invoice id → the notes it was checked against. */
export async function standingChecks(db: Database, restaurantId: string, invoiceIds: readonly string[]): Promise<Map<string, string[]>> {
  if (invoiceIds.length === 0) return new Map();
  const rows = await db
    .selectDistinctOn([auditLog.entityId], { invoiceId: auditLog.entityId, action: auditLog.action, after: auditLog.after })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.restaurantId, restaurantId),
        eq(auditLog.entityType, 'invoice'),
        inArray(auditLog.entityId, [...invoiceIds]),
        inArray(auditLog.action, ['consolidated.set_chosen', 'consolidated.set_undone']),
      ),
    )
    .orderBy(auditLog.entityId, desc(auditLog.at), desc(auditLog.id));
  return new Map(rows.filter((r) => r.action === 'consolidated.set_chosen').map((r) => [r.invoiceId!, (r.after as { grIds: string[] }).grIds]));
}

const COLUMNS = {
  id: invoices.id,
  number: invoices.invoiceNumber,
  source: invoices.source,
  invoiceDate: invoices.invoiceDate,
  createdAt: invoices.createdAt,
  subtotal: invoices.totalExclVat,
  payload: INVOICE_PAYLOAD,
};
/** A line that may name a note: what `deliveryNoteNumbersIn` reads starts with one of these. */
const NAMES_A_NOTE = `ת\\s*[.״"׳'']|תע[׳''.]|תעוד|משלוח|dn|d\\.\\s*n|delivery`;

export async function loadOtherBills(
  db: Database,
  restaurantId: string,
  ctx: ConsolidatedContext,
  checks: ReadonlyMap<string, readonly string[]>,
): Promise<OtherBills> {
  const notes = [...new Map(ctx.windows.flatMap((w) => w.notes).map((n) => [n.grId, n])).values()];
  const grIds = notes.map((n) => n.grId);
  const poIds = [...new Set(notes.flatMap((n) => (n.poId ? [n.poId] : [])))];

  const runs =
    notes.length === 0
      ? []
      : await db
          .selectDistinct({ invoiceId: matchRuns.invoiceId, grId: matchRuns.grId, poId: matchRuns.poId })
          .from(matchRuns)
          .where(
            and(
              eq(matchRuns.restaurantId, restaurantId),
              ne(matchRuns.invoiceId, ctx.invoiceId),
              // A run on the order with no receipt was made before the goods came: these are its goods.
              or(inArray(matchRuns.grId, grIds), ...(poIds.length > 0 ? [and(isNull(matchRuns.grId), inArray(matchRuns.poId, poIds))] : [])),
            ),
          );
  const runIds = [...new Set(runs.map((r) => r.invoiceId!))];
  const rows = await db
    .select(COLUMNS)
    .from(invoices)
    .where(and(eq(invoices.restaurantId, restaurantId), or(and(eq(invoices.supplierId, ctx.supplierId), or(eq(invoices.id, ctx.invoiceId), datedAround(ctx.windows))), ...(runIds.length > 0 ? [inArray(invoices.id, runIds)] : []))))
    .orderBy(invoices.createdAt, invoices.id);

  // The pages of one document (`raw.paidWith`: the page it is paid with) are not another invoice.
  const documentOf = (r: (typeof rows)[number]) => {
    const w = (r.payload?.raw.paidWith as { invoiceId?: unknown } | null | undefined)?.invoiceId;
    return typeof w === 'string' ? w : r.id;
  };
  const calendar = billingCalendar(ctx.timeZone);
  const mine = rows.find((r) => r.id === ctx.invoiceId);
  const others = rows
    .filter((r) => r.id !== ctx.invoiceId && !isVoid(r.payload?.raw ?? {}) && !(mine && documentOf(r) === documentOf(mine)))
    .map((r) => {
      const raw = readConsolidatedRaw(r.payload);
      const at = r.invoiceDate ?? r.createdAt;
      return { ...r, raw, at, period: calendar.periodOf(at, raw), ref: { invoiceId: r.id, invoiceNumber: r.number } };
    });

  // Its lines: those that may name a note, and every line of an invoice with a run on one.
  const all = ctx.windows.map((w) => [w.start, w.end]).flat().map((d) => d.getTime());
  const around = { start: addCalendarDaysInTz(new Date(Math.min(...all)), -NUMBER_MATCH_DAYS, ctx.timeZone), end: addCalendarDaysInTz(new Date(Math.max(...all)), NUMBER_MATCH_DAYS, ctx.timeZone) };
  const near = others.filter((o) => periodsNear(o.period, around)).map((o) => o.id);
  const lines =
    near.length + runIds.length === 0
      ? []
      : await db
          .select({ id: invoiceLines.id, invoiceId: invoiceLines.invoiceId, d: invoiceLines.rawDescription, dEn: invoiceLines.rawDescriptionEn, productId: invoiceLines.productId })
          .from(invoiceLines)
          // The ids are this restaurant's own invoices, read above.
          .where(
            or(
              ...(near.length > 0 ? [and(inArray(invoiceLines.invoiceId, near), sql`(${invoiceLines.rawDescription} ~* ${NAMES_A_NOTE} OR ${invoiceLines.rawDescriptionEn} ~* ${NAMES_A_NOTE})`)] : []),
              ...(others.some((o) => runIds.includes(o.id)) ? [inArray(invoiceLines.invoiceId, others.filter((o) => runIds.includes(o.id)).map((o) => o.id))] : []),
            ),
          );
  const linesOf = new Map<string, typeof lines>();
  for (const l of lines) linesOf.set(l.invoiceId, [...(linesOf.get(l.invoiceId) ?? []), l]);

  const byNote = new Map<string, OtherInvoice>();
  const month = mine && calendar.monthOf(mine.invoiceDate ?? mine.createdAt, readConsolidatedRaw(mine.payload));
  const ofMonth: Array<MonthInvoice> = [];
  for (const o of others) {
    const own = linesOf.get(o.id) ?? [];
    const named = own.flatMap((l) => [deliveryNoteNumbersIn(l.d), deliveryNoteNumbersIn(l.dEn)]);
    const listed = listedNumbersIn(o.payload);
    const numbers = new Set([...listed, ...named.flatMap((x) => x.numbers)]);
    const ranges = named.flatMap((x) => x.ranges);
    const scannedOn = scanOwnerReceipt(o.payload, o.source);
    const checked = checks.get(o.id);
    const charges = readChargeLineIds(o.payload);
    const goods = own.filter((l) => !charges.has(l.id)).map((l) => l.productId);
    for (const n of notes) {
      if (byNote.has(n.grId)) continue;
      const says =
        n.number != null &&
        (numbers.has(n.number) || ranges.some(([a, b]) => Number(n.number) >= a && Number(n.number) <= b)) &&
        periodsNear(o.period, { start: n.receivedAt, end: n.receivedAt });
      const ran = runs.some((r) => r.invoiceId === o.id && (r.grId === n.grId || (r.grId == null && r.poId === n.poId))) && !otherGoods(goods, n);
      if (says || ran || scannedOn === n.grId || checked?.includes(n.grId)) byNote.set(n.grId, o.ref);
    }
    const its = o.raw && month ? calendar.monthOf(o.at, o.raw) : null;
    if (its && its.start < month!.end && month!.start < its.end) {
      ofMonth.push({ ref: o.ref, period: o.period, subtotalAgorot: o.subtotal == null ? null : Math.round(Number(o.subtotal) * 100), numbers: [...numbers, ...ranges.flatMap(numbersIn)], checked: checked ?? [] });
    }
  }

  const number = normalizeInvoiceNumber(mine?.number);
  return { byNote, sameMonth: await unknownOf(db, restaurantId, ctx, ofMonth), sameNumber: (number && others.find((o) => normalizeInvoiceNumber(o.number) === number)?.ref) || null };
}

interface MonthInvoice {
  ref: OtherInvoice;
  period: { start: Date; end: Date };
  subtotalAgorot: number | null;
  numbers: string[];
  checked: readonly string[];
}
/** "9001–9005": a longer range is no list of notes. */
const numbersIn = ([a, b]: readonly [number, number]) => (b - a > 200 ? [] : Array.from({ length: b - a + 1 }, (_, i) => String(a + i)));

/** Of these month invoices, those whose notes are not known: what they name, list or were checked against does not come to their sum. */
async function unknownOf(db: Database, restaurantId: string, ctx: ConsolidatedContext, ofMonth: readonly MonthInvoice[]): Promise<OtherInvoice[]> {
  const grIds = ofMonth.flatMap((o) => o.checked);
  const numbers = [...new Set(ofMonth.flatMap((o) => o.numbers))];
  if (grIds.length + numbers.length === 0) return ofMonth.map((o) => o.ref);
  const slack = NUMBER_MATCH_DAYS * 86_400_000;
  const notes = await loadDeliveryNotes(db, restaurantId, ctx.supplierId, {
    numbers,
    grIds,
    from: new Date(Math.min(...ofMonth.map((o) => o.period.start.getTime())) - slack),
    to: new Date(Math.max(...ofMonth.map((o) => o.period.end.getTime())) + slack),
  });
  // At the prices of the orders too: a contract below them does not make it bill other notes.
  const atOrders = (n: DeliveryNoteData) => ({ lines: n.lines.map((l) => (l.orderPrice === undefined ? l : { ...l, poPrice: l.orderPrice })) });
  const comesTo = (o: MonthInvoice, its: readonly DeliveryNoteData[]) =>
    its.length > 0 &&
    o.subtotalAgorot != null &&
    [its, its.map(atOrders)].some((at) => Math.abs(o.subtotalAgorot! - at.reduce((t, n) => t + noteValueAgorot(n), 0)) <= ROUNDING_AGOROT);
  return ofMonth
    .filter(
      (o) =>
        !comesTo(o, notes.filter((n) => o.checked.includes(n.grId))) &&
        !comesTo(o, notes.filter((n) => n.number != null && o.numbers.includes(n.number) && periodsNear(o.period, { start: n.receivedAt, end: n.receivedAt }))),
    )
    .map((o) => o.ref);
}

/** An invoice paired to the note's order bills something else: every product of both is known, and none is shared. */
function otherGoods(products: ReadonlyArray<string | null>, n: DeliveryNoteData): boolean {
  const received = n.lines.map((l) => l.productId);
  if (products.length === 0 || received.length === 0 || products.includes(null) || received.includes(null)) return false;
  return !products.some((p) => received.includes(p));
}
