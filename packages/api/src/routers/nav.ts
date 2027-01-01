import { z } from 'zod';
import { isFeatureOn } from '../lib/featureGate';
import { memberProcedure, router, userScopedProcedure } from '../trpc';
import { connectionsBadge, foldBadges, linkBadge } from '../tasks/badges';
import { integrationsRouter } from './integrations';
import { buildLinkQueue, summarizeLinkQueue } from '../catalog/linkQueue';
import { loadLinkQueueCandidates } from '../catalog/linkQueueLoad';
import { SOURCES_BY_ROLE, collectTasks } from '../tasks/collect';
import { WHERE_IS_KINDS, whereIs } from '../tasks/whereIs';
import { priceAlertsRouter } from './priceAlerts';
import { computePayRunPayable } from './payRun';
import { withJitOff } from '../payRun/jit';
import { recoveryRouter } from './recovery';

/**
 * Navigation helpers (W2-08).
 * - `badges`: ONE request for every nav badge, folded from the same task spine
 *   the home reads (so a badge's ₪ is the home row's ₪). Receiver/chef get
 *   counts only (the spine nulls ₪ on the server).
 * - `whereIs`: a record that 404'd here — is it in another branch I belong to?
 */
export const navRouter = router({
  badges: memberProcedure.query(async ({ ctx }) => {
    const { tasks, failed } = await collectTasks(ctx, {
      // The pay-run badge is read below (the manager's too): the same figure, never computed twice.
      only: SOURCES_BY_ROLE[ctx.session.role].filter((s) => s !== 'payRun'),
    });
    const finance = ['owner', 'manager', 'bookkeeper'].includes(ctx.session.role);
    const rid = ctx.session.restaurantId;
    const sub = { db: ctx.db, adminDb: ctx.adminDb, session: { ...ctx.session } };
    let priceAlerts = 0;
    if (finance && (await isFeatureOn(ctx.db, rid, 'priceAlerts'))) {
      // A failed read is reported (never a silent 0 — G-16).
      try {
        priceAlerts = (await priceAlertsRouter.createCaller(sub).openCount()).count;
      } catch {
        failed.push('priceAlerts');
      }
    }
    const badges = foldBadges(tasks, { priceAlerts });
    // The claims badge shows the ₪ of the page it opens (recovery hero "זיכויים פתוחים"),
    // not the sum of its tasks — one figure per destination (train C review).
    if (finance && badges.claims && (await isFeatureOn(ctx.db, rid, 'recovery'))) {
      try {
        const owed = (await recoveryRouter.createCaller(sub).summary()).summary.outstandingAgorot;
        badges.claims = { ...badges.claims, ilsAgorot: owed > 0 ? owed : null, money: 'owed' };
      } catch {
        failed.push('claimsOwed');
      }
    }
    // The pay-run badge shows the ₪ of the page the nav item opens: the full unpaid desk —
    // computePayRunPayable(), the same rule and rows as payRun.list().totals without building
    // the rows (review of #384), and the home row's own figure. A failed read leaves no badge and
    // is reported. withJitOff runs it in a SAVEPOINT (as the
    // old createCaller path did): a DB-level error (statement timeout, cancel, SQL error) rolls
    // back only this read, so the other badges and the commit survive (review 4 of #384), and
    // JIT is off for this read only.
    if (finance && (await isFeatureOn(ctx.db, rid, 'payRun'))) {
      try {
        const desk = await withJitOff(ctx.db, (tx) => computePayRunPayable(tx, rid, ctx.session.role));
        const agorot = Math.round(desk.payableIls * 100);
        if (desk.enabled && agorot > 0) {
          badges.payRun = {
            block: false,
            tone: 'neutral',
            count: desk.payableCount,
            ilsAgorot: agorot,
            money: 'payable',
          };
        }
      } catch {
        failed.push('payRun');
      }
    }
    // W3-07a · "חיבורים": a dot only while a connection needs action (owner + manager,
    // who see the procurement section; flag `integrations`).
    if ((ctx.session.role === 'owner' || ctx.session.role === 'manager') && (await isFeatureOn(ctx.db, rid, 'integrations'))) {
      try {
        const providers = await integrationsRouter.createCaller(sub).procurementProviders();
        const dot = connectionsBadge(providers.filter((p) => p.syncStale).length);
        if (dot) badges.connections = dot;
      } catch {
        failed.push('connections');
      }
    }
    // W3-10 · "N לקישור · ₪X עוד לא נבדקו": the one לקשר queue's summary, neutral
    // always. It carries ₪, so only owner / manager / bookkeeper get it.
    if (finance) {
      try {
        const link = linkBadge(summarizeLinkQueue(buildLinkQueue(await loadLinkQueueCandidates(ctx.db, rid))), finance);
        if (link) badges.link = link;
      } catch {
        failed.push('link');
      }
    }
    return { badges, failed };
  }),

  whereIs: userScopedProcedure
    .input(z.object({ kind: z.enum(WHERE_IS_KINDS), id: z.string().uuid() }))
    .query(async ({ ctx, input }) => whereIs(ctx.db, ctx.session.userId, ctx.session.restaurantId, input.kind, input.id)),
});
