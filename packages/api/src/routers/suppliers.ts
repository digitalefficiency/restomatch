import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { recordAudit } from '../audit';
import { and, asc, eq, suppliers, type Database, type Supplier } from '@restomatch/db';
import { OrderSchedule } from '@restomatch/types';
import { financeProcedure, invoiceReaderProcedure, managerProcedure, memberProcedure, router } from '../trpc';
import { assertSupplierOwned } from '../tenant';
import { assertFeatureOn, isFeatureOn } from '../lib/featureGate';
import { computeLedgerGrid, computeSupplierLedger } from '../ledger';
import { computeSupplierOverview, computeSupplierTable } from '../ledger/overview';
import { canonicalPaymentTerms, normalizeIsraeliPhone } from '../ledger/supplierFields';
import { reconcileSupplierStatement } from '../ledger/statementData';
import type { StatementResult } from '../ledger/statement';
import { MAX_STATEMENT_CSV_CHARS, parseStatementCsv } from '../ledger/statementCsv';
import { seesNoMoney, stripMoneyDeep } from '../lib/staffMoney';

/**
 * Supplier setup (Phase-2). The CRUD surface for the suppliers a restaurant
 * orders from. Reads are open to any member (the catalog / order builders need
 * the list); writes are manager+ (managerProcedure). Suppliers are never hard-
 * deleted (purchase_orders.supplier_id is onDelete:restrict) — `setActive`
 * soft-deactivates instead.
 *
 * Platform-synced suppliers carry sourcePlatform/externalRef; this router only
 * creates/edits manual ones, leaving those columns null.
 */

const timeList = z.array(z.string().trim().min(1).max(16)).max(12);

/** Validates the DeliverySchedule jsonb (Partial<Record<day, string[]>>). */
const DeliveryScheduleSchema = z
  .object({
    sun: timeList.optional(),
    mon: timeList.optional(),
    tue: timeList.optional(),
    wed: timeList.optional(),
    thu: timeList.optional(),
    fri: timeList.optional(),
    sat: timeList.optional(),
  })
  .strict();

/**
 * The supplier's VAT rate: 0.18 standard, 0 for fresh fruit and vegetables;
 * null = the restaurant default. The matcher reads the PO rate, then this,
 * then the restaurant's, so a 0% produce supplier never shows its subtotal × 18%
 * as a VAT_MISMATCH leak.
 */
const VatRate = z.union([z.literal(0), z.literal(0.18)]).nullable();

const SupplierCreate = z
  .object({
    name: z.string().trim().min(1).max(200),
    /** Optional Latin-script name for English-speaking staff (0028, display only). */
    nameEn: z.string().trim().max(200).optional(),
    businessId: z.string().trim().max(32).optional(),
    contactEmail: z.string().trim().email().max(200).optional(),
    contactWhatsapp: z.string().trim().max(32).optional(),
    paymentTerms: z.string().trim().max(500).optional(),
    deliverySchedule: DeliveryScheduleSchema.optional(),
    /** ACTIONABLE order cadence (drives expectedDeliveryAt). Info-only deliverySchedule stays separate. */
    orderSchedule: OrderSchedule.optional(),
    vatRate: VatRate.optional(),
    /** Confirm a duplicate ח.פ. / name the guard refused (another branch of the same company, …). */
    allowDuplicate: z.boolean().optional(),
  })
  .strict();

/** Patch: undefined = leave untouched; explicit null clears a nullable field. */
const SupplierPatch = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    nameEn: z.string().trim().max(200).nullish(),
    businessId: z.string().trim().max(32).nullish(),
    contactEmail: z.string().trim().email().max(200).nullish(),
    contactWhatsapp: z.string().trim().max(32).nullish(),
    paymentTerms: z.string().trim().max(500).nullish(),
    deliverySchedule: DeliveryScheduleSchema.nullish(),
    orderSchedule: OrderSchedule.nullish(),
    vatRate: VatRate.optional(),
  })
  .strict();

const vatRateValue = (v: 0 | 0.18 | null): string | null => (v === null ? null : v.toFixed(4));

/** ח.פ. digits only ("51-234567-8" ≡ "512345678"); null when there are none. */
export function normalizeBusinessId(raw: string | null | undefined): string | null {
  const d = (raw ?? '').replace(/\D/g, '');
  return d.length > 0 ? d : null;
}

/** Name for duplicate detection: no quotes/punctuation, no legal suffix (בע״מ, Ltd), one space, lower case. */
export function normalizeSupplierName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/["'`״׳.,\-–—_()]/g, ' ')
    .replace(/(^|\s)(בעמ|בע מ|ltd|inc)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Duplicate guard: an ACTIVE supplier of this restaurant with the same ח.פ.
 * is refused (CONFLICT); one with the same normalised name is a confirmable
 * warning (PRECONDITION_FAILED). `allowDuplicate` skips both. Another tenant's
 * suppliers are never read (explicit restaurant filter on top of RLS).
 */
async function assertNoDuplicate(
  db: Database,
  restaurantId: string,
  candidate: { name?: string; businessId?: string | null },
  opts: { exceptId?: string; checkName: boolean },
): Promise<void> {
  const rows = await db
    .select({ id: suppliers.id, name: suppliers.name, businessId: suppliers.businessId })
    .from(suppliers)
    .where(and(eq(suppliers.restaurantId, restaurantId), eq(suppliers.active, true)));
  const others = rows.filter((r) => r.id !== opts.exceptId);
  const biz = normalizeBusinessId(candidate.businessId);
  const sameBiz = biz ? others.find((r) => normalizeBusinessId(r.businessId) === biz) : undefined;
  if (sameBiz) {
    throw new TRPCError({ code: 'CONFLICT', message: `ספק פעיל עם אותו ח.פ. כבר קיים: ${sameBiz.name}` });
  }
  if (opts.checkName && candidate.name) {
    const name = normalizeSupplierName(candidate.name);
    const sameName = name ? others.find((r) => normalizeSupplierName(r.name) === name) : undefined;
    if (sameName) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: `ספק פעיל בשם דומה כבר קיים: ${sameName.name}` });
    }
  }
}

function mustExist<T>(row: T | undefined, what: string): T {
  if (!row) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: `${what} write returned no row` });
  return row;
}

export const suppliersRouter = router({
  /** All suppliers for the caller's restaurant, active-only by default. */
  list: memberProcedure
    .input(z.object({ includeInactive: z.boolean().optional() }).optional())
    .query(async ({ ctx, input }): Promise<Supplier[]> => {
      const where = input?.includeInactive
        ? eq(suppliers.restaurantId, ctx.session.restaurantId)
        : and(eq(suppliers.restaurantId, ctx.session.restaurantId), eq(suppliers.active, true));
      return ctx.db.select().from(suppliers).where(where).orderBy(asc(suppliers.name));
    }),

  get: memberProcedure
    .input(z.object({ supplierId: z.string().uuid() }))
    .query(async ({ ctx, input }): Promise<Supplier & { leakCardEnabled: boolean; ledgerEnabled: boolean }> => {
      await assertSupplierOwned(ctx.db, input.supplierId, ctx.session.restaurantId);
      const [row] = await ctx.db
        .select()
        .from(suppliers)
        .where(eq(suppliers.id, input.supplierId))
        .limit(1);
      // Flags `supplierLeakCard` / `supplierLedger`: the supplier page's leak + ledger tabs.
      const [leakCardEnabled, ledgerEnabled] = await Promise.all([
        isFeatureOn(ctx.db, ctx.session.restaurantId, 'supplierLeakCard'),
        isFeatureOn(ctx.db, ctx.session.restaurantId, 'supplierLedger'),
      ]);
      return { ...mustExist(row, 'supplier'), leakCardEnabled, ledgerEnabled };
    }),

  /**
   * Supplier ledger by month (כרטסת ספק, flag `supplierLedger`): delivery notes
   * vs regular / consolidated invoices per restaurant calendar month, with the
   * engine's leak, credits asked, paid and open balance, and a drill-down of
   * which invoice covers each delivery note. Invoice readers (not the chef);
   * the receiver gets counts and statuses with every ₪ stripped (G-07 #219).
   */
  ledger: invoiceReaderProcedure
    .input(z.object({ supplierId: z.string().uuid(), months: z.number().int().min(1).max(24).default(6) }))
    .query(async ({ ctx, input }) => {
      await assertFeatureOn(ctx.db, ctx.session.restaurantId, 'supplierLedger');
      await assertSupplierOwned(ctx.db, input.supplierId, ctx.session.restaurantId);
      const ledger = await computeSupplierLedger(ctx.db, ctx.session.restaurantId, input.supplierId, input.months);
      // G-07 strip (pilot): the receiver (an invoice reader) gets the counts and
      // statuses, every …Agorot null. The chef can't call this (no invoice reader).
      return seesNoMoney(ctx.session.role) ? stripMoneyDeep(ledger) : ledger;
    }),

  /** Every supplier × month of the ledger (the all-suppliers grid + bookkeeper CSV). */
  ledgerGrid: invoiceReaderProcedure
    .input(z.object({ months: z.number().int().min(1).max(24).default(6) }).optional())
    .query(async ({ ctx, input }) => {
      await assertFeatureOn(ctx.db, ctx.session.restaurantId, 'supplierLedger');
      const grid = await computeLedgerGrid(ctx.db, ctx.session.restaurantId, input?.months ?? 6);
      // G-07 strip (pilot): as `ledger` — no ₪ for the receiver.
      return seesNoMoney(ctx.session.role) ? stripMoneyDeep(grid) : grid;
    }),

  /**
   * W2-11 · the supplier page "what now": the 90-day leak (the same figure as
   * owner.leakGrouped / the leak card), its open part, the order rhythm, 6
   * months of spend and the last invoices. Finance roles only.
   */
  overview: financeProcedure
    .input(z.object({ supplierId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      await assertSupplierOwned(ctx.db, input.supplierId, ctx.session.restaurantId);
      return computeSupplierOverview(ctx.db, ctx.session.restaurantId, input.supplierId);
    }),

  /** W2-11 · the owner's vendor table: every supplier in one pass, 90-day leak desc, totals = Σ rows. */
  table: financeProcedure
    .input(z.object({ includeInactive: z.boolean().optional() }).optional())
    .query(async ({ ctx, input }) =>
      computeSupplierTable(ctx.db, ctx.session.restaurantId, { includeInactive: input?.includeInactive }),
    ),

  /**
   * W3-11 · Reconcile a supplier statement (כרטסת) against our invoices, credit notes
   * and agreed credit requests. Finance roles only (receiver/chef see no ₪). Stateless:
   * the parsed lines come from the client; nothing is stored.
   */
  reconcileStatement: financeProcedure
    .input(
      z.object({
        supplierId: z.string().uuid(),
        /** The statement as CSV / pasted from a spreadsheet (parsed server-side, never stored). */
        csv: z.string().min(1).max(MAX_STATEMENT_CSV_CHARS),
      }),
    )
    // A mutation only so the statement travels in a POST body, not a URL. No writes.
    .mutation(async ({ ctx, input }) => {
      await assertFeatureOn(ctx.db, ctx.session.restaurantId, 'supplierLedger');
      await assertSupplierOwned(ctx.db, input.supplierId, ctx.session.restaurantId);
      const parsed = parseStatementCsv(input.csv);
      const empty: StatementResult = {
        period: { from: null, to: null },
        totals: { invoicedAgorot: 0, creditedAgorot: 0, paidAgorot: 0, otherLines: 0 },
        matched: { invoices: 0, credits: 0 },
        flags: [],
      };
      const result =
        parsed.headerFound && parsed.lines.length > 0
          ? await reconcileSupplierStatement(ctx.db, ctx.session.restaurantId, input.supplierId, parsed.lines)
          : empty;
      return { ...result, headerFound: parsed.headerFound, lineCount: parsed.lines.length, skipped: parsed.skipped };
    }),

  create: managerProcedure
    .input(SupplierCreate)
    .mutation(async ({ ctx, input }): Promise<Supplier> => {
      if (!input.allowDuplicate) {
        await assertNoDuplicate(ctx.db, ctx.session.restaurantId, input, { checkName: true });
      }
      const [row] = await ctx.db
        .insert(suppliers)
        .values({
          restaurantId: ctx.session.restaurantId,
          name: input.name,
          nameEn: input.nameEn || null,
          businessId: input.businessId ?? null,
          contactEmail: input.contactEmail ?? null,
          contactWhatsapp: normalizeIsraeliPhone(input.contactWhatsapp),
          paymentTerms: canonicalPaymentTerms(input.paymentTerms),
          deliverySchedule: input.deliverySchedule ?? null,
          orderSchedule: input.orderSchedule ?? null,
          vatRate: input.vatRate === undefined ? null : vatRateValue(input.vatRate),
        })
        .returning();
      return mustExist(row, 'supplier');
    }),

  update: managerProcedure
    .input(
      z.object({ supplierId: z.string().uuid(), patch: SupplierPatch, allowDuplicate: z.boolean().optional() }),
    )
    .mutation(async ({ ctx, input }): Promise<Supplier> => {
      await assertSupplierOwned(ctx.db, input.supplierId, ctx.session.restaurantId);
      if (!input.allowDuplicate && (input.patch.businessId || input.patch.name)) {
        // Only a CHANGED ח.פ. / name is checked, so saving a long-standing pair doesn't nag.
        const [cur] = await ctx.db
          .select({ name: suppliers.name, businessId: suppliers.businessId, active: suppliers.active })
          .from(suppliers)
          .where(eq(suppliers.id, input.supplierId))
          .limit(1);
        if (cur?.active) {
          const bizChanged =
            input.patch.businessId != null &&
            normalizeBusinessId(input.patch.businessId) !== normalizeBusinessId(cur.businessId);
          const nameChanged =
            input.patch.name !== undefined &&
            normalizeSupplierName(input.patch.name) !== normalizeSupplierName(cur.name);
          if (bizChanged || nameChanged) {
            await assertNoDuplicate(
              ctx.db,
              ctx.session.restaurantId,
              { name: nameChanged ? input.patch.name : undefined, businessId: bizChanged ? input.patch.businessId : null },
              { exceptId: input.supplierId, checkName: nameChanged },
            );
          }
        }
      }
      const set: Partial<typeof suppliers.$inferInsert> = { updatedAt: new Date() };
      const { patch } = input;
      if (patch.name !== undefined) set.name = patch.name;
      if (patch.nameEn !== undefined) set.nameEn = patch.nameEn || null;
      if (patch.businessId !== undefined) set.businessId = patch.businessId;
      if (patch.contactEmail !== undefined) set.contactEmail = patch.contactEmail;
      if (patch.contactWhatsapp !== undefined) set.contactWhatsapp = normalizeIsraeliPhone(patch.contactWhatsapp);
      if (patch.paymentTerms !== undefined) set.paymentTerms = canonicalPaymentTerms(patch.paymentTerms);
      if (patch.deliverySchedule !== undefined) set.deliverySchedule = patch.deliverySchedule;
      if (patch.orderSchedule !== undefined) set.orderSchedule = patch.orderSchedule;
      if (patch.vatRate !== undefined) set.vatRate = vatRateValue(patch.vatRate);
      // The supplier's VAT rate feeds the owner pay-approval Σ-lines figure: a change leaves a trail.
      // Read under the row lock (same transaction as the update), so concurrent edits chain their
      // before/after values and none is skipped (review 5).
      const [prevVat] =
        patch.vatRate !== undefined
          ? await ctx.db
              .select({ vatRate: suppliers.vatRate })
              .from(suppliers)
              .where(and(eq(suppliers.id, input.supplierId), eq(suppliers.restaurantId, ctx.session.restaurantId)))
              .limit(1)
              .for('no key update')
          : [];
      const [row] = await ctx.db
        .update(suppliers)
        .set(set)
        .where(
          and(eq(suppliers.id, input.supplierId), eq(suppliers.restaurantId, ctx.session.restaurantId)),
        )
        .returning();
      if (prevVat && row && (prevVat.vatRate ?? null) !== (row.vatRate ?? null)) {
        await recordAudit(ctx.db, {
          restaurantId: ctx.session.restaurantId,
          userId: ctx.session.userId,
          action: 'supplier.vat_rate_changed',
          entityType: 'supplier',
          entityId: input.supplierId,
          before: { vatRate: prevVat.vatRate ?? null },
          after: { vatRate: row.vatRate ?? null },
        });
      }
      return mustExist(row, 'supplier');
    }),

  setActive: managerProcedure
    .input(z.object({ supplierId: z.string().uuid(), active: z.boolean(), allowDuplicate: z.boolean().optional() }))
    .mutation(async ({ ctx, input }): Promise<Supplier> => {
      await assertSupplierOwned(ctx.db, input.supplierId, ctx.session.restaurantId);
      if (input.active && !input.allowDuplicate) {
        // Reactivating must not bring back a second active supplier with the same ח.פ.
        const [cur] = await ctx.db
          .select({ businessId: suppliers.businessId, active: suppliers.active })
          .from(suppliers)
          .where(eq(suppliers.id, input.supplierId))
          .limit(1);
        if (cur && !cur.active) {
          await assertNoDuplicate(ctx.db, ctx.session.restaurantId, { businessId: cur.businessId }, {
            exceptId: input.supplierId,
            checkName: false,
          });
        }
      }
      const [row] = await ctx.db
        .update(suppliers)
        .set({ active: input.active, updatedAt: new Date() })
        .where(
          and(eq(suppliers.id, input.supplierId), eq(suppliers.restaurantId, ctx.session.restaurantId)),
        )
        .returning();
      return mustExist(row, 'supplier');
    }),
});
