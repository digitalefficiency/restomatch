import { TRPCError } from '@trpc/server';
import type { UserRole } from '@restomatch/db';
import type { MemberContext } from '../context';
import { isFeatureOn } from '../lib/featureGate';
import { MAX_CLAIMS } from '../recovery/service';
import { approvalsRouter } from '../routers/approvals';
import { inventoryRouter } from '../routers/inventory';
import { invoicesRouter } from '../routers/invoices';
import { ownerRouter } from '../routers/owner';
import { withJitOff } from '../payRun/jit';
import { computePayRunPayable } from '../routers/payRun';
import { receivingRouter } from '../routers/receiving';
import { recoveryRouter } from '../routers/recovery';
import { suppliersRouter } from '../routers/suppliers';
import { israelDay, rankTasks } from './rank';
import {
  claimTasks,
  countTasks,
  decisionTasks,
  deliveryTasks,
  invoiceLineTasks,
  orderTasks,
  payRunTasks,
  supplierCheckTasks,
  vatTasks,
  walkInTasks,
} from './sources';
import { walkInsWaiting } from '../receiving/walkIn';
import type { Task, TasksResult } from './types';

/** Owner decision I1: the owner sees VAT at risk as a task only this close to its deadline. */
export const VAT_OWNER_WINDOW_DAYS = 30;

export type SourceKey = 'decision' | 'orders' | 'claims' | 'vat' | 'payRun' | 'deliveries' | 'count' | 'invoiceLines' | 'walkIn';

/**
 * Which sources each role's spine reads (G-07 `VISIBLE_TO` replaces this map
 * when it lands). Receiver and chef never read a money source: no `owner.*`,
 * no approvals, no claims (page.tsx keeps the same invariant for the homes).
 */
export const SOURCES_BY_ROLE: Record<UserRole, readonly SourceKey[]> = {
  owner: ['decision', 'walkIn', 'invoiceLines', 'claims', 'vat', 'payRun'],
  manager: ['decision', 'walkIn', 'orders', 'invoiceLines', 'claims', 'deliveries', 'count'],
  bookkeeper: ['decision', 'vat', 'payRun'],
  receiver: ['deliveries'],
  chef: ['orders', 'count'],
};

/**
 * Roles that may see ₪ in tasks and badges. TODO(G-07): `CAP['money.view']`.
 * The chef's ₪ on orders/recipes screens is not a task figure.
 */
export function canViewMoney(role: UserRole): boolean {
  return role === 'owner' || role === 'manager' || role === 'bookkeeper';
}

/** Any detail key that could carry ₪ (denylist widened per the 11.11 warden note). */
export const MONEY_KEY = /agorot|ils|amount|sum|price|cost/i;

/** Strip every ₪ from a task (server-side, for roles without money.view). */
export function redactTask(t: Task): Task {
  const detail = t.detail
    ? Object.fromEntries(Object.entries(t.detail).filter(([k]) => !MONEY_KEY.test(k)))
    : undefined;
  return { ...t, ilsAgorot: null, ...(detail ? { detail } : {}) };
}

/**
 * Build the viewer's tasks. Each source calls the procedure its own page reads
 * (same ctx, same tenant transaction; each sub-call is a savepoint, so one
 * failing source never poisons the rest). A disabled feature is "no tasks", not
 * a failure; a failure is reported in `failed` (the home shows an error state,
 * never "הכל טופל").
 */
export async function collectTasks(ctx: MemberContext, opts: { now?: Date; only?: readonly SourceKey[] } = {}): Promise<TasksResult> {
  const now = opts.now ?? new Date();
  const today = israelDay(now);
  const role = ctx.session.role;
  const rid = ctx.session.restaurantId;
  const sub = { db: ctx.db, adminDb: ctx.adminDb, session: { ...ctx.session } };
  const wanted = SOURCES_BY_ROLE[role].filter((s) => !opts.only || opts.only.includes(s));
  const on = (key: Parameters<typeof isFeatureOn>[2]) => isFeatureOn(ctx.db, rid, key);

  const run: Record<SourceKey, () => Promise<Task[]>> = {
    // TODO(G-12a): awaitingDecision(ctx, { scope: 'mine' }) — the one-line swap; tasks-parity pins it.
    // The same read says which lines a supplier asked to check together (common to the three finance roles).
    decision: async () => {
      const s = await approvalsRouter.createCaller(sub).queueSummary();
      const checks = s.supplierChecks && (await on('recovery')) ? supplierCheckTasks(s.supplierChecks, today) : [];
      return [...decisionTasks(s, today), ...checks];
    },
    orders: async () => orderTasks(await suppliersRouter.createCaller(sub).list(), now, today),
    claims: async () => ((await on('recovery')) ? claimTasks(await recoveryRouter.createCaller(sub).list({ limit: MAX_CLAIMS }), now, today) : []),
    vat: async () => {
      if (!(await on('vatAtRisk'))) return [];
      const tasks = vatTasks(await ownerRouter.createCaller(sub).vatAtRisk({ period: 'open' }));
      // Owner decision I1 (7.11): VAT is the owner's task only within VAT_OWNER_WINDOW_DAYS of its
      // deadline; before that it lives in the bookkeeper's queue (and the month close).
      return role === 'owner' ? tasks.filter((t) => Number(t.detail?.daysLeft ?? 0) <= VAT_OWNER_WINDOW_DAYS) : tasks;
    },
    payRun: async () => payRunTasks(await withJitOff(ctx.db, (tx) => computePayRunPayable(tx, rid, role, undefined, now))),
    deliveries: async () =>
      deliveryTasks(
        await receivingRouter.createCaller(sub).todayExpectations({ includeLate: true }),
        now,
        today,
        // UNSLOP-08: a receiver's deliveries wait on "היום"; their receiving page lists only what was received.
        role === 'receiver' ? '/dashboard' : undefined,
      ),
    // PILOT (train B): an unread photo invoice needs a person to complete its lines (owner + manager).
    invoiceLines: async () => invoiceLineTasks(await invoicesRouter.createCaller(sub).needsLines(), today),
    // Goods that came without an order and wait for this viewer's answer.
    walkIn: async () => walkInTasks(await walkInsWaiting(ctx.db, ctx.session), today),
    count: async () => ((await on('inventoryCount')) ? countTasks(await inventoryRouter.createCaller(sub).current(), today) : []),
  };

  const tasks: Task[] = [];
  const failed: string[] = [];
  // Sequential on purpose: one tenant transaction, one connection.
  for (const key of wanted) {
    try {
      tasks.push(...(await run[key]()));
    } catch (err) {
      // A FORBIDDEN here is a role/flag the map above got wrong — surface it in tests, not as "all clear".
      if (err instanceof TRPCError && err.code === 'FORBIDDEN') console.warn(`[tasks] ${key} forbidden for ${role}`);
      failed.push(key);
    }
  }
  const visible = canViewMoney(role) ? tasks : tasks.map(redactTask);
  return { tasks: rankTasks(visible, today), restaurantClear: visible.length === 0 && failed.length === 0, failed };
}
