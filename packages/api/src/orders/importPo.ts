import { TRPCError } from '@trpc/server';
import {
  and,
  eq,
  goodsReceipts,
  inArray,
  isNull,
  poLines,
  purchaseOrders,
  sql,
  suppliers,
  type Database,
} from '@restomatch/db';
import { matchByAlias, matchBySku } from '@restomatch/catalog';
import { mulIls, quantizeIls, sumIls, toAgorot } from '@restomatch/matching';
import type { NormalizedPurchaseOrder } from '@restomatch/types';
import { qty3 } from './totals';
import { recordAudit } from '../audit';

/** ±₪ slack allowed between the PDF's printed totals and our agorot-exact recompute. */
const CHECKSUM_TOLERANCE_ILS = 1;

export interface ImportPoArgs {
  restaurantId: string;
  normalized: NormalizedPurchaseOrder;
  createdBy?: string | null;
}

export interface ImportPoChecksum {
  /** Σ(lineTotal | unitPrice×qty) reconciles with the printed ex-VAT total. */
  linesSumOk: boolean;
  /** ex-VAT × (1 + vatRate) reconciles with the printed incl-VAT total. */
  vatOk: boolean;
  computedExclVat: number;
  printedExclVat: number | null;
  printedInclVat: number | null;
  vatRate: number | null;
}

export interface ImportPoResult {
  poId: string;
  /** false → an existing PO with the same (platform, sourceRef) was updated. */
  created: boolean;
  supplierId: string;
  /** 'sent' when the checksum passed; 'draft' (needs review) when it failed. */
  status: 'sent' | 'draft';
  /** true → an existing DRAFT PO became 'sent' (G-04 Q4: its pinned invoices are re-matched). */
  promotedFromDraft: boolean;
  lineCount: number;
  mappedCount: number;
  unmappedCount: number;
  checksum: ImportPoChecksum;
}

function metaNum(meta: Record<string, unknown> | undefined, key: string): number | null {
  const v = meta?.[key];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
function metaStr(meta: Record<string, unknown> | undefined, key: string): string | null {
  const v = meta?.[key];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/** Per-line ex-VAT contribution: trust the printed line total, else price×qty. */
function lineExclVat(l: NormalizedPurchaseOrder['lines'][number]): number {
  if (typeof l.lineTotal === 'number') return l.lineTotal;
  if (typeof l.unitPrice === 'number') return mulIls(l.unitPrice, qty3(l.qty));
  return 0;
}

/** The identity of a line across re-imports: its SKU, else its printed name. */
function lineKey(l: { supplierSku: string | null; rawDescription: string | null }): string {
  return l.supplierSku ? `sku:${l.supplierSku}` : `name:${(l.rawDescription ?? '').trim()}`;
}

/**
 * Import a normalized purchase order (e.g. parsed from a Zestt PDF) into the
 * order tables, end to end:
 *   1. Self-validating checksum — Σ lines vs printed ex-VAT, and ex-VAT×(1+VAT)
 *      vs printed incl-VAT, in agorot. A failed checksum lands the PO as a
 *      'draft' for review instead of feeding garbage into matching.
 *   2. Supplier lookup-or-create, scoped to the restaurant (resolve by name;
 *      a Zestt PDF carries no stable platform supplier id).
 *   3. Staged, EXACT-only SKU/alias resolution per line (matchBySku → alias).
 *      Unresolved lines keep supplier_sku + raw description with productId=null
 *      for the mapping UI — never auto-link by fuzzy/embedding, never block.
 *   4. Idempotent upsert on (source_platform, source_ref): re-importing the same
 *      order updates the header and replaces po_lines, never duplicates.
 *
 * Runs inside the manager RLS transaction; every write is restaurant-scoped.
 */
export async function importPurchaseOrder(
  db: Database,
  args: ImportPoArgs,
): Promise<ImportPoResult> {
  const { restaurantId, normalized: po } = args;
  const meta = po.metadata as Record<string, unknown> | undefined;

  // A misread quantity (negative / not a number) is the user's document, not a 500.
  const badLine = po.lines.find((l) => !Number.isFinite(l.qty) || l.qty < 0 || qty3(l.qty) > 999_999_999);
  if (badLine) {
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `כמות לא תקינה בשורה "${badLine.rawDescription}" — בדקו את המסמך ונסו שוב`,
    });
  }

  // ── 1. Checksum (agorot-exact) ───────────────────────────────────────────
  const computedExclVat = sumIls(po.lines.map(lineExclVat));
  const printedExclVat = po.totalEstimated ?? null;
  const printedInclVat = metaNum(meta, 'totalInclVat');
  const vatRate = metaNum(meta, 'vatRate');
  const tolAgorot = toAgorot(CHECKSUM_TOLERANCE_ILS);

  const linesSumOk =
    printedExclVat == null
      ? true
      : Math.abs(toAgorot(computedExclVat) - toAgorot(printedExclVat)) <= tolAgorot;
  const vatOk =
    printedExclVat == null || printedInclVat == null || vatRate == null
      ? true
      : Math.abs(
          toAgorot(quantizeIls(printedExclVat * (1 + vatRate))) - toAgorot(printedInclVat),
        ) <= tolAgorot;
  const checksum: ImportPoChecksum = {
    linesSumOk,
    vatOk,
    computedExclVat,
    printedExclVat,
    printedInclVat,
    vatRate,
  };
  // A clean import is matchable ('sent'); a failed checksum waits for review.
  const status: 'sent' | 'draft' = linesSumOk && vatOk ? 'sent' : 'draft';

  // ── 2. Supplier lookup-or-create (restaurant-scoped) ──────────────────────
  const supplierName = po.supplierName.trim();
  const supplierId = await resolveSupplier(db, restaurantId, supplierName, vatRate, args.createdBy ?? null);

  // ── 3. Resolve each line (exact-only, staged) ─────────────────────────────
  const resolved = await Promise.all(
    po.lines.map(async (l) => {
      const sku = l.sku ?? null;
      let productId: string | null = null;
      if (sku) {
        productId = (await matchBySku(db, restaurantId, supplierId, sku))?.productId ?? null;
      }
      if (!productId) {
        productId =
          (await matchByAlias(db, restaurantId, supplierId, l.rawDescription))?.productId ?? null;
      }
      return {
        productId,
        supplierSku: sku,
        rawDescription: l.rawDescription,
        qtyOrdered: qty3(l.qty).toString(),
        unit: l.unit,
        unitPriceExpected: typeof l.unitPrice === 'number' ? l.unitPrice.toString() : null,
      };
    }),
  );
  const mappedCount = resolved.filter((r) => r.productId != null).length;

  // ── 4. Idempotent upsert on (source_platform, source_ref) ─────────────────
  const expectedDeliveryAt = po.expectedDeliveryAt ? new Date(po.expectedDeliveryAt) : null;
  const totalEstimated = printedExclVat != null ? printedExclVat.toFixed(2) : null;
  const vatRateStr = vatRate != null ? vatRate.toString() : null;
  const customerRef = metaStr(meta, 'customerOrderRef');
  const buyerName = metaStr(meta, 'buyerName');

  // restaurantId in the lookup is load-bearing: source_ref is only unique per
  // platform account, so two restaurants importing the same Zestt order id must
  // not collide. (po_restaurant_source_ref_unique — per restaurant since 0029 —
  // is the DB backstop.)
  // Locked: a re-import rewrites the row, and its previous VAT rate is the audit 'before' (#380 r7).
  const [existing] = await db
    .select({ id: purchaseOrders.id, status: purchaseOrders.status, vatRate: purchaseOrders.vatRate })
    .from(purchaseOrders)
    .where(
      and(
        eq(purchaseOrders.restaurantId, restaurantId),
        eq(purchaseOrders.sourcePlatform, 'zestt'),
        eq(purchaseOrders.sourceRef, po.externalId),
      ),
    )
    .limit(1)
    .for('no key update');

  let poId: string;
  let created: boolean;
  if (existing) {
    // A re-import may refresh an order that is still just an order. Once it was
    // cancelled, closed or received against, it is history: re-importing must
    // not un-cancel it or rewrite the lines a goods receipt points at.
    if (existing.status === 'cancelled' || existing.status === 'closed') {
      throw new TRPCError({ code: 'CONFLICT', message: 'ההזמנה הזו כבר נסגרה או בוטלה — לא ניתן לייבא אותה מחדש' });
    }
    const [receipt] = await db
      .select({ id: goodsReceipts.id })
      .from(goodsReceipts)
      .where(and(eq(goodsReceipts.poId, existing.id), eq(goodsReceipts.restaurantId, restaurantId)))
      .limit(1);
    if (receipt) {
      throw new TRPCError({ code: 'CONFLICT', message: 'כבר התחילה קבלה על ההזמנה הזו — לא ניתן לייבא אותה מחדש' });
    }
    poId = existing.id;
    created = false;
    // G-04 Q4: a draft promoted to 'sent' is a new send — stamp it, so its
    // re-match dedupe key differs from any earlier send of this PO.
    const promotes = existing.status === 'draft' && status === 'sent';
    const [updatedPo] = await db
      .update(purchaseOrders)
      .set({
        supplierId,
        expectedDeliveryAt,
        status,
        ...(promotes ? { sentAt: new Date() } : {}),
        totalEstimated,
        vatRate: vatRateStr,
        customerRef,
        buyerName,
        updatedAt: new Date(),
      })
      .where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.restaurantId, restaurantId)))
      .returning({ vatRate: purchaseOrders.vatRate });
    // The PO's VAT rate outranks the supplier's in the owner pay-approval Σ-lines figure: a
    // re-import that changes it leaves the same trail as a supplier rate change (#380 r7).
    // Compared on the STORED value (numeric(5,4)), so a parse that rounds to the same rate is
    // no change, and both sides are logged in the DB form (as suppliers.update does).
    const prevVat = existing.vatRate ?? null;
    const nextVat = updatedPo?.vatRate ?? null;
    if (prevVat !== nextVat) {
      await recordAudit(db, {
        restaurantId,
        userId: args.createdBy ?? null,
        action: 'purchase_order.vat_rate_changed',
        entityType: 'purchase_order',
        entityId: poId,
        before: { vatRate: prevVat },
        after: { vatRate: nextVat },
      });
    }
    // Upsert by line key: unchanged lines keep their ids (anything pointing at
    // them stays linked); new lines are inserted, dropped lines removed.
    const current = await db
      .select({ id: poLines.id, supplierSku: poLines.supplierSku, rawDescription: poLines.rawDescription })
      .from(poLines)
      .where(eq(poLines.poId, poId));
    const byKey = new Map<string, string[]>();
    for (const c of current) byKey.set(lineKey(c), [...(byKey.get(lineKey(c)) ?? []), c.id]);
    const fresh: typeof resolved = [];
    for (const r of resolved) {
      const id = byKey.get(lineKey(r))?.shift();
      if (id) await db.update(poLines).set(r).where(eq(poLines.id, id));
      else fresh.push(r);
    }
    const gone = [...byKey.values()].flat();
    if (gone.length > 0) await db.delete(poLines).where(inArray(poLines.id, gone));
    if (fresh.length > 0) await db.insert(poLines).values(fresh.map((r) => ({ poId, ...r })));
  } else {
    const [inserted] = await db
      .insert(purchaseOrders)
      .values({
        restaurantId,
        supplierId,
        expectedDeliveryAt,
        status,
        source: 'platform',
        sourcePlatform: 'zestt',
        sourceRef: po.externalId,
        totalEstimated,
        vatRate: vatRateStr,
        customerRef,
        buyerName,
        createdBy: args.createdBy ?? null,
      })
      .returning({ id: purchaseOrders.id });
    if (!inserted) throw new Error('failed to insert purchase order');
    poId = inserted.id;
    created = true;
  }

  if (created && resolved.length > 0) {
    await db.insert(poLines).values(resolved.map((r) => ({ poId, ...r })));
  }

  return {
    poId,
    created,
    supplierId,
    status,
    promotedFromDraft: !created && existing?.status === 'draft' && status === 'sent',
    lineCount: resolved.length,
    mappedCount,
    unmappedCount: resolved.length - mappedCount,
    checksum,
  };
}

/**
 * Resolve a supplier by restaurant-scoped name, or create one. A Zestt PDF has
 * no stable platform supplier id, so we key on the name within the tenant. New
 * suppliers get external_ref = `${restaurantId}::${name}`. The prefix predates
 * 0029 (when suppliers_external_ref_unique was GLOBAL); the index is now
 * per restaurant, and the prefix is kept so existing rows keep matching.
 */
async function resolveSupplier(
  db: Database,
  restaurantId: string,
  name: string,
  vatRate: number | null,
  createdBy: string | null,
): Promise<string> {
  const [match] = await db
    .select({ id: suppliers.id, sourcePlatform: suppliers.sourcePlatform, vatRate: suppliers.vatRate })
    .from(suppliers)
    .where(
      and(eq(suppliers.restaurantId, restaurantId), sql`lower(${suppliers.name}) = ${name.toLowerCase()}`),
    )
    .limit(1);

  if (match) {
    // Backfill platform + VAT on an existing manually-added supplier.
    if (!match.sourcePlatform) {
      await db.update(suppliers).set({ sourcePlatform: 'zestt' }).where(eq(suppliers.id, match.id));
    }
    // A VAT backfill (NULL → the PO's rate) feeds the owner pay-approval Σ-lines figure, so it
    // leaves the same trail as suppliers.update (#380 review 6). Only when the row really was
    // still NULL (guarded update), in this transaction.
    if (match.vatRate == null && vatRate != null) {
      const [filled] = await db
        .update(suppliers)
        .set({ vatRate: vatRate.toString() })
        .where(and(eq(suppliers.id, match.id), isNull(suppliers.vatRate)))
        .returning({ vatRate: suppliers.vatRate });
      if (filled) {
        await recordAudit(db, {
          restaurantId,
          userId: createdBy,
          action: 'supplier.vat_rate_changed',
          entityType: 'supplier',
          entityId: match.id,
          before: { vatRate: null },
          after: { vatRate: filled.vatRate },
        });
      }
    }
    return match.id;
  }

  const [inserted] = await db
    .insert(suppliers)
    .values({
      restaurantId,
      name,
      sourcePlatform: 'zestt',
      externalRef: `${restaurantId}::${name.toLowerCase()}`,
      vatRate: vatRate != null ? vatRate.toString() : null,
    })
    .returning({ id: suppliers.id });
  if (!inserted) throw new Error('failed to create supplier');
  return inserted.id;
}
