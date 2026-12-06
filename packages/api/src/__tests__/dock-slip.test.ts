import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, createDb, discrepancies, eq, inArray, isNotNull, matchRuns, memberships, restaurants, testDbUrl, users } from '@restomatch/db';
import { computeLeakBreakdown, computeLeakHero } from '@restomatch/charts';
import { UNDECIDED_STATUSES, claimableLines } from '../lib/claims';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { resetDb } from './fixtures';

/**
 * Dock dispute slip ₪ on the DEMO SEED: per invoice it must equal the supplier
 * claims letters (claimableLines over the month's leak breakdown) to the agora,
 * and per month the slips must add up to the letters' grand total — the slip
 * never invents ₪ from the wizard's client-side estimates.
 */
const db = createDb(testDbUrl());
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
let restaurantId = '';
let ownerId = '';

function caller(role: 'owner' | 'receiver' = 'owner') {
  const ctx: AppContext = { db, session: { userId: ownerId, restaurantId, role } };
  return appRouter.createCaller(ctx);
}

beforeAll(async () => {
  await resetDb(db);
  // The demo seed exactly as scripts/dev-setup.sh runs it: base data, then the
  // invoices/receipts matched by the real engine (worker seed-demo).
  for (const [pkg, script] of [
    ['@restomatch/db', 'scripts/seed.ts'],
    ['@restomatch/worker', 'scripts/seed-demo.ts'],
  ] as const) {
    const run = spawnSync('pnpm', ['--filter', pkg, 'exec', 'tsx', script], {
      cwd: root,
      env: { ...process.env, DATABASE_URL: testDbUrl(), DEMO_TODAY: '2026-10-25' },
      encoding: 'utf8',
    });
    if (run.status !== 0) throw new Error(`demo seed (${script}) failed:\n${run.stdout}\n${run.stderr}`);
  }
  const [r] = await db.select().from(restaurants).where(eq(restaurants.name, 'כפר הזיתים')).limit(1);
  if (!r) throw new Error('demo restaurant missing after seed');
  restaurantId = r.id;
  const [owner] = await db
    .select({ id: users.id })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.restaurantId, r.id), eq(memberships.role, 'owner')))
    .limit(1);
  ownerId = owner!.id;
}, 180_000);

afterAll(async () => {
  await resetDb(db);
});

describe('receiving.dockSlip on the demo seed', () => {
  it('is enabled for the demo tenant (features.all)', async () => {
    const [run] = await db
      .select({ grId: matchRuns.grId })
      .from(matchRuns)
      .where(and(eq(matchRuns.restaurantId, restaurantId), isNotNull(matchRuns.grId)))
      .limit(1);
    const slip = await caller().receiving.dockSlip({ grId: run!.grId! });
    expect(slip.enabled).toBe(true);
  });

  it('per invoice: slip ₪ = the claims letters ₪, to the agora; per month: Σ slips = Σ letters', async () => {
    const runs = await db
      .selectDistinctOn([matchRuns.invoiceId], { invoiceId: matchRuns.invoiceId, grId: matchRuns.grId })
      .from(matchRuns)
      .where(and(eq(matchRuns.restaurantId, restaurantId), isNotNull(matchRuns.grId), isNotNull(matchRuns.invoiceId)));
    expect(runs.length).toBeGreaterThan(5);

    const hero = await computeLeakHero(db, restaurantId, { now: new Date('2026-10-25T09:00:00Z') });
    const breakdown = await computeLeakBreakdown(db, restaurantId, { now: new Date('2026-10-25T09:00:00Z'), limit: 200 });
    const letterByInvoice = new Map(
      breakdown.map((inv) => [inv.invoiceId, claimableLines(inv).reduce((s, c) => s + Math.round(c.amount * 100), 0)]),
    );

    let slipsAgorot = 0;
    let withMoney = 0;
    for (const r of runs) {
      const slip = await caller().receiving.dockSlip({ grId: r.grId!, invoiceId: r.invoiceId! });
      if (!slip.enabled) throw new Error('flag off');
      expect(slip.engine.ready).toBe(true);
      const agorot = Math.round(slip.engine.totalIls! * 100); // owner caller: ₪ present
      // Σ lines = total, exactly.
      expect(slip.engine.lines.reduce((s, l) => s + Math.round(l.amountIls! * 100), 0)).toBe(agorot);
      const letter = letterByInvoice.get(r.invoiceId!);
      if (letter !== undefined) {
        expect(agorot, `invoice ${r.invoiceId}`).toBe(letter);
        slipsAgorot += agorot;
      }
      if (agorot > 0) withMoney += 1;
    }
    expect(withMoney).toBeGreaterThan(0);
    const lettersAgorot = [...letterByInvoice.values()].reduce((s, v) => s + v, 0);
    expect(slipsAgorot).toBe(lettersAgorot);
    // …and never more than the month's hero leak.
    expect(lettersAgorot).toBeLessThanOrEqual(Math.round(hero.leakIls * 100));
  }, 120_000);

  it('G-14 Q1: each line carries the server undecided flag (open → true, decided → false); a receiver gets null on every line', async () => {
    const runs = await db
      .selectDistinctOn([matchRuns.invoiceId], { invoiceId: matchRuns.invoiceId, grId: matchRuns.grId })
      .from(matchRuns)
      .where(and(eq(matchRuns.restaurantId, restaurantId), isNotNull(matchRuns.grId), isNotNull(matchRuns.invoiceId)));
    const seen = { open: 0, decided: 0, receiverLines: 0 };
    for (const r of runs) {
      const slip = await caller().receiving.dockSlip({ grId: r.grId!, invoiceId: r.invoiceId! });
      if (!slip.enabled) throw new Error('flag off');
      const ids = slip.engine.lines.map((l) => l.discrepancyId);
      const status = new Map(
        ids.length
          ? (await db.select({ id: discrepancies.id, s: discrepancies.resolutionStatus }).from(discrepancies).where(inArray(discrepancies.id, ids))).map((d) => [d.id, d.s])
          : [],
      );
      for (const l of slip.engine.lines) {
        const open = (UNDECIDED_STATUSES as readonly string[]).includes(status.get(l.discrepancyId)!);
        expect(l.undecided, `${l.discrepancyId} (${status.get(l.discrepancyId)})`).toBe(open);
        seen[open ? 'open' : 'decided'] += 1;
      }
      const asReceiver = await caller('receiver').receiving.dockSlip({ grId: r.grId!, invoiceId: r.invoiceId! });
      if (!asReceiver.enabled) throw new Error('flag off');
      expect(asReceiver.engine.lines).toHaveLength(slip.engine.lines.length);
      for (const l of asReceiver.engine.lines) expect(l.undecided).toBeNull();
      seen.receiverLines += asReceiver.engine.lines.length;
    }
    // The demo seed has both kinds, so both branches are exercised.
    expect(seen.open).toBeGreaterThan(0);
    expect(seen.decided).toBeGreaterThan(0);
    expect(seen.receiverLines).toBe(seen.open + seen.decided);
  }, 120_000);
});
