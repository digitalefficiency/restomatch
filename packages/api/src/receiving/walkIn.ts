import { createHash, randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import {
  and,
  eq,
  goodsReceipts,
  grLines,
  poLines,
  purchaseOrders,
  restaurants,
  sql,
  suppliers,
  type Database,
  type RestaurantSettings,
  type UserRole,
} from '@restomatch/db';
import { normalizeLinkName } from '@restomatch/catalog';
import { recordAudit } from '../audit';
import { appError } from '../errors';
import { invoiceRematchLockedSql } from '../lifecycle/predicates';
import { lineTotalAgorot } from '../orders/document/build';
import { orderPriceKey, resolveExpectedPrice, type ExpectedPriceSource } from '../orders/expectedPrice';
import { buildOrderGuide } from '../orders/guide';
import { agorotToPlain } from '../integrations/accounting/common';
import { PO_MATCH_WINDOW_DAYS, readChargeLineIds } from '../match/buildMatchInput';
import { countedLineSql } from '../match/receiptTruth';
import { HELD_FOR_RECEIPTS_KEY } from '@restomatch/charts';
import { lockReceipt } from './matchTriggers';
import { atOwnerLimit, notWalkInSql, ownerConfirmedSql, ownerLimitOf, walkInRef } from './walkInRules';

/**
 * Goods that arrived with no order (owner decision 21; the "Walk-in" item of W2-05).
 *
 *   start    the person at the door picks the supplier: a draft order and an open receipt;
 *   count    the same count as every delivery, on items added one by one;
 *   confirm  the owner or management: "it was ordered". The order quantity becomes the counted
 *            one, the price comes from the contract, the last price or the price list, never
 *            from the invoice, and one re-match is queued;
 *   reject   "it was not ordered": the invoice stays an arrival with no order, as it was.
 *
 * Until it is confirmed the order is a draft, so the match skips it (receiptTruth).
 */

export interface WalkInSession {
  restaurantId: string;
  userId: string;
  role: UserRole;
}

const DAY_MS = 86_400_000;
/** An open order dated this close to today may be the one that just arrived. */
const NEAR_BACK_DAYS = 7;
const NEAR_AHEAD_DAYS = 3;
const UNDATED_DAYS = 14;
/** How long the server takes an answer back. The screen offers it for at least 10 seconds. */
export const WALK_IN_UNDO_MS = 2 * 60_000;

const rowsOf = <T>(res: unknown): T[] => (Array.isArray(res) ? (res as T[]) : ((res as { rows?: T[] }).rows ?? []));
const isoOf = (v: unknown): string => (v instanceof Date ? v : new Date(String(v))).toISOString();
const notFound = () => new TRPCError({ code: 'NOT_FOUND', message: 'receipt not found' });

/* ── At the door ─────────────────────────────────────────────────────────── */

export interface NearOrder {
  poId: string;
  supplierId: string;
  /** ISO, or null for an order with no delivery date. */
  expectedAt: string | null;
  lineCount: number;
}

/** The supplier's open orders of these days: nobody should bypass one by mistake. */
async function nearOrders(db: Database, restaurantId: string, supplierId?: string): Promise<NearOrder[]> {
  const now = Date.now();
  const at = (days: number) => new Date(now + days * DAY_MS).toISOString();
  const rows = rowsOf<{ id: string; supplier_id: string; expected: unknown; lines: number }>(
    await db.execute(sql`
      SELECT po.id, po.supplier_id, po.expected_delivery_at AS expected,
             (SELECT count(*)::int FROM po_lines pl WHERE pl.po_id = po.id) AS lines
        FROM purchase_orders po
       WHERE po.restaurant_id = ${restaurantId}::uuid
         ${supplierId ? sql`AND po.supplier_id = ${supplierId}::uuid` : sql``}
         AND ${notWalkInSql('po')}
         AND po.status IN ('sent', 'confirmed', 'partial')
         AND NOT EXISTS (SELECT 1 FROM goods_receipts g
                          WHERE g.po_id = po.id AND g.restaurant_id = po.restaurant_id AND g.status IN ('completed', 'rejected'))
         AND ((po.expected_delivery_at >= ${at(-NEAR_BACK_DAYS)}::timestamptz AND po.expected_delivery_at < ${at(NEAR_AHEAD_DAYS)}::timestamptz)
           OR (po.expected_delivery_at IS NULL AND po.created_at >= ${at(-UNDATED_DAYS)}::timestamptz))
       ORDER BY abs(extract(epoch FROM (coalesce(po.expected_delivery_at, po.created_at) - now()))), po.id`),
  );
  return rows.map((r) => ({ poId: r.id, supplierId: r.supplier_id, expectedAt: r.expected == null ? null : isoOf(r.expected), lineCount: Number(r.lines) }));
}

export interface WalkInSupplier {
  id: string;
  name: string;
  nameEn: string | null;
  /** A delivery or an order in the last 90 days: listed first. */
  recent: boolean;
  openOrders: Array<Omit<NearOrder, 'supplierId'>>;
}

/** The sheet's suppliers, the recent ones first. No ₪. */
export async function walkInSuppliers(db: Database, restaurantId: string): Promise<WalkInSupplier[]> {
  const rows = rowsOf<{ id: string; name: string; name_en: string | null; recent: boolean }>(
    await db.execute(sql`
      SELECT s.id, s.name, s.name_en, coalesce(l.at > now() - interval '90 days', false) AS recent
        FROM suppliers s
        LEFT JOIN LATERAL (
          SELECT max(coalesce(gr.received_at, po.created_at)) AS at
            FROM purchase_orders po
            LEFT JOIN goods_receipts gr ON gr.po_id = po.id AND gr.restaurant_id = po.restaurant_id
           WHERE po.supplier_id = s.id AND po.restaurant_id = s.restaurant_id) l ON true
       WHERE s.restaurant_id = ${restaurantId}::uuid AND s.active
       ORDER BY l.at DESC NULLS LAST, s.name, s.id`),
  );
  const orders = await nearOrders(db, restaurantId);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    nameEn: r.name_en,
    recent: r.recent === true,
    openOrders: orders.filter((o) => o.supplierId === r.id).map(({ supplierId: _s, ...o }) => o),
  }));
}

export type StartWalkInResult =
  | { status: 'open_orders'; orders: Array<Omit<NearOrder, 'supplierId'>> }
  | { status: 'started'; poId: string; receiptId: string; alreadyExisted: boolean };

/**
 * One transaction: the draft order and the open receipt. A delivery of this supplier that is
 * still being counted is returned instead of a second one, whoever opened it (a second press, a
 * reload, another phone). An open order of these days is answered first, unless the person said
 * this is another delivery.
 */
export async function startWalkIn(
  db: Database,
  session: WalkInSession,
  input: { supplierId: string; otherDelivery?: boolean },
): Promise<StartWalkInResult> {
  const { restaurantId, userId } = session;
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`walk-in:${restaurantId}:${input.supplierId}`}, 0))`);
  const [supplier] = await db
    .select({ id: suppliers.id, active: suppliers.active })
    .from(suppliers)
    .where(and(eq(suppliers.id, input.supplierId), eq(suppliers.restaurantId, restaurantId)))
    .limit(1);
  if (!supplier?.active) throw new TRPCError({ code: 'NOT_FOUND', message: 'supplier not found' });

  const [open] = await db
    .select({ poId: purchaseOrders.id, receiptId: goodsReceipts.id })
    .from(purchaseOrders)
    .innerJoin(goodsReceipts, and(eq(goodsReceipts.poId, purchaseOrders.id), eq(goodsReceipts.restaurantId, restaurantId)))
    .where(
      and(
        eq(purchaseOrders.restaurantId, restaurantId),
        eq(purchaseOrders.supplierId, input.supplierId),
        eq(purchaseOrders.kind, 'walk_in'),
        eq(purchaseOrders.status, 'draft'),
        eq(goodsReceipts.status, 'pending'),
      ),
    )
    .limit(1);
  if (open) return { status: 'started', ...open, alreadyExisted: true };

  if (!input.otherDelivery) {
    const orders = await nearOrders(db, restaurantId, input.supplierId);
    if (orders.length > 0) return { status: 'open_orders', orders: orders.map(({ supplierId: _s, ...o }) => o) };
  }

  const receiptId = randomUUID();
  const [po] = await db
    .insert(purchaseOrders)
    .values({
      restaurantId,
      supplierId: input.supplierId,
      status: 'draft',
      source: 'manual',
      kind: 'walk_in',
      sourceRef: walkInRef(receiptId),
      createdBy: userId,
    })
    .returning({ id: purchaseOrders.id });
  await db.insert(goodsReceipts).values({ id: receiptId, restaurantId, poId: po!.id, receivedBy: userId, status: 'pending' });
  await recordAudit(db, {
    restaurantId,
    userId,
    action: 'receipt.walk_in_started',
    entityType: 'goods_receipt',
    entityId: receiptId,
    after: { poId: po!.id, supplierId: input.supplierId, role: session.role },
  });
  return { status: 'started', poId: po!.id, receiptId, alreadyExisted: false };
}

interface WalkInRow {
  receiptId: string;
  receiptStatus: string;
  receivedAt: Date;
  poId: string;
  poStatus: string;
  supplierId: string;
  supplierName: string;
  supplierNameEn: string | null;
}

/** The delivery behind a receipt or its order, or NOT_FOUND: another restaurant's and a regular receipt answer alike. */
async function walkInOf(db: Database, restaurantId: string, by: { receiptId: string } | { poId: string }): Promise<WalkInRow> {
  const [row] = await db
    .select({
      receiptId: goodsReceipts.id,
      receiptStatus: goodsReceipts.status,
      receivedAt: goodsReceipts.receivedAt,
      poId: purchaseOrders.id,
      poStatus: purchaseOrders.status,
      supplierId: purchaseOrders.supplierId,
      supplierName: suppliers.name,
      supplierNameEn: suppliers.nameEn,
    })
    .from(goodsReceipts)
    .innerJoin(purchaseOrders, and(eq(purchaseOrders.id, goodsReceipts.poId), eq(purchaseOrders.restaurantId, restaurantId)))
    .innerJoin(suppliers, and(eq(suppliers.id, purchaseOrders.supplierId), eq(suppliers.restaurantId, restaurantId)))
    .where(
      and(
        eq(goodsReceipts.restaurantId, restaurantId),
        eq(purchaseOrders.kind, 'walk_in'),
        'receiptId' in by ? eq(goodsReceipts.id, by.receiptId) : eq(purchaseOrders.id, by.poId),
      ),
    )
    .limit(1);
  if (!row) throw notFound();
  return row;
}

/** The delivery while it is still being counted, its receipt locked against a close. */
async function openWalkIn(db: Database, restaurantId: string, receiptId: string): Promise<WalkInRow> {
  await walkInOf(db, restaurantId, { receiptId });
  await lockReceipt(db, receiptId);
  const row = await walkInOf(db, restaurantId, { receiptId });
  if (row.receiptStatus !== 'pending' || row.poStatus !== 'draft') {
    throw appError('CONFLICT', 'walkIn.countClosed', 'הקבלה כבר נסגרה, אי אפשר לשנות את הספירה');
  }
  return row;
}

type SqlFragment = ReturnType<typeof sql>;
/** "This invoice was photographed on this receipt" (the stamp, or a hold for it alone). Alias i. */
const scannedOnSql = (receiptId: string | SqlFragment) => sql`coalesce(i.ocr_payload -> 'raw' ->> 'scanGrId' = ${receiptId}
  OR i.ocr_payload -> 'raw' -> ${sql.raw(`'${HELD_FOR_RECEIPTS_KEY}'`)} = jsonb_build_array(${receiptId}::text), false)`;

/** Opened by mistake: an empty delivery goes away. One with a count or an invoice stays. */
export async function discardWalkIn(db: Database, session: WalkInSession, receiptId: string): Promise<{ ok: true }> {
  const w = await openWalkIn(db, session.restaurantId, receiptId);
  const [used] = rowsOf<{ used: boolean }>(
    await db.execute(sql`SELECT (EXISTS (SELECT 1 FROM gr_lines gl WHERE gl.gr_id = ${receiptId}::uuid AND ${countedLineSql('gl')})
      OR EXISTS (SELECT 1 FROM invoices i WHERE i.restaurant_id = ${session.restaurantId}::uuid AND ${scannedOnSql(receiptId)})) AS used`),
  );
  if (used?.used) throw appError('CONFLICT', 'walkIn.notEmpty', 'כבר נספרו פריטים או צולמה חשבונית');
  await db.delete(goodsReceipts).where(and(eq(goodsReceipts.id, receiptId), eq(goodsReceipts.restaurantId, session.restaurantId)));
  await db.delete(purchaseOrders).where(and(eq(purchaseOrders.id, w.poId), eq(purchaseOrders.restaurantId, session.restaurantId)));
  await recordAudit(db, {
    restaurantId: session.restaurantId,
    userId: session.userId,
    action: 'receipt.walk_in_discarded',
    entityType: 'goods_receipt',
    entityId: receiptId,
    before: { poId: w.poId, supplierId: w.supplierId },
  });
  return { ok: true };
}

/* ── What arrived ────────────────────────────────────────────────────────── */

export interface WalkInItem {
  key: string;
  name: string;
  nameEn: string | null;
  unit: string;
  productId: string | null;
  supplierSku: string | null;
  /** Where the name comes from: printed on the photographed invoice, usually ordered, or the supplier's list. */
  from: 'invoice' | 'usual' | 'list';
}

const itemKey = (i: { productId: string | null; supplierSku: string | null; name: string; unit: string }) =>
  `${i.productId ?? (i.supplierSku ? `sku:${i.supplierSku}` : `name:${normalizeLinkName(i.name)}`)}|${i.unit}`;
const DEFAULT_UNIT = 'יח׳';
const ITEMS_MAX = 1000;

/**
 * What may be counted: the names and units printed on the invoice photographed here, then what is
 * usually ordered from this supplier, then the supplier's list. Names and units only: no price
 * to anyone at the door, and never the invoice's quantities (a count copied from it proves nothing).
 */
export async function walkInItems(
  db: Database,
  restaurantId: string,
  receiptId: string,
): Promise<{ items: WalkInItem[]; invoiceRead: boolean }> {
  const w = await walkInOf(db, restaurantId, { receiptId });
  const printed = rowsOf<Record<string, string | null> & { id: string; ocr_payload: unknown }>(
    await db.execute(sql`
      SELECT il.id, il.raw_description AS name, il.raw_description_en AS name_en, il.unit, il.product_id, il.supplier_sku,
             p.canonical_name, p.name_en AS product_name_en, i.ocr_payload
        FROM invoices i
        JOIN invoice_lines il ON il.invoice_id = i.id
        LEFT JOIN products p ON p.id = il.product_id AND p.restaurant_id = i.restaurant_id
       WHERE i.restaurant_id = ${restaurantId}::uuid AND i.supplier_id = ${w.supplierId}::uuid AND i.status <> 'ocr_pending'
         AND ${scannedOnSql(receiptId)}
       ORDER BY i.created_at, il.ctid`),
  );
  const out = new Map<string, WalkInItem>();
  const add = (i: Omit<WalkInItem, 'key'>) => {
    if (!i.name.trim()) return;
    const key = itemKey(i);
    if (!out.has(key) && out.size < ITEMS_MAX) out.set(key, { key, ...i });
  };
  for (const l of printed) {
    if (readChargeLineIds(l.ocr_payload).has(l.id)) continue;
    add({
      name: l.name ?? l.canonical_name ?? '',
      nameEn: l.name_en ?? l.product_name_en ?? null,
      unit: l.unit || DEFAULT_UNIT,
      productId: l.product_id ?? null,
      supplierSku: l.supplier_sku ?? null,
      from: 'invoice',
    });
  }
  const guide = await buildOrderGuide(db, { restaurantId, supplierId: w.supplierId });
  for (const g of guide.rows) add({ name: g.name, nameEn: g.nameEn, unit: g.unit, productId: g.productId, supplierSku: null, from: 'usual' });
  const list = rowsOf<Record<string, string | null>>(
    await db.execute(sql`
      SELECT coalesce(p.canonical_name, c.supplier_name_raw) AS name, p.name_en, coalesce(c.unit, p.default_unit) AS unit, c.product_id, c.supplier_sku
        FROM supplier_catalog_items c
        LEFT JOIN products p ON p.id = c.product_id AND p.restaurant_id = c.restaurant_id
       WHERE c.restaurant_id = ${restaurantId}::uuid AND c.supplier_id = ${w.supplierId}::uuid AND c.active
       ORDER BY 1, c.id LIMIT ${ITEMS_MAX}`),
  );
  for (const c of list) {
    add({ name: c.name ?? '', nameEn: c.name_en ?? null, unit: c.unit || DEFAULT_UNIT, productId: c.product_id ?? null, supplierSku: c.product_id ? null : (c.supplier_sku ?? null), from: 'list' });
  }
  return { items: [...out.values()], invoiceRead: printed.length > 0 };
}

/** One more item on the count. The same item in the same unit is the line already there. */
export async function addWalkInLine(
  db: Database,
  session: WalkInSession,
  input: { receiptId: string; name: string; unit: string; productId?: string | null; supplierSku?: string | null },
): Promise<{ poLineId: string; grLineId: string; alreadyExisted: boolean }> {
  const w = await openWalkIn(db, session.restaurantId, input.receiptId);
  const name = input.name.trim();
  const unit = input.unit.trim();
  const productId = input.productId ?? null;
  const supplierSku = input.supplierSku?.trim() || null;
  if (productId) {
    const [own] = rowsOf(await db.execute(sql`SELECT 1 FROM products WHERE id = ${productId}::uuid AND restaurant_id = ${session.restaurantId}::uuid`));
    if (!own) throw new TRPCError({ code: 'NOT_FOUND', message: 'product not found' });
  }
  const existing = await db
    .select({ poLineId: poLines.id, grLineId: grLines.id, productId: poLines.productId, supplierSku: poLines.supplierSku, name: poLines.rawDescription, unit: poLines.unit })
    .from(poLines)
    .innerJoin(grLines, and(eq(grLines.poLineId, poLines.id), eq(grLines.grId, input.receiptId)))
    .where(eq(poLines.poId, w.poId));
  const key = itemKey({ productId, supplierSku, name, unit });
  const same = existing.find(
    (l) =>
      itemKey({ productId: l.productId, supplierSku: l.supplierSku, name: l.name ?? '', unit: l.unit }) === key ||
      (l.unit === unit && normalizeLinkName(l.name ?? '') === normalizeLinkName(name)),
  );
  if (same) return { poLineId: same.poLineId, grLineId: same.grLineId, alreadyExisted: true };
  if (existing.length >= 300) throw new TRPCError({ code: 'BAD_REQUEST', message: 'too many lines' });

  // qty_ordered is 0 until the delivery is confirmed: nobody recorded an order, and no screen shows it.
  const [pl] = await db
    .insert(poLines)
    .values({ poId: w.poId, productId, supplierSku, rawDescription: name, qtyOrdered: '0', unit })
    .returning({ id: poLines.id });
  const [gl] = await db
    .insert(grLines)
    .values({ grId: input.receiptId, poLineId: pl!.id, productId, qtyReceived: '0', qtyRejected: '0' })
    .returning({ id: grLines.id });
  return { poLineId: pl!.id, grLineId: gl!.id, alreadyExisted: false };
}

/** An item added by mistake. */
export async function removeWalkInLine(db: Database, session: WalkInSession, input: { receiptId: string; grLineId: string }): Promise<{ ok: true }> {
  const w = await openWalkIn(db, session.restaurantId, input.receiptId);
  const [line] = await db
    .select({ poLineId: grLines.poLineId, qty: grLines.qtyReceived, rejected: grLines.qtyRejected, name: poLines.rawDescription })
    .from(grLines)
    .leftJoin(poLines, eq(poLines.id, grLines.poLineId))
    .where(and(eq(grLines.id, input.grLineId), eq(grLines.grId, input.receiptId)))
    .limit(1);
  if (!line) return { ok: true }; // a second press
  await db.delete(grLines).where(and(eq(grLines.id, input.grLineId), eq(grLines.grId, input.receiptId)));
  if (line.poLineId) await db.delete(poLines).where(and(eq(poLines.id, line.poLineId), eq(poLines.poId, w.poId)));
  await recordAudit(db, {
    restaurantId: session.restaurantId,
    userId: session.userId,
    action: 'receipt.walk_in_line_removed',
    entityType: 'goods_receipt',
    entityId: input.receiptId,
    before: { name: line.name, qtyReceived: line.qty, qtyRejected: line.rejected },
  });
  return { ok: true };
}

/* ── The answer of the owner or management ───────────────────────────────── */

export interface WalkInInvoice {
  id: string;
  number: string | null;
  /** ₪ including VAT, or null when the total was not read. */
  totalInclVat: number | null;
  /** Photographed on this delivery; otherwise the nearest invoice of the supplier that came with no order. */
  scanned: boolean;
}

/**
 * The invoices (alias i, its last run r) that may belong to a delivery: already matched to it,
 * photographed on it, or an arrival with no order of the same supplier within the match's own days.
 * Never a copy, a consolidated invoice, or one already released for payment.
 */
const mayBelongSql = (w: Record<'restaurantId' | 'supplierId' | 'receiptId' | 'poId' | 'receivedAt', SqlFragment>) => sql`invoices i
        LEFT JOIN LATERAL (SELECT mr.id, mr.po_id FROM match_runs mr
                            WHERE mr.invoice_id = i.id AND mr.restaurant_id = i.restaurant_id
                            ORDER BY mr.run_at DESC, mr.id DESC LIMIT 1) r ON true
       WHERE i.restaurant_id = ${w.restaurantId} AND i.supplier_id = ${w.supplierId}
         AND NOT ${invoiceRematchLockedSql(sql`i.status`)}
         AND NOT coalesce((i.ocr_payload -> 'raw') ?| array['duplicateOf', 'paidWith'], false)
         AND coalesce(i.ocr_payload -> 'raw' ->> 'kind', '') NOT IN ('consolidated', 'delivery_note')
         AND (${scannedOnSql(w.receiptId)} OR r.po_id = ${w.poId}
           OR (r.id IS NOT NULL AND r.po_id IS NULL AND (i.ocr_payload -> 'raw' ->> 'scanGrId') IS NULL
               AND abs(extract(epoch FROM (coalesce(i.invoice_date, i.created_at) - ${w.receivedAt}))) <= ${PO_MATCH_WINDOW_DAYS * 86_400}))`;

/** Those invoices of one delivery, the surest first. */
async function invoicesOf(db: Database, restaurantId: string, w: WalkInRow): Promise<WalkInInvoice[]> {
  const at = w.receivedAt.toISOString();
  const rows = rowsOf<{ id: string; number: string | null; total: string | null; scanned: boolean }>(
    await db.execute(sql`
      SELECT i.id, i.invoice_number AS number, i.total_incl_vat::text AS total,
             (${scannedOnSql(w.receiptId)} OR coalesce(r.po_id = ${w.poId}::uuid, false)) AS scanned
        FROM ${mayBelongSql({ restaurantId: sql`${restaurantId}::uuid`, supplierId: sql`${w.supplierId}::uuid`, receiptId: sql`${w.receiptId}::text`, poId: sql`${w.poId}::uuid`, receivedAt: sql`${at}::timestamptz` })}
       ORDER BY coalesce(r.po_id = ${w.poId}::uuid, false) DESC, ${scannedOnSql(w.receiptId)} DESC,
                abs(extract(epoch FROM (coalesce(i.invoice_date, i.created_at) - ${at}::timestamptz))), i.created_at DESC, i.id
       LIMIT 20`),
  );
  return rows.map((r) => ({ id: r.id, number: r.number, totalInclVat: r.total == null ? null : Number(r.total), scanned: r.scanned === true }));
}

export interface WalkInLine {
  poLineId: string;
  name: string;
  nameEn: string | null;
  unit: string;
  /** What was counted as kept, and what was sent back. */
  qty: number;
  rejected: number;
  /** ₪ for one unit before VAT, or null: unknown, which is never ₪0. */
  expectedPrice: number | null;
  priceSource: ExpectedPriceSource | null;
}

interface PricedLine extends WalkInLine {
  grLineId: string;
  productId: string | null;
  linkProductId: string | null;
  linkSku: string | null;
}

/** The counted lines. A typed name that is exactly a name on the delivery's invoice takes that line's product. */
async function countedLines(db: Database, restaurantId: string, w: WalkInRow, invoiceId: string | null): Promise<PricedLine[]> {
  const rows = rowsOf<Record<string, string | null> & { gr_line_id: string; po_line_id: string; unit: string }>(
    await db.execute(sql`
      SELECT gl.id AS gr_line_id, pl.id AS po_line_id, pl.product_id, pl.supplier_sku, pl.raw_description, pl.raw_description_en, pl.unit,
             pl.unit_price_expected::text AS price, gl.qty_received::text AS qty, gl.qty_rejected::text AS rejected, p.canonical_name, p.name_en
        FROM gr_lines gl
        JOIN po_lines pl ON pl.id = gl.po_line_id AND pl.po_id = ${w.poId}::uuid
        LEFT JOIN products p ON p.id = pl.product_id AND p.restaurant_id = ${restaurantId}::uuid
       WHERE gl.gr_id = ${w.receiptId}::uuid
       ORDER BY coalesce(pl.raw_description, p.canonical_name), pl.id`),
  );
  const nameOf = (raw: string | null | undefined) => normalizeLinkName(raw ?? '');
  const byName = new Map<string, Array<{ product_id: string | null; supplier_sku: string | null }>>();
  if (invoiceId && rows.some((r) => !r.product_id && !r.supplier_sku)) {
    const printed = rowsOf<{ name: string | null; product_id: string | null; supplier_sku: string | null }>(
      await db.execute(sql`SELECT il.raw_description AS name, il.product_id, il.supplier_sku FROM invoice_lines il
        JOIN invoices i ON i.id = il.invoice_id AND i.restaurant_id = ${restaurantId}::uuid WHERE i.id = ${invoiceId}::uuid`),
    );
    for (const l of printed) byName.set(nameOf(l.name), [...(byName.get(nameOf(l.name)) ?? []), l]);
  }
  return rows.map((r) => {
    const twins = !r.product_id && !r.supplier_sku ? (byName.get(nameOf(r.raw_description)) ?? []) : [];
    const twin = twins.length === 1 ? twins[0]! : null;
    return {
      poLineId: r.po_line_id,
      grLineId: r.gr_line_id,
      name: r.raw_description ?? r.canonical_name ?? '',
      nameEn: r.raw_description_en ?? r.name_en ?? null,
      unit: r.unit,
      qty: Number(r.qty),
      rejected: Number(r.rejected),
      productId: r.product_id ?? twin?.product_id ?? null,
      linkProductId: twin?.product_id ?? null,
      linkSku: twin?.supplier_sku ?? null,
      expectedPrice: r.price == null ? null : Number(r.price),
      priceSource: null,
    };
  });
}

/** The expected price of each line: the contract, the last price, the price list. Never the invoice (decision 21). */
async function priced(db: Database, restaurantId: string, w: WalkInRow, lines: PricedLine[]): Promise<PricedLine[]> {
  const prices = await resolveExpectedPrice(db, {
    restaurantId,
    supplierId: w.supplierId,
    at: w.receivedAt,
    lines: lines.filter((l) => l.productId).map((l) => ({ productId: l.productId!, unit: l.unit })),
  });
  return lines.map((l) => {
    const p = l.productId ? prices.get(orderPriceKey(l.productId, l.unit)) : undefined;
    return { ...l, expectedPrice: p?.unitPrice ?? null, priceSource: p?.source ?? null };
  });
}

interface StoredAnswer {
  action: string;
  userId: string | null;
  at: Date;
  after: { role?: UserRole | null; prices?: Array<{ lineId: string; source: ExpectedPriceSource | null }>; invoiceId?: string | null } | null;
  before: { role?: UserRole | null } | null;
}

/** The last answer on the receipt, an undo included. */
async function lastAnswer(db: Database, restaurantId: string, receiptId: string, only?: 'receipt.walk_in_confirmed'): Promise<StoredAnswer | null> {
  const [r] = rowsOf<{ action: string; user_id: string | null; at: unknown; after: StoredAnswer['after']; before: StoredAnswer['before'] }>(
    await db.execute(sql`SELECT action, user_id, at, after, before FROM audit_log
      WHERE entity_type = 'goods_receipt' AND entity_id = ${receiptId}::uuid AND restaurant_id = ${restaurantId}::uuid
        AND action IN (${only ? sql`${only}` : sql`'receipt.walk_in_confirmed', 'receipt.walk_in_rejected', 'receipt.walk_in_undone'`})
      ORDER BY at DESC, id DESC LIMIT 1`),
  );
  return r ? { action: r.action, userId: r.user_id, at: new Date(isoOf(r.at)), after: r.after, before: r.before } : null;
}

/** Who closed the count: the role, never the name. */
async function countOf(db: Database, restaurantId: string, receiptId: string): Promise<{ role: UserRole | null; at: string | null }> {
  const [r] = rowsOf<{ role: UserRole | null; at: unknown }>(
    await db.execute(sql`SELECT m.role, a.at FROM audit_log a
      LEFT JOIN memberships m ON m.user_id = a.user_id AND m.restaurant_id = a.restaurant_id
      WHERE a.entity_type = 'goods_receipt' AND a.entity_id = ${receiptId}::uuid AND a.restaurant_id = ${restaurantId}::uuid
        AND a.action = 'goods_receipt.closed' ORDER BY a.at DESC LIMIT 1`),
  );
  return { role: r?.role ?? null, at: r?.at == null ? null : isoOf(r.at) };
}

/**
 * counting   the goods are still being counted;
 * waiting    counted, nobody answered;
 * owner      management confirmed, and the invoice that came is at the owner's limit: the owner confirms too;
 * confirmed / rejected.
 */
export type WalkInState = 'counting' | 'waiting' | 'owner' | 'confirmed' | 'rejected';

export interface WalkInReview {
  receiptId: string;
  poId: string;
  supplierName: string;
  supplierNameEn: string | null;
  state: WalkInState;
  countedByRole: UserRole | null;
  countedAt: string | null;
  lines: WalkInLine[];
  invoice: WalkInInvoice | null;
  /** The invoice is at the owner's limit: only the owner confirms. */
  ownerOnly: boolean;
  /** The limit, in ₪ including VAT. */
  ownerLimit: number;
  /** The viewer may say "it was ordered" now. */
  canConfirm: boolean;
  /** The viewer may say "it was not ordered" now. */
  canReject: boolean;
  answeredByRole: UserRole | null;
  answeredAt: string | null;
  /** What the screen showed: an answer on anything else is refused. */
  version: string;
}

async function load(db: Database, session: WalkInSession, by: { receiptId: string } | { poId: string }, invoiceId?: string) {
  const { restaurantId } = session;
  const w = await walkInOf(db, restaurantId, by);
  const [rest] = await db.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  const settings = (rest?.settings ?? null) as RestaurantSettings | null;
  const candidates = await invoicesOf(db, restaurantId, w);
  const invoice = invoiceOfAnswer(candidates, invoiceId);
  const confirmed = w.poStatus !== 'draft' && w.poStatus !== 'cancelled';
  const [answer, confirmation] = [await lastAnswer(db, restaurantId, w.receiptId), confirmed ? await lastAnswer(db, restaurantId, w.receiptId, 'receipt.walk_in_confirmed') : null];
  const raw = await countedLines(db, restaurantId, w, confirmed ? null : (invoice?.id ?? null));
  const sourceOf = new Map((confirmation?.after?.prices ?? []).map((p) => [p.lineId, p.source]));
  const lines = confirmed ? raw.map((l) => ({ ...l, priceSource: sourceOf.get(l.poLineId) ?? null })) : await priced(db, restaurantId, w, raw);

  const ownerOnly = candidates.some((i) => (i.scanned || i.id === invoice?.id) && atOwnerLimit(settings, i.totalInclVat));
  const standing = answer?.after?.role ?? null;
  const state: WalkInState =
    w.poStatus === 'cancelled'
      ? 'rejected'
      : confirmed
        ? ownerOnly && standing !== 'owner'
          ? 'owner'
          : 'confirmed'
        : w.receiptStatus === 'pending'
          ? 'counting'
          : 'waiting';
  const may = session.role === 'owner' || (session.role === 'manager' && !ownerOnly);
  const version = createHash('sha256')
    .update(
      JSON.stringify([w.poStatus, w.receiptStatus, answer?.at.toISOString() ?? null, ownerOnly, invoice?.id ?? null, lines.map((l) => [l.poLineId, l.qty, l.rejected, l.unit, l.expectedPrice, l.priceSource])]),
    )
    .digest('hex')
    .slice(0, 32);
  return { w, settings, lines, invoice, ownerOnly, standing, state, answer, confirmed, may, version };
}

export async function walkInReview(
  db: Database,
  session: WalkInSession,
  by: { receiptId: string } | { poId: string },
  invoiceId?: string,
): Promise<WalkInReview> {
  const d = await load(db, session, by, invoiceId);
  const counted = await countOf(db, session.restaurantId, d.w.receiptId);
  return {
    receiptId: d.w.receiptId,
    poId: d.w.poId,
    supplierName: d.w.supplierName,
    supplierNameEn: d.w.supplierNameEn,
    state: d.state,
    countedByRole: counted.role,
    countedAt: counted.at,
    lines: d.lines.map(({ poLineId, name, nameEn, unit, qty, rejected, expectedPrice, priceSource }) => ({ poLineId, name, nameEn, unit, qty, rejected, expectedPrice, priceSource })),
    invoice: d.invoice,
    ownerOnly: d.ownerOnly,
    ownerLimit: ownerLimitOf(d.settings),
    canConfirm: d.may && (d.state === 'waiting' || d.state === 'owner'),
    canReject: d.may && d.state === 'waiting',
    answeredByRole: d.state === 'confirmed' || d.state === 'owner' || d.state === 'rejected' ? d.standing : null,
    answeredAt: d.state === 'confirmed' || d.state === 'owner' || d.state === 'rejected' ? (d.answer?.at.toISOString() ?? null) : null,
    version: d.version,
  };
}

/**
 * The deliveries waiting for an answer, the oldest first: counted ones, and those management confirmed
 * while an invoice at the owner's limit may be theirs. Decided in SQL, and the newest 50 are kept: this
 * runs with every page, and a delivery whose invoice never came must not take the place of today's.
 */
export async function walkInsWaiting(db: Database, session: WalkInSession): Promise<WalkInReview[]> {
  const [rest] = await db.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, session.restaurantId)).limit(1);
  const limitAgorot = Math.round(ownerLimitOf(rest?.settings as RestaurantSettings | null) * 100);
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT w.id FROM (
        SELECT gr.id, gr.received_at FROM goods_receipts gr
          JOIN purchase_orders po ON po.id = gr.po_id AND po.restaurant_id = gr.restaurant_id
         WHERE gr.restaurant_id = ${session.restaurantId}::uuid AND po.kind = 'walk_in' AND gr.status <> 'pending'
           AND (po.status = 'draft' OR (po.status = 'closed'
                AND EXISTS (SELECT 1 FROM ${mayBelongSql({ restaurantId: sql`gr.restaurant_id`, supplierId: sql`po.supplier_id`, receiptId: sql`gr.id::text`, poId: sql`po.id`, receivedAt: sql`gr.received_at` })}
                              AND round(i.total_incl_vat * 100) >= ${limitAgorot})
                AND NOT ${ownerConfirmedSql('po')}))
         ORDER BY (po.status = 'draft') DESC, gr.received_at DESC, gr.id LIMIT 50) w
       ORDER BY w.received_at, w.id`),
  );
  const out: WalkInReview[] = [];
  for (const r of rows) {
    const v = await walkInReview(db, session, { receiptId: r.id });
    if (v.state === 'waiting' || v.state === 'owner') out.push(v);
  }
  return out;
}

/** The delivery an invoice with no order may belong to: the one it was photographed on, else the nearest one waiting. */
export async function walkInForInvoice(db: Database, session: WalkInSession, invoiceId: string): Promise<WalkInReview | null> {
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      SELECT gr.id FROM invoices i
        JOIN purchase_orders po ON po.restaurant_id = i.restaurant_id AND po.supplier_id = i.supplier_id AND po.kind = 'walk_in'
        JOIN goods_receipts gr ON gr.po_id = po.id AND gr.restaurant_id = po.restaurant_id
       WHERE i.id = ${invoiceId}::uuid AND i.restaurant_id = ${session.restaurantId}::uuid
         AND (i.ocr_payload -> 'raw' ->> 'scanGrId' IS NULL OR i.ocr_payload -> 'raw' ->> 'scanGrId' = gr.id::text)
         AND po.status <> 'cancelled'
         AND abs(extract(epoch FROM (coalesce(i.invoice_date, i.created_at) - gr.received_at))) <= ${PO_MATCH_WINDOW_DAYS * 86_400}
       ORDER BY coalesce(i.ocr_payload -> 'raw' ->> 'scanGrId' = gr.id::text, false) DESC,
                abs(extract(epoch FROM (coalesce(i.invoice_date, i.created_at) - gr.received_at))), gr.id
       LIMIT 10`),
  );
  for (const r of rows) {
    const v = await walkInReview(db, session, { receiptId: r.id }, invoiceId);
    if (v.invoice?.id === invoiceId) return v;
  }
  return null;
}

const ownerOnly = (settings: RestaurantSettings | null) =>
  appError('FORBIDDEN', 'walkIn.ownerOnly', 'בסכום הזה רק הבעלים מאשרים', { limit: ownerLimitOf(settings) });
const stale = () => appError('CONFLICT', 'walkIn.stale', 'הקבלה השתנתה בינתיים, בדקו שוב');

/**
 * The locks an answer needs, in the repository's order: the invoice rows it will write, then the receipt
 * (a close in flight), then the order row (a match that reads it). `of` names the invoices; what is
 * read again under the locks may name others, and then the answer is refused as out of date.
 */
async function lockForAnswer(db: Database, session: WalkInSession, receiptId: string, of?: (w: WalkInRow) => Promise<string[]>): Promise<Set<string>> {
  const w = await walkInOf(db, session.restaurantId, { receiptId });
  const ids = of ? await of(w) : [];
  if (ids.length > 0) {
    await db.execute(sql`SELECT 1 FROM invoices WHERE restaurant_id = ${session.restaurantId}::uuid AND id IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})
      ORDER BY id FOR NO KEY UPDATE`);
  }
  await lockReceipt(db, receiptId);
  await db.execute(sql`SELECT 1 FROM purchase_orders WHERE id = ${w.poId}::uuid AND restaurant_id = ${session.restaurantId}::uuid FOR UPDATE`);
  return new Set(ids);
}

/** The invoice an answer is about: the one whose screen was answered, else the surest. */
const invoiceOfAnswer = (candidates: readonly WalkInInvoice[], invoiceId?: string) => (invoiceId ? candidates.find((i) => i.id === invoiceId) : candidates[0]) ?? null;

export interface WalkInAnswer {
  receiptId: string;
  /** `WalkInReview.version` of the screen that was answered. */
  version: string;
  /** The invoice whose decision screen was answered, when it was one. */
  invoiceId?: string;
}

/**
 * "It was ordered." The counted quantity becomes the order's, with the expected prices the screen
 * showed; the order is real and closed (never sent, never late); the receipt stands. The invoice of the
 * delivery is pinned to it: the caller queues the one re-match (queueRematchOnPoSent). At the
 * owner's limit only the owner says it; a second confirmation by the owner changes no line.
 */
export async function confirmWalkIn(db: Database, session: WalkInSession, input: WalkInAnswer): Promise<{ poId: string; invoiceId: string | null }> {
  const { restaurantId, userId, role } = session;
  const locked = await lockForAnswer(db, session, input.receiptId, async (w) => {
    const invoice = invoiceOfAnswer(await invoicesOf(db, restaurantId, w), input.invoiceId);
    return invoice ? [invoice.id] : [];
  });
  const d = await load(db, session, { receiptId: input.receiptId }, input.invoiceId);
  if (d.version !== input.version || (d.state !== 'waiting' && d.state !== 'owner') || (d.invoice && !locked.has(d.invoice.id))) throw stale();
  if (!d.may) throw ownerOnly(d.settings);

  if (!d.confirmed) {
    let total: number | null = 0;
    for (const l of d.lines) {
      const price = l.expectedPrice == null ? null : String(l.expectedPrice);
      await db
        .update(poLines)
        .set({
          qtyOrdered: String(l.qty),
          unitPriceExpected: price,
          ...(l.linkProductId ? { productId: l.linkProductId } : {}),
          ...(l.linkSku ? { supplierSku: l.linkSku } : {}),
        })
        .where(and(eq(poLines.id, l.poLineId), eq(poLines.poId, d.w.poId)));
      if (l.linkProductId) await db.update(grLines).set({ productId: l.linkProductId }).where(and(eq(grLines.id, l.grLineId), eq(grLines.grId, input.receiptId)));
      const line = price == null ? null : lineTotalAgorot(String(l.qty), price);
      total = total == null || line == null ? null : total + line;
    }
    await db
      .update(purchaseOrders)
      .set({ status: 'closed', expectedDeliveryAt: d.w.receivedAt, totalEstimated: total == null ? null : agorotToPlain(total), updatedAt: new Date() })
      .where(and(eq(purchaseOrders.id, d.w.poId), eq(purchaseOrders.restaurantId, restaurantId)));
  } else {
    // The re-match is keyed by the order's last change (rematchOnPoSent): this answer is a new one.
    await db.update(purchaseOrders).set({ updatedAt: new Date() }).where(and(eq(purchaseOrders.id, d.w.poId), eq(purchaseOrders.restaurantId, restaurantId)));
  }
  if (d.invoice) await pinInvoice(db, restaurantId, d.invoice.id, d.w.poId);
  await recordAudit(db, {
    restaurantId,
    userId,
    action: 'receipt.walk_in_confirmed',
    entityType: 'goods_receipt',
    entityId: input.receiptId,
    before: { poStatus: d.w.poStatus, role: d.confirmed ? d.standing : null },
    after: {
      poId: d.w.poId,
      role,
      invoiceId: d.invoice?.id ?? null,
      atOwnerLimit: d.ownerOnly,
      prices: d.lines.map((l) => ({ lineId: l.poLineId, source: l.priceSource })),
    },
  });
  return { poId: d.w.poId, invoiceId: d.invoice?.id ?? null };
}

/** The invoice follows this delivery (`linkPinPoId`, the pin an order question leaves): its next match is against it. */
async function pinInvoice(db: Database, restaurantId: string, invoiceId: string, poId: string): Promise<void> {
  await db.execute(sql`UPDATE invoices SET ocr_payload = coalesce(ocr_payload, '{}'::jsonb) || jsonb_build_object('linkPinPoId', ${poId}::text)
    WHERE id = ${invoiceId}::uuid AND restaurant_id = ${restaurantId}::uuid`);
}

/** "It was not ordered." No money moves: the invoice stays an arrival with no order, decided as today. */
export async function rejectWalkIn(db: Database, session: WalkInSession, input: WalkInAnswer): Promise<{ poId: string }> {
  await lockForAnswer(db, session, input.receiptId);
  const d = await load(db, session, { receiptId: input.receiptId }, input.invoiceId);
  if (d.version !== input.version || d.state !== 'waiting') throw stale();
  if (!d.may) throw ownerOnly(d.settings);
  await db
    .update(purchaseOrders)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(and(eq(purchaseOrders.id, d.w.poId), eq(purchaseOrders.restaurantId, session.restaurantId)));
  await recordAudit(db, {
    restaurantId: session.restaurantId,
    userId: session.userId,
    action: 'receipt.walk_in_rejected',
    entityType: 'goods_receipt',
    entityId: input.receiptId,
    before: { poStatus: 'draft' },
    after: { poId: d.w.poId, role: session.role },
  });
  return { poId: d.w.poId };
}

/**
 * Take the last answer back, by the person who gave it. Returns the invoices to match again. Refused
 * once an invoice of the delivery was released for payment, or a gap of it was decided.
 */
export async function undoWalkIn(db: Database, session: WalkInSession, receiptId: string): Promise<{ poId: string; rematch: string[] }> {
  const { restaurantId } = session;
  const usedBy = async (w: WalkInRow) =>
    rowsOf<{ id: string; decided: boolean }>(
      await db.execute(sql`
        SELECT i.id, (${invoiceRematchLockedSql(sql`i.status`)} OR EXISTS (
                 SELECT 1 FROM discrepancies d JOIN match_runs mr ON mr.id = d.match_run_id AND mr.po_id = ${w.poId}::uuid
                  WHERE mr.invoice_id = i.id AND d.restaurant_id = i.restaurant_id AND d.resolved_by IS NOT NULL)) AS decided
          FROM invoices i
         WHERE i.restaurant_id = ${restaurantId}::uuid
           AND (i.ocr_payload ->> 'linkPinPoId' = ${w.poId}
             OR EXISTS (SELECT 1 FROM match_runs mr WHERE mr.invoice_id = i.id AND mr.restaurant_id = i.restaurant_id AND mr.po_id = ${w.poId}::uuid))
         ORDER BY i.id`),
    );
  const locked = await lockForAnswer(db, session, receiptId, async (w) => (await usedBy(w)).map((u) => u.id));
  const w = await walkInOf(db, restaurantId, { receiptId });
  const answer = await lastAnswer(db, restaurantId, receiptId);
  const tooLate = () => appError('CONFLICT', 'walkIn.undoTooLate', 'כבר אי אפשר לבטל את התשובה');
  if (!answer || answer.action === 'receipt.walk_in_undone' || answer.userId !== session.userId) throw tooLate();
  if (Date.now() - answer.at.getTime() > WALK_IN_UNDO_MS) throw tooLate();

  const standing = answer.action === 'receipt.walk_in_confirmed' ? (answer.before?.role ?? null) : null;
  let rematch: string[] = [];
  if (answer.action === 'receipt.walk_in_confirmed') {
    const used = await usedBy(w);
    if (used.some((u) => u.decided)) throw tooLate();
    if (used.some((u) => !locked.has(u.id))) throw stale();
    rematch = used.map((u) => u.id);
    if ((answer.before?.role ?? null) === null) {
      await db.execute(sql`UPDATE invoices SET ocr_payload = ocr_payload - 'linkPinPoId'
        WHERE restaurant_id = ${restaurantId}::uuid AND ocr_payload ->> 'linkPinPoId' = ${w.poId}`);
    }
  }
  if (standing === null) {
    await db
      .update(purchaseOrders)
      .set({ status: 'draft', expectedDeliveryAt: null, totalEstimated: null, updatedAt: new Date() })
      .where(and(eq(purchaseOrders.id, w.poId), eq(purchaseOrders.restaurantId, restaurantId)));
    await db.update(poLines).set({ qtyOrdered: '0', unitPriceExpected: null }).where(eq(poLines.poId, w.poId));
  }
  await recordAudit(db, {
    restaurantId,
    userId: session.userId,
    action: 'receipt.walk_in_undone',
    entityType: 'goods_receipt',
    entityId: receiptId,
    before: { answer: answer.action, role: answer.after?.role ?? null },
    after: { poId: w.poId, role: standing },
  });
  return { poId: w.poId, rematch };
}
