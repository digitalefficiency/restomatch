import { addCalendarDaysInTz } from '../lib/time';
import { scanOwnerReceipt } from '../receiving/matchTriggers';
import { normalizeInvoiceNumber, readChargeLineIds } from './buildMatchInput';
import {
  NUMBER_MATCH_DAYS,
  ROUNDING_AGOROT,
  isVoid,
  listedNumbersIn,
  periodsNear,
  readConsolidatedRaw,
  type ConsolidatedContext,
  type DeliveryNoteData,
  type OtherInvoice,
} from './consolidated';
import { noteValueAgorot } from './consolidatedPropose';
import { datedAround, type ConsolidatedReads } from './consolidatedReads';
import { lower } from './matchReads';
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
export async function standingChecks(reads: ConsolidatedReads, invoiceIds: readonly string[]): Promise<Map<string, string[]>> {
  const last = await Promise.all(invoiceIds.map((id) => reads.lastCheck(id)));
  return new Map(last.flatMap((r) => (r?.action === 'consolidated.set_chosen' ? [[r.invoiceId!, (r.after as { grIds: string[] }).grIds] as const] : [])));
}

export async function loadOtherBills(reads: ConsolidatedReads, ctx: ConsolidatedContext, checks: ReadonlyMap<string, readonly string[]>): Promise<OtherBills> {
  const notes = [...new Map(ctx.windows.flatMap((w) => w.notes).map((n) => [n.grId, n])).values()];
  const poIds = [...new Set(notes.flatMap((n) => (n.poId ? [n.poId] : [])))];

  // A run on the order with no receipt was made before the goods came: these are its goods.
  const runs = notes.length === 0 ? [] : (await reads.runsOn({ grIds: notes.map((n) => n.grId), poIds })).filter((r) => r.invoiceId != null && r.invoiceId !== lower(ctx.invoiceId));
  const runIds = [...new Set(runs.map((r) => r.invoiceId!))];
  const rows = await reads.invoicesAround({ invoiceId: ctx.invoiceId, supplierId: ctx.supplierId, around: datedAround(ctx.windows), ids: runIds });

  // The pages of one document (`raw.paidWith`: the page it is paid with) are not another invoice.
  const documentOf = (r: (typeof rows)[number]) => {
    const w = (r.payload?.raw.paidWith as { invoiceId?: unknown } | null | undefined)?.invoiceId;
    return typeof w === 'string' ? w : r.id;
  };
  const calendar = reads.calendar(ctx.timeZone);
  const mine = rows.find((r) => r.id === ctx.invoiceId);
  const others = rows
    // A held delivery note, photographed on the receipt, asks for no money.
    .filter((r) => r.id !== ctx.invoiceId && !isVoid(r.payload?.raw ?? {}) && !(r.status === 'parsed' && r.payload?.raw.kind === 'delivery_note') && !(mine && documentOf(r) === documentOf(mine)))
    .map((r) => {
      const raw = readConsolidatedRaw(r.payload);
      const at = r.invoiceDate ?? r.createdAt;
      return { ...r, raw, at, period: calendar.periodOf(at, raw), ref: { invoiceId: r.id, invoiceNumber: r.number } };
    });

  // Its lines: those that may name a note, and every line of an invoice with a run on one.
  const all = ctx.windows.map((w) => [w.start, w.end]).flat().map((d) => d.getTime());
  const around = { start: addCalendarDaysInTz(new Date(Math.min(...all)), -NUMBER_MATCH_DAYS, ctx.timeZone), end: addCalendarDaysInTz(new Date(Math.max(...all)), NUMBER_MATCH_DAYS, ctx.timeZone) };
  const asked = others.flatMap((o) => (runIds.includes(o.id) ? [{ invoiceId: o.id, all: true }] : periodsNear(o.period, around) ? [{ invoiceId: o.id, all: false }] : []));
  const linesOf = new Map(await Promise.all(asked.map(async (k) => [k.invoiceId, await reads.linesNamingNotes(k)] as const)));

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
  return { byNote, sameMonth: await unknownOf(reads, ctx, ofMonth), sameNumber: (number && others.find((o) => normalizeInvoiceNumber(o.number) === number)?.ref) || null };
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
async function unknownOf(reads: ConsolidatedReads, ctx: ConsolidatedContext, ofMonth: readonly MonthInvoice[]): Promise<OtherInvoice[]> {
  const grIds = ofMonth.flatMap((o) => o.checked);
  const numbers = [...new Set(ofMonth.flatMap((o) => o.numbers))];
  if (grIds.length + numbers.length === 0) return ofMonth.map((o) => o.ref);
  const slack = NUMBER_MATCH_DAYS * 86_400_000;
  const notes = await reads.deliveryNotes({
    supplierId: ctx.supplierId,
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
