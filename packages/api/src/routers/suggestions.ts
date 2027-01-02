import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { and, eq, products, restaurants, sql, supplierContractPrices, type Database } from '@restomatch/db';
import { financeProcedure, managerProcedure, ownerProcedure, router } from '../trpc';
import { recordAudit, type AuditAction } from '../audit';
import { automationOption } from '../automations/options';
import { restaurantToday } from '../contracts/priceContext';
import { featureEnabled } from '../lib/features';
import { withIdempotency } from '../lib/idempotency';
import { loadContractPriceSuggestions, loadSuggestionEvents } from '../suggestions/contractPrice';
import { parseContractPriceKey } from '../suggestions/keys';
import { assertSupplierOwned } from '../tenant';
import { contractsRouter } from './contracts';

/**
 * AU-15 · proposals learned from decisions (catalogue A20). A proposal becomes a
 * contract price only when the owner accepts it, through the same procedures the
 * contracts page uses (`contracts.adoptPrice`, or `contracts.create` for a later
 * day): one way to make a contract price. It starts today or later, so nothing that
 * was already checked moves, and no invoice is checked again.
 */
const KEY = z.string().min(1).max(120);
const MUTATION_ID = z.string().uuid();
const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
/** The toast offers it for 10 seconds; a slow connection gets a little longer. */
const UNDO_MS = 5 * 60_000;
const AUTOMATION_ID = 'A20';

interface Ctx {
  db: Database;
  session: { userId: string; restaurantId: string; role: string };
}

async function switchedOn(db: Database, restaurantId: string): Promise<boolean> {
  const [r] = await db.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  return featureEnabled(r?.settings, 'contracts') && automationOption(r?.settings, 'ruleSuggestions');
}

/** Switched on, a readable key, a supplier and a product of this restaurant; then one person at a time. */
async function open(ctx: Ctx, key: string) {
  const rid = ctx.session.restaurantId;
  if (!(await switchedOn(ctx.db, rid))) throw new TRPCError({ code: 'FORBIDDEN', message: 'OPTION_OFF: ההצעות כבויות במסעדה זו' });
  const parsed = parseContractPriceKey(key);
  if (!parsed) throw new TRPCError({ code: 'NOT_FOUND', message: 'suggestion not found' });
  await assertSupplierOwned(ctx.db, parsed.supplierId, rid);
  const [product] = await ctx.db
    .select({ id: products.id })
    .from(products)
    .where(and(eq(products.id, parsed.productId), eq(products.restaurantId, rid)))
    .limit(1);
  if (!product) throw new TRPCError({ code: 'NOT_FOUND', message: 'product not found' });
  await ctx.db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`suggestion:${rid}:${parsed.supplierId}:${parsed.productId}`}, 0))`);
  return parsed;
}

async function current(ctx: Ctx, key: string) {
  const found = (await loadContractPriceSuggestions(ctx.db, ctx.session.restaurantId)).find((s) => s.key === key);
  if (!found) throw new TRPCError({ code: 'CONFLICT', message: 'SUGGESTION_STALE: ההצעה כבר לא בתוקף' });
  return found;
}

const record = (ctx: Ctx, action: AuditAction, entityId: string, after: Record<string, unknown>) =>
  recordAudit(ctx.db, {
    restaurantId: ctx.session.restaurantId,
    userId: ctx.session.userId,
    action,
    entityType: 'supplier_contract_price',
    entityId,
    after: { kind: 'contract_price', automationId: AUTOMATION_ID, ...after },
    // The moment itself, not the start of the transaction: these rows are read back in order.
    at: sql`clock_timestamp()`,
  });

export const suggestionsRouter = router({
  /** Switched off, by the owner or with the contracts feature: nothing to show, not an error. */
  list: financeProcedure.query(async ({ ctx }) => {
    const { restaurantId, role } = ctx.session;
    const items = (await switchedOn(ctx.db, restaurantId)) ? await loadContractPriceSuggestions(ctx.db, restaurantId) : [];
    return { items, today: await restaurantToday(ctx.db, restaurantId), canAccept: role === 'owner', canDismiss: role === 'owner' || role === 'manager' };
  }),

  acceptContractPrice: ownerProcedure
    .input(z.object({ key: KEY, contractPrice: z.number().positive(), validFrom: DAY, clientMutationId: MUTATION_ID }).strict())
    .mutation(({ ctx, input }) =>
      withIdempotency(ctx, { key: input.clientMutationId, procedure: 'suggestions.acceptContractPrice', input }, async () => {
        const { supplierId, productId, unit } = await open(ctx, input.key);
        const found = await current(ctx, input.key);
        const today = await restaurantToday(ctx.db, ctx.session.restaurantId);
        if (input.validFrom < today) throw new TRPCError({ code: 'BAD_REQUEST', message: 'SUGGESTION_DATE: מחיר חוזה מתחיל מהיום ואילך' });
        const contracts = contractsRouter.createCaller({ db: ctx.db, session: ctx.session });
        const price = { supplierId, productId, unit, contractPrice: input.contractPrice };
        const made =
          input.validFrom === today
            ? await contracts.adoptPrice(price)
            : { ...(await contracts.create({ ...price, validFrom: input.validFrom })), created: true, previousPrice: null, previousUnit: null };
        await record(ctx, 'suggestion.accepted', made.id, {
          key: input.key,
          contractPrice: input.contractPrice,
          validFrom: input.validFrom,
          waives: found.evidence.length,
          contractId: made.id,
          created: made.created,
          previousPrice: made.previousPrice,
          previousUnit: made.previousUnit,
        });
        return { contractId: made.id, validFrom: input.validFrom };
      }),
    ),

  dismiss: managerProcedure.input(z.object({ key: KEY, clientMutationId: MUTATION_ID }).strict()).mutation(({ ctx, input }) =>
    withIdempotency(ctx, { key: input.clientMutationId, procedure: 'suggestions.dismiss', input }, async () => {
      const { productId } = await open(ctx, input.key);
      await current(ctx, input.key);
      await record(ctx, 'suggestion.dismissed', productId, { key: input.key });
      return { ok: true as const };
    }),
  ),

  /** Takes back the last step of this proposal: shows it again, and removes the price it made. */
  undo: managerProcedure.input(z.object({ key: KEY, clientMutationId: MUTATION_ID }).strict()).mutation(({ ctx, input }) =>
    withIdempotency(ctx, { key: input.clientMutationId, procedure: 'suggestions.undo', input }, async () => {
      const { productId } = await open(ctx, input.key);
      const tooLate = () => new TRPCError({ code: 'CONFLICT', message: 'SUGGESTION_UNDO: כבר אי אפשר לבטל' });
      const last = (await loadSuggestionEvents(ctx.db, ctx.session.restaurantId)).filter((e) => e.key === input.key).at(-1);
      if (!last || last.action === 'suggestion.restored' || Date.now() - last.at.getTime() > UNDO_MS) throw tooLate();
      if (last.action === 'suggestion.accepted') {
        if (ctx.session.role !== 'owner') throw new TRPCError({ code: 'FORBIDDEN', message: 'Required role: owner' });
        const a = last.after as { contractId: string; contractPrice: number; created: boolean; previousPrice: number | null; previousUnit: string | null };
        const [row] = await ctx.db
          .select({ price: supplierContractPrices.contractPrice })
          .from(supplierContractPrices)
          .where(and(eq(supplierContractPrices.id, a.contractId), eq(supplierContractPrices.restaurantId, ctx.session.restaurantId)))
          .limit(1);
        if (!row || Number(row.price).toFixed(4) !== a.contractPrice.toFixed(4)) throw tooLate();
        const contracts = contractsRouter.createCaller({ db: ctx.db, session: ctx.session });
        if (a.created || a.previousPrice === null) await contracts.delete({ id: a.contractId });
        else await contracts.update({ id: a.contractId, contractPrice: a.previousPrice, unit: a.previousUnit });
      }
      await record(ctx, 'suggestion.restored', productId, { key: input.key, undone: last.action });
      return { ok: true as const };
    }),
  ),
});
