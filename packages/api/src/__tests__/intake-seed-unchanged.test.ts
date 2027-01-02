import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, recoveryClaims, discrepancies, invoices, matchRuns, memberships, restaurants, testDbUrl } from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext } from '../context';
import { crossChannelHold } from '../ingest/crossChannel';
import { resetDb } from './fixtures';

/**
 * AU-10 on the demo seed: opening the inbox and asking "is this the same paper?" about every seeded
 * invoice changes no invoice, no finding, no claim and no pay run.
 */
const db = createDb(testDbUrl());
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

describe('AU-10 on the demo seed', () => {
  beforeAll(async () => {
    await resetDb(db);
    for (const [pkg, script] of [
      ['@restomatch/db', 'scripts/seed.ts'],
      ['@restomatch/worker', 'scripts/seed-demo.ts'],
    ] as const) {
      const r = spawnSync('pnpm', ['--filter', pkg, 'exec', 'tsx', script], { cwd: root, env: { ...process.env, DATABASE_URL: testDbUrl(), DEMO_TODAY: '2026-10-25' }, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`demo seed (${script}) failed:\n${r.stdout}\n${r.stderr}`);
    }
  }, 180_000);
  afterAll(async () => {
    await resetDb(db);
  });

  it('no invoice is held, and no amount, claim or pay run changes', async () => {
    const shops = await db.select({ id: restaurants.id }).from(restaurants);
    const owners = (await db.select().from(memberships)).filter((m) => m.role === 'owner');
    const ownerOf = (rid: string) => {
      const m = owners.find((o) => o.restaurantId === rid);
      return m ? appRouter.createCaller({ db, session: { userId: m.userId, restaurantId: rid, role: 'owner' } } as AppContext) : null;
    };
    const facts = async () => ({
      invoices: (await db.select().from(invoices)).sort((a, b) => a.id.localeCompare(b.id)),
      findings: (await db.select().from(discrepancies)).sort((a, b) => a.id.localeCompare(b.id)),
      runs: (await db.select().from(matchRuns)).sort((a, b) => a.id.localeCompare(b.id)),
      claims: (await db.select().from(recoveryClaims)).sort((a, b) => a.id.localeCompare(b.id)),
      payRuns: await Promise.all(shops.map(async (s) => (await ownerOf(s.id)?.payRun.list().catch((e: { code?: string }) => e.code)) ?? null)),
    });
    const before = await facts();
    expect(before.invoices.length).toBeGreaterThan(10);
    for (const s of shops) await ownerOf(s.id)?.ingest.handwork();
    const held: string[] = [];
    for (const i of before.invoices) if (await crossChannelHold(db, i.restaurantId, i.id)) held.push(i.id);
    expect(held).toEqual([]);
    expect(await facts()).toEqual(before);
  });
});
