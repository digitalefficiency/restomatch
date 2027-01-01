import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { eq, invoices, restaurants, type Database, type RestaurantSettings } from '@restomatch/db';
import { allocationBrief, weeklyData, weeklyDigest, weeklyEvening, weeklyPayments, weekStartOf, type WeeklyData } from '../briefs';
import type { PayRunListResult } from '../routers/payRun';
import { addGap, addInvoice, type Desk } from './approvals-desk.fixtures';
import { areaDbs, callerOn, seedTwo } from './invoice-area.fixtures';

/** AU-12 criteria 5–6 · the bookkeeper's week: the desk's own rows, a line without a source left out. */
const ctx = { restaurantId: '00000000-0000-4000-8000-000000000001', baseUrl: 'https://app.example.test' };
const EMPTY: WeeklyData = { weekStart: '2026-11-08', toPay: null, overdue: null, held: null, vat: null, claims: null };

describe('weeklyPayments (pure)', () => {
  const row = (over: Record<string, unknown>) => ({
    invoiceId: 'x', bucket: 'this_week', totalInclVat: 100.1, selectable: true, paidWith: null, holds: [], claims: [], ...over,
  });
  it('sums in agorot, leaves an included invoice to its carrier, and names the holder of every decision', () => {
    const run = {
      enabled: true,
      rows: [
        row({}), row({ totalInclVat: 200.2 }), row({ bucket: 'overdue', totalInclVat: 50 }), row({ bucket: 'later' }),
        row({ paidWith: { invoiceId: 'c' }, selectable: false, holds: [{ kind: 'included_in' }] }),
        row({
          selectable: false, totalInclVat: 1170,
          holds: [{ kind: 'decision', waitingFor: 'manager', days: 2, disputeIls: 48.7, ofIls: 1170 }, { kind: 'missing_allocation' }],
          claims: [
            { amount: 38.7, basis: 'excl', resolutionStatus: 'open' },
            { amount: 10, basis: 'vat', resolutionStatus: 'escalated' },
            { amount: 999, basis: 'excl', resolutionStatus: 'accepted' },
          ],
        }),
        row({ selectable: false, totalInclVat: 10, holds: [{ kind: 'decision', waitingFor: null, days: 1, disputeIls: 0, ofIls: 10 }] }),
      ],
    } as unknown as PayRunListResult;
    expect(weeklyPayments(run, new Set(['owner']))).toEqual({
      toPay: { count: 2, agorot: 30_030 },
      overdue: { count: 1, agorot: 5000 },
      held: {
        count: 2,
        agorot: 118_000,
        decisions: [
          { role: 'owner', count: 2, disputed: { excl: 3870, incl: 0, vat: 1000 } },
        ],
        reasons: [{ kind: 'missing_allocation', count: 1 }],
      },
    });
    expect(weeklyPayments(null, new Set())).toEqual({ toPay: null, overdue: null, held: null });
  });
});

describe('weeklyDigest (pure)', () => {
  const full: WeeklyData = {
    weekStart: '2026-11-08',
    toPay: { count: 3, agorot: 1_234_500 },
    overdue: { count: 1, agorot: 50_000 },
    held: {
      count: 2,
      agorot: 234_000,
      decisions: [{ role: 'manager', count: 2, disputed: { excl: 3870, incl: 0, vat: 0 } }],
      reasons: [{ kind: 'missing_allocation', count: 1 }],
    },
    vat: { count: 2, agorot: 90_000, nearestDeadline: '2026-12-15' },
    claims: { count: 4, agorot: 60_000, basis: 'excl' },
  };
  const bullets = (t: string) => t.split('\n').filter((l) => l.startsWith('• '));

  it('every source: each ₪ with its VAT basis, the nearest date as dd.MM.yyyy, "בקשות זיכוי"', () => {
    const m = weeklyDigest(full, ctx)!;
    expect(m.subject).toBe('סיכום שבועי · השבוע של 08.11.2026');
    expect(bullets(m.text)).toEqual([
      expect.stringMatching(/^• מועד התשלום עבר: חשבונית אחת · .*500.* כולל מע״מ$/),
      expect.stringMatching(/^• לתשלום השבוע: 3 חשבוניות · .*12,345.* כולל מע״מ$/),
      expect.stringMatching(/^• בהשהיה: 2 חשבוניות · .*2,340.* כולל מע״מ$/),
      expect.stringMatching(/^• מע״מ בסיכון: 2 חשבוניות · .*900.* מע״מ · המועד הקרוב 15\.12\.2026$/),
      expect.stringMatching(/^• בקשות זיכוי בלי תשובה 7\+ ימים: 4 · .*600.* לפני מע״מ$/),
      expect.stringMatching(/^• מחכות להחלטה אצל הניהול: 2 · בפערים .*39.* לפני מע״מ$/),
      '• חסר מספר הקצאה: 1',
    ]);
    expect(m.text).not.toMatch(/דריש|תביע|חריג|הפרש|ממצא|נחסם|חיסכון|הפסד/);
    expect(m.automationId).toBe('A17w');
  });

  it('a source that is off or empty is left out, never 0; nothing at all → no message', () => {
    const m = weeklyDigest({ ...EMPTY, vat: full.vat }, ctx)!;
    expect(bullets(m.text)).toHaveLength(1);
    expect(m.text).not.toMatch(/: 0\b|(^|\D)0\s*₪|₪\s*0\b/);
    expect(weeklyDigest(EMPTY, ctx)).toBeNull();
  });

  it('carries that evening’s lines last, without repeating the week’s own two', () => {
    const evening = weeklyEvening({
      ...ctx, role: 'bookkeeper', ilDate: '2026-11-08',
      awaiting: { count: 1, priced: 1, agorot: { excl: 3870, incl: 0, vat: 0 }, oldestDays: 1 },
      dueSoonHeld: { count: 2 },
      noReplyClaims: { count: 4, agorot: 60_000, basis: 'excl' },
    });
    expect(evening.lines).toHaveLength(1);
    const m = weeklyDigest(full, { ...ctx, evening })!;
    expect(bullets(m.text).at(-1)).toMatch(/^• מחכים להחלטה שלכם: פער אחד/);
    expect(m.text.match(/בקשות זיכוי/g)).toHaveLength(1);
  });

  it('the week opens on its Sunday', () => {
    expect(weekStartOf('2026-11-08')).toBe('2026-11-08');
    expect(weekStartOf('2026-11-14')).toBe('2026-11-08');
  });
});

describe('weeklyData (DB) = the pay run screen', () => {
  let ownerDb: Database;
  let appDb: Database;
  let A: Desk;
  let B: Desk;
  beforeAll(async () => {
    ({ ownerDb, appDb } = await areaDbs());
    ({ A, B } = await seedTwo(ownerDb, 'week'));
  }, 120_000);

  it('held and payable equal payRun.list totals; another restaurant adds nothing; a feature that is off says nothing', async () => {
    await ownerDb.delete(invoices).where(eq(invoices.restaurantId, A.restaurantId)); // the seeded one
    const now = new Date();
    const due = new Date(now.getTime() - 3 * 86_400_000);
    const held = await addInvoice(ownerDb, A, 'H');
    await addGap(ownerDb, A, held.matchRunId, { deltaAmount: '38.70', requiresRole: 'manager' });
    await addInvoice(ownerDb, A, 'P', { totalInclVat: '500.50' });
    await addInvoice(ownerDb, B, 'OTHER', { totalInclVat: '9999.00' });
    await ownerDb.update(invoices).set({ dueDate: due } as Partial<typeof invoices.$inferInsert>);
    const settings = { features: { payRun: true } } as RestaurantSettings;
    await ownerDb.update(restaurants).set({ settings });
    const session = { userId: A.users.bookkeeper!, restaurantId: A.restaurantId, role: 'bookkeeper' as const };
    const d = await weeklyData(ownerDb, { session, settings, now, weekStart: '2026-11-08' });
    const run = await callerOn(appDb, A, 'bookkeeper').payRun.list({ now });
    expect(d.held).toMatchObject({ count: run.totals.heldCount, agorot: Math.round(run.totals.heldIls * 100) });
    expect(d.held!.count).toBe(1);
    expect(d.held!.decisions).toEqual([{ role: 'manager', count: 1, disputed: { excl: 3870, incl: 0, vat: 0 } }]);
    expect((d.overdue?.agorot ?? 0) + (d.toPay?.agorot ?? 0)).toBe(50_050);
    expect([d.vat, d.claims]).toEqual([null, null]);

    await ownerDb.update(restaurants).set({ settings: { features: { payRun: false } } as RestaurantSettings }).where(eq(restaurants.id, A.restaurantId));
    const off = await weeklyData(ownerDb, { session, settings: { features: { payRun: false } }, now, weekStart: '2026-11-08' });
    expect(weeklyDigest(off, ctx)).toBeNull();
  });
});

describe('allocationBrief (A13, pure)', () => {
  it('names supplier, invoice, VAT, the date and the days left', () => {
    const item = {
      invoiceId: 'i1', supplierName: 'תנובה', invoiceNumber: '881', vatAtRisk: 900, daysLeft: 7, deductionDeadline: '2026-12-15', dedupeKey: 'k',
    } as unknown as Parameters<typeof allocationBrief>[0]['items'][number];
    const m = allocationBrief({ ...ctx, ilDate: '2026-12-08', items: [item] })!;
    expect(m.text).toMatch(/• תנובה · חשבונית 881 · .*900.* מע״מ · עד 15\.12\.2026 · נשארו 7 ימים/);
    expect(allocationBrief({ ...ctx, ilDate: '2026-12-08', items: [] })).toBeNull();
  });
});

it('briefs/** formats ₪ only through the one formatter', () => {
  const dir = fileURLToPath(new URL('../briefs/', import.meta.url));
  for (const f of readdirSync(dir, { recursive: true }) as string[]) {
    if (f.endsWith('.ts')) expect(readFileSync(join(dir, f), 'utf8'), f).not.toMatch(/Intl\.NumberFormat|toLocaleString/);
  }
});
