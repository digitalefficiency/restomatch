import { and, asc, eq, inArray, invoiceLines, invoices, isNull, or, priceBaselines, restaurants, sql, suppliers, type Database } from '@restomatch/db';
import { batches, groupBy, idIn, unique, type Batched } from '../lib/batch';
import { normalizeInvoiceNumber } from './buildMatchInput';

/**
 * What the match reads of an invoice, for one invoice or for many side by side (`lib/batch.ts`): the same
 * rows in the same order either way. Every read is of `restaurantId` only.
 */

/** A database keeps microseconds and a JS date milliseconds: whether something of `at` is cut off. */
export const finerThanMs = (at: typeof invoices.createdAt | ReturnType<typeof sql>) => sql<boolean>`(${at} <> date_trunc('milliseconds', ${at}))`;

interface KnownNumbersKey {
  invoiceId: string;
  supplierId: string;
  createdAt: Date;
  /** Pages of the same document: not earlier invoices. */
  groupMemberIds: readonly string[];
  /** The invoice that holds this copy's number: known whatever its age. */
  heldDuplicateOfId: string | null;
}
interface BaselinesKey {
  supplierId: string | null;
  productIds: readonly string[];
  windowDays: number;
}

/** An id from a link may be in capitals; the database's never is. */
export const lower = (id: string) => id.toLowerCase();

export type MatchReads = ReturnType<typeof matchReads>;

export function matchReads(db: Database, restaurantId: string, batched: Batched = batches()) {
  const invoice = batched(lower, async (ids: string[]) => {
    const rows = await db
      .select({
        id: invoices.id,
        supplierId: invoices.supplierId,
        status: invoices.status,
        invoiceNumber: invoices.invoiceNumber,
        invoiceDate: invoices.invoiceDate,
        createdAt: invoices.createdAt,
        totalExclVat: invoices.totalExclVat,
        vatAmount: invoices.vatAmount,
        totalInclVat: invoices.totalInclVat,
        ocrPayload: invoices.ocrPayload,
        source: invoices.source,
      })
      .from(invoices)
      .where(and(eq(invoices.restaurantId, restaurantId), idIn(invoices.id, ids)));
    const byId = new Map(rows.map((r) => [r.id, r]));
    return (id) => byId.get(lower(id)) ?? null;
  });

  /** An invoice's lines in storage order (the engine pairs an order line with the first unpaired line of its product). The caller has checked whose invoice it is. */
  const lines = batched(lower, async (ids: string[]) => {
    const rows = await db
      .select({
        id: invoiceLines.id,
        invoiceId: invoiceLines.invoiceId,
        productId: invoiceLines.productId,
        supplierSku: invoiceLines.supplierSku,
        rawDescription: invoiceLines.rawDescription,
        rawDescriptionEn: invoiceLines.rawDescriptionEn,
        qtyBilled: invoiceLines.qtyBilled,
        unit: invoiceLines.unit,
        unitPriceBilled: invoiceLines.unitPriceBilled,
        lineTotal: invoiceLines.lineTotal,
        vatRate: invoiceLines.vatRate,
      })
      .from(invoiceLines)
      .where(idIn(invoiceLines.invoiceId, ids))
      .orderBy(sql`"invoice_lines".ctid`);
    const byInvoice = groupBy(rows, (r) => r.invoiceId);
    return (id) => byInvoice.get(lower(id)) ?? [];
  });

  /** The pages a carrier's own record names, that are still linked back to it, as they arrived. */
  const pages = batched(
    (k: { carrierId: string; ids: readonly string[] }) => k.carrierId,
    async (keys) => {
      const rows = await db
        .select({
          id: invoices.id,
          ocrPayload: invoices.ocrPayload,
          createdAt: invoices.createdAt,
          carrierId: sql<string | null>`${invoices.ocrPayload} -> 'raw' -> 'paidWith' ->> 'invoiceId'`,
        })
        .from(invoices)
        .where(and(eq(invoices.restaurantId, restaurantId), idIn(invoices.id, unique(keys.flatMap((k) => k.ids)))))
        .orderBy(asc(invoices.createdAt), asc(invoices.id));
      return (k) => {
        const named = new Set(k.ids.map(lower));
        return rows.filter((r) => r.carrierId === k.carrierId && named.has(r.id));
      };
    },
  );

  /**
   * The numbers (`normalizeInvoiceNumber`) of a supplier's other invoices that arrived BEFORE this one:
   * re-matching the original after its duplicate shows up must not flag the original too. Ties
   * (same-batch inserts) break on id, so exactly one of a pair flags.
   */
  const knownNumbers = batched(
    (k: KnownNumbersKey) => k.invoiceId,
    async (keys) => {
      const rows = await db
        .select({ id: invoices.id, supplierId: invoices.supplierId, number: invoices.invoiceNumber, createdAt: invoices.createdAt, finer: finerThanMs(invoices.createdAt) })
        .from(invoices)
        .where(and(eq(invoices.restaurantId, restaurantId), idIn(invoices.supplierId, unique(keys.map((k) => k.supplierId)))));
      const bySupplier = groupBy(rows.map((r) => ({ ...r, at: r.createdAt.getTime(), number: normalizeInvoiceNumber(r.number) })), (r) => r.supplierId!);
      return (k) => {
        const at = k.createdAt.getTime();
        const id = lower(k.invoiceId);
        const held = k.heldDuplicateOfId && lower(k.heldDuplicateOfId);
        const own = new Set([id, ...k.groupMemberIds]);
        const earlier = (r: { id: string; at: number; finer: boolean }) => r.at < at || (r.at === at && !r.finer && r.id < id) || r.id === held;
        return new Set((bySupplier.get(k.supplierId) ?? []).flatMap((r) => (r.number && !own.has(r.id) && earlier(r) ? [r.number] : [])));
      };
    },
  );

  const restaurant = batched(String, async () => {
    const [row] = await db
      .select({ settings: restaurants.settings, vatRate: restaurants.vatRate, timezone: restaurants.timezone })
      .from(restaurants)
      .where(eq(restaurants.id, restaurantId))
      .limit(1);
    return () => row ?? null;
  });

  const supplierVatRate = batched(String, async (ids: string[]) => {
    const rows = await db
      .select({ id: suppliers.id, vatRate: suppliers.vatRate })
      .from(suppliers)
      .where(and(eq(suppliers.restaurantId, restaurantId), idIn(suppliers.id, ids)));
    const byId = new Map(rows.map((r) => [r.id, r.vatRate]));
    return (id) => byId.get(id) ?? null;
  });

  /** The price baselines of these products: this supplier's own, and those of no supplier. */
  const baselines = batched(
    (k: BaselinesKey) => JSON.stringify([k.supplierId, k.windowDays, [...k.productIds].sort()]),
    async (keys) => {
      const from = unique(keys.flatMap((k) => k.supplierId ?? []));
      const rows = await db
        .select({
          productId: priceBaselines.productId,
          supplierId: priceBaselines.supplierId,
          windowDays: priceBaselines.windowDays,
          p50: priceBaselines.p50,
          p90: priceBaselines.p90,
        })
        .from(priceBaselines)
        .where(
          and(
            eq(priceBaselines.restaurantId, restaurantId),
            idIn(priceBaselines.productId, unique(keys.flatMap((k) => k.productIds))),
            inArray(priceBaselines.windowDays, unique(keys.map((k) => k.windowDays))),
            from.length > 0 ? or(idIn(priceBaselines.supplierId, from), isNull(priceBaselines.supplierId)) : isNull(priceBaselines.supplierId),
          ),
        );
      const byProduct = groupBy(rows, (r) => r.productId);
      return (k) =>
        k.productIds.flatMap((id) => (byProduct.get(id) ?? []).filter((r) => r.windowDays === k.windowDays && (r.supplierId == null || r.supplierId === k.supplierId)));
    },
  );

  return { invoice, lines, pages, knownNumbers, restaurant: () => restaurant(''), supplierVatRate, baselines };
}
