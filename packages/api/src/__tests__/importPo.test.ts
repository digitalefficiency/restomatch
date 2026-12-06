import { testDbUrl } from '@restomatch/db';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { and, auditLog, createDb, eq, goodsReceipts, poLines, productAliases, purchaseOrders, suppliers } from '@restomatch/db';
import type { NormalizedPurchaseOrder } from '@restomatch/types';
import { importPurchaseOrder } from '../orders/importPo';
import { resetDb, seedTenant, type Tenant } from './fixtures';

const TEST_DB_URL =
  testDbUrl();
const db = createDb(TEST_DB_URL);

let t: Tenant;
beforeEach(async () => {
  await resetDb(db);
  t = await seedTenant(db, 'impo');
});
afterAll(async () => {
  await resetDb(db);
});

/** A Zestt-shaped normalized PO addressed to the seeded supplier (by name). */
function makeNormalized(over: Partial<NormalizedPurchaseOrder> = {}): NormalizedPurchaseOrder {
  return {
    externalId: '7158745',
    platform: 'zestt',
    supplierExternalId: t.supplierName,
    supplierName: t.supplierName,
    expectedDeliveryAt: '2026-06-20T00:00:00.000Z',
    status: 'sent',
    currency: 'ILS',
    lines: [
      { sku: '300099', rawDescription: 'טיבון עגלה אנגוס טרי', qty: 12, unit: 'יח׳', unitPrice: 84, lineTotal: 1008 },
      { sku: '100026', rawDescription: 'עצמות עוף טרי', qty: 10, unit: 'ק״ג', unitPrice: 3, lineTotal: 30 },
    ],
    totalEstimated: 1038,
    metadata: {
      vatRate: 0.18,
      totalInclVat: Math.round(1038 * 1.18 * 100) / 100,
      customerOrderRef: '80234-2239',
      buyerName: 'מיטבר הרצליה',
    },
    ...over,
  };
}

describe('importPurchaseOrder', () => {
  it('imports a clean PO as sent, resolves the supplier by name, and writes lines + header', async () => {
    const res = await importPurchaseOrder(db, {
      restaurantId: t.restaurantId,
      normalized: makeNormalized(),
      createdBy: t.ownerUserId,
    });

    expect(res.created).toBe(true);
    expect(res.status).toBe('sent');
    expect(res.supplierId).toBe(t.supplierId); // resolved existing supplier by name
    expect(res.lineCount).toBe(2);
    expect(res.checksum.linesSumOk).toBe(true);
    expect(res.checksum.vatOk).toBe(true);

    const [po] = await db
      .select()
      .from(purchaseOrders)
      .where(eq(purchaseOrders.id, res.poId));
    expect(po?.sourcePlatform).toBe('zestt');
    expect(po?.sourceRef).toBe('7158745');
    expect(po?.customerRef).toBe('80234-2239');
    expect(po?.buyerName).toBe('מיטבר הרצליה');
    expect(po?.vatRate).toBe('0.1800');
    expect(po?.status).toBe('sent');

    const lines = await db.select().from(poLines).where(eq(poLines.poId, res.poId));
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => l.supplierSku).sort()).toEqual(['100026', '300099']);
    // Hebrew units preserved verbatim.
    expect(lines.find((l) => l.supplierSku === '300099')?.unit).toBe('יח׳');
  });

  it("a VAT backfill on an existing supplier (NULL → the PO's rate) writes supplier.vat_rate_changed with before/after (#380)", async () => {
    await db.update(suppliers).set({ vatRate: null }).where(eq(suppliers.id, t.supplierId));
    await importPurchaseOrder(db, { restaurantId: t.restaurantId, normalized: makeNormalized({ metadata: { vatRate: 0, totalInclVat: 1038 } }), createdBy: t.ownerUserId });
    const [sup] = await db.select({ vatRate: suppliers.vatRate }).from(suppliers).where(eq(suppliers.id, t.supplierId));
    expect(sup?.vatRate).toBe('0.0000');
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.action, 'supplier.vat_rate_changed'), eq(auditLog.entityId, t.supplierId)));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: t.ownerUserId, entityType: 'supplier', before: { vatRate: null }, after: { vatRate: '0.0000' } });
    // A re-import finds the rate already set: no second row.
    await importPurchaseOrder(db, { restaurantId: t.restaurantId, normalized: makeNormalized({ metadata: { vatRate: 0, totalInclVat: 1038 } }), createdBy: t.ownerUserId });
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'supplier.vat_rate_changed'))).toHaveLength(1);
  });

  it('a re-import that changes the PO\'s VAT rate writes purchase_order.vat_rate_changed; an unchanged re-import writes none (#380)', async () => {
    const first = await importPurchaseOrder(db, { restaurantId: t.restaurantId, normalized: makeNormalized(), createdBy: t.ownerUserId });
    const poRows = () => db.select().from(auditLog).where(eq(auditLog.action, 'purchase_order.vat_rate_changed'));
    // Same order, same 18%: no row.
    await importPurchaseOrder(db, { restaurantId: t.restaurantId, normalized: makeNormalized(), createdBy: t.ownerUserId });
    expect(await poRows()).toHaveLength(0);
    // Same order number re-imported at 0%: one row, before 18% → after 0, by the importer.
    await importPurchaseOrder(db, { restaurantId: t.restaurantId, normalized: makeNormalized({ metadata: { vatRate: 0, totalInclVat: 1038 } }), createdBy: t.ownerUserId });
    const [po] = await db.select({ vatRate: purchaseOrders.vatRate }).from(purchaseOrders).where(eq(purchaseOrders.id, first.poId));
    expect(Number(po?.vatRate)).toBe(0);
    const rows = await poRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: t.ownerUserId, entityType: 'purchase_order', entityId: first.poId });
    expect(rows[0]).toMatchObject({ before: { vatRate: '0.1800' }, after: { vatRate: '0.0000' } });
    // Back to 18%, then 0.18004 (stored as 0.1800 again): only the real change is logged.
    await importPurchaseOrder(db, { restaurantId: t.restaurantId, normalized: makeNormalized(), createdBy: t.ownerUserId });
    expect(await poRows()).toHaveLength(2);
    await importPurchaseOrder(db, {
      restaurantId: t.restaurantId,
      normalized: makeNormalized({ metadata: { vatRate: 0.18004, totalInclVat: Math.round(1038 * 1.18004 * 100) / 100 } }),
      createdBy: t.ownerUserId,
    });
    expect(await poRows()).toHaveLength(2);
  });

  it('is idempotent: re-importing the same order updates in place, never duplicates', async () => {
    const first = await importPurchaseOrder(db, {
      restaurantId: t.restaurantId,
      normalized: makeNormalized(),
      createdBy: t.ownerUserId,
    });
    const second = await importPurchaseOrder(db, {
      restaurantId: t.restaurantId,
      normalized: makeNormalized({ totalEstimated: 1038 }),
      createdBy: t.ownerUserId,
    });

    expect(second.created).toBe(false);
    expect(second.poId).toBe(first.poId);

    const rows = await db
      .select()
      .from(purchaseOrders)
      .where(
        and(
          eq(purchaseOrders.restaurantId, t.restaurantId),
          eq(purchaseOrders.sourcePlatform, 'zestt'),
          eq(purchaseOrders.sourceRef, '7158745'),
        ),
      );
    expect(rows).toHaveLength(1);
    const lines = await db.select().from(poLines).where(eq(poLines.poId, first.poId));
    expect(lines).toHaveLength(2); // replaced, not appended
  });

  it('resolves a line to a product when a SKU alias already exists', async () => {
    await db.insert(productAliases).values({
      productId: t.productId,
      supplierId: t.supplierId,
      supplierSku: '300099',
      supplierNameRaw: 'טיבון',
      confidence: '1.000',
    });

    const res = await importPurchaseOrder(db, {
      restaurantId: t.restaurantId,
      normalized: makeNormalized(),
      createdBy: t.ownerUserId,
    });

    expect(res.mappedCount).toBe(1);
    expect(res.unmappedCount).toBe(1);
    const mapped = await db
      .select()
      .from(poLines)
      .where(and(eq(poLines.poId, res.poId), eq(poLines.supplierSku, '300099')));
    expect(mapped[0]?.productId).toBe(t.productId);
  });

  it('holds a PO as draft when the totals checksum fails', async () => {
    // Lines sum to 1038 but the printed ex-VAT total claims 9999 → checksum fail.
    const res = await importPurchaseOrder(db, {
      restaurantId: t.restaurantId,
      normalized: makeNormalized({ totalEstimated: 9999 }),
      createdBy: t.ownerUserId,
    });
    expect(res.status).toBe('draft');
    expect(res.checksum.linesSumOk).toBe(false);
  });
});

describe('importPurchaseOrder — re-import safety (orders audit P2)', () => {
  const imp = (over: Partial<NormalizedPurchaseOrder> = {}) =>
    importPurchaseOrder(db, { restaurantId: t.restaurantId, normalized: makeNormalized(over), createdBy: t.ownerUserId });

  it('keeps line ids for unchanged lines, inserts new ones, removes dropped ones', async () => {
    const first = await imp();
    const before = await db.select().from(poLines).where(eq(poLines.poId, first.poId));
    const keepId = before.find((l) => l.supplierSku === '300099')!.id;
    await imp({
      lines: [
        { sku: '300099', rawDescription: 'טיבון עגלה אנגוס טרי', qty: 14, unit: 'יח׳', unitPrice: 84, lineTotal: 1176 },
        { sku: '555', rawDescription: 'כבד עוף', qty: 2, unit: 'ק״ג', unitPrice: 20, lineTotal: 40 },
      ],
      totalEstimated: 1216,
      metadata: { vatRate: 0.18, totalInclVat: Math.round(1216 * 1.18 * 100) / 100 },
    });
    const after = await db.select().from(poLines).where(eq(poLines.poId, first.poId));
    expect(after.map((l) => l.supplierSku).sort()).toEqual(['300099', '555']);
    const kept = after.find((l) => l.supplierSku === '300099')!;
    expect(kept.id).toBe(keepId);
    expect(Number(kept.qtyOrdered)).toBe(14);
  });

  it('refuses to re-import an order that was cancelled (never un-cancels it) or received against', async () => {
    const first = await imp();
    await db.update(purchaseOrders).set({ status: 'cancelled' }).where(eq(purchaseOrders.id, first.poId));
    await expect(imp()).rejects.toMatchObject({ code: 'CONFLICT' });
    const [po] = await db.select({ status: purchaseOrders.status }).from(purchaseOrders).where(eq(purchaseOrders.id, first.poId));
    expect(po?.status).toBe('cancelled');

    await db.update(purchaseOrders).set({ status: 'sent' }).where(eq(purchaseOrders.id, first.poId));
    await db.insert(goodsReceipts).values({ restaurantId: t.restaurantId, poId: first.poId, status: 'pending' });
    await expect(imp()).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('G-04 Q4: promotedFromDraft only when a re-import turns an existing DRAFT into sent', async () => {
    const draft = await imp({ totalEstimated: 999 }); // failed checksum → draft for review
    expect(draft).toMatchObject({ status: 'draft', created: true, promotedFromDraft: false });
    const fixed = await imp();
    expect(fixed).toMatchObject({ poId: draft.poId, status: 'sent', created: false, promotedFromDraft: true });
    const again = await imp();
    expect(again).toMatchObject({ status: 'sent', promotedFromDraft: false });
  });

  it('a negative (misread) quantity is a BAD_REQUEST, not a 500', async () => {
    await expect(
      imp({ lines: [{ sku: '1', rawDescription: 'בצל', qty: -3, unit: 'ק״ג', unitPrice: 4, lineTotal: -12 }] }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('quantities are stored and totalled at 3 decimals', async () => {
    const res = await imp({
      externalId: 'q3',
      lines: [{ sku: '9', rawDescription: 'גבינה', qty: 1.23456, unit: 'ק״ג', unitPrice: 100 }],
      totalEstimated: 123.46,
      metadata: {},
    });
    const [line] = await db.select().from(poLines).where(eq(poLines.poId, res.poId));
    expect(line?.qtyOrdered).toBe('1.235');
    expect(res.checksum.computedExclVat).toBe(123.5); // 1.235 × 100, as stored
  });
});
