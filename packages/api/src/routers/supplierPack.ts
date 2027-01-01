import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { and, auditLog, eq, gte, sql, suppliers } from '@restomatch/db';
import { recordAudit } from '../audit';
import { assertFeatureOn } from '../lib/featureGate';
import { featureEnabled } from '../lib/features';
import { packDocument, PACK_SECTIONS, SHARED_BY_DEFAULT } from '../supplierPack/document';
import { PACK_MONTHS, type PackMonths } from '../supplierPack/facts';
import { agreedToday, loadContracts, loadRises, loadSupplierPack, packContext } from '../supplierPack/load';
import { renderPackPdf } from '../supplierPack/pdf';
import { priceReply } from '../supplierPack/reply';
import { assertSupplierOwned } from '../tenant';
import { ownerProcedure, router } from '../trpc';

/**
 * AU-22 · "הכנה לפגישה עם הספק": one page about one supplier, the copy that may be shared
 * (PDF), and a reply to a price rise. Owner only, and read only but for the audit rows that
 * say it was used. It takes the place of the supplier's printed card, under the same switch.
 */
const months = z
  .number()
  .int()
  .refine((n): n is PackMonths => (PACK_MONTHS as readonly number[]).includes(n), '3, 6 or 12')
  .default(6);
const base = z.object({ supplierId: z.string().uuid(), months });

const packProcedure = ownerProcedure.use(async ({ ctx, next }) => {
  await assertFeatureOn(ctx.db, ctx.session.restaurantId, 'supplierLeakCard');
  return next();
});

export const supplierPackRouter = router({
  get: packProcedure.input(base).query(async ({ ctx, input }) => {
    const { restaurantId, userId } = ctx.session;
    await assertSupplierOwned(ctx.db, input.supplierId, restaurantId);
    const pack = await loadSupplierPack(ctx.db, restaurantId, input);
    // Once a day for each person: a change of the period or a refresh is the same preparation.
    const [seen] = await ctx.db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(and(eq(auditLog.restaurantId, restaurantId), eq(auditLog.userId, userId), eq(auditLog.action, 'supplier.pack_opened'), eq(auditLog.entityId, input.supplierId), gte(auditLog.at, sql`now() - interval '24 hours'`)))
      .limit(1);
    if (!seen) await recordAudit(ctx.db, { restaurantId, userId, action: 'supplier.pack_opened', entityType: 'supplier', entityId: input.supplierId, after: { months: input.months } });
    return pack;
  }),

  pdf: packProcedure.input(base.extend({ sections: z.array(z.enum(PACK_SECTIONS)).min(1).max(PACK_SECTIONS.length).default([...SHARED_BY_DEFAULT]) })).mutation(async ({ ctx, input }) => {
    const { restaurantId, userId } = ctx.session;
    await assertSupplierOwned(ctx.db, input.supplierId, restaurantId);
    const pack = await loadSupplierPack(ctx.db, restaurantId, input);
    const bytes = await renderPackPdf(packDocument(pack, input.sections));
    await recordAudit(ctx.db, { restaurantId, userId, action: 'supplier.pack_exported', entityType: 'supplier', entityId: input.supplierId, after: { sections: input.sections, from: pack.from, to: pack.to } });
    return { filename: `supplier-meeting-${pack.from}-${pack.to}.pdf`, base64: Buffer.from(bytes).toString('base64') };
  }),

  replyDraft: packProcedure.input(base.extend({ productId: z.string().uuid(), locale: z.enum(['he', 'en']).default('he') })).mutation(async ({ ctx, input }) => {
    const { restaurantId, userId } = ctx.session;
    await assertSupplierOwned(ctx.db, input.supplierId, restaurantId);
    const c = await packContext(ctx.db, restaurantId, input.months, new Date());
    const { risen } = await loadRises(ctx.db, restaurantId, input.supplierId, c);
    const rise = risen.find((r) => r.productId === input.productId);
    if (!rise) throw new TRPCError({ code: 'NOT_FOUND', message: 'no price rise for this product' });
    const [supplier] = await ctx.db
      .select({ name: suppliers.name, nameEn: suppliers.nameEn, contactWhatsapp: suppliers.contactWhatsapp, contactEmail: suppliers.contactEmail })
      .from(suppliers)
      .where(and(eq(suppliers.id, input.supplierId), eq(suppliers.restaurantId, restaurantId)))
      .limit(1);
    const agreed = featureEnabled(c.settings, 'contracts') ? agreedToday(await loadContracts(ctx.db, restaurantId, input.supplierId, input.productId), c.today) : null;
    const draft = priceReply({
      supplier: supplier!,
      product: rise,
      from: rise.from,
      to: rise.to,
      agreed: agreed?.comparable ? agreed : null,
      restaurant: c.name,
      locale: input.locale,
    });
    await recordAudit(ctx.db, { restaurantId, userId, action: 'supplier.reply_drafted', entityType: 'supplier', entityId: input.supplierId, after: { productId: input.productId } });
    return draft;
  }),
});
