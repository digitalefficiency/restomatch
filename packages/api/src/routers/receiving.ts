import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import {
  auditLog,
  and,
  asc,
  count,
  desc,
  eq,
  goodsReceipts,
  grLines,
  gte,
  inArray,
  memberships,
  isNotNull,
  isNull,
  invoiceLines,
  creditNotes,
  discrepancies,
  recoveryClaims,
  lt,
  or,
  sql,
  invoices,
  lte,
  matchRuns,
  ne,
  poLines,
  products,
  purchaseOrders,
  restaurants,
  suppliers,
  users,
  type Database,
  type OcrPayload,
} from '@restomatch/db';
import { computeInvoiceLeak, HELD_FOR_RECEIPTS_KEY, LEAK_FILTER, recordedDeliveryNoteSql } from '@restomatch/charts';
import { matchByAlias } from '@restomatch/catalog';
import { enqueueMatchInvoice, enqueueOcrInvoice, isQueueUnavailableError } from '@restomatch/queue';
import type { InvoiceOcrResult } from '@restomatch/types';
import { assertGrOwned, assertSupplierOwned } from '../tenant';
import { cameShort, qtyToleranceOf } from '../receiving/asOrdered';
import { fillEnglishNames } from '../receiving/english';
import { lineOrder } from '../receiving/lineOrder';
import { linkInvoiceToReceipt, linkedInvoiceId } from '../receiving/invoiceLink';
import { deliveryNoteOf, numberOnReceipt } from '../receiving/deliveryNote';
import { countedLineSql, withIdempotency } from '../receiving/deps';
import {
  invoicesWaitingOnReceipt,
  heldForReceipts,
  holdForReceipt,
  lockReceipt,
  readScanGrId,
  receiptState,
  rematchHoldReason,
  scanOwnerReceipt,
  scannedInvoicesForReceipt,
} from '../receiving/matchTriggers';
import { devOcrStubEnabled, buildDevOcrStub } from '../receiving/devOcrStub';
import { isAllowedScanUrl } from '../lib/scanUrls';
import { isConfirmedCopy, isInvoiceNumberTaken, readDuplicateOf, withoutDuplicateOf } from '../lib/invoiceDedupe';
import { appError } from '../errors';
import { recordAudit } from '../audit';
import type { MemberSession } from '../context';
import { matchRouter } from './match';
import { invoiceHasClaimHistory, lockRecovery, releaseClaimsForRematch } from '../recovery/service';
import { firstVatRate, readChargeLineIds } from '../match/buildMatchInput';
import { lineTotalAgorot } from '../orders/document/build';
import { supplierOrderRefSql } from '../orders/supplierRef';
import { agorotToPlain, numericToAgorot } from '../integrations/accounting/common';
import { endOfDayInTz, startOfDayInTz } from '../lib/time';
import { claimableLines } from '../lib/claims';
import { featureEnabled } from '../lib/features';
import { QTY_DISCREPANCY_TYPES, nullFields, seesNoMoney, stripMoneyDeep } from '../lib/staffMoney';
import { invoiceReaderProcedure, managerProcedure, memberProcedure, receiverProcedure, router } from '../trpc';
import { isFeatureOn } from '../lib/featureGate';
import { dockPriceContext, type DockPriceContextLine } from '../dockPriceContext/service';
import { readConsolidatedRaw } from '../match/consolidated';
import { invoiceQuestionCount } from '../catalog/linkQuestions';
import { notifyBackorderDraft, prepareBackorderDraft } from '../orders/autopilot';

/**
 * A dock price line as priceContext returns it. For a role without ₪ (H-11) the
 * prices, the % over usual and the invoice count are null; `priceHigher` and
 * `aboveUsual` stay.
 */
type DockPriceContextView = Omit<DockPriceContextLine, 'billedUnitPrice' | 'usualUnitPrice' | 'pctVsUsual' | 'samples'> & {
  billedUnitPrice: number | null;
  usualUnitPrice: number | null;
  pctVsUsual: number | null;
  samples: number | null;
  /**
   * The billed price is above the usual (p50) price: `pctVsUsual > 0`, computed on
   * the server so a role without the % still gets the same answer. `priceHigher`
   * alone is not enough: the matcher also flags against the PO price or the p90.
   */
  aboveUsual: boolean;
};

const DEFAULT_TZ = 'Asia/Jerusalem';
/** R5: undated open POs this recent still show in the receiving inbox. */
const UNDATED_LOOKBACK_DAYS = 14;
/** Receiving board: an open PO dated up to this many days back is "late", not gone. */
const LATE_LOOKBACK_DAYS = 7;

const TodayExpectationSchema = z.object({
  poId: z.string().uuid(),
  supplierId: z.string().uuid(),
  supplierName: z.string(),
  /** ISO delivery time; for an undated PO this is its sent/created time. */
  expectedAt: z.string(),
  /** R5: false when the PO has no expected_delivery_at (still listed). */
  hasDeliveryDate: z.boolean(),
  supplierNameEn: z.string().nullable(),
  lineCount: z.number().int().nonnegative(),
  status: z.string(),
  receiptId: z.string().uuid().nullable(),
  receiptStatus: z.string().nullable(),
  /** Only with `includeLate`: dated before today and still not received (closed today → false). */
  late: z.boolean(),
  /** ISO time the receipt was closed (completed / partial); null while open or not started. */
  closedAt: z.string().nullable(),
  /** Goods that came without an order (receiving/walkIn): never late, and no ordered quantity. */
  walkIn: z.boolean(),
});
export type TodayExpectation = z.infer<typeof TodayExpectationSchema>;

const ConditionEnum = z.enum(['ok', 'damaged', 'rejected']);

export const receivingRouter = router({
  /**
   * Returns POs scheduled for delivery today for the active restaurant,
   * with any in-progress goods_receipt status surfaced.
   */
  todayExpectations: memberProcedure
    .input(
      z
        .object({
          /**
           * Receiving board: also return open POs dated in the last week that were
           * never received (a missed truck stays visible as "late" instead of
           * vanishing at midnight). Off by default — the plain list stays today-only.
           */
          includeLate: z.boolean().optional(),
        })
        .optional(),
    )
    .query(async ({ ctx, input }): Promise<TodayExpectation[]> => {
    // Day boundaries must follow the RESTAURANT'S wall clock, not the server's
    // local time (UTC in prod) — otherwise "today" is wrong by up to a day at
    // either end. Load the restaurant timezone (default Asia/Jerusalem).
    const [restaurant] = await ctx.db
      .select({ timezone: restaurants.timezone })
      .from(restaurants)
      .where(eq(restaurants.id, ctx.session.restaurantId))
      .limit(1);
    const tz = restaurant?.timezone ?? DEFAULT_TZ;
    const now = new Date();
    const startOfDay = startOfDayInTz(now, tz);
    const endOfDay = endOfDayInTz(now, tz);

    const rows = await ctx.db
      .select({
        poId: purchaseOrders.id,
        supplierId: purchaseOrders.supplierId,
        supplierName: suppliers.name,
        supplierNameEn: suppliers.nameEn,
        expectedAt: purchaseOrders.expectedDeliveryAt,
        sentAt: purchaseOrders.sentAt,
        createdAt: purchaseOrders.createdAt,
        status: purchaseOrders.status,
        receiptId: goodsReceipts.id,
        receiptStatus: goodsReceipts.status,
        receiptUpdatedAt: goodsReceipts.updatedAt,
        kind: purchaseOrders.kind,
      })
      .from(purchaseOrders)
      .innerJoin(
        suppliers,
        and(
          eq(suppliers.id, purchaseOrders.supplierId),
          eq(suppliers.restaurantId, ctx.session.restaurantId),
        ),
      )
      .leftJoin(
        goodsReceipts,
        and(eq(goodsReceipts.poId, purchaseOrders.id), eq(goodsReceipts.restaurantId, ctx.session.restaurantId)),
      )
      .where(
        and(
          eq(purchaseOrders.restaurantId, ctx.session.restaurantId),
          // The truck's state ("late", "received") comes from its goods receipt
          // (one per PO), never from purchase_orders.status: a platform sync can mark
          // a PO 'partial' or 'closed' whatever happened at the back door. Open POs are
          // listed; a closed one only when it has a receipt here (its GR decides).
          // Goods that came without an order are listed by their receipt alone: while it is
          // open (whatever the day), and on the day it was closed.
          or(
            inArray(purchaseOrders.status, ['sent', 'confirmed', 'partial']),
            and(eq(purchaseOrders.status, 'closed'), isNotNull(goodsReceipts.id)),
            and(
              eq(purchaseOrders.kind, 'walk_in'),
              or(eq(goodsReceipts.status, 'pending'), gte(goodsReceipts.updatedAt, startOfDay)),
            ),
          ),
          // R5: a PO without a delivery date used to be invisible here — the
          // receiver could never open it. Show recent undated open POs too.
          or(
            and(eq(purchaseOrders.kind, 'walk_in'), ne(purchaseOrders.status, 'closed')),
            and(
              gte(purchaseOrders.expectedDeliveryAt, startOfDay),
              lte(purchaseOrders.expectedDeliveryAt, endOfDay),
            ),
            and(
              isNull(purchaseOrders.expectedDeliveryAt),
              gte(
                purchaseOrders.createdAt,
                new Date(startOfDay.getTime() - UNDATED_LOOKBACK_DAYS * 86_400_000),
              ),
            ),
            input?.includeLate
              ? and(
                  gte(purchaseOrders.expectedDeliveryAt, new Date(startOfDay.getTime() - LATE_LOOKBACK_DAYS * 86_400_000)),
                  lt(purchaseOrders.expectedDeliveryAt, startOfDay),
                  // Still open → late. Closed today → stays on the board as received (a
                  // closed receipt is not late: it arrived; the PO status stays 'sent').
                  or(
                    isNull(goodsReceipts.id),
                    eq(goodsReceipts.status, 'pending'),
                    gte(goodsReceipts.updatedAt, startOfDay),
                  ),
                )
              : undefined,
          ),
        ),
      )
      // Dated deliveries first (by time), then undated (newest first).
      .orderBy(
        sql`${purchaseOrders.expectedDeliveryAt} asc nulls last`,
        desc(purchaseOrders.createdAt),
      );

    const poIds = rows.map((r) => r.poId);
    const lineCountMap = new Map<string, number>();
    if (poIds.length > 0) {
      const counts = await ctx.db
        .select({ poId: poLines.poId, c: count(poLines.id) })
        .from(poLines)
        .where(inArray(poLines.poId, poIds))
        .groupBy(poLines.poId);
      for (const c of counts) lineCountMap.set(c.poId, Number(c.c));
    }

    return rows.map((r) => ({
      poId: r.poId,
      supplierId: r.supplierId,
      supplierName: r.supplierName,
      supplierNameEn: r.supplierNameEn ?? null,
      expectedAt: (r.expectedAt ?? r.sentAt ?? r.createdAt).toISOString(),
      // A delivery without an order came when its receipt was opened.
      hasDeliveryDate: r.expectedAt !== null || r.kind === 'walk_in',
      walkIn: r.kind === 'walk_in',
      lineCount: lineCountMap.get(r.poId) ?? 0,
      status: r.status,
      receiptId: r.receiptId ?? null,
      receiptStatus: r.receiptStatus ?? null,
      late:
        r.expectedAt !== null &&
        r.kind !== 'walk_in' &&
        r.expectedAt.getTime() < startOfDay.getTime() &&
        (r.receiptStatus === null || r.receiptStatus === 'pending'),
      closedAt:
        r.receiptStatus && r.receiptStatus !== 'pending' && r.receiptUpdatedAt
          ? r.receiptUpdatedAt.toISOString()
          : null,
    }));
  }),

  /**
   * Full PO detail for the receiving screen: header + lines.
   */
  getPo: memberProcedure
    .input(z.object({ poId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [po] = await ctx.db
        .select({
          id: purchaseOrders.id,
          supplierId: purchaseOrders.supplierId,
          supplierName: suppliers.name,
          supplierNameEn: suppliers.nameEn,
          expectedAt: purchaseOrders.expectedDeliveryAt,
          status: purchaseOrders.status,
          totalEstimated: purchaseOrders.totalEstimated,
          /** Goods that came without an order: nobody ordered a quantity, no screen shows one. */
          walkIn: sql<boolean>`(${purchaseOrders.kind} = 'walk_in')`,
        })
        .from(purchaseOrders)
        .innerJoin(
          suppliers,
          and(
            eq(suppliers.id, purchaseOrders.supplierId),
            eq(suppliers.restaurantId, ctx.session.restaurantId),
          ),
        )
        .where(
          and(
            eq(purchaseOrders.id, input.poId),
            eq(purchaseOrders.restaurantId, ctx.session.restaurantId),
          ),
        )
        .limit(1);
      if (!po) throw new TRPCError({ code: 'NOT_FOUND', message: 'PO not found' });

      const rows = await ctx.db
        .select({ line: poLines, productNameEn: products.nameEn })
        .from(poLines)
        .leftJoin(
          products,
          and(eq(products.id, poLines.productId), eq(products.restaurantId, ctx.session.restaurantId)),
        )
        .where(eq(poLines.poId, input.poId))
        .orderBy(...lineOrder(products.category, sql`coalesce(${products.canonicalName}, ${poLines.rawDescription})`, poLines.id));

      // English display name: the line's own translation, else the product's.
      const lines = rows.map((r) => ({
        ...r.line,
        productNameEn: r.productNameEn ?? null,
      }));
      const [rest] = await ctx.db
        .select({ settings: restaurants.settings })
        .from(restaurants)
        .where(eq(restaurants.id, ctx.session.restaurantId))
        .limit(1);
      // G-07 strip (pilot): the receiver sees no ₪ — no PO estimate, no expected
      // prices. The chef keeps them (orders). The wizard's price check only
      // compares when both prices are present, so it degrades to qty checks.
      if (ctx.session.role === 'receiver') {
        return {
          ...nullFields(po, ['totalEstimated']),
          lines: lines.map((l) => nullFields(l, ['unitPriceExpected'])),
          features: { dockSlip: featureEnabled(rest?.settings, 'dockSlip') },
          tolerance: qtyToleranceOf(rest?.settings),
        };
      }
      return { ...po, lines, features: { dockSlip: featureEnabled(rest?.settings, 'dockSlip') }, tolerance: qtyToleranceOf(rest?.settings) };
    }),

  /**
   * Goods receipt detail for the receiving screen: the goods_receipts row plus
   * its gr_lines joined to po_lines so the UI has the grLineId (needed by
   * markGrLine), the ordered qty/unit and the current received/rejected qty.
   * Look up by grId, or fall back to the PO's receipt via poId. Tenant scope is
   * enforced on goods_receipts.restaurantId exactly like getPo.
   */
  getReceipt: memberProcedure
    .input(
      z
        .object({
          grId: z.string().uuid().optional(),
          poId: z.string().uuid().optional(),
        })
        .refine((v) => Boolean(v.grId) || Boolean(v.poId), {
          message: 'grId or poId is required',
        }),
    )
    .query(async ({ ctx, input }) => {
      const [receipt] = await ctx.db
        .select({
          id: goodsReceipts.id,
          poId: goodsReceipts.poId,
          status: goodsReceipts.status,
          receivedAt: goodsReceipts.receivedAt,
          // The receipt's version: changes only when it is closed or reopened. The
          // Delivery Check stamps its offline rows with it so a row counted before a
          // close / reopen is never replayed into the receipt (W1-06 × W1-05).
          updatedAt: goodsReceipts.updatedAt,
          signatureUrl: goodsReceipts.signatureUrl,
          notes: goodsReceipts.notes,
          deliveryNoteNumber: goodsReceipts.deliveryNoteNumber,
        })
        .from(goodsReceipts)
        .where(
          and(
            eq(goodsReceipts.restaurantId, ctx.session.restaurantId),
            input.grId
              ? eq(goodsReceipts.id, input.grId)
              : eq(goodsReceipts.poId, input.poId!),
          ),
        )
        .limit(1);
      if (!receipt) throw new TRPCError({ code: 'NOT_FOUND', message: 'Receipt not found' });

      const lines = await ctx.db
        .select({
          grLineId: grLines.id,
          poLineId: grLines.poLineId,
          productId: grLines.productId,
          productName: products.canonicalName,
          productNameEn: products.nameEn,
          rawDescription: poLines.rawDescription,
          rawDescriptionEn: poLines.rawDescriptionEn,
          // Goods that came without an order have no ordered quantity (receiving/walkIn).
          orderedQty: sql<string | null>`CASE WHEN EXISTS (SELECT 1 FROM purchase_orders w WHERE w.id = ${poLines.poId} AND w.kind = 'walk_in') THEN NULL ELSE ${poLines.qtyOrdered} END`,
          unit: poLines.unit,
          qtyReceived: grLines.qtyReceived,
          qtyRejected: grLines.qtyRejected,
          rejectReason: grLines.rejectReason,
          conditionNotes: grLines.conditionNotes,
          photos: grLines.photos,
        })
        .from(grLines)
        .leftJoin(poLines, eq(poLines.id, grLines.poLineId))
        .leftJoin(products, eq(products.id, grLines.productId))
        .where(eq(grLines.grId, receipt.id))
        .orderBy(...lineOrder(products.category, sql`coalesce(${products.canonicalName}, ${poLines.rawDescription})`, grLines.id));

      // W2-05: lines closed without a count ("לא נספר"), from the close's audit row — never silent.
      const [closeAudit] = await ctx.db
        .select({ after: auditLog.after })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.restaurantId, ctx.session.restaurantId),
            eq(auditLog.action, 'goods_receipt.closed'),
            eq(auditLog.entityId, receipt.id),
          ),
        )
        .orderBy(desc(auditLog.at))
        .limit(1);
      const uncountedIds = (closeAudit?.after as { uncountedLineIds?: unknown } | null)?.uncountedLineIds;
      return {
        ...receipt,
        deliveryNoteNumber: numberOnReceipt(receipt),
        closedUncounted: Array.isArray(uncountedIds) ? uncountedIds.length : 0,
        lines: lines.map((l) => ({
          ...l,
          // Surface a human label even when no catalog product is linked.
          productName: l.productName ?? l.rawDescription ?? null,
          productNameEn: l.productNameEn ?? l.rawDescriptionEn ?? null,
        })),
      };
    }),

  /**
   * Dock dispute slip (flag `dockSlip`): the header of a receipt plus the ENGINE's
   * ₪ per discrepancy for its invoice — the persisted discrepancies, allocated
   * exactly like the supplier claims letters (claimableLines), never the
   * wizard's client-side estimates. Read-only; tenant-scoped on the receipt and
   * the invoice. `ready` is false until the receipt is closed AND a match run for
   * it ran at/after the close (submitReceipt's re-match) — before that, no ₪.
   */
  dockSlip: invoiceReaderProcedure
    .input(z.object({ grId: z.string().uuid(), invoiceId: z.string().uuid().nullish() }))
    .query(async ({ ctx, input }) => {
      const restaurantId = ctx.session.restaurantId;
      const [rest] = await ctx.db
        .select({ settings: restaurants.settings })
        .from(restaurants)
        .where(eq(restaurants.id, restaurantId))
        .limit(1);
      if (!featureEnabled(rest?.settings, 'dockSlip')) return { enabled: false as const };

      const [gr] = await ctx.db
        .select({
          grId: goodsReceipts.id,
          status: goodsReceipts.status,
          closedAt: goodsReceipts.updatedAt,
          receivedAt: goodsReceipts.receivedAt,
          receivedBy: goodsReceipts.receivedBy,
          poId: purchaseOrders.id,
          poRef: supplierOrderRefSql(),
          supplierName: suppliers.name,
          supplierNameEn: suppliers.nameEn,
          supplierWhatsapp: suppliers.contactWhatsapp,
        })
        .from(goodsReceipts)
        .leftJoin(
          purchaseOrders,
          and(eq(purchaseOrders.id, goodsReceipts.poId), eq(purchaseOrders.restaurantId, restaurantId)),
        )
        .leftJoin(
          suppliers,
          and(eq(suppliers.id, purchaseOrders.supplierId), eq(suppliers.restaurantId, restaurantId)),
        )
        .where(and(eq(goodsReceipts.id, input.grId), eq(goodsReceipts.restaurantId, restaurantId)))
        .limit(1);
      if (!gr) throw new TRPCError({ code: 'NOT_FOUND', message: 'Receipt not found' });
      // The receiver's name: users is self-only under RLS, so it is read only when
      // the viewer IS the receiver (the person at the dock). Anyone else gets no
      // name rather than a name that would vanish in production.
      let receiverName: string | null = null;
      if (gr.receivedBy && gr.receivedBy === ctx.session.userId) {
        // Display name only — never the login e-mail: this line goes into the
        // WhatsApp text sent to the supplier. No name → no line.
        const [me] = await ctx.db
          .select({ name: users.name })
          .from(users)
          .where(eq(users.id, ctx.session.userId))
          .limit(1);
        receiverName = me?.name?.trim() || null;
      }
      // ₪ only from a match run made AFTER the count: a run from before the
      // receipt was closed saw gr_lines empty (every line "short") and must
      // never reach the slip or its WhatsApp text.
      const receiptClosed = gr.status === 'completed' || gr.status === 'partial';

      let invoice: { id: string; number: string | null; duplicateOfNumber: string | null } | null = null;
      let engine: {
        /** The count is in (receipt submitted). Before that the slip shows quantities only. */
        receiptClosed: boolean;
        /** A match run for this receipt from after it closed exists — the ₪ below is final. */
        ready: boolean;
        /**
         * Receipt closed but no post-count run will come on its own (the re-match
         * is held — rematchHoldReason): the slip says why at once instead of
         * waiting. null while a run may still land.
         */
        holdReason: 'settled' | 'awaiting_review' | 'claim_in_progress' | null;
        /** null for a role without ₪ (G-07 strip; H-11 slice b types it honestly). */
        totalIls: number | null;
        lines: Array<{
          discrepancyId: string;
          type: string;
          poLineId: string | null;
          invoiceLineId: string | null;
          productId: string | null;
          productName: string | null;
          productNameEn: string | null;
          lineDescription: string | null;
          lineDescriptionEn: string | null;
          expected: number | null;
          actual: number | null;
          /** null for a role without ₪ (G-07 strip). */
          amountIls: number | null;
        }>;
      } = { receiptClosed, ready: false, holdReason: null, totalIls: 0, lines: [] };

      if (input.invoiceId) {
        const [inv] = await ctx.db
          .select({ id: invoices.id, number: invoices.invoiceNumber, status: invoices.status, ocrPayload: invoices.ocrPayload })
          .from(invoices)
          .where(and(eq(invoices.id, input.invoiceId), eq(invoices.restaurantId, restaurantId)))
          .limit(1);
        if (!inv) throw new TRPCError({ code: 'NOT_FOUND', message: 'Invoice not found' });
        invoice = { id: inv.id, number: inv.number, duplicateOfNumber: readDuplicateOf(inv.ocrPayload)?.invoiceNumber ?? null };

        const [{ runs } = { runs: 0 }] = receiptClosed
          ? await ctx.db
              .select({ runs: count() })
              .from(matchRuns)
              .where(
                and(
                  eq(matchRuns.invoiceId, inv.id),
                  eq(matchRuns.restaurantId, restaurantId),
                  eq(matchRuns.grId, gr.grId),
                  gte(matchRuns.runAt, gr.closedAt),
                ),
              )
          : [];
        const ready = Number(runs) > 0;
        let holdReason: 'settled' | 'awaiting_review' | 'claim_in_progress' | null = null;
        if (receiptClosed && !ready && readRematchBlocked(inv.ocrPayload)?.grId === gr.grId) {
          // The count's re-match was skipped: a claim with history locks the run (round 8).
          holdReason = 'claim_in_progress';
        } else if (receiptClosed && !ready) {
          const [{ any } = { any: 0 }] = await ctx.db
            .select({ any: count() })
            .from(matchRuns)
            .where(and(eq(matchRuns.invoiceId, inv.id), eq(matchRuns.restaurantId, restaurantId)));
          holdReason = rematchHoldReason(inv, Number(any) > 0, gr.grId);
          // G-08 × #216: the job persists no run over an unlinked line of a
          // hand-entered invoice (matchInvoice.ts race guard) — it waits for the
          // mapper's answer; say so now, as for any other held re-match.
          if (holdReason === null && isHandEntered(inv.ocrPayload) && (await invoiceQuestionCount(ctx.db, restaurantId, inv.id)) > 0) {
            holdReason = 'awaiting_review';
          }
        }
        const leak = ready ? await computeInvoiceLeak(ctx.db, restaurantId, inv.id) : null;
        const claim = leak ? claimableLines(leak) : [];
        const lines = claim.map(({ line, amount }) => ({
          discrepancyId: line.discrepancyId,
          type: line.type,
          poLineId: line.poLineId,
          invoiceLineId: line.invoiceLineId,
          productId: line.productId,
          productName: line.productName,
          productNameEn: line.productNameEn,
          lineDescription: line.lineDescription,
          lineDescriptionEn: line.lineDescriptionEn,
          expected: line.expected,
          actual: line.actual,
          // The letters' amount, to the agora (the letters print each line rounded).
          amountIls: Math.round(amount * 100) / 100,
        }));
        // Summed in agorot so the total is exact.
        const totalIls = lines.reduce((acc, l) => acc + Math.round(l.amountIls * 100), 0) / 100;
        engine = { receiptClosed, ready, holdReason, totalIls, lines };
      }

      // G-07 strip (pilot): the receiver sees the slip's quantities, never the
      // engine ₪ (total, per-line amount, and the expected / actual of price-type
      // findings). Same shape; the UI already hides them (showMoney=false).
      if (seesNoMoney(ctx.session.role)) {
        engine = {
          ...stripMoneyDeep(engine),
          lines: engine.lines.map((l) => ({
            ...stripMoneyDeep(l),
            ...(QTY_DISCREPANCY_TYPES.has(l.type) ? {} : { expected: null, actual: null }),
          })),
        };
      }
      return {
        enabled: true as const,
        header: {
          supplierName: gr.supplierName,
          supplierNameEn: gr.supplierNameEn,
          supplierWhatsapp: gr.supplierWhatsapp,
          poId: gr.poId,
          poRef: gr.poRef,
          receivedAt: gr.receivedAt,
          receiverName,
        },
        invoice,
        engine,
      };
    }),

  /**
   * Invoice detail for the receiving / review screen: OCR status + confidence,
   * invoice number, and parsed invoice lines. Tenant scoped on
   * invoices.restaurantId.
   */
  getInvoice: invoiceReaderProcedure
    .input(z.object({ invoiceId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [invoice] = await ctx.db
        .select({
          id: invoices.id,
          status: invoices.status,
          ocrConfidence: invoices.ocrConfidence,
          invoiceNumber: invoices.invoiceNumber,
          invoiceDate: invoices.invoiceDate,
          totalExclVat: invoices.totalExclVat,
          vatAmount: invoices.vatAmount,
          totalInclVat: invoices.totalInclVat,
          supplierId: invoices.supplierId,
          rawImageUrl: invoices.rawImageUrl,
          createdAt: invoices.createdAt,
          ocrPayload: invoices.ocrPayload,
        })
        .from(invoices)
        .where(
          and(
            eq(invoices.id, input.invoiceId),
            eq(invoices.restaurantId, ctx.session.restaurantId),
          ),
        )
        .limit(1);
      if (!invoice) throw new TRPCError({ code: 'NOT_FOUND', message: 'Invoice not found' });

      const [supplier] = invoice.supplierId
        ? await ctx.db
            .select({ name: suppliers.name, nameEn: suppliers.nameEn })
            .from(suppliers)
            .where(
              and(eq(suppliers.id, invoice.supplierId), eq(suppliers.restaurantId, ctx.session.restaurantId)),
            )
            .limit(1)
        : [];

      const lines = await ctx.db
        .select({
          id: invoiceLines.id,
          productId: invoiceLines.productId,
          // G-08 (round 4): the charge line's key, for "לא שורת חיוב — להחזיר לשאלות".
          supplierSku: invoiceLines.supplierSku,
          rawDescription: invoiceLines.rawDescription,
          rawDescriptionEn: invoiceLines.rawDescriptionEn,
          productNameEn: products.nameEn,
          qtyBilled: invoiceLines.qtyBilled,
          unit: invoiceLines.unit,
          unitPriceBilled: invoiceLines.unitPriceBilled,
          lineTotal: invoiceLines.lineTotal,
          vatRate: invoiceLines.vatRate,
          ocrConfidenceLine: invoiceLines.ocrConfidenceLine,
        })
        .from(invoiceLines)
        .leftJoin(
          products,
          and(eq(products.id, invoiceLines.productId), eq(products.restaurantId, ctx.session.restaurantId)),
        )
        .where(eq(invoiceLines.invoiceId, invoice.id))
        .orderBy(...lineOrder(products.category, sql`coalesce(${products.canonicalName}, ${invoiceLines.rawDescription})`, invoiceLines.id));

      // EN-3: the worker marks a final OCR failure in ocr_payload.raw; expose
      // only the flag + reason (never the raw extraction payload).
      const { ocrPayload, ...rawInvoiceFields } = invoice;
      // G-07 strip (pilot): the receiver polls this during the Delivery Check
      // but sees no ₪ — header totals, line totals and billed unit prices are
      // nulled. `priceRead` (every role) keeps the wizard's "was a price read
      // on this line?" signal, so a read line isn't mistaken for an unread one.
      const isReceiver = ctx.session.role === 'receiver';
      const invoiceFields = isReceiver
        ? nullFields(rawInvoiceFields, ['totalExclVat', 'vatAmount', 'totalInclVat'])
        : rawInvoiceFields;
      const flagged = lines.map((l) => {
        const price = l.unitPriceBilled == null ? null : Number(l.unitPriceBilled);
        return { ...l, priceRead: price !== null && Number.isFinite(price) && price !== 0 };
      });
      const failure = (ocrPayload?.raw ?? null) as { ocrFailed?: boolean; reason?: string } | null;
      // G-08 charge (round 3): a line answered "שורת חיוב — לא מוצר" — who / when,
      // shown greyed on the invoice. Names only of members of THIS restaurant.
      const chargeIds = readChargeLineIds(ocrPayload);
      const chargeMeta = new Map<string, { by: string | null; at: string | null; auto: boolean }>();
      const chargeLines = (ocrPayload as unknown as { chargeLines?: unknown } | null)?.chargeLines;
      for (const c of Array.isArray(chargeLines) ? (chargeLines as Array<Record<string, unknown>>) : []) {
        if (typeof c?.id === 'string') {
          chargeMeta.set(c.id, {
            by: typeof c.by === 'string' ? c.by : null,
            at: typeof c.at === 'string' ? c.at : null,
            auto: c.auto === true,
          });
        }
      }
      const byIds = [...new Set([...chargeMeta.values()].map((m) => m.by).filter((x): x is string => !!x))];
      const byNames = new Map<string, string | null>();
      if (byIds.length > 0) {
        const rows = await ctx.db
          .select({ id: users.id, name: users.name })
          .from(users)
          .innerJoin(
            memberships,
            and(eq(memberships.userId, users.id), eq(memberships.restaurantId, ctx.session.restaurantId)),
          )
          .where(inArray(users.id, byIds));
        for (const r of rows) byNames.set(r.id, r.name ?? null);
      }
      // G-08 charge metadata on #219's flagged lines (priceRead kept), THEN the
      // receiver's ₪ redaction over the result — never the other way round.
      const linesOut = flagged.map((l) => {
        if (!chargeIds.has(l.id)) return { ...l, charge: null };
        const m = chargeMeta.get(l.id);
        return { ...l, charge: { byName: m?.by ? (byNames.get(m.by) ?? null) : null, at: m?.at ?? null, auto: m?.auto ?? false } };
      });
      const outLines = isReceiver ? linesOut.map((l) => nullFields(l, ['unitPriceBilled', 'lineTotal'])) : linesOut;
      return {
        ...invoiceFields,
        ocrFailed: failure?.ocrFailed === true,
        /** The paper is a delivery note; `number`: what is on the receipt (none: nobody could read it). */
        deliveryNote: deliveryNoteOf(invoice),
        ocrFailureReason: failure?.ocrFailed === true ? (failure.reason ?? 'extraction_failed') : null,
        ...(await (async () => {
          // B8: may lines be added / deleted by hand (addInvoiceLine's own rule),
          // and why not when the status alone would allow it.
          const lockReason = linesEditable(invoice.status, ocrPayload)
            ? await linesLockReason(ctx.db, ctx.session.restaurantId, invoice.id, ocrPayload)
            : readConsolidatedRaw(ocrPayload) !== null
              ? ('consolidated' as const)
              : null;
          const editable = linesEditable(invoice.status, ocrPayload) && lockReason === null;
          const billed = new Set(Object.values(readMarkers(ocrPayload).manualLinePoLines));
          return {
            linesEditable: editable,
            linesLockReason: lockReason,
            // The pencil (updateInvoiceLine) on ANY status it accepts: refused
            // while being read, and by assertNoMoneyHistory's own rule — so the
            // page never shows a dead affordance (round 9).
            lineEditLock:
              invoice.status === 'ocr_pending'
                ? ('being_read' as const)
                : invoice.status === 'approved' || invoice.status === 'paid'
                  ? ('settled' as const)
                  : await (async () => {
                      const r = await linesLockReason(ctx.db, ctx.session.restaurantId, invoice.id, null);
                      return r === 'credit_note' || r === 'claim' ? r : null;
                    })(),
            // Which lines "מחיקת שורה" may remove (deleteInvoiceLine's own rule).
            deletableLineIds: editable ? deletableLineIds(ocrPayload, lines.map((l) => l.id)) : [],
            // The add-line picker: the order's lines that CAN pair (a product or a
            // supplier SKU), with ordered qty + price — owner / manager only (no ₪
            // for a receiver). `billed`: already billed by a hand line here.
            orderLines:
              editable && (ctx.session.role === 'owner' || ctx.session.role === 'manager')
                ? (await invoiceOrderLines(ctx.db, ctx.session.restaurantId, invoice.id, ocrPayload))
                    .filter((l) => l.productId || l.supplierSku)
                    .map((l) => ({
                      id: l.id,
                      name: l.productName ?? l.rawDescription ?? '',
                      rawDescription: l.rawDescription,
                      qtyOrdered: l.qtyOrdered,
                      unit: l.unit,
                      unitPriceExpected: l.unitPriceExpected,
                      billed: billed.has(l.id),
                    }))
                : [],
          };
        })()),
        // A חשבונית ריכוז: cross-matched against its delivery notes, never re-matched to a PO.
        consolidated: readConsolidatedRaw(ocrPayload) !== null,
        // The count's re-match was skipped (a claim with history locks the run,
        // round 8): the page says the count's result was not applied.
        rematchBlocked: readRematchBlocked(ocrPayload) ? { reason: 'claim_in_progress' as const } : null,
        // Held for a receipt still being counted, with no run yet (round 7): the
        // page shows "the match runs when the count is closed" on every load,
        // not only right after the Re-run that held it.
        awaitingCount: await (async () => {
          const held = heldForReceipts(ocrPayload);
          if (held.length === 0) return false;
          const [run] = await ctx.db
            .select({ id: matchRuns.id })
            .from(matchRuns)
            .where(and(eq(matchRuns.invoiceId, invoice.id), eq(matchRuns.restaurantId, ctx.session.restaurantId)))
            .limit(1);
          if (run) return false;
          const [pending] = await ctx.db
            .select({ id: goodsReceipts.id })
            .from(goodsReceipts)
            .where(
              and(
                eq(goodsReceipts.restaurantId, ctx.session.restaurantId),
                inArray(goodsReceipts.id, held),
                eq(goodsReceipts.status, 'pending'),
              ),
            )
            .limit(1);
          return Boolean(pending);
        })(),
        // The scanned number already belongs to another invoice of this
        // supplier (worker writeOcrHeader). Only the number is exposed — never
        // the other invoice's id or payload.
        duplicateOf: (() => {
          const d = readDuplicateOf(ocrPayload);
          return d ? { invoiceNumber: d.invoiceNumber } : null;
        })(),
        supplierName: supplier?.name ?? null,
        supplierNameEn: supplier?.nameEn ?? null,
        lines: outLines,
      };
    }),

  /**
   * Correct an OCR-misread invoice HEADER (number / date / totals). The ₪ leak
   * is computed from these billed figures, so a wrong OCR read otherwise yields
   * an uncorrectable wrong number — this is the in-app fix. Re-run match.runForInvoice
   * afterwards to recompute discrepancies. Owner/manager only.
   */
  updateInvoiceHeader: managerProcedure
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        patch: z
          .object({
            invoiceNumber: z.string().trim().max(120).nullable().optional(),
            invoiceDate: z.coerce.date().nullable().optional(),
            totalExclVat: z.number().finite().nonnegative().max(100_000_000).nullable().optional(),
            vatAmount: z.number().finite().nonnegative().max(100_000_000).nullable().optional(),
            totalInclVat: z.number().finite().nonnegative().max(100_000_000).nullable().optional(),
          })
          .strict()
          .refine((v) => Object.values(v).some((x) => x !== undefined), {
            message: 'אין שינויים לעדכן',
          }),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const restaurantId = ctx.session.restaurantId;
      const [current] = await ctx.db
        .select({
          supplierId: invoices.supplierId,
          ocrPayload: invoices.ocrPayload,
          invoiceNumber: invoices.invoiceNumber,
          invoiceDate: invoices.invoiceDate,
          totalExclVat: invoices.totalExclVat,
          vatAmount: invoices.vatAmount,
          totalInclVat: invoices.totalInclVat,
          status: invoices.status,
        })
        .from(invoices)
        .where(and(eq(invoices.id, input.invoiceId), eq(invoices.restaurantId, restaurantId)))
        .limit(1)
        .for('no key update'); // a retake (→ ocr_pending) takes the same row lock
      if (!current) throw new TRPCError({ code: 'NOT_FOUND', message: 'Invoice not found' });
      assertNotBeingRead(current.status);
      const p = input.patch;
      const set: Partial<typeof invoices.$inferInsert> = { updatedAt: new Date() };
      if (p.invoiceNumber !== undefined) set.invoiceNumber = p.invoiceNumber?.trim() || null;
      // A real number that saves cleanly settles a "possible duplicate" read;
      // null keeps the marker (the correction form sends null on every save).
      // AU-10: nor does a number undo what a person ruled a copy; only its own undo does.
      if (set.invoiceNumber && readDuplicateOf(current.ocrPayload) && !isConfirmedCopy(current.ocrPayload)) {
        set.ocrPayload = withoutDuplicateOf(current.ocrPayload);
      }
      if (p.invoiceDate !== undefined) set.invoiceDate = p.invoiceDate;
      if (p.totalExclVat !== undefined)
        set.totalExclVat = p.totalExclVat == null ? null : String(p.totalExclVat);
      if (p.vatAmount !== undefined) set.vatAmount = p.vatAmount == null ? null : String(p.vatAmount);
      if (p.totalInclVat !== undefined)
        set.totalInclVat = p.totalInclVat == null ? null : String(p.totalInclVat);
      // A person typed header totals (a value that changed): from now on they
      // are the billed figures — a hand line never recomputes them (B8).
      const sameMoney = (a: string | null | undefined, b: string | null) =>
        a === undefined || (a == null ? b == null : b != null && Number(a) === Number(b));
      const totalsTyped = !(
        sameMoney(set.totalExclVat, current.totalExclVat) &&
        sameMoney(set.vatAmount, current.vatAmount) &&
        sameMoney(set.totalInclVat, current.totalInclVat)
      );
      // Clearing the totals is not typing them. Decided on the post-patch header:
      // all three cleared → the header is OURS again (recomputed from the lines
      // below); a subtotal cleared under a VAT / total → refused (half a header
      // would read as a TOTAL_MISMATCH of the whole subtotal).
      const after = (k: 'totalExclVat' | 'vatAmount' | 'totalInclVat') => (set[k] !== undefined ? set[k] : current[k]);
      const exclAfter = after('totalExclVat');
      const allCleared = exclAfter == null && after('vatAmount') == null && after('totalInclVat') == null;
      // Any PARTIAL clear is refused (round 6): a total that WAS there removed
      // while another stays would read as a VAT / TOTAL mismatch of the whole
      // invoice. Only all three cleared together. A header read / typed with
      // some total never known (null before) stays as it is. Round 7: a read
      // whose subtotal was never known (a total-only result) may drop its VAT /
      // total one at a time — there is no subtotal for them to contradict (the
      // correction form clears a misread VAT that way).
      const clearedOne = (['totalExclVat', 'vatAmount', 'totalInclVat'] as const).some((k) => current[k] != null && after(k) == null);
      // …unknown before AND after the save (typing a subtotal while clearing the
      // VAT would read as a VAT_MISMATCH of the whole VAT — round 8).
      if (totalsTyped && clearedOne && !allCleared && (current.totalExclVat != null || exclAfter != null)) {
        throw appError('BAD_REQUEST', 'invoice.partialHeaderClear', 'אפשר לנקות את סכומי החשבונית רק יחד — לפני מע״מ, מע״מ וסה״כ');
      }
      if (totalsTyped && exclAfter != null) {
        set.ocrPayload = withMarkers(set.ocrPayload ?? current.ocrPayload, { headerEntered: true, manualHeader: false });
      } else if (totalsTyped && allCleared) {
        // Cleared: there is no billed header any more — it is ours to compute
        // from the lines again (never a stale "typed" flag over nothing).
        set.ocrPayload = withMarkers(set.ocrPayload ?? current.ocrPayload, { headerEntered: false, manualHeader: true });
      }
      const recomputeOurs = totalsTyped && allCleared;
      try {
        // Savepoint: procedures may already run inside a transaction (RLS), and
        // a unique violation aborts it — the holder lookup below would then
        // fail too. Rolling back only this update keeps the request usable.
        await ctx.db.transaction(async (tx) => {
          await tx
            .update(invoices)
            .set(set)
            .where(and(eq(invoices.id, input.invoiceId), eq(invoices.restaurantId, restaurantId)));
        });
      } catch (err) {
        if (!set.invoiceNumber || !isInvoiceNumberTaken(err)) throw err;
        const number = set.invoiceNumber;
        const [holder] = current.supplierId
          ? await ctx.db
              .select({ id: invoices.id, invoiceDate: invoices.invoiceDate })
              .from(invoices)
              .where(
                and(
                  eq(invoices.restaurantId, restaurantId),
                  eq(invoices.supplierId, current.supplierId),
                  eq(invoices.invoiceNumber, number),
                  ne(invoices.id, input.invoiceId),
                ),
              )
              .limit(1)
          : [];
        const holderDate = holder?.invoiceDate ? holder.invoiceDate.toISOString().slice(0, 10) : '—';
        throw appError(
          'CONFLICT',
          'invoice.numberTaken',
          `מספר החשבונית ${number} כבר קיים בחשבונית אחרת של הספק (מתאריך ${holderDate})`,
          { invoiceNumber: number, holderDate, holderInvoiceId: holder?.id ?? '' },
        );
      }
      // F2: a cleared header over lines is recomputed from them now — a Re-run
      // must never compare the lines against an empty header (a whole-subtotal
      // TOTAL_MISMATCH, and a leak capped at a ₪0 invoice total).
      let totals: InvoiceTotals | null = null;
      if (recomputeOurs) {
        const [anyLine] = await ctx.db.select({ id: invoiceLines.id }).from(invoiceLines).where(eq(invoiceLines.invoiceId, input.invoiceId)).limit(1);
        if (anyLine) {
          totals = await recomputeInvoiceTotals(ctx.db, restaurantId, {
            id: input.invoiceId,
            supplierId: current.supplierId,
            ocrPayload: set.ocrPayload ?? current.ocrPayload,
          });
        }
      }
      // Only the fields this edit touched, before and after (the recomputed
      // totals when the header became ours again).
      const touched = (['invoiceNumber', 'invoiceDate', 'totalExclVat', 'vatAmount', 'totalInclVat'] as const).filter(
        (k) => set[k] !== undefined,
      );
      await recordAudit(ctx.db, {
        restaurantId,
        userId: ctx.session.userId,
        action: 'receiving.invoice_header_updated',
        entityType: 'invoice',
        entityId: input.invoiceId,
        before: Object.fromEntries(touched.map((k) => [k, current[k]])),
        after: { ...Object.fromEntries(touched.map((k) => [k, set[k]])), ...(totals ?? {}) },
      });
      return { ok: true, totals };
    }),

  /**
   * Correct an OCR-misread invoice LINE (qty / unit / price / total / description).
   * invoice_lines has no restaurant_id — ownership is scoped through the parent
   * invoice join. Owner/manager only; re-run the match afterwards.
   */
  updateInvoiceLine: managerProcedure
    .input(
      z.object({
        lineId: z.string().uuid(),
        patch: z
          .object({
            rawDescription: z.string().trim().min(1).max(400).optional(),
            qtyBilled: z.number().finite().nonnegative().max(1_000_000).optional(),
            unit: z.string().trim().min(1).max(32).optional(),
            unitPriceBilled: z.number().finite().nonnegative().max(10_000_000).optional(),
            lineTotal: z.number().finite().nonnegative().max(100_000_000).optional(),
          })
          .strict()
          .refine((v) => Object.values(v).some((x) => x !== undefined), {
            message: 'אין שינויים לעדכן',
          }),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const restaurantId = ctx.session.restaurantId;
      // Scope through the parent invoice (invoice_lines carries no restaurant_id).
      const [owned] = await ctx.db
        .select({
          id: invoiceLines.id,
          invoiceId: invoiceLines.invoiceId,
          rawDescription: invoiceLines.rawDescription,
          qtyBilled: invoiceLines.qtyBilled,
          unit: invoiceLines.unit,
          unitPriceBilled: invoiceLines.unitPriceBilled,
          lineTotal: invoiceLines.lineTotal,
          status: invoices.status,
        })
        .from(invoiceLines)
        .innerJoin(
          invoices,
          and(eq(invoices.id, invoiceLines.invoiceId), eq(invoices.restaurantId, restaurantId)),
        )
        .where(eq(invoiceLines.id, input.lineId))
        .limit(1)
        .for('no key update');
      if (!owned) throw new TRPCError({ code: 'NOT_FOUND', message: 'invoice line not found' });
      assertNotBeingRead(owned.status);

      const [parent] = await ctx.db
        .select({ status: invoices.status, ocrPayload: invoices.ocrPayload, supplierId: invoices.supplierId })
        .from(invoices)
        .where(and(eq(invoices.id, owned.invoiceId), eq(invoices.restaurantId, restaurantId)))
        .limit(1);
      if (!parent) throw new TRPCError({ code: 'NOT_FOUND', message: 'invoice line not found' });
      // E: money history is never edited away (approved / paid, a credit note,
      // a claim in progress) — one rule with add / delete, before any write.
      await assertNoMoneyHistory(ctx.db, restaurantId, owned.invoiceId, parent.status);
      const m = readMarkers(parent.ocrPayload);
      // D: a HAND line (typed: the OCR read nothing, or added by hand) is ours —
      // its total is always qty × price to the agora. A printed line is
      // evidence: its total stays as read.
      const hand = m.ocrFailed || m.manualLineIds.includes(input.lineId);
      const ownedHeader = headerOwned(m);

      const p = input.patch;
      const set: Partial<typeof invoiceLines.$inferInsert> = {};
      if (p.rawDescription !== undefined) {
        set.rawDescription = p.rawDescription;
        // The English rendering described the OLD text — clear it so the next
        // ensureEnglish call re-translates the corrected description.
        set.rawDescriptionEn = null;
      }
      if (p.qtyBilled !== undefined) set.qtyBilled = String(p.qtyBilled);
      if (p.unit !== undefined) set.unit = p.unit;
      if (p.unitPriceBilled !== undefined) set.unitPriceBilled = String(p.unitPriceBilled);
      if (p.lineTotal !== undefined) set.lineTotal = String(p.lineTotal);
      if (hand) {
        const agorot = lineTotalAgorot(set.qtyBilled ?? owned.qtyBilled, set.unitPriceBilled ?? owned.unitPriceBilled);
        if (agorot === null || agorot > MAX_NUMERIC_12_2_AGOROT) throw new TRPCError({ code: 'BAD_REQUEST', message: 'סכום השורה גדול מדי' });
        set.lineTotal = agorotToPlain(agorot);
      }
      await ctx.db.update(invoiceLines).set(set).where(eq(invoiceLines.id, input.lineId));
      // A: a person corrected a line — a re-scan never reads it away (the
      // retake predicate resumes). Under the invoice row lock (FOR UPDATE above).
      const payload = await writeManualMarkers(ctx.db, restaurantId, { id: owned.invoiceId, ocrPayload: parent.ocrPayload }, { linesCorrected: true });
      const keys = (['rawDescription', 'qtyBilled', 'unit', 'unitPriceBilled', 'lineTotal'] as const).filter(
        (k) => set[k] !== undefined,
      );
      await recordAudit(ctx.db, {
        restaurantId,
        userId: ctx.session.userId,
        action: 'receiving.invoice_line_updated',
        entityType: 'invoice_line',
        entityId: input.lineId,
        before: { invoiceId: owned.invoiceId, ...Object.fromEntries(keys.map((k) => [k, owned[k]])) },
        after: { invoiceId: owned.invoiceId, ...Object.fromEntries(keys.map((k) => [k, set[k]])) },
      });
      // A hand line, or a header WE compute: the header follows the lines and
      // the invoice is re-matched — or a stale total reads as TOTAL_MISMATCH.
      if (!hand && !ownedHeader) return { ok: true, totals: null, headerRecomputed: false };
      const done = await recomputeAndRematch(ctx, { id: owned.invoiceId, supplierId: parent.supplierId, ocrPayload: payload }, ownedHeader);
      return { ok: true, totals: done.totals, headerRecomputed: ownedHeader, ...done.rematch };
    }),

  /**
   * B8 — "הזינו את השורות ידנית": add a line by hand to an invoice the OCR could
   * not read (failed → 'parsed', no lines) or held for review ('parsed'). The
   * header totals are recomputed from the lines (integer agorot, NUMERIC strings
   * in the DB) and the invoice is re-matched through match.runForInvoice.
   * Owner / manager only (₪ on the line); audited. A foreign invoice is NOT_FOUND.
   */
  addInvoiceLine: managerProcedure
    .input(
      z.object({
        invoiceId: z.string().uuid(),
        line: z
          .object({
            rawDescription: z.string().trim().min(1).max(400),
            qtyBilled: z.number().finite().positive().max(1_000_000),
            unit: z.string().trim().min(1).max(32),
            unitPriceBilled: z.number().finite().nonnegative().max(10_000_000),
            /** The order line this bills (the page's picker): its product / SKU is linked. */
            poLineId: z.string().uuid().optional(),
            /** Optional catalogue link (this restaurant's product). */
            productId: z.string().uuid().optional(),
          })
          .strict(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const restaurantId = ctx.session.restaurantId;
      const inv = await editableInvoice(ctx.db, restaurantId, input.invoiceId);
      if (input.line.productId) {
        const [prod] = await ctx.db
          .select({ id: products.id })
          .from(products)
          .where(and(eq(products.id, input.line.productId), eq(products.restaurantId, restaurantId)))
          .limit(1);
        if (!prod) throw new TRPCError({ code: 'NOT_FOUND', message: 'product not found' });
      }
      const orderLines = await invoiceOrderLines(ctx.db, restaurantId, inv.id, inv.ocrPayload);
      let picked: OrderLine | undefined;
      if (input.line.poLineId) {
        // Only a line of THIS invoice's order (tenant-scoped through it).
        picked = orderLines.find((l) => l.id === input.line.poLineId);
        if (!picked) throw new TRPCError({ code: 'NOT_FOUND', message: 'order line not found' });
        // An order line with no product and no SKU can't pair: the hand line
        // would read "not ordered" + the line "not billed" — refuse, say why.
        if (!picked.productId && !picked.supplierSku) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'קשרו קודם את שורת ההזמנה למוצר' });
        }
        // One hand line per order line (the engine pairs one invoice line with
        // one order line): a second would read "not ordered".
        if (Object.values(inv.markers.manualLinePoLines).includes(picked.id)) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'שורת ההזמנה הזו כבר חויבה בשורה ידנית — עדכנו את הכמות בשורה הקיימת' });
        }
        if (input.line.productId && picked.productId && input.line.productId !== picked.productId) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'המוצר אינו המוצר של שורת ההזמנה שנבחרה' });
        }
      }
      // S16: a hand line must pair with its order line like a read one, or an
      // ordered item reads as "not ordered" + "order line not billed" (a false,
      // inflated claim). Without an explicit product, take it from the
      // invoice's own order when exactly one line has this description.
      const link = picked
        ? { productId: picked.productId ?? input.line.productId ?? null, supplierSku: picked.productId ? null : picked.supplierSku }
        : input.line.productId
          ? { productId: input.line.productId, supplierSku: null }
          : await freeTextLink(ctx.db, restaurantId, inv.supplierId, orderLines, input.line.rawDescription);
      // Half-up to the column scale (qty NUMERIC(12,3), price NUMERIC(12,4)); a
      // quantity that rounds to 0 is no line, and the total must fit NUMERIC(12,2).
      const qty = decimalHalfUp(input.line.qtyBilled, 3);
      const price = decimalHalfUp(input.line.unitPriceBilled, 4);
      if (qty === null || price === null || Number(qty) === 0) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'כמות או מחיר לא תקינים' });
      }
      const totalAgorot = lineTotalAgorot(qty, price);
      if (totalAgorot === null || totalAgorot > MAX_NUMERIC_12_2_AGOROT) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'סכום השורה גדול מדי' });
      }
      const [line] = await ctx.db
        .insert(invoiceLines)
        .values({
          invoiceId: inv.id,
          productId: link?.productId ?? null,
          supplierSku: link?.supplierSku ?? null,
          rawDescription: input.line.rawDescription,
          qtyBilled: qty,
          unit: input.line.unit,
          unitPriceBilled: price,
          lineTotal: agorotToPlain(totalAgorot),
        })
        .returning({ id: invoiceLines.id });
      if (!line) throw new Error('failed to add invoice line');
      // Markers: the invoice stays editable line by line after the re-match
      // (manualLines); which lines are hand-added (manualLineIds — on a read
      // invoice only those may be deleted); and whether the header is OURS to
      // compute (manualHeader: the OCR read none) or the PRINTED one, kept.
      const m = inv.markers;
      const manualHeader =
        m.manualHeader || (!m.headerEntered && inv.totals.totalExclVat == null && inv.totals.vatAmount == null && inv.totals.totalInclVat == null);
      const payload = await writeManualMarkers(ctx.db, restaurantId, inv, {
        manualLines: true,
        manualHeader,
        manualLineIds: [...m.manualLineIds, line.id],
        manualLinePoLines: picked ? { ...m.manualLinePoLines, [line.id]: picked.id } : m.manualLinePoLines,
      });
      const owned = headerOwned(readMarkers(payload));
      const totals = owned ? await recomputeInvoiceTotals(ctx.db, restaurantId, { ...inv, ocrPayload: payload }) : inv.totals;
      await recordAudit(ctx.db, {
        restaurantId,
        userId: ctx.session.userId,
        action: 'receiving.invoice_line_added',
        entityType: 'invoice_line',
        entityId: line.id,
        before: { invoiceId: inv.id, totals: inv.totals },
        after: {
          invoiceId: inv.id,
          line: { rawDescription: input.line.rawDescription, qtyBilled: qty, unit: input.line.unit, unitPriceBilled: price, lineTotal: agorotToPlain(totalAgorot), productId: link?.productId ?? null },
          totals,
        },
      });
      const done = await rematchThenSettleHeader(ctx, { ...inv, ocrPayload: payload }, owned, totals);
      return { lineId: line.id, totals: done.totals, headerRecomputed: owned, ...done.rematch };
    }),

  /** B8 — remove a hand-entered (or misread) line; same rules as addInvoiceLine. */
  deleteInvoiceLine: managerProcedure
    .input(z.object({ lineId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const restaurantId = ctx.session.restaurantId;
      const [line] = await ctx.db
        .select({
          id: invoiceLines.id,
          invoiceId: invoiceLines.invoiceId,
          rawDescription: invoiceLines.rawDescription,
          qtyBilled: invoiceLines.qtyBilled,
          unit: invoiceLines.unit,
          unitPriceBilled: invoiceLines.unitPriceBilled,
          lineTotal: invoiceLines.lineTotal,
          productId: invoiceLines.productId,
        })
        .from(invoiceLines)
        .innerJoin(invoices, and(eq(invoices.id, invoiceLines.invoiceId), eq(invoices.restaurantId, restaurantId)))
        .where(eq(invoiceLines.id, input.lineId))
        .limit(1);
      if (!line) throw new TRPCError({ code: 'NOT_FOUND', message: 'invoice line not found' });
      const inv = await editableInvoice(ctx.db, restaurantId, line.invoiceId);
      // M-1: on an invoice the OCR read, only a hand-added line may go — a
      // printed line is evidence (correct it with updateInvoiceLine).
      const m = inv.markers;
      if (!m.ocrFailed && !m.manualLineIds.includes(line.id)) {
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'אפשר למחוק רק שורה שנוספה ידנית — שורה שנקראה מהחשבונית מתקנים' });
      }
      // F: the LAST line takes the run with it (H-2) — and with it the people's
      // decisions on its findings (a rejected "duplicate" would come back as a
      // whole-invoice leak on the next read). Not while any finding is decided.
      const [{ n }] = (await ctx.db
        .select({ n: sql<number>`count(*)::int` })
        .from(invoiceLines)
        .where(eq(invoiceLines.invoiceId, inv.id))) as [{ n: number }];
      if (n <= 1) {
        const [decided] = await ctx.db
          .select({ id: discrepancies.id })
          .from(discrepancies)
          .innerJoin(matchRuns, eq(matchRuns.id, discrepancies.matchRunId))
          // Any decision except a SYSTEM auto-accept (G-15 non-leak-acknowledge,
          // minor-info): status 'accepted' with no resolved_at — a person's accept
          // (approvals.decide) always stamps resolved_at.
          .where(
            and(
              eq(matchRuns.invoiceId, inv.id),
              eq(matchRuns.restaurantId, restaurantId),
              sql`${discrepancies.resolutionStatus} <> 'open'`,
              sql`not (${discrepancies.resolutionStatus} = 'accepted' and ${discrepancies.resolvedAt} is null)`,
            ),
          )
          .limit(1);
        if (decided) throw appError('PRECONDITION_FAILED', 'invoice.linesLocked', LINES_LOCKED_MSG.decided);
      }
      await ctx.db.delete(invoiceLines).where(eq(invoiceLines.id, line.id));
      const { [line.id]: _picked, ...restPicked } = m.manualLinePoLines;
      const payload = await writeManualMarkers(ctx.db, restaurantId, { ...inv, ocrPayload: withoutChargeLine(inv.ocrPayload, line.id) }, {
        manualLineIds: m.manualLineIds.filter((id) => id !== line.id),
        manualLinePoLines: restPicked,
      });
      const owned = headerOwned(readMarkers(payload));
      const totals = owned ? await recomputeInvoiceTotals(ctx.db, restaurantId, { ...inv, ocrPayload: payload }) : inv.totals;
      const { id: _id, ...gone } = line;
      await recordAudit(ctx.db, {
        restaurantId,
        userId: ctx.session.userId,
        action: 'receiving.invoice_line_deleted',
        entityType: 'invoice_line',
        entityId: line.id,
        before: { invoiceId: inv.id, line: gone, totals: inv.totals },
        after: { invoiceId: inv.id, totals },
      });
      const done = await rematchThenSettleHeader(ctx, { ...inv, ocrPayload: payload }, owned, totals);
      return { ok: true, totals: done.totals, headerRecomputed: owned, ...done.rematch };
    }),

  /**
   * Begin a goods receipt: creates GR + GR lines mirroring the PO.
   * Idempotent — re-calling returns the existing pending receipt.
   *
   * `reopen` (W1-05): a follow-up delivery for a PARTIAL receipt. One GR per PO, so
   * the same receipt goes back to pending — explicitly, and logged in audit_log —
   * for the rest of the goods to be counted on it. A completed receipt is never
   * reopened; a retried reopen of an already-open receipt is a no-op (not re-logged).
   */
  startReceipt: receiverProcedure
    .input(z.object({ poId: z.string().uuid(), reopen: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      const existing = await ctx.db
        .select()
        .from(goodsReceipts)
        .where(
          and(
            eq(goodsReceipts.poId, input.poId),
            eq(goodsReceipts.restaurantId, ctx.session.restaurantId),
          ),
        )
        .limit(1);
      if (existing[0]) {
        const gr = existing[0];
        if (!input.reopen || gr.status === 'pending') {
          return { receiptId: gr.id, alreadyExisted: true as const, reopened: false };
        }
        if (gr.status !== 'partial') {
          throw new TRPCError({ code: 'CONFLICT', message: 'רק קבלה חלקית נפתחת להשלמה — הקבלה הזאת נסגרה' });
        }
        // Conditional on 'partial': two taps reopen (and log) once.
        const [reopened] = await ctx.db
          .update(goodsReceipts)
          .set({ status: 'pending', updatedAt: new Date() })
          .where(
            and(
              eq(goodsReceipts.id, gr.id),
              eq(goodsReceipts.restaurantId, ctx.session.restaurantId),
              eq(goodsReceipts.status, 'partial'),
            ),
          )
          .returning({ id: goodsReceipts.id });
        if (reopened) {
          await ctx.db.insert(auditLog).values({
            restaurantId: ctx.session.restaurantId,
            userId: ctx.session.userId,
            action: 'goods_receipt.reopened',
            entityType: 'goods_receipt',
            entityId: gr.id,
            before: { status: 'partial' },
            after: { status: 'pending', reason: 'follow_up_delivery', role: ctx.session.role },
          });
        }
        return { receiptId: gr.id, alreadyExisted: true as const, reopened: !!reopened };
      }

      // Row lock shared with orders.cancelOrder: a receipt never starts on an
      // order that is being (or was) cancelled.
      const po = await ctx.db
        .select()
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.id, input.poId),
            eq(purchaseOrders.restaurantId, ctx.session.restaurantId),
          ),
        )
        .limit(1)
        .for('update');
      if (!po[0]) throw new TRPCError({ code: 'NOT_FOUND', message: 'PO not found' });
      if (po[0].status === 'cancelled' || po[0].status === 'closed') {
        throw new TRPCError({ code: 'CONFLICT', message: 'ההזמנה בוטלה או נסגרה — אי אפשר לפתוח עליה קבלה' });
      }

      const lines = await ctx.db.select().from(poLines).where(eq(poLines.poId, input.poId));

      // M7: the partial unique index goods_receipts_po_unique (restaurant_id, po_id)
      // makes this race-safe — a concurrent double-tap conflicts instead of
      // creating a second receipt (which doubled qtyReceived in the match).
      const [receipt] = await ctx.db
        .insert(goodsReceipts)
        .values({
          restaurantId: ctx.session.restaurantId,
          poId: input.poId,
          receivedBy: ctx.session.userId,
          status: 'pending',
        })
        .onConflictDoNothing()
        .returning();
      if (!receipt) {
        const [raced] = await ctx.db
          .select({ id: goodsReceipts.id })
          .from(goodsReceipts)
          .where(
            and(
              eq(goodsReceipts.poId, input.poId),
              eq(goodsReceipts.restaurantId, ctx.session.restaurantId),
            ),
          )
          .limit(1);
        if (!raced) throw new Error('failed to create goods receipt');
        return { receiptId: raced.id, alreadyExisted: true as const, reopened: false };
      }

      if (lines.length > 0) {
        await ctx.db.insert(grLines).values(
          lines.map((l) => ({
            grId: receipt.id,
            poLineId: l.id,
            productId: l.productId,
            qtyReceived: '0',
            qtyRejected: '0',
          })),
        );
      }

      return { receiptId: receipt.id, alreadyExisted: false as const, reopened: false };
    }),

  /**
   * Save ONE line's count (the Delivery Check saves on change). W2-05:
   * - `outcome: 'missing'` ("חסר") is stored 0 received / 0 rejected / reason
   *   `missing` — never a rejection;
   * - `expected` is a CAS: the UPDATE carries the row the client last saw, so a
   *   stale write is a CONFLICT, never a silent overwrite;
   * - an identical payload (a replay) returns the stored row: no write, no
   *   second audit row; `clientMutationId` replays through withIdempotency.
   * Only an OPEN receipt takes a count; tenant scope goes through the parent
   * receipt inside the UPDATE (no TOCTOU), and a foreign line is NOT_FOUND.
   */
  markGrLine: receiverProcedure
    .input(
      z.object({
        grLineId: z.string().uuid(),
        qtyReceived: z.number().nonnegative().max(999_999_999),
        qtyRejected: z.number().nonnegative().max(999_999_999).default(0),
        rejectReason: z.string().max(500).optional(),
        conditionNotes: z.string().max(500).optional(),
        condition: ConditionEnum.optional(),
        photos: z.array(z.string().url().max(2048)).max(20).optional(),
        outcome: z.enum(['missing']).optional(),
        clientMutationId: z.string().uuid().optional(),
        expected: z
          .object({
            qtyReceived: z.number().nonnegative(),
            qtyRejected: z.number().nonnegative(),
            rejectReason: z.string().max(500).nullable(),
            conditionNotes: z.string().max(500).nullable(),
          })
          .optional(),
      }),
    )
    .mutation(({ ctx, input }) => {
      const { clientMutationId, ...request } = input;
      return ctx.db.transaction((tx) => {
        const db = tx as unknown as typeof ctx.db;
        const run = () => markGrLineOnce(db, ctx.session, request);
        return clientMutationId
          ? withIdempotency({ db, session: ctx.session }, { key: clientMutationId, procedure: 'receiving.markGrLine', input: request }, run)
          : run();
      });
    }),

  /**
   * Close the goods receipt — one transaction under lockReceipt. Status =
   * 'completed' if every line met or exceeded its ordered qty, or came inside
   * the restaurant's quantity tolerance (receiving/asOrdered); 'partial'
   * otherwise. W2-05: a receipt with "לא נספר" lines is refused with
   * PRECONDITION_FAILED {uncounted_lines: n}, unless `closeAs: 'partial'`,
   * which closes it partial and records those line ids. `clientMutationId`
   * makes a replayed close one close and one re-match.
   */
  submitReceipt: receiverProcedure
    .input(
      z.object({
        grId: z.string().uuid(),
        signatureUrl: z.string().url().max(2048).optional(),
        /** The invoice(s) scanned on this receipt (the wizard's registerInvoice ids). */
        invoiceIds: z.array(z.string().uuid()).max(10).optional(),
        clientMutationId: z.string().uuid().optional(),
        closeAs: z.enum(['partial']).optional(),
      }),
    )
    .mutation(({ ctx, input }) => {
      const { clientMutationId, ...request } = input;
      return ctx.db.transaction((tx) => {
        const db = tx as unknown as typeof ctx.db;
        // The W2-05 contract (a client mutation id) refuses "לא נספר" lines. A legacy close
        // (no clientMutationId) stays lenient while LEGACY_LENIENT_CLOSE holds — see its note.
        const run = () =>
          submitReceiptOnce(db, ctx.session, request, { strict: Boolean(clientMutationId) || !LEGACY_LENIENT_CLOSE });
        return clientMutationId
          ? withIdempotency({ db, session: ctx.session }, { key: clientMutationId, procedure: 'receiving.submitReceipt', input: request }, run)
          : run();
      });
    }),

  /**
   * W2-05 · resume a Delivery Check on ANY phone (receiving-02): the receipt of
   * this PO, its saved line marks, and the invoice registered for it in THIS
   * open/close cycle — so a reload or a second phone lands on review with no
   * re-shoot and no second OCR job. No ₪ (quantities and states only).
   */
  resumeState: receiverProcedure
    .input(z.object({ poId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const restaurantId = ctx.session.restaurantId;
      const [po] = await ctx.db
        .select({ id: purchaseOrders.id })
        .from(purchaseOrders)
        .where(and(eq(purchaseOrders.id, input.poId), eq(purchaseOrders.restaurantId, restaurantId)))
        .limit(1);
      if (!po) throw new TRPCError({ code: 'NOT_FOUND', message: 'PO not found' });
      const [gr] = await ctx.db
        .select({ id: goodsReceipts.id, status: goodsReceipts.status, updatedAt: goodsReceipts.updatedAt })
        .from(goodsReceipts)
        .where(and(eq(goodsReceipts.poId, input.poId), eq(goodsReceipts.restaurantId, restaurantId)))
        .limit(1);
      if (!gr) return { grId: null, status: null, version: null, marks: [], invoice: null };
      const version = gr.updatedAt.toISOString();
      const marks = await ctx.db
        .select({
          grLineId: grLines.id,
          poLineId: grLines.poLineId,
          qtyReceived: grLines.qtyReceived,
          qtyRejected: grLines.qtyRejected,
          rejectReason: grLines.rejectReason,
          conditionNotes: grLines.conditionNotes,
        })
        .from(grLines)
        .where(eq(grLines.grId, gr.id))
        .orderBy(asc(grLines.id));
      const invoiceId = await linkedInvoiceId(ctx.db, { restaurantId, grId: gr.id, version });
      let invoice: { invoiceId: string; status: string } | null = null;
      if (invoiceId) {
        const [inv] = await ctx.db
          .select({ id: invoices.id, status: invoices.status })
          .from(invoices)
          .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId), sql`NOT ${recordedDeliveryNoteSql('invoices')}`))
          .limit(1);
        if (inv) invoice = { invoiceId: inv.id, status: inv.status };
      }
      return { grId: gr.id, status: gr.status, version, marks, invoice };
    }),

  /**
   * Register an invoice for a goods receipt. Creates the invoice row in
   * status=ocr_pending. Caller can then enqueue an `ocr-invoice` job
   * (worker handles OCR + persistence + line creation).
   */
  registerInvoice: receiverProcedure
    .input(
      z.object({
        grId: z.string().uuid(),
        imageUrl: z.string().url().max(2048),
        supplierId: z.string().uuid(),
        /** A deliberate SECOND invoice on this receipt (owner / manager only). */
        additionalInvoice: z.boolean().optional(),
        /**
         * "צלמו שוב" on purpose: this photo in place of the one that is still being read, or whose
         * reading failed. Only whoever received the delivery; for anyone else it changes nothing.
         */
        replacePhoto: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Pilot rule: one order = one invoice. Only an owner / manager may put a
      // second invoice on a receipt — a receiver's re-scan resumes the first.
      if (input.additionalInvoice && ctx.session.role !== 'owner' && ctx.session.role !== 'manager') {
        throw new TRPCError({ code: 'FORBIDDEN', message: 'רק בעלים או ניהול יכולים להוסיף חשבונית שנייה לקבלה' });
      }
      // S4 / A.8: the worker fetches this URL server-side. Only a signed URL on
      // our private invoice-scans bucket is acceptable (no SSRF to internal hosts).
      if (!isAllowedScanUrl(input.imageUrl)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'imageUrl must be a signed invoice-scans URL issued by scans.upload',
        });
      }
      await assertGrOwned(ctx.db, input.grId, ctx.session.restaurantId);
      await assertSupplierOwned(ctx.db, input.supplierId, ctx.session.restaurantId);
      // The scan is stamped with this receipt and claimed only by it: an invoice
      // of another supplier would never pair with it and be orphaned (no run).
      const [grPo] = await ctx.db
        .select({ supplierId: purchaseOrders.supplierId, grStatus: goodsReceipts.status, receivedBy: goodsReceipts.receivedBy })
        .from(goodsReceipts)
        .innerJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceipts.poId))
        .where(and(eq(goodsReceipts.id, input.grId), eq(goodsReceipts.restaurantId, ctx.session.restaurantId)))
        .limit(1);
      if (grPo && grPo.supplierId !== input.supplierId) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: "supplierId must be the receipt's order supplier" });
      }

      const restaurantId = ctx.session.restaurantId;
      // M8: idempotent on (restaurant, scanned object). A double-tap / client
      // retry used to create a second invoice row AND a second OCR job (double
      // spend), which the matcher then flagged as a false DUPLICATE_INVOICE.
      // The key is the URL WITHOUT its query string: re-signing the same object
      // yields a new token but is still the same scan. The check+insert runs
      // under a per-(restaurant, object) advisory lock so two concurrent taps
      // can't both miss the existing row.
      const objectUrl = input.imageUrl.split('?')[0]!;
      const outcome = await ctx.db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${`register-invoice:${restaurantId}:${objectUrl}`}))`,
        );
        const [existing] = await tx
          .select({ id: invoices.id })
          .from(invoices)
          .where(
            and(
              eq(invoices.restaurantId, restaurantId),
              sql`split_part(${invoices.rawImageUrl}, '?', 1) = ${objectUrl}`,
            ),
          )
          .limit(1);
        if (existing) {
          await linkInvoiceToReceipt(tx, { restaurantId, userId: ctx.session.userId, grId: input.grId, invoiceId: existing.id });
          return { invoiceId: existing.id, created: false as const };
        }

        // B7: one receipt, one invoice. Re-opening a half-finished receipt and
        // scanning again used to register a SECOND invoice on it (spend + leak
        // doubled, and no UI could remove the copy). Under a per-receipt lock:
        // the receipt's invoice is resumed — unless an owner / manager asks for
        // an additional one. A first scan whose OCR failed (no lines yet) is a
        // retake: the same invoice takes the new photo and is read again.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`register-invoice-gr:${input.grId}`}))`);
        if (!input.additionalInvoice) {
          // H-1: only THIS delivery's invoice. A follow-up delivery on a reopened
          // partial receipt (startReceipt reopen → audit 'goods_receipt.reopened')
          // brings its own invoice: the cycle starts at the latest reopen.
          const [cycle] = await tx
            .select({ at: sql<Date | null>`max(${auditLog.at})` })
            .from(auditLog)
            .where(
              and(
                eq(auditLog.restaurantId, restaurantId),
                eq(auditLog.entityId, input.grId),
                eq(auditLog.action, 'goods_receipt.reopened'),
              ),
            );
          const cycleStart = cycle?.at ?? null;
          const [own] = await tx
            .select({ id: invoices.id, status: invoices.status, rawImageUrl: invoices.rawImageUrl })
            .from(invoices)
            .where(
              and(
                eq(invoices.restaurantId, restaurantId),
                receiptInvoiceSql(restaurantId, input.grId),
                // A recorded delivery note is not the invoice photographed again: the invoice gets a row of its own.
                sql`NOT ${recordedDeliveryNoteSql('invoices')}`,
                cycleStart ? sql`${invoices.createdAt} > ${cycleStart}` : undefined,
              ),
            )
            .orderBy(asc(invoices.createdAt), asc(invoices.id))
            .limit(1)
            .for('no key update');
          // B: who may retake. A receiver only while the receipt is still being
          // counted and the invoice was never matched (round 1's guard); after the
          // count, a re-scan would erase open ₪ findings — that is an owner /
          // manager call. Otherwise it resumes.
          const managerTier = ctx.session.role === 'owner' || ctx.session.role === 'manager';
          const receiverMayRetake = grPo?.grStatus === 'pending';
          // UI-12: whoever received the delivery may replace, on purpose, a photo nothing was read from yet.
          const replaces = input.replacePhoto === true && grPo?.receivedBy === ctx.session.userId;
          if (own && !managerTier && !receiverMayRetake && !replaces) {
            return { invoiceId: own.id, created: false as const, resumed: true as const };
          }
          if (own) {
            // A re-scan of this delivery's invoice is a RETAKE (the wizard's
            // "צלם שוב": same invoice, the new photo, read again) — but only of
            // what the OCR built: no hand lines, no typed header, no decision,
            // claim or credit note, never approved / paid; still being read →
            // resume too. The predicate sits in the UPDATE itself (row locked).
            const noRun = sql`not exists (select 1 from ${matchRuns} r where r.invoice_id = ${invoices.id})`;
            const alreadyRead =
              managerTier || receiverMayRetake
                ? and(inArray(invoices.status, ['parsed', 'matched', 'disputed']), managerTier ? undefined : noRun)
                : undefined;
            // UI-12: the first photo still waits for its read, or its read failed. The job that reads it
            // writes only while the invoice waits AND still has that photo (ocrInvoice.ts), so its late
            // answer never lands on this one.
            const notYetRead = replaces
              ? and(
                  or(
                    eq(invoices.status, 'ocr_pending'),
                    and(eq(invoices.status, 'parsed'), sql`${invoices.ocrPayload} -> 'raw' ->> 'ocrFailed' = 'true'`),
                  ),
                  noRun,
                )
              : undefined;
            const [retaken] = await tx
              .update(invoices)
              .set({
                rawImageUrl: input.imageUrl,
                status: 'ocr_pending',
                ocrConfidence: null,
                ocrPayload: receiptStamp(grPo ? input.grId : undefined),
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(invoices.id, own.id),
                  eq(invoices.restaurantId, restaurantId),
                  // Only what OCR built (or nothing): never a person's work — no
                  // hand lines / typed header (markers, audit), no decision on a
                  // finding, no claim, no credit note, never approved / paid.
                  or(alreadyRead, notYetRead),
                  sql`coalesce(${invoices.ocrPayload} -> 'raw' ->> 'manualLines', 'false') <> 'true'`,
                  sql`coalesce(${invoices.ocrPayload} -> 'raw' ->> 'headerEntered', 'false') <> 'true'`,
                  // A: a line a person corrected (pencil) is never read away.
                  sql`coalesce(${invoices.ocrPayload} -> 'raw' ->> 'linesCorrected', 'false') <> 'true'`,
                  sql`not exists (select 1 from ${auditLog} where ${auditLog.restaurantId} = ${restaurantId} and ${auditLog.entityId} = ${invoices.id} and ${auditLog.action} = 'receiving.invoice_header_updated')`,
                  sql`not exists (select 1 from ${discrepancies} d join ${matchRuns} r on r.id = d.match_run_id where r.invoice_id = ${invoices.id} and d.resolution_status <> 'open' and not (d.resolution_status = 'accepted' and d.resolved_at is null))`,
                  sql`not exists (select 1 from ${recoveryClaims} c where c.invoice_id = ${invoices.id} and c.restaurant_id = ${restaurantId})`,
                  sql`not exists (select 1 from ${creditNotes} n where (n.invoice_id = ${invoices.id} or n.idempotency_key = ${invoices.id}) and n.restaurant_id = ${restaurantId})`,
                ),
              )
              .returning({ id: invoices.id });
            if (!retaken) return { invoiceId: own.id, created: false as const, resumed: true as const };
            // The ₪ the old read's findings showed, for the audit (B).
            // (the leak ₪ by the shared LEAK_FILTER — what the hero counted)
            const droppedRows = (await tx.execute(sql`
              SELECT count(*)::int AS findings,
                     coalesce(sum(abs(d.delta_amount)) FILTER (WHERE ${LEAK_FILTER}), 0)::text AS leak
                FROM discrepancies d JOIN match_runs r ON r.id = d.match_run_id
               WHERE r.invoice_id = ${own.id} AND r.restaurant_id = ${restaurantId}`)) as unknown as Array<{ findings: number; leak: string }>;
            const dropped = droppedRows[0];
            // The old read's runs go with it (no decision / claim on them — the
            // predicate): the new read is matched afresh.
            await tx.delete(matchRuns).where(and(eq(matchRuns.invoiceId, own.id), eq(matchRuns.restaurantId, restaurantId)));
            // …and so do its lines: they were read from the OLD photo. Until the
            // new read lands (or fails → hand entry) the invoice shows none.
            await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, own.id));
            await recordAudit(tx as unknown as Database, {
              restaurantId,
              userId: ctx.session.userId,
              action: 'receiving.invoice_retaken',
              entityType: 'invoice',
              entityId: own.id,
              before: {
                status: own.status,
                rawImageUrl: own.rawImageUrl?.split('?')[0] ?? null,
                droppedFindings: dropped?.findings ?? 0,
                droppedLeakIls: dropped?.leak ?? '0',
              },
              after: { status: 'ocr_pending', rawImageUrl: objectUrl },
            });
            return { invoiceId: own.id, created: true as const };
          }
        }

        const [row] = await tx
          .insert(invoices)
          .values({
            restaurantId,
            supplierId: input.supplierId,
            rawImageUrl: input.imageUrl,
            status: 'ocr_pending',
            source: 'photo',
            createdBy: ctx.session.userId,
            // The receipt the scan was taken on, from the moment it exists (the
            // OCR job re-stamps it): a re-scan finds it before OCR has run.
            ocrPayload: receiptStamp(grPo ? input.grId : undefined),
          })
          .returning({ id: invoices.id });
        if (!row) throw new Error('failed to register invoice');
        await linkInvoiceToReceipt(tx, { restaurantId, userId: ctx.session.userId, grId: input.grId, invoiceId: row.id });
        return { invoiceId: row.id, created: true as const };
      });
      if (!outcome.created) {
        return {
          invoiceId: outcome.invoiceId,
          alreadyExisted: true as const,
          ...('resumed' in outcome ? { resumed: true as const } : {}),
        };
      }
      const invoice = { id: outcome.invoiceId };

      // Local demo (no ANTHROPIC_API_KEY, never in production): a deterministic
      // extraction from the receipt's PO rides the worker's mockProviders path.
      let mockProviders: { docAi: InvoiceOcrResult; claude: InvoiceOcrResult } | undefined;
      if (devOcrStubEnabled()) {
        const stub = await buildDevOcrStub(ctx.db, restaurantId, input.grId);
        if (stub) mockProviders = { docAi: stub, claude: stub };
      }

      // Server-authoritative enqueue of the OCR job (Postgres job_queue). The
      // producer no-ops (console.warn) without a queue database and fails fast
      // (≤3 s, coded 'queue.unavailable') when the database is unreachable — so
      // the invoice stays persisted and the client is told OCR was not queued
      // instead of hanging until the function times out (EN-7). No queue at all
      // also reports ocrQueued:false, so the wizard doesn't poll for 30 s.
      let ocrQueued = false;
      try {
        ocrQueued = await enqueueOcrInvoice({
          restaurantId,
          invoiceId: invoice.id,
          supplierId: input.supplierId,
          imageUrl: input.imageUrl,
          grId: input.grId,
          ...(mockProviders ? { mockProviders } : {}),
        });
      } catch (err) {
        ocrQueued = false;
        console.error(
          `[receiving.registerInvoice] failed to enqueue ocr-invoice for invoice=${invoice.id}` +
            (isQueueUnavailableError(err) ? ' (queue.unavailable)' : ''),
          err,
        );
      }

      return { invoiceId: invoice.id, alreadyExisted: false as const, ocrQueued };
    }),

  /**
   * "Receiver in English": fill missing English names for one PO and/or one
   * invoice — po_lines.raw_description_en, invoice_lines.raw_description_en and
   * the linked products.name_en. The wizard calls it when the UI locale is
   * English. Glossary first (instant, offline), Claude for the rest when
   * ANTHROPIC_API_KEY is set. Idempotent (only NULL columns are written);
   * tenant-guarded (PO / invoice / products must belong to the session's
   * restaurant — foreign ids are NOT_FOUND). Display-only: the ₪ math never
   * reads these columns.
   */
  ensureEnglish: invoiceReaderProcedure
    .input(
      z
        .object({
          poId: z.string().uuid().optional(),
          invoiceId: z.string().uuid().optional(),
        })
        .refine((v) => Boolean(v.poId) || Boolean(v.invoiceId), {
          message: 'poId or invoiceId is required',
        }),
    )
    .mutation(async ({ ctx, input }) => {
      return fillEnglishNames(ctx.db, ctx.session.restaurantId, input);
    }),

  /**
   * List invoices awaiting OCR / human review for the receiving screen.
   */
  pendingInvoices: memberProcedure.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        id: invoices.id,
        invoiceNumber: invoices.invoiceNumber,
        supplierId: invoices.supplierId,
        supplierName: suppliers.name,
        status: invoices.status,
        rawImageUrl: invoices.rawImageUrl,
        createdAt: invoices.createdAt,
      })
      .from(invoices)
      .leftJoin(
        suppliers,
        and(
          eq(suppliers.id, invoices.supplierId),
          eq(suppliers.restaurantId, ctx.session.restaurantId),
        ),
      )
      .where(
        and(
          eq(invoices.restaurantId, ctx.session.restaurantId),
          inArray(invoices.status, ['ocr_pending', 'parsed']),
          sql`NOT ${recordedDeliveryNoteSql('invoices')}`,
        ),
      )
      .orderBy(desc(invoices.createdAt));
    // H-11 owner Q2(א), 11.11: the invoice image has ₪ printed on it, so the chef
    // gets no link to it. The receiver keeps it (he photographed the invoice).
    if (ctx.session.role !== 'chef') return rows;
    return rows.map((r) => ({ ...r, rawImageUrl: null }));
  }),
  /**
   * Flag `dockPriceContext`: "your usual price" (90-day p50 from this
   * supplier) per mapped invoice line. Read-only and display-only. Without
   * `invoiceId` it only reports whether the flag is on, so the page can decide
   * to render the hint at all; with the flag off it is always `{ enabled: false }`.
   */
  priceContext: invoiceReaderProcedure
    .input(z.object({ invoiceId: z.string().uuid().optional() }))
    .query(async ({ ctx, input }) => {
      const enabled = await isFeatureOn(ctx.db, ctx.session.restaurantId, 'dockPriceContext');
      if (!enabled || !input.invoiceId) return { enabled, lines: [] as DockPriceContextView[] };
      const lines: DockPriceContextView[] = (
        await dockPriceContext(ctx.db, ctx.session.restaurantId, input.invoiceId)
      ).map((l) => ({ ...l, aboveUsual: l.pctVsUsual > 0 }));
      // H-11 strip (slice c + owner Q1(ב), 14.11): the receiver keeps only the
      // yes/no behind "מחיר גבוה מהרגיל" (priceHigher, aboveUsual): no prices, no %, no count.
      if (!seesNoMoney(ctx.session.role)) return { enabled, lines };
      return {
        enabled,
        lines: lines.map((l) => ({ ...l, billedUnitPrice: null, usualUnitPrice: null, pctVsUsual: null, samples: null })),
      };
    }),
});

/**
 * The count is in: (re-)match the receipt's invoices so the engine sees what was
 * actually received, against the receipt's own PO. The invoices are the ones the wizard scanned on this
 * receipt (tenant-checked here) plus any already matched against it — e.g. a
 * run made before the count, when every line still read as short. The worker
 * replaces such a run (keeping people's decisions) and skips an invoice still in
 * OCR (the OCR job matches it when it lands). A queue failure never fails the
 * submit: the receipt is saved; match.runForInvoice can re-run it on demand.
 */
/** Whether a stored gr_line already holds exactly what a markGrLine would write. */
function sameMark(
  stored: { qtyReceived: string; qtyRejected: string; rejectReason: string | null; conditionNotes: string | null; photos: unknown },
  next: { qtyReceived: string; qtyRejected: string; rejectReason: string | null; conditionNotes: string | null; photos: string[] },
): boolean {
  const photos = Array.isArray(stored.photos) ? (stored.photos as unknown[]) : [];
  return (
    Number(stored.qtyReceived) === Number(next.qtyReceived) &&
    Number(stored.qtyRejected) === Number(next.qtyRejected) &&
    (stored.rejectReason ?? null) === next.rejectReason &&
    (stored.conditionNotes ?? null) === next.conditionNotes &&
    photos.length === next.photos.length &&
    photos.every((p, i) => p === next.photos[i])
  );
}

async function rematchAfterCount(
  db: Database,
  restaurantId: string,
  receipt: { id: string; poId: string | null },
  scanned: string[],
  /** The receipt was open until this submit: only then may it claim waiting / scanned invoices. */
  claimScans: boolean,
): Promise<void> {
  const grId = receipt.id;
  // The invoices to match against the count: the ones waiting on this receipt
  // (server-side — the wizard's in-memory id is lost on a reload or a retake),
  // the scans the wizard names (narrowed: no unrelated or signed-off invoice),
  // and any matched against this receipt before the count (that run read every
  // line as short). Best-effort in a savepoint: a lookup failure must never fail
  // the submit (match.runForInvoice can re-run it).
  let ids: Set<string>;
  try {
    ids = await db.transaction(async (sp) => {
      const tx = sp as unknown as Database;
      const out = new Set<string>();
      if (claimScans) {
        for (const id of await invoicesWaitingOnReceipt(tx, restaurantId, grId)) out.add(id);
        for (const id of await scannedInvoicesForReceipt(tx, restaurantId, receipt, scanned)) out.add(id);
      }
      const ran = await tx
        .selectDistinct({ id: matchRuns.invoiceId })
        .from(matchRuns)
        .where(and(eq(matchRuns.restaurantId, restaurantId), eq(matchRuns.grId, grId), isNotNull(matchRuns.invoiceId)));
      for (const r of ran) if (r.id) out.add(r.id);
      return out;
    });
  } catch (err) {
    console.error(`[receiving.submitReceipt] could not look up the invoices of gr=${grId}`, err);
    return;
  }
  for (const invoiceId of ids) {
    // A variable, not an object literal: compiles whether or not the queue's job
    // type (S7's Postgres queue, #49) declares the optional fields yet.
    const job: Parameters<typeof enqueueMatchInvoice>[0] & { rematch?: boolean; poId?: string } = {
      restaurantId,
      invoiceId,
      rematch: true,
      // Matched against the order that was counted, not a discovered one.
      ...(receipt.poId ? { poId: receipt.poId } : {}),
    };
    try {
      await enqueueMatchInvoice(job);
    } catch (err) {
      console.error(
        `[receiving.submitReceipt] failed to enqueue the re-match for invoice=${invoiceId}` +
          (isQueueUnavailableError(err) ? ' (queue.unavailable)' : ''),
        err,
      );
    }
  }
}

/* ── W2-05 · count truth (server) ───────────────────────────────────────── */

/**
 * Callers without a clientMutationId (the FROZEN mobile receiver app, tabs
 * opened before W2-05) still close a receipt that has "לא נספר" lines — the ids
 * are recorded on the close and shown to the manager on the receipt, never
 * silent. Orchestrator decision 31.10.
 * TODO(mobile retirement): set to false when apps/mobile/app/receiver is retired;
 * every close then refuses uncounted lines (PRECONDITION_FAILED).
 */
export const LEGACY_LENIENT_CLOSE = true;

type ReceivingDb = Parameters<typeof lockReceipt>[0];
type ReceivingSession = { restaurantId: string; userId: string };

interface MarkRequest {
  grLineId: string;
  qtyReceived: number;
  qtyRejected: number;
  rejectReason?: string;
  conditionNotes?: string;
  condition?: 'ok' | 'damaged' | 'rejected';
  photos?: string[];
  outcome?: 'missing';
  expected?: { qtyReceived: number; qtyRejected: number; rejectReason: string | null; conditionNotes: string | null };
}

async function markGrLineOnce(db: ReceivingDb, session: ReceivingSession, input: MarkRequest) {
  const missing = input.outcome === 'missing';
  const next = {
    qtyReceived: (missing ? 0 : input.qtyReceived).toString(),
    qtyRejected: (missing ? 0 : input.qtyRejected).toString(),
    rejectReason: missing ? 'missing' : (input.rejectReason ?? null),
    conditionNotes:
      input.condition === 'damaged' && !missing ? `damaged: ${input.conditionNotes ?? ''}`.trim() : (input.conditionNotes ?? null),
    photos: input.photos ?? [],
  };
  // The row as stored, tenant-scoped through its receipt (a foreign line is NOT_FOUND: no oracle).
  const [own] = await db
    .select({ line: grLines, status: goodsReceipts.status })
    .from(grLines)
    .innerJoin(goodsReceipts, eq(goodsReceipts.id, grLines.grId))
    .where(and(eq(grLines.id, input.grLineId), eq(goodsReceipts.restaurantId, session.restaurantId)))
    .limit(1);
  if (!own) throw new TRPCError({ code: 'NOT_FOUND', message: 'GR line not found' });
  // A replay of what is already stored (a lost answer, the outbox resending) is a success:
  // the stored row, no write, no second audit row — also after the close.
  if (sameMark(own.line, next)) return own.line;

  const e = input.expected;
  const [updated] = await db
    .update(grLines)
    .set(next)
    .where(
      and(
        eq(grLines.id, input.grLineId),
        inArray(
          grLines.grId,
          db
            .select({ id: goodsReceipts.id })
            .from(goodsReceipts)
            .where(and(eq(goodsReceipts.restaurantId, session.restaurantId), eq(goodsReceipts.status, 'pending'))),
        ),
        // CAS: only over the row the client saw (compared in the UPDATE itself).
        ...(e
          ? [
              sql`${grLines.qtyReceived} = ${e.qtyReceived}`,
              sql`${grLines.qtyRejected} = ${e.qtyRejected}`,
              sql`${grLines.rejectReason} IS NOT DISTINCT FROM ${e.rejectReason}`,
              sql`${grLines.conditionNotes} IS NOT DISTINCT FROM ${e.conditionNotes}`,
            ]
          : []),
      ),
    )
    .returning();
  if (!updated) {
    if (own.status !== 'pending') {
      throw new TRPCError({ code: 'CONFLICT', message: 'הקבלה כבר נסגרה — אי אפשר לשנות את הספירה' });
    }
    // Open receipt, but the row changed since the client read it (another phone counted it).
    throw new TRPCError({ code: 'CONFLICT', message: 'stale_count: השורה נספרה בינתיים במכשיר אחר' });
  }
  await db.insert(auditLog).values({
    restaurantId: session.restaurantId,
    userId: session.userId,
    action: 'gr_line.marked',
    entityType: 'gr_line',
    entityId: updated.id,
    before: {
      qtyReceived: own.line.qtyReceived,
      qtyRejected: own.line.qtyRejected,
      rejectReason: own.line.rejectReason,
      conditionNotes: own.line.conditionNotes,
    },
    after: { qtyReceived: next.qtyReceived, qtyRejected: next.qtyRejected, rejectReason: next.rejectReason, conditionNotes: next.conditionNotes },
  });
  return updated;
}

interface SubmitRequest {
  grId: string;
  signatureUrl?: string;
  invoiceIds?: string[];
  closeAs?: 'partial';
}

async function submitReceiptOnce(
  db: ReceivingDb,
  session: ReceivingSession,
  input: SubmitRequest,
  opts: { strict: boolean },
) {
  await assertGrOwned(db, input.grId, session.restaurantId);
  // Held to commit: an OCR job deciding whether this receipt is still open
  // waits for us (receiving/matchTriggers).
  await lockReceipt(db, input.grId);
  // Only CLOSING an open receipt claims scans. Re-submitting a receipt that
  // was already completed/partial must not reach into other (sibling)
  // receipts' held scans — it only re-matches its own runs.
  const [before] = await db
    .select({ status: goodsReceipts.status })
    .from(goodsReceipts)
    .where(and(eq(goodsReceipts.id, input.grId), eq(goodsReceipts.restaurantId, session.restaurantId)))
    .limit(1);
  const wasOpen = before?.status === 'pending';
  if (before && !wasOpen) {
    // A closed receipt is never re-closed: its status, signature and close time
    // stay as recorded. A retry of a submit whose answer was lost lands here and
    // gets the stored receipt back; only its own runs are re-matched.
    const [closed] = await db
      .select()
      .from(goodsReceipts)
      .where(and(eq(goodsReceipts.id, input.grId), eq(goodsReceipts.restaurantId, session.restaurantId)))
      .limit(1);
    if (!closed) throw new TRPCError({ code: 'NOT_FOUND', message: 'GR not found' });
    await rematchAfterCount(db, session.restaurantId, closed, [], false);
    return closed;
  }

  // "לא נספר" is a server state (deep-fix class 1): never closed silently.
  const uncounted = (
    await db
      .select({ id: grLines.id })
      .from(grLines)
      .where(and(eq(grLines.grId, input.grId), sql`NOT ${countedLineSql('gr_lines')}`))
  ).map((r) => r.id);
  // Goods that came without an order: every line on it was added by hand, so each is counted
  // or removed, and an empty count is never a delivery that arrived.
  const [walkIn] = await db
    .select({ id: purchaseOrders.id })
    .from(goodsReceipts)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceipts.poId))
    .where(and(eq(goodsReceipts.id, input.grId), eq(goodsReceipts.restaurantId, session.restaurantId), eq(purchaseOrders.kind, 'walk_in')))
    .limit(1);
  if (walkIn) {
    if (uncounted.length > 0) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: JSON.stringify({ uncounted_lines: uncounted.length }) });
    const [any] = await db.select({ id: grLines.id }).from(grLines).where(eq(grLines.grId, input.grId)).limit(1);
    if (!any) throw appError('PRECONDITION_FAILED', 'walkIn.nothingCounted', 'עוד לא נספרו פריטים');
  }
  if (uncounted.length > 0 && input.closeAs !== 'partial' && opts.strict) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: JSON.stringify({ uncounted_lines: uncounted.length }) });
  }
  // Decision 20: the lines confirmed by "הכל הגיע" were attested, not counted by hand.
  const attested = (
    await db
      .select({ id: grLines.id })
      .from(grLines)
      .where(and(eq(grLines.grId, input.grId), sql`coalesce(${grLines.conditionNotes}, '') ~ 'count:bulk_as_ordered'`))
  ).map((r) => r.id);

  const rows = await db
    .select({ qtyReceived: grLines.qtyReceived, qtyOrdered: poLines.qtyOrdered })
    .from(grLines)
    .leftJoin(poLines, eq(poLines.id, grLines.poLineId))
    .where(eq(grLines.grId, input.grId));
  const [restaurant] = await db
    .select({ settings: restaurants.settings })
    .from(restaurants)
    .where(eq(restaurants.id, session.restaurantId))
    .limit(1);
  const tolerance = qtyToleranceOf(restaurant?.settings);
  // A legacy close keeps its W1 status rule; the strict one never calls a receipt with "לא נספר" lines complete.
  const allComplete =
    (!opts.strict || uncounted.length === 0) && rows.every((r) => r.qtyOrdered === null || !cameShort(Number(r.qtyOrdered), Number(r.qtyReceived), tolerance));
  const newStatus: 'completed' | 'partial' = allComplete ? 'completed' : 'partial';

  const [receipt] = await db
    .update(goodsReceipts)
    .set({
      status: newStatus,
      signatureUrl: input.signatureUrl ?? null,
      // DB clock, like match_runs.run_at: the dock slip compares the two.
      updatedAt: sql`now()`,
    })
    .where(and(eq(goodsReceipts.id, input.grId), eq(goodsReceipts.restaurantId, session.restaurantId)))
    .returning();
  if (!receipt) throw new TRPCError({ code: 'NOT_FOUND', message: 'GR not found' });
  await db.insert(auditLog).values({
    restaurantId: session.restaurantId,
    userId: session.userId,
    action: 'goods_receipt.closed',
    entityType: 'goods_receipt',
    entityId: receipt.id,
    before: { status: 'pending' },
    after: {
      status: newStatus,
      uncountedLineIds: uncounted,
      attestedLineIds: attested,
      closeAs: input.closeAs ?? null,
      contract: opts.strict ? 'w2-05' : 'legacy',
    },
  });
  await rematchAfterCount(db, session.restaurantId, receipt, input.invoiceIds ?? [], wasOpen);
  if (newStatus === 'partial' && receipt.poId) await backorderAfterPartial(db, session.restaurantId, receipt.id);
  return receipt;
}

/**
 * ocr_payload for a scan registered on a receipt, before OCR: just the receipt
 * stamp (raw.scanGrId — readScanGrId / scanOwnerReceipt). Only a receipt already
 * checked to be this tenant's and this supplier's. The OCR job's own payload
 * replaces it, keeping the stamp (withScanGrId).
 */
function receiptStamp(grId: string | undefined): OcrPayload | null {
  return grId ? { provider: 'claude_vision', raw: { scanGrId: grId } } : null;
}

/**
 * "This invoice is the receipt's" (alias-free, for a WHERE on invoices): stamped
 * with the receipt (raw.scanGrId), held for it alone (raw.heldForReceipts =
 * [grId], a photo), or matched against it (a match run with this gr_id).
 */
function receiptInvoiceSql(restaurantId: string, grId: string) {
  return or(
    sql`${invoices.ocrPayload} -> 'raw' ->> 'scanGrId' = ${grId}`,
    and(
      eq(invoices.source, 'photo'),
      sql`${invoices.ocrPayload} -> 'raw' -> ${sql.raw(`'${HELD_FOR_RECEIPTS_KEY}'`)} = jsonb_build_array(${grId}::text)`,
    ),
    inArray(
      invoices.id,
      sql`(select ${matchRuns.invoiceId} from ${matchRuns} where ${matchRuns.restaurantId} = ${restaurantId} and ${matchRuns.grId} = ${grId})`,
    ),
  );
}

/**
 * B8 markers in ocr_payload.raw:
 *  • ocrFailed — the OCR read nothing (worker);
 *  • manualLines — lines were entered by hand (stays editable after its re-match);
 *  • manualLineIds — which lines are hand-added; manualLinePoLines — the order
 *    line each hand line was picked from (one hand line per order line);
 *  • manualHeader — the header was computed from the lines (none was read);
 *  • headerEntered — a person typed the header totals (updateInvoiceHeader):
 *    from then on they are the billed figures and are never recomputed.
 */
type Markers = {
  ocrFailed: boolean;
  manualLines: boolean;
  manualHeader: boolean;
  headerEntered: boolean;
  /** A person corrected a line with the pencil (updateInvoiceLine): a re-scan resumes, never reads it away. */
  linesCorrected: boolean;
  manualLineIds: string[];
  manualLinePoLines: Record<string, string>;
};
function readMarkers(ocrPayload: OcrPayload | null): Markers {
  const raw = (ocrPayload?.raw ?? null) as Record<string, unknown> | null;
  const ids = Array.isArray(raw?.manualLineIds) ? (raw!.manualLineIds as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  const map = raw?.manualLinePoLines && typeof raw.manualLinePoLines === 'object' ? (raw.manualLinePoLines as Record<string, string>) : {};
  return {
    ocrFailed: raw?.ocrFailed === true,
    manualLines: raw?.manualLines === true,
    manualHeader: raw?.manualHeader === true,
    headerEntered: raw?.headerEntered === true,
    linesCorrected: raw?.linesCorrected === true,
    manualLineIds: ids,
    manualLinePoLines: map,
  };
}
/** The header is OURS to compute from the lines: none was read and nobody typed one. */
function headerOwned(m: Markers): boolean {
  return (m.ocrFailed || m.manualHeader) && !m.headerEntered;
}

/** The OCR could not read it (raw.ocrFailed), or lines were entered by hand (raw.manualLines). */
function isHandEntered(ocrPayload: OcrPayload | null): boolean {
  const m = readMarkers(ocrPayload);
  return m.ocrFailed || m.manualLines;
}

/**
 * The lines deleteInvoiceLine accepts: every line of an invoice the OCR could
 * not read (all of them were typed), else only the hand-added ones — a printed
 * line is evidence (corrected with updateInvoiceLine, never deleted).
 */
function deletableLineIds(ocrPayload: OcrPayload | null, lineIds: string[]): string[] {
  const m = readMarkers(ocrPayload);
  if (m.ocrFailed) return lineIds;
  const manual = new Set(m.manualLineIds);
  return lineIds.filter((id) => manual.has(id));
}

/** May lines be added / deleted by hand (see editableInvoice)? One rule for the API and the page. */
/**
 * An invoice still being read (ocr_pending) takes no edit: the read merges over
 * ocr_payload.raw (#224), so a header typed now would be overwritten by the
 * OCR while keeping raw.headerEntered — and the next line edit would treat the
 * OCR's header as typed. Callers hold the invoice row lock (a retake takes it).
 */
function assertNotBeingRead(status: string): void {
  if (status === 'ocr_pending') {
    throw appError('PRECONDITION_FAILED', 'invoice.beingRead', 'החשבונית עדיין נקראת — נסו שוב בעוד דקה');
  }
}

function linesEditable(status: string, ocrPayload: OcrPayload | null): boolean {
  if (readConsolidatedRaw(ocrPayload) !== null) return false; // cross-matched against its delivery notes
  if (status === 'parsed') return true;
  return isHandEntered(ocrPayload) && (status === 'matched' || status === 'disputed');
}

/**
 * Why lines are locked even where the status would allow an edit (the page
 * hides add / delete and says why): a consolidated invoice, a credit note on a
 * line, or a credit claim with history (letter / acknowledgement / credit).
 * editableInvoice applies the exact rule (releaseClaimsForRematch's predicate).
 */
async function linesLockReason(
  db: Database,
  restaurantId: string,
  invoiceId: string,
  ocrPayload: OcrPayload | null,
): Promise<'consolidated' | 'credit_note' | 'claim' | null> {
  if (readConsolidatedRaw(ocrPayload) !== null) return 'consolidated';
  const [credit] = await db
    .select({ id: creditNotes.id })
    .from(creditNotes)
    .where(and(or(eq(creditNotes.invoiceId, invoiceId), eq(creditNotes.idempotencyKey, invoiceId)), eq(creditNotes.restaurantId, restaurantId)))
    .limit(1);
  if (credit) return 'credit_note';
  // The same rule a re-match releases claims by (claimReleasableSql): a claim
  // with any history locks the lines; a bare one goes with the re-match.
  return (await invoiceHasClaimHistory(db, restaurantId, invoiceId)) ? 'claim' : null;
}

const LINES_LOCKED_MSG: Record<'consolidated' | 'credit_note' | 'claim' | 'settled' | 'decided', string> = {
  consolidated: 'חשבונית מרכזת מותאמת מול תעודות המשלוח — אין בה עריכת שורות ידנית',
  credit_note: 'לחשבונית יש הודעת זיכוי רשומה — אי אפשר לשנות את שורותיה',
  claim: 'יש לחשבונית בקשת זיכוי עם היסטוריה — השורות נעולות, והבקשה נשארת במעקב ההחזרים',
  settled: 'החשבונית כבר אושרה או שולמה — אי אפשר לשנות את שורותיה',
  decided: 'יש החלטות על הפערים של החשבונית — אי אפשר למחוק את השורה האחרונה',
};

/**
 * E: money history is never edited away — ONE rule for add / update / delete
 * (and so before any header recompute): an approved / paid invoice, a credit
 * note recorded on it (credit_notes → invoice_lines cascades), or a credit
 * claim in progress (letter / acknowledgement / credit — releaseClaimsForRematch's
 * own predicate). Read-only; bare claims are released by the re-match.
 */
async function assertNoMoneyHistory(db: Database, restaurantId: string, invoiceId: string, status: string): Promise<void> {
  if (status === 'approved' || status === 'paid') throw appError('PRECONDITION_FAILED', 'invoice.linesLocked', LINES_LOCKED_MSG.settled);
  const reason = await linesLockReason(db, restaurantId, invoiceId, null);
  if (reason === 'credit_note') throw appError('PRECONDITION_FAILED', 'invoice.linesLocked', LINES_LOCKED_MSG.credit_note);
  if (reason === 'claim') throw appError('CONFLICT', 'invoice.linesLocked', LINES_LOCKED_MSG.claim);
}

type OrderLine = {
  id: string;
  rawDescription: string | null;
  productName: string | null;
  productId: string | null;
  supplierSku: string | null;
  qtyOrdered: string;
  unit: string;
  unitPriceExpected: string | null;
};

/**
 * The lines of the order this invoice belongs to: the order of its latest match
 * run, else the order of the receipt it was scanned on (raw.scanGrId).
 * Tenant-scoped; [] when the invoice has no order yet.
 */
async function invoiceOrderLines(
  db: Database,
  restaurantId: string,
  invoiceId: string,
  ocrPayload: OcrPayload | null,
): Promise<OrderLine[]> {
  const { poId } = await invoiceOrderRef(db, restaurantId, invoiceId, ocrPayload);
  if (!poId) return [];
  return db
    .select({
      id: poLines.id,
      rawDescription: poLines.rawDescription,
      productName: products.canonicalName,
      productId: poLines.productId,
      supplierSku: poLines.supplierSku,
      qtyOrdered: poLines.qtyOrdered,
      unit: poLines.unit,
      unitPriceExpected: poLines.unitPriceExpected,
    })
    .from(poLines)
    .innerJoin(purchaseOrders, and(eq(purchaseOrders.id, poLines.poId), eq(purchaseOrders.restaurantId, restaurantId)))
    .leftJoin(products, and(eq(products.id, poLines.productId), eq(products.restaurantId, restaurantId)))
    .where(eq(poLines.poId, poId));
}

/**
 * The order (and receipt) an invoice belongs to: its latest match run, else the
 * receipt it was scanned on (raw.scanGrId) and that receipt's order.
 * Tenant-scoped; nulls when there is none yet.
 */
async function invoiceOrderRef(
  db: Database,
  restaurantId: string,
  invoiceId: string,
  ocrPayload: OcrPayload | null,
): Promise<{ poId: string | null; grId: string | null }> {
  const [run] = await db
    .select({ poId: matchRuns.poId, grId: matchRuns.grId })
    .from(matchRuns)
    .where(and(eq(matchRuns.invoiceId, invoiceId), eq(matchRuns.restaurantId, restaurantId)))
    .orderBy(desc(matchRuns.runAt))
    .limit(1);
  const [src] = await db
    .select({ source: invoices.source })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId)))
    .limit(1);
  // The receipt the scan belongs to (the stamp, else a photo held for ONE
  // receipt — the same rule every reader uses), else the latest run's.
  const owner = scanOwnerReceipt(ocrPayload, src?.source);
  const grId = owner ?? run?.grId ?? null;
  let poId = run?.poId ?? null;
  if (!poId && grId) {
    const [gr] = await db
      .select({ poId: goodsReceipts.poId })
      .from(goodsReceipts)
      .where(and(eq(goodsReceipts.id, grId), eq(goodsReceipts.restaurantId, restaurantId)))
      .limit(1);
    poId = gr?.poId ?? null;
  }
  return { poId, grId };
}

/** Description key: no niqqud / quote marks (״ ' "), collapsed spaces, lower case. */
function normDescription(v: string | null | undefined): string {
  return (v ?? '')
    .replace(/[\u0591-\u05C7]/g, '')
    .replace(/["'\u05F3\u05F4\u2018\u2019\u201C\u201D]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

type LineLink = { productId: string | null; supplierSku: string | null };

/**
 * The product (or, for an unlinked order line, its supplier SKU — the engine's
 * other pairing key) of the ONE order line whose description or product name
 * matches; null when none does, 'ambiguous' when several do (never a guess).
 */
function orderLineByDescription(lines: OrderLine[], description: string): LineLink | null | 'ambiguous' {
  const key = normDescription(description);
  if (!key) return null;
  const hits = lines.filter(
    (l) => (l.productId || l.supplierSku) && (normDescription(l.rawDescription) === key || normDescription(l.productName) === key),
  );
  const distinct = new Set(hits.map((h) => h.productId ?? `sku:${h.supplierSku}`));
  if (distinct.size === 0) return null;
  if (distinct.size > 1) return 'ambiguous';
  const hit = hits[0]!;
  return hit.productId ? { productId: hit.productId, supplierSku: null } : { productId: null, supplierSku: hit.supplierSku };
}

/**
 * A free-text hand line: the invoice's own order first (one matching line);
 * when the name fits several order lines it stays unlinked — the catalogue is
 * never asked to break that tie. Not on the order at all: the catalogue's exact
 * links (catalogProductByName).
 */
async function freeTextLink(
  db: Database,
  restaurantId: string,
  supplierId: string | null,
  orderLines: OrderLine[],
  description: string,
): Promise<LineLink | null> {
  const onOrder = orderLineByDescription(orderLines, description);
  if (onOrder === 'ambiguous') return null;
  return onOrder ?? (await catalogProductByName(db, restaurantId, supplierId, description));
}

/**
 * A free-text hand line not on the order: the catalogue's exact links only (the
 * matcher's "auto" cases) — this supplier's alias for the name, else ONE product
 * with exactly this canonical name. Anything fuzzier stays unlinked (a manager
 * maps it; G-08's decideLink takes over this step when it lands).
 */
async function catalogProductByName(
  db: Database,
  restaurantId: string,
  supplierId: string | null,
  name: string,
): Promise<{ productId: string; supplierSku: null } | null> {
  const alias = await matchByAlias(db, restaurantId, supplierId, name);
  if (alias) return { productId: alias.productId, supplierSku: null };
  const lower = name.trim().toLowerCase();
  if (!lower) return null;
  const hits = await db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.restaurantId, restaurantId), sql`lower(${products.canonicalName}) = ${lower}`))
    .limit(2);
  return hits.length === 1 ? { productId: hits[0]!.id, supplierSku: null } : null;
}

type InvoiceTotals = { totalExclVat: string | null; vatAmount: string | null; totalInclVat: string | null };

/**
 * The invoice a manual line edit may touch (B8), row-locked: this tenant's, and
 * one the OCR could not read (raw.ocrFailed) or held for a human ('parsed').
 * The re-match after an edit moves it to 'matched' / 'disputed', so a hand-
 * entered invoice is marked (raw.manualLines) and stays editable line by line;
 * the OCR-failed marker survives the re-match as well. Never once approved or
 * paid (money history). A read invoice is corrected with updateInvoiceLine; a
 * foreign / missing id is NOT_FOUND.
 */
async function editableInvoice(db: Database, restaurantId: string, invoiceId: string) {
  const [inv] = await db
    .select({
      id: invoices.id,
      status: invoices.status,
      ocrPayload: invoices.ocrPayload,
      supplierId: invoices.supplierId,
      totalExclVat: invoices.totalExclVat,
      vatAmount: invoices.vatAmount,
      totalInclVat: invoices.totalInclVat,
    })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId)))
    .limit(1)
    .for('no key update'); // not FOR UPDATE: claim FK checks (KEY SHARE) under the recovery lock must pass
  if (!inv) throw new TRPCError({ code: 'NOT_FOUND', message: 'Invoice not found' });
  assertNotBeingRead(inv.status);
  const handEntered = isHandEntered(inv.ocrPayload);
  if (readConsolidatedRaw(inv.ocrPayload) !== null) {
    throw appError('PRECONDITION_FAILED', 'invoice.linesLocked', LINES_LOCKED_MSG.consolidated);
  }
  if (!linesEditable(inv.status, inv.ocrPayload)) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'אפשר להוסיף או למחוק שורות רק בחשבונית שלא נקראה אוטומטית או שממתינה לבדיקה',
    });
  }
  // M-3: money history is never edited away — BEFORE any write. A recorded
  // credit note on a line (credit_notes → invoice_lines cascades), or a claim
  // in progress (letter / acknowledgement / credit: releaseClaimsForRematch's
  // own predicate, which refuses CONFLICT; bare claims are released here, as
  // the re-match after the edit would).
  await assertNoMoneyHistory(db, restaurantId, inv.id, inv.status);
  try {
    await releaseClaimsForRematch(db, restaurantId, inv.id);
  } catch (err) {
    if (err instanceof TRPCError && err.code === 'CONFLICT') throw appError('CONFLICT', 'invoice.linesLocked', LINES_LOCKED_MSG.claim);
    throw err;
  }
  const totals: InvoiceTotals = { totalExclVat: inv.totalExclVat, vatAmount: inv.vatAmount, totalInclVat: inv.totalInclVat };
  return { id: inv.id, supplierId: inv.supplierId, totals, ocrPayload: inv.ocrPayload, handEntered, markers: readMarkers(inv.ocrPayload) };
}

/** ocr_payload with B8 markers merged into raw; the rest of the read and every other top-level key (chargeLineIds…) kept. */
function withMarkers(payload: OcrPayload | null, patch: Partial<Markers>): OcrPayload {
  return {
    ...payload,
    provider: payload?.provider ?? 'claude_vision',
    raw: { ...((payload?.raw as object | null) ?? {}), ...patch },
  };
}
/** ocr_payload without the "not a product" mark of a line that is being deleted. */
function withoutChargeLine(payload: OcrPayload | null, lineId: string): OcrPayload | null {
  const p = payload as (OcrPayload & { chargeLineIds?: string[]; chargeLines?: Array<{ id: string }> }) | null;
  if (!p?.chargeLineIds?.includes(lineId)) return payload;
  return {
    ...p,
    chargeLineIds: p.chargeLineIds.filter((id) => id !== lineId),
    ...(p.chargeLines ? { chargeLines: p.chargeLines.filter((c) => c.id !== lineId) } : {}),
  } as OcrPayload;
}
async function writeManualMarkers(
  db: Database,
  restaurantId: string,
  inv: { id: string; ocrPayload: OcrPayload | null },
  patch: Partial<Markers>,
): Promise<OcrPayload> {
  const next = withMarkers(inv.ocrPayload, patch);
  await db
    .update(invoices)
    .set({ ocrPayload: next })
    .where(and(eq(invoices.id, inv.id), eq(invoices.restaurantId, restaurantId)));
  return next;
}

/**
 * Header totals from the lines, exact — only for a header WE own (manualHeader:
 * the OCR read none; a printed header is never overwritten, or TOTAL / VAT
 * mismatches would disappear). Σ line totals (NUMERIC → integer agorot); VAT =
 * excl × the invoice rate by the engine's precedence (PO → supplier →
 * restaurant → 18%), half-up to the agora; incl = excl + VAT. Written as
 * NUMERIC strings; refused past NUMERIC(12,2).
 */
async function recomputeInvoiceTotals(
  db: Database,
  restaurantId: string,
  inv: { id: string; supplierId: string | null; ocrPayload: OcrPayload | null },
): Promise<InvoiceTotals> {
  const lines = await db
    .select({ lineTotal: invoiceLines.lineTotal })
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, inv.id));
  const { poId } = await invoiceOrderRef(db, restaurantId, inv.id, inv.ocrPayload);
  const [po] = poId
    ? await db
        .select({ vatRate: purchaseOrders.vatRate })
        .from(purchaseOrders)
        .where(and(eq(purchaseOrders.id, poId), eq(purchaseOrders.restaurantId, restaurantId)))
        .limit(1)
    : [];
  const [rest] = await db.select({ vatRate: restaurants.vatRate }).from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  const [sup] = inv.supplierId
    ? await db
        .select({ vatRate: suppliers.vatRate })
        .from(suppliers)
        .where(and(eq(suppliers.id, inv.supplierId), eq(suppliers.restaurantId, restaurantId)))
        .limit(1)
    : [];
  // The engine checks VAT at ONE invoice rate (engine.ts, immutable): our own
  // header uses that rule, or it would trip VAT_MISMATCH against itself. Mixed
  // per-line rates are a human-PR proposal (PR body).
  const rateBp = rateToBasisPoints(String(firstVatRate(po?.vatRate ?? null, sup?.vatRate ?? null, rest?.vatRate ?? null)));
  const exclAgorot = lines.reduce((t, l) => t + (numericToAgorot(l.lineTotal) ?? 0), 0);
  const vatAgorot = Number((BigInt(exclAgorot) * BigInt(rateBp) + 5_000n) / 10_000n); // half-up (excl ≥ 0)
  if (exclAgorot + vatAgorot > MAX_NUMERIC_12_2_AGOROT) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'סכום החשבונית גדול מדי' });
  }
  const totals: InvoiceTotals = {
    totalExclVat: agorotToPlain(exclAgorot),
    vatAmount: agorotToPlain(vatAgorot),
    totalInclVat: agorotToPlain(exclAgorot + vatAgorot),
  };
  await db
    .update(invoices)
    .set({ ...totals, updatedAt: new Date() })
    .where(and(eq(invoices.id, inv.id), eq(invoices.restaurantId, restaurantId)));
  return totals;
}

/** NUMERIC(12,2) ceiling, in agorot. */
const MAX_NUMERIC_12_2_AGOROT = 999_999_999_999;

/** A VAT rate as a NUMERIC string ("0.18", "0.1700") → basis points (1800); none → 18%. */
function rateToBasisPoints(rate: string | null): number {
  if (rate == null) return 1800;
  const m = /^(\d+)(?:\.(\d+))?$/.exec(rate.trim());
  if (!m) return 1800;
  return Number(m[1]) * 10_000 + Number((m[2] ?? '').padEnd(4, '0').slice(0, 4));
}

/**
 * A non-negative number → a fixed-scale decimal string, rounded HALF-UP on its
 * shortest decimal form (toFixed rounds the binary double: 1.0005 → "1.000").
 * null for a value the column can't hold.
 */
function decimalHalfUp(n: number, scale: number): string | null {
  if (!Number.isFinite(n) || n < 0) return null;
  let s = String(n);
  if (/e/i.test(s)) s = n.toFixed(20).replace(/0+$/, '');
  const m = /^(\d+)(?:\.(\d*))?$/.exec(s);
  if (!m) return null;
  const frac = (m[2] ?? '').padEnd(scale + 1, '0');
  let units = BigInt(m[1]!) * 10n ** BigInt(scale) + BigInt(frac.slice(0, scale) || '0');
  if (Number(frac[scale]) >= 5) units += 1n;
  const whole = units / 10n ** BigInt(scale);
  const rest = (units % 10n ** BigInt(scale)).toString().padStart(scale, '0');
  return scale > 0 ? `${whole}.${rest}` : `${whole}`;
}

type RematchOutcome = { rematched: boolean; rematchSkipped?: 'receipt_open' | 'no_lines' | 'refused' | 'awaiting_review' | 'credit_document' | 'delivery_note' };

/**
 * Re-match after a manual line edit — through match.runForInvoice itself (its
 * consolidated / claims guards included), in a savepoint: a refused re-match
 * never undoes the edit; the caller reports it. Not while the invoice's receipt
 * is still being counted (M-2: every line would read "received 0" — the leak
 * hero jumping by the whole invoice): the invoice is held for that count
 * (raw.heldForReceipts) and the receipt's submit matches it. With no lines
 * left (H-2) there is nothing to match: the old run (and its findings) goes,
 * and the invoice is back to 'parsed'.
 */
async function rematchAfterEdit(ctx: { db: Database; session: MemberSession }, invoiceId: string): Promise<RematchOutcome> {
  const { restaurantId } = ctx.session;
  const [inv] = await ctx.db
    .select({ ocrPayload: invoices.ocrPayload })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId)))
    .limit(1);
  // H-2 first: with no lines left there is nothing to hold or match — the old
  // run (and its findings) goes, and the invoice is back to 'parsed'.
  const [anyLine] = await ctx.db.select({ id: invoiceLines.id }).from(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId)).limit(1);
  if (!anyLine) {
    await releaseClaimsForRematch(ctx.db, restaurantId, invoiceId);
    await ctx.db.delete(matchRuns).where(and(eq(matchRuns.invoiceId, invoiceId), eq(matchRuns.restaurantId, restaurantId)));
    await ctx.db
      .update(invoices)
      .set({ status: 'parsed', updatedAt: new Date() })
      .where(and(eq(invoices.id, invoiceId), eq(invoices.restaurantId, restaurantId)));
    return { rematched: false, rematchSkipped: 'no_lines' };
  }
  const { grId } = await invoiceOrderRef(ctx.db, restaurantId, invoiceId, inv?.ocrPayload ?? null);
  // G: decided under the receipt lock (receiptState), so a submit in flight
  // either commits first (we see it closed and match) or waits for this edit
  // to commit (and then finds the invoice held for it). Lock order, everywhere:
  // the invoice row → recovery → gr-close (runForInvoice takes the same).
  if (grId) await lockRecovery(ctx.db, restaurantId);
  if (grId && (await receiptState(ctx.db, restaurantId, grId)).open) {
    // A receipt reopened for a follow-up delivery was counted before: this
    // invoice's run against it stands on that count. Holding would leave that
    // stale run's ₪ showing for an edit it never saw — refuse the edit instead.
    const [counted] = await ctx.db
      .select({ id: matchRuns.id })
      .from(matchRuns)
      .where(and(eq(matchRuns.invoiceId, invoiceId), eq(matchRuns.restaurantId, restaurantId), eq(matchRuns.grId, grId)))
      .limit(1);
    if (counted) throw appError('PRECONDITION_FAILED', 'invoice.receiptOpen', RECEIPT_OPEN_MSG);
    // Held for the count (holdForReceipt: the receipt's submit claims it and
    // its job matches it; a possible duplicate copy (J) waits for its review).
    // Bare claims on an earlier run go now (round 7): that run is replaced by
    // the job; a claim in progress refuses the hold visibly (claimInProgress).
    // A claim with history (CONFLICT) keeps the edit and writes no hold — as a
    // refused re-match does with the receipt closed ('refused', round 8).
    try {
      await releaseClaimsForRematch(ctx.db, restaurantId, invoiceId);
    } catch (err) {
      if ((err as { code?: string }).code !== 'CONFLICT') throw err;
      console.warn(`[receiving] hold after a manual line edit refused for invoice=${invoiceId} — a claim with history`, err);
      return { rematched: false, rematchSkipped: 'refused' };
    }
    return { rematched: false, rematchSkipped: await holdForReceipt(ctx.db, restaurantId, invoiceId, grId) };
  }
  try {
    // runForInvoice itself HOLDS an invoice whose match lands on a receipt
    // still being counted (an unstamped one found by discovery — round 6).
    const res = await ctx.db.transaction(async (sp) =>
      matchRouter.createCaller({ db: sp as unknown as Database, session: ctx.session }).runForInvoice({ invoiceId }),
    );
    if (res.status === 'held') return { rematched: false, rematchSkipped: res.held ?? 'receipt_open' };
    return { rematched: true };
  } catch (err) {
    console.warn(`[receiving] re-match after a manual line edit was refused for invoice=${invoiceId}`, err);
    return { rematched: false, rematchSkipped: 'refused' };
  }
}

/** raw.rematchBlocked: the match job skipped a count's re-match (matchInvoice.ts, claim_in_progress). */
function readRematchBlocked(ocrPayload: unknown): { grId: string | null } | null {
  const raw = (ocrPayload as { raw?: Record<string, unknown> } | null | undefined)?.raw;
  const b = raw && typeof raw === 'object' ? (raw.rematchBlocked as { grId?: unknown } | undefined) : undefined;
  return b && typeof b === 'object' ? { grId: typeof b.grId === 'string' ? b.grId : null } : null;
}

const RECEIPT_OPEN_MSG = 'הקבלה פתוחה לספירה — אפשר לערוך את השורות אחרי שהספירה תיסגר';

/**
 * Re-match after an edit; when the header is OURS, settle it on the run's
 * order (L): before the first run the header used the scan's order / supplier /
 * restaurant VAT rate; the run's PO may carry another — recompute, and when
 * that moved the header, match once more so the run sees the final figures.
 */
async function rematchThenSettleHeader(
  ctx: { db: Database; session: MemberSession },
  inv: { id: string; supplierId: string | null; ocrPayload: OcrPayload | null },
  owned: boolean,
  totals: InvoiceTotals,
): Promise<{ totals: InvoiceTotals; rematch: RematchOutcome }> {
  let rematch = await rematchAfterEdit(ctx, inv.id);
  if (!owned || !rematch.rematched) return { totals, rematch };
  const settled = await recomputeInvoiceTotals(ctx.db, ctx.session.restaurantId, inv);
  if (settled.totalExclVat !== totals.totalExclVat || settled.vatAmount !== totals.vatAmount || settled.totalInclVat !== totals.totalInclVat) {
    rematch = await rematchAfterEdit(ctx, inv.id);
  }
  return { totals: settled, rematch };
}

/** The pencil path: recompute our header (when ours), then re-match and settle it. */
async function recomputeAndRematch(
  ctx: { db: Database; session: MemberSession },
  inv: { id: string; supplierId: string | null; ocrPayload: OcrPayload | null },
  owned: boolean,
): Promise<{ totals: InvoiceTotals | null; rematch: RematchOutcome }> {
  const totals = owned ? await recomputeInvoiceTotals(ctx.db, ctx.session.restaurantId, inv) : null;
  if (!totals) return { totals: null, rematch: await rematchAfterEdit(ctx, inv.id) };
  return rematchThenSettleHeader(ctx, inv, owned, totals);
}

/**
 * W3-09 / AU-11 b: a receipt closed short leaves a backorder draft with the
 * missing units (never the ones the supplier billed). In its own savepoint:
 * a failure here is logged and never voids the closed receipt. Nothing is sent
 * to the supplier; the orderers get a notice with the draft.
 */
async function backorderAfterPartial(db: Database, restaurantId: string, grId: string): Promise<void> {
  try {
    await db.transaction(async (sp) => {
      const tx = sp as unknown as Database;
      const r = await prepareBackorderDraft(tx, { restaurantId, goodsReceiptId: grId, now: new Date() });
      if (r.status !== 'created') return;
      const [row] = await tx
        .select({ fromPoId: goodsReceipts.poId, supplierName: suppliers.name })
        .from(goodsReceipts)
        .innerJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceipts.poId))
        .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
        .where(and(eq(goodsReceipts.id, grId), eq(goodsReceipts.restaurantId, restaurantId)))
        .limit(1);
      if (!row?.fromPoId) return;
      await notifyBackorderDraft(tx, {
        restaurantId,
        draftPoId: r.poId,
        fromPoId: row.fromPoId,
        supplierName: row.supplierName,
        missing: r.lineCount,
      });
    });
  } catch (err) {
    console.error(`[receiving] backorder draft for gr=${grId} failed — the receipt stands`, err);
  }
}
