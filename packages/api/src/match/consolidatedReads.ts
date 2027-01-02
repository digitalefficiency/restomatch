import { and, asc, auditLog, desc, eq, goodsReceipts, grLines, inArray, invoiceLines, invoices, isNull, matchRuns, or, poLines, products, purchaseOrders, sql, type Database } from '@restomatch/db';
import { chargeKeyCovers } from '../catalog/linkQuestions';
import { contractPricesByDelivery } from '../contracts/load';
import { batches, groupBy, idIn, unique } from '../lib/batch';
import { billingCalendar, type DeliveryNoteData, type DeliveryNoteLineData } from './consolidated';
import { finerThanMs, lower, matchReads } from './matchReads';
import { closedReceiptSql, countedLineSql, deliveryNoteNumberSql } from './receiptTruth';
import { receiptCountsSql } from '../receiving/walkInRules';

/**
 * What a consolidated invoice is compared with: the supplier's delivery notes, its other invoices, the
 * checks people made. One query of each kind for all the invoices (or suppliers) read side by side
 * (`lib/batch.ts`): a query reads the supplier's rows once, and each question takes its own of them here.
 */
export type ConsolidatedReads = ReturnType<typeof consolidatedReads>;

/** From `from` to `to`; whether `to` itself counts is said where it is used. */
interface Span {
  from: Date;
  to: Date;
}

/** The delivery-note number on a goods receipt (`ת.מ. <n>` in its notes), normalised (receiptTruth). */
const noteNumberSql = sql<string | null>`${deliveryNoteNumberSql(goodsReceipts.notes)}`;

/** What of a payload is read of the supplier's other invoices, without the whole text of the scan. */
const INVOICE_PAYLOAD = sql<{ raw: Record<string, unknown>; chargeLineIds?: unknown } | null>`jsonb_build_object(
  'chargeLineIds', ${invoices.ocrPayload} -> 'chargeLineIds',
  'raw', (SELECT jsonb_object_agg(k, p.raw -> k)
            FROM (SELECT ${invoices.ocrPayload} -> 'raw' AS raw OFFSET 0) p, unnest(ARRAY['kind','periodStart','periodEnd','deliveryNotes','duplicateOf','supersededBy','credited','paidWith','scanGrId','heldForReceipts']) k))`;

/** Invoices dated (or, with no date, read in) further than this from what an invoice bills say nothing about it. */
const OTHER_INVOICE_DAYS = 100;
export function datedAround(periods: ReadonlyArray<{ start: Date; end: Date }>): Span {
  const day = 86_400_000;
  return {
    from: new Date(Math.min(...periods.map((p) => p.start.getTime())) - OTHER_INVOICE_DAYS * day),
    to: new Date(Math.max(...periods.map((p) => p.end.getTime())) + OTHER_INVOICE_DAYS * day),
  };
}
const DATED = sql`COALESCE(${invoices.invoiceDate}, ${invoices.createdAt})`;
const DATED_IN = (s: Span) => sql`${DATED} BETWEEN ${s.from.toISOString()}::timestamptz AND ${s.to.toISOString()}::timestamptz`;
/** `DATED_IN` of a row read with `finerThanMs(DATED)`. Both ends count. */
const datedIn = (r: { invoiceDate: Date | null; createdAt: Date; finer: boolean }, s: Span) => {
  const at = (r.invoiceDate ?? r.createdAt).getTime();
  return at >= s.from.getTime() && (at < s.to.getTime() || (at === s.to.getTime() && !r.finer));
};
const spanOf = (spans: readonly Span[]): Span => ({
  from: new Date(Math.min(...spans.map((s) => s.from.getTime()))),
  to: new Date(Math.max(...spans.map((s) => s.to.getTime()))),
});

/** A supplier's receipts received in [from, to): with `numbers`, those that carry one of them or have one of these ids. */
interface ReceiptsKey extends Span {
  supplierId: string;
  numbers?: readonly string[];
  grIds?: readonly string[];
}
/** The receipts of all the keys: each supplier's over all it was asked for, by number and by time apart. Joined on `purchase_orders`. */
function askedReceipts(keys: readonly ReceiptsKey[]) {
  const asked = [...groupBy(keys, (k) => `${k.supplierId} ${!k.numbers}`).values()].map((ks) => {
    const { from, to } = spanOf(ks);
    const numbers = ks[0]!.numbers && unique(ks.flatMap((k) => k.numbers!));
    return { s: ks[0]!.supplierId, a: from.toISOString(), b: to.toISOString(), n: numbers ?? null, g: unique(ks.flatMap((k) => k.grIds ?? [])) };
  });
  return sql`EXISTS (SELECT 1 FROM jsonb_to_recordset(${JSON.stringify(asked)}::text::jsonb) AS k(s uuid, a timestamptz, b timestamptz, n text[], g uuid[])
    WHERE k.s = ${purchaseOrders.supplierId} AND ${goodsReceipts.receivedAt} >= k.a AND ${goodsReceipts.receivedAt} < k.b
      AND (k.n IS NULL OR ${noteNumberSql} = ANY(k.n) OR ${goodsReceipts.id} = ANY(k.g)))`;
}
const isAsked = (k: ReceiptsKey) => {
  const [from, to, numbers, grIds] = [k.from.getTime(), k.to.getTime(), k.numbers && new Set(k.numbers), new Set(k.grIds ?? [])];
  return (r: { id: string; number: string | null; receivedAt: Date }) =>
    r.receivedAt.getTime() >= from && r.receivedAt.getTime() < to && (!numbers || (r.number != null && numbers.has(r.number)) || grIds.has(r.id));
};
const receiptsKey = (k: ReceiptsKey) => JSON.stringify([k.supplierId, k.from, k.to, k.numbers, k.grIds]);

export interface DeliveryNotesKey extends ReceiptsKey {
  /** The invoice that asks: its own match run covers nothing. */
  exceptInvoiceId?: string;
  onlyUncovered?: boolean;
}
/** `coveredByInvoiceId`: the last match run of another invoice that used the receipt. */
export type LoadedNote = DeliveryNoteData & { coveredByInvoiceId: string | null };

/** A line that may name a note: what `deliveryNoteNumbersIn` reads starts with one of these. */
const NAMES_A_NOTE = `ת\\s*[.״"׳'']|תע[׳''.]|תעוד|משלוח|dn|d\\.\\s*n|delivery`;

export function consolidatedReads(db: Database, restaurantId: string) {
  const batched = batches();
  const match = matchReads(db, restaurantId, batched);

  const consolidatedInvoices = batched(
    (k: { supplierId: string; near: { invoiceId: string; around: Span } | null }) => JSON.stringify(k),
    async (keys) => {
      const near = keys.flatMap((k) => k.near ?? []);
      const rows = await db
        .select({
          id: invoices.id,
          supplierId: invoices.supplierId,
          number: invoices.invoiceNumber,
          status: invoices.status,
          invoiceDate: invoices.invoiceDate,
          createdAt: invoices.createdAt,
          finer: finerThanMs(DATED),
          payload: INVOICE_PAYLOAD,
        })
        .from(invoices)
        .where(
          and(
            eq(invoices.restaurantId, restaurantId),
            idIn(invoices.supplierId, unique(keys.map((k) => k.supplierId))),
            sql`${invoices.ocrPayload} -> 'raw' ->> 'kind' = 'consolidated'`,
            ...(near.length === keys.length ? [or(idIn(invoices.id, near.map((n) => n.invoiceId)), DATED_IN(spanOf(near.map((n) => n.around))))] : []),
          ),
        )
        .orderBy(asc(invoices.createdAt), sql`"invoices".ctid`);
      const bySupplier = groupBy(rows, (r) => r.supplierId!);
      return ({ supplierId, near: n }) => (bySupplier.get(supplierId) ?? []).filter((r) => !n || r.id === lower(n.invoiceId) || datedIn(r, n.around));
    },
  );

  /**
   * The receipts of any status, with the invoices whose match run used THIS receipt (gr_id), the last run
   * first — but not where both name their products and none overlaps: an unrelated invoice paired to the
   * note's PO by discovery bills something else. Unmapped lines can't tell, so they still count.
   */
  const receiptsOf = batched(receiptsKey, async (keys: ReceiptsKey[]) => {
    const rows = await db
      .select({
        id: goodsReceipts.id,
        supplierId: purchaseOrders.supplierId,
        poId: goodsReceipts.poId,
        number: noteNumberSql,
        // Goods that came without an order are not a delivery note until the delivery is confirmed.
        closed: sql<boolean>`(${closedReceiptSql()} AND ${receiptCountsSql()})`,
        status: goodsReceipts.status,
        receivedAt: goodsReceipts.receivedAt,
        place: sql<number>`row_number() OVER (ORDER BY "goods_receipts".ctid)`.mapWith(Number),
        sourceRef: sql<string | null>`CASE WHEN ${purchaseOrders.kind} <> 'walk_in' THEN ${purchaseOrders.sourceRef} END`,
        customerRef: purchaseOrders.customerRef,
        usedBy: sql<Array<string | null> | null>`(
          SELECT jsonb_agg(mr.invoice_id ORDER BY mr.run_at DESC) FROM match_runs mr
          WHERE mr.restaurant_id = ${restaurantId} AND mr.gr_id = "goods_receipts"."id"
            AND NOT (
              EXISTS (SELECT 1 FROM invoice_lines il WHERE il.invoice_id = mr.invoice_id AND il.product_id IS NOT NULL)
              AND EXISTS (
                SELECT 1 FROM gr_lines gl LEFT JOIN po_lines pl ON pl.id = gl.po_line_id
                WHERE gl.gr_id = "goods_receipts"."id" AND COALESCE(gl.product_id, pl.product_id) IS NOT NULL
              )
              AND NOT EXISTS (
                SELECT 1 FROM invoice_lines il
                JOIN gr_lines gl ON gl.gr_id = "goods_receipts"."id"
                LEFT JOIN po_lines pl ON pl.id = gl.po_line_id
                WHERE il.invoice_id = mr.invoice_id AND il.product_id = COALESCE(gl.product_id, pl.product_id)
              )
            )
        )`,
      })
      .from(goodsReceipts)
      .innerJoin(purchaseOrders, and(eq(purchaseOrders.id, goodsReceipts.poId), eq(purchaseOrders.restaurantId, restaurantId)))
      .where(and(eq(goodsReceipts.restaurantId, restaurantId), askedReceipts(keys)))
      .orderBy(asc(goodsReceipts.receivedAt), sql`"goods_receipts".ctid`);
    const bySupplier = groupBy(rows, (r) => r.supplierId!);
    return (k) => (bySupplier.get(k.supplierId) ?? []).filter(isAsked(k));
  });

  /** The goods of a receipt, at the price the supplier may ask for them on the day they came. */
  const goodsOf = batched(
    (r: { id: string; supplierId: string; receivedAt: Date }) => r.id,
    async (receipts) => {
      const lines = await db
        .select({
          grId: grLines.grId,
          grLineId: grLines.id,
          poLineId: grLines.poLineId,
          productId: sql<string | null>`COALESCE(${grLines.productId}, ${poLines.productId})`,
          supplierSku: poLines.supplierSku,
          unit: poLines.unit,
          qtyOrdered: poLines.qtyOrdered,
          qtyReceived: grLines.qtyReceived,
          poPrice: poLines.unitPriceExpected,
          name: products.canonicalName,
          nameEn: products.nameEn,
          rawDescription: poLines.rawDescription,
          rawDescriptionEn: poLines.rawDescriptionEn,
        })
        .from(grLines)
        .leftJoin(poLines, eq(poLines.id, grLines.poLineId))
        .leftJoin(products, and(eq(products.id, sql`COALESCE(${grLines.productId}, ${poLines.productId})`), eq(products.restaurantId, restaurantId)))
        // …and only their COUNTED lines: an untouched 0/0 line is unknown, not 0.
        .where(and(idIn(grLines.grId, receipts.map((r) => r.id)), countedLineSql()))
        .orderBy(sql`"gr_lines".ctid`);
      const receiptOf = new Map(receipts.map((r) => [r.id, r]));
      const prices = await contractPricesByDelivery(
        db,
        restaurantId,
        lines.map((l) => {
          const { supplierId, receivedAt } = receiptOf.get(l.grId)!;
          return { supplierId, receivedAt, productId: l.productId, unit: l.unit ?? '', price: l.poPrice == null ? null : Number(l.poPrice) };
        }),
        match.restaurant,
      );
      const byReceipt = groupBy(lines.map((l, i) => ({ l, price: prices[i]! })), (x) => x.l.grId);
      const goods = new Map(
        [...byReceipt].map(([grId, its]) => [
          grId,
          its.map(({ l, price }): DeliveryNoteLineData => {
            const own = l.poPrice == null ? null : Number(l.poPrice);
            return {
              grLineId: l.grLineId,
              poLineId: l.poLineId,
              productId: l.productId,
              supplierSku: l.supplierSku ?? null,
              name: l.name ?? l.rawDescription ?? null,
              nameEn: l.nameEn ?? l.rawDescriptionEn ?? null,
              unit: l.unit ?? '',
              qtyOrdered: l.qtyOrdered == null ? 0 : Number(l.qtyOrdered),
              qtyReceived: Number(l.qtyReceived),
              poPrice: price,
              ...(price !== own ? { orderPrice: own } : {}),
            };
          }),
        ]),
      );
      return (r) => goods.get(r.id) ?? [];
    },
  );

  /**
   * A supplier's delivery notes with their lines (PO price, names) received in [from, to) — with
   * `numbers`, only those carrying one of these delivery-note numbers, or with one of these ids (a
   * supplier's numbering wraps over years: the window keeps it local).
   */
  async function deliveryNotes(k: DeliveryNotesKey): Promise<LoadedNote[]> {
    if (k.numbers && k.numbers.length + (k.grIds?.length ?? 0) === 0) return [];
    // Receipt truth: only CLOSED receipts are delivery notes (a pending one is a
    // receiver still counting — its note is "not received yet", never "received 0").
    const receipts = (await receiptsOf({ supplierId: k.supplierId, from: k.from, to: k.to, numbers: k.numbers, grIds: k.grIds }))
      .filter((r) => r.closed)
      .map((r) => ({ ...r, others: k.exceptInvoiceId ? (r.usedBy ?? []).filter((id) => id != null && id !== lower(k.exceptInvoiceId!)) : (r.usedBy ?? []) }))
      .filter((r) => !k.onlyUncovered || r.others.length === 0);
    const goods = await Promise.all(receipts.map((r) => goodsOf({ id: r.id, supplierId: k.supplierId, receivedAt: r.receivedAt })));
    return receipts.map((g, i) => ({
      grId: g.id,
      poId: g.poId,
      number: g.number ?? null,
      poRef: g.sourceRef ?? g.customerRef ?? null,
      receivedAt: g.receivedAt,
      lines: goods[i]!,
      coveredByInvoiceId: g.others[0] ?? null,
    }));
  }

  /**
   * Every receipt of the supplier that carries one of these delivery-note numbers, with its status and
   * date — the facts §9 and the pending rule read: no receipt at all (note_not_in_system), only open ones
   * (not received yet), or a closed one (cross-matched; note_other_month when outside the period).
   */
  const noteReceipts = async (k: ReceiptsKey & { numbers: string[] }) =>
    k.numbers.length === 0
      ? []
      : [...(await receiptsOf(k))].sort((a, b) => a.place - b.place).flatMap((r) => (r.number ? [{ number: r.number, closed: !!r.closed, status: r.status, receivedAt: r.receivedAt }] : []));

  const invoiceNumber = batched(String, async (ids: string[]) => {
    const rows = await db
      .select({ id: invoices.id, number: invoices.invoiceNumber })
      .from(invoices)
      .where(and(eq(invoices.restaurantId, restaurantId), idIn(invoices.id, ids)));
    const byId = new Map(rows.map((r) => [r.id, r.number]));
    return (id) => byId.get(id) ?? null;
  });

  const productName = batched(String, async (ids: string[]) => {
    const rows = await db
      .select({ id: products.id, name: products.canonicalName, nameEn: products.nameEn })
      .from(products)
      .where(and(eq(products.restaurantId, restaurantId), idIn(products.id, ids)));
    const byId = new Map(rows.map((r) => [r.id, r]));
    return (id) => byId.get(id) ?? null;
  });

  /** By order: its lines with no product. `learned`: a person taught the system that it is a charge. */
  const orderLinesWithoutProduct = batched(String, async (poIds: string[]) => {
    const rows = await db
      .select({
        id: poLines.id,
        poId: poLines.poId,
        text: poLines.rawDescription,
        sku: poLines.supplierSku,
        qty: poLines.qtyOrdered,
        price: poLines.unitPriceExpected,
        learned: sql<boolean>`${chargeKeyCovers(restaurantId, sql.raw('"purchase_orders"."supplier_id"'), sql.raw('"po_lines"."supplier_sku"'), sql.raw('"po_lines"."raw_description"'))}`,
      })
      .from(poLines)
      .innerJoin(purchaseOrders, and(eq(purchaseOrders.id, poLines.poId), eq(purchaseOrders.restaurantId, restaurantId)))
      .where(and(idIn(poLines.poId, poIds), isNull(poLines.productId)))
      .orderBy(sql`"po_lines".ctid`);
    const byOrder = groupBy(rows, (r) => r.poId);
    return (poId) => byOrder.get(poId) ?? [];
  });

  /** The last record of a check of this invoice's notes: made, or taken back. */
  const lastCheck = batched(lower, async (ids: string[]) => {
    const rows = await db
      .selectDistinctOn([auditLog.entityId], { invoiceId: auditLog.entityId, action: auditLog.action, userId: auditLog.userId, before: auditLog.before, after: auditLog.after, at: auditLog.at })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.restaurantId, restaurantId),
          eq(auditLog.entityType, 'invoice'),
          idIn(auditLog.entityId, ids),
          inArray(auditLog.action, ['consolidated.set_chosen', 'consolidated.set_undone']),
        ),
      )
      .orderBy(auditLog.entityId, desc(auditLog.at), desc(auditLog.id));
    const byInvoice = new Map(rows.map((r) => [r.invoiceId!, r]));
    return (id) => byInvoice.get(lower(id)) ?? null;
  });

  /** The match runs on these receipts, and those on their orders with no receipt. */
  const runsOn = batched(
    (k: { grIds: readonly string[]; poIds: readonly string[] }) => JSON.stringify([k.grIds, k.poIds]),
    async (keys) => {
      const [grIds, poIds] = [unique(keys.flatMap((k) => k.grIds)), unique(keys.flatMap((k) => k.poIds))];
      const rows = await db
        .selectDistinct({ invoiceId: matchRuns.invoiceId, grId: matchRuns.grId, poId: matchRuns.poId })
        .from(matchRuns)
        .where(and(eq(matchRuns.restaurantId, restaurantId), or(idIn(matchRuns.grId, grIds), ...(poIds.length > 0 ? [and(isNull(matchRuns.grId), idIn(matchRuns.poId, poIds))] : []))));
      const byReceipt = groupBy(rows.filter((r) => r.grId != null), (r) => r.grId!);
      const byOrder = groupBy(rows.filter((r) => r.grId == null), (r) => r.poId!);
      return (k) => [...unique(k.grIds).flatMap((id) => byReceipt.get(id) ?? []), ...unique(k.poIds).flatMap((id) => byOrder.get(id) ?? [])];
    },
  );

  /** This invoice, the supplier's others dated in `around`, and these ids whatever their supplier: as they arrived. */
  const invoicesAround = batched(
    (k: { invoiceId: string; supplierId: string; around: Span; ids: readonly string[] }) => JSON.stringify(k),
    async (keys) => {
      const ids = unique(keys.flatMap((k) => [k.invoiceId, ...k.ids]));
      const rows = await db
        .select({
          id: invoices.id,
          supplierId: invoices.supplierId,
          number: invoices.invoiceNumber,
          source: invoices.source,
          status: invoices.status,
          invoiceDate: invoices.invoiceDate,
          createdAt: invoices.createdAt,
          finer: finerThanMs(DATED),
          subtotal: invoices.totalExclVat,
          payload: INVOICE_PAYLOAD,
        })
        .from(invoices)
        .where(
          and(
            eq(invoices.restaurantId, restaurantId),
            or(idIn(invoices.id, ids), and(idIn(invoices.supplierId, unique(keys.map((k) => k.supplierId))), DATED_IN(spanOf(keys.map((k) => k.around))))),
          ),
        )
        .orderBy(invoices.createdAt, invoices.id);
      return (k) => {
        const named = new Set(k.ids);
        return rows.filter((r) => named.has(r.id) || (r.supplierId === k.supplierId && (r.id === lower(k.invoiceId) || datedIn(r, k.around))));
      };
    },
  );

  /** An invoice's lines that may name a note; with `all`, every line of it. The ids are this restaurant's own invoices. */
  const linesNamingNotes = batched(
    (k: { invoiceId: string; all: boolean }) => `${k.invoiceId}:${k.all}`,
    async (keys) => {
      const names = sql<boolean>`(${invoiceLines.rawDescription} ~* ${NAMES_A_NOTE} OR coalesce(${invoiceLines.rawDescriptionEn} ~* ${NAMES_A_NOTE}, false))`;
      const [all, some] = [true, false].map((a) => keys.filter((k) => k.all === a).map((k) => k.invoiceId)) as [string[], string[]];
      const rows = await db
        .select({ id: invoiceLines.id, invoiceId: invoiceLines.invoiceId, d: invoiceLines.rawDescription, dEn: invoiceLines.rawDescriptionEn, productId: invoiceLines.productId, names })
        .from(invoiceLines)
        .where(or(...(all.length > 0 ? [idIn(invoiceLines.invoiceId, all)] : []), ...(some.length > 0 ? [and(idIn(invoiceLines.invoiceId, some), names)] : [])))
        .orderBy(sql`"invoice_lines".ctid`);
      const byInvoice = groupBy(rows, (r) => r.invoiceId);
      return (k) => (byInvoice.get(k.invoiceId) ?? []).filter((l) => k.all || l.names);
    },
  );

  const calendars = new Map<string, ReturnType<typeof billingCalendar>>();
  /** One calendar per zone: the months of one supplier's invoices are those of the next one's. */
  const calendar = (tz: string) => {
    const c = calendars.get(tz) ?? billingCalendar(tz);
    calendars.set(tz, c);
    return c;
  };

  return {
    ...match,
    consolidatedInvoices,
    noteReceipts,
    deliveryNotes,
    invoiceNumber,
    productName,
    orderLinesWithoutProduct,
    lastCheck,
    runsOn,
    invoicesAround,
    linesNamingNotes,
    calendar,
  };
}
