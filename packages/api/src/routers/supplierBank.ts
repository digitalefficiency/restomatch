import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { decryptField, encryptField } from '@restomatch/crypto/field';
import { and, eq, sql, supplierBankAccounts, type Database } from '@restomatch/db';
import { recordAudit } from '../audit';
import { appError } from '../errors';
import { jerusalemDayKey } from '../lib/dueDate';
import { hasNoControlChars, NO_CONTROL_CHARS_MESSAGE } from '../lib/text';
import { hasTable, rowsOf } from '../lifecycle/capabilities';
import { accountsOf, changeWaits } from '../payRun/bank/changes';
import { lastDigits, readBankDetails } from '../payRun/bank/details';
import { bankAad, bankKeys, bankKeyStatus } from '../payRun/bank/key';
import { payRunOptionOn } from '../payRun/markPaid';
import { financeProcedure, ownerProcedure, router } from '../trpc';

/**
 * A supplier's bank details: the owner writes them, management and bookkeeping read the bank, the
 * branch and the last digits. The full number comes in once and is kept encrypted; no answer, audit
 * row, log or error has it. Another account is a new row, and stops the supplier's payments until the
 * owner says, apart, that they checked with the supplier by phone (payRun/bank/changes.ts).
 */
const SUPPLIER = z.object({ supplierId: z.string().uuid().toLowerCase() });
const masked = (a: { bankCode: string; branchCode: string; last4: string; holderName: string | null }) => ({ bankCode: a.bankCode, branchCode: a.branchCode, last4: a.last4, holderName: a.holderName });

/** A foreign supplier is NOT_FOUND, as an unknown one. `lock`: one writer of its details at a time. */
async function assertSupplier(db: Database, restaurantId: string, supplierId: string, opts: { lock?: boolean } = {}): Promise<void> {
  const res = await db.execute(sql`
    SELECT s.id FROM suppliers s WHERE s.id = ${supplierId}::uuid AND s.restaurant_id = ${restaurantId}::uuid ${opts.lock ? sql`FOR UPDATE` : sql``}
  `);
  if (rowsOf(res).length === 0) throw new TRPCError({ code: 'NOT_FOUND', message: 'supplier not found' });
}
const on = async (db: Database, restaurantId: string) => (await hasTable(db, 'supplier_bank_accounts')) && (await payRunOptionOn(db, restaurantId));
async function assertOn(db: Database, restaurantId: string): Promise<void> {
  if (!(await on(db, restaurantId))) throw appError('PRECONDITION_FAILED', 'OPTION_OFF', 'OPTION_OFF');
}

export const supplierBankRouter = router({
  get: financeProcedure.input(SUPPLIER).query(async ({ ctx, input }) => {
    const { restaurantId, role } = ctx.session;
    await assertSupplier(ctx.db, restaurantId, input.supplierId);
    if (!(await on(ctx.db, restaurantId))) return { enabled: false as const };
    const a = (await accountsOf(ctx.db, restaurantId, [input.supplierId])).get(input.supplierId);
    const before = a?.isChange
      ? rowsOf(
          await ctx.db.execute(sql`
            SELECT bank_code, branch_code, account_last4 FROM supplier_bank_accounts
            WHERE restaurant_id = ${restaurantId}::uuid AND supplier_id = ${input.supplierId}::uuid AND NOT active
            ORDER BY created_at DESC LIMIT 1
          `),
        )[0]
      : undefined;
    return {
      enabled: true as const,
      canEdit: role === 'owner',
      /** Why details cannot be saved now, for the owner alone. */
      key: role === 'owner' ? bankKeyStatus() : ('ok' as const),
      account: a
        ? {
            ...masked(a),
            accountId: a.id,
            since: jerusalemDayKey(a.since)!,
            waits: changeWaits(a),
            confirmedOn: a.confirmedAt ? jerusalemDayKey(a.confirmedAt) : null,
            before: before ? { bankCode: String(before.bank_code), branchCode: String(before.branch_code), last4: String(before.account_last4) } : null,
          }
        : null,
    };
  }),

  /** Not kept for a replay and not hashed: that record would hold what the number can be guessed from. The same details again change nothing. */
  set: ownerProcedure
    .input(
      SUPPLIER.extend({
        bankCode: z.string().max(10),
        branchCode: z.string().max(10),
        account: z.string().max(40),
        holderName: z.string().trim().max(200).refine(hasNoControlChars, NO_CONTROL_CHARS_MESSAGE).default(''),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { restaurantId, userId } = ctx.session;
      await assertSupplier(ctx.db, restaurantId, input.supplierId, { lock: true });
      await assertOn(ctx.db, restaurantId);
      const d = readBankDetails(input);
      const holderName = input.holderName || null;
      // The number written in the name's place as well would be kept in clear there.
      if (!d || /^[^\p{L}\d]*v\d+:/iu.test(input.holderName) || input.holderName.replace(/\D/g, '').includes(d.account)) throw appError('BAD_REQUEST', 'bank.notValid', 'bank.notValid');
      const keys = bankKeys();
      const aad = bankAad(restaurantId, input.supplierId);
      const now = (await accountsOf(ctx.db, restaurantId, [input.supplierId], { lock: true })).get(input.supplierId);
      const same = now !== undefined && now.bankCode === d.bankCode && now.branchCode === d.branchCode && sameNumber(now.enc, d.account, aad, keys);
      const next = { ...d, last4: lastDigits(d.account), holderName };
      if (same && now.holderName === holderName) return { changed: false, waits: changeWaits(now) };
      if (same) {
        await ctx.db.update(supplierBankAccounts).set({ holderName }).where(and(eq(supplierBankAccounts.id, now.id), eq(supplierBankAccounts.restaurantId, restaurantId)));
      } else {
        if (now) await ctx.db.update(supplierBankAccounts).set({ active: false }).where(and(eq(supplierBankAccounts.id, now.id), eq(supplierBankAccounts.restaurantId, restaurantId)));
        await ctx.db.insert(supplierBankAccounts).values({
          restaurantId,
          supplierId: input.supplierId,
          bankCode: d.bankCode,
          branchCode: d.branchCode,
          accountNumberEnc: encryptField(d.account, aad, keys),
          accountLast4: next.last4,
          holderName,
        });
      }
      await recordAudit(ctx.db, {
        restaurantId,
        userId,
        action: 'supplier.bank_details_set',
        entityType: 'supplier',
        entityId: input.supplierId,
        before: now ? masked(now) : null,
        after: same ? masked({ ...now, holderName }) : masked(next),
      });
      return { changed: true, waits: same ? changeWaits(now) : now !== undefined };
    }),

  /** "בדקתי עם הספק בטלפון": of the change the owner sees, and no other. */
  confirmChange: ownerProcedure.input(SUPPLIER.extend({ accountId: z.string().uuid().toLowerCase(), checkedByPhone: z.literal(true) })).mutation(async ({ ctx, input }) => {
    const { restaurantId, userId } = ctx.session;
    await assertSupplier(ctx.db, restaurantId, input.supplierId);
    await assertOn(ctx.db, restaurantId);
    const a = (await accountsOf(ctx.db, restaurantId, [input.supplierId], { lock: true })).get(input.supplierId);
    if (!a || a.id !== input.accountId) throw appError('CONFLICT', 'bank.changedAgain', 'bank.changedAgain');
    if (!changeWaits(a)) return { confirmed: true };
    await ctx.db.update(supplierBankAccounts).set({ verifiedBy: userId, verifiedAt: new Date() }).where(and(eq(supplierBankAccounts.id, a.id), eq(supplierBankAccounts.restaurantId, restaurantId)));
    await recordAudit(ctx.db, { restaurantId, userId, action: 'supplier.bank_change_confirmed', entityType: 'supplier', entityId: input.supplierId, after: { ...masked(a), accountId: a.id, checkedByPhone: true } });
    return { confirmed: true };
  }),
});

/** A number that cannot be read any more (its key is gone) is another one: the owner checks again. */
function sameNumber(enc: string, account: string, aad: string, keys: ReturnType<typeof bankKeys>): boolean {
  try {
    return decryptField(enc, aad, keys).replace(/^0+/, '') === account.replace(/^0+/, '');
  } catch {
    return false;
  }
}
