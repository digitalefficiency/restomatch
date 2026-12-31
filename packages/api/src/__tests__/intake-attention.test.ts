import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb, eq, ingestChannels, ingestDocuments, ingestMessages, invoices, restaurants, testDbUrl } from '@restomatch/db';
import { runOpsTool } from '../ask/opsTools';
import { eveningIntake } from '../briefs';
import { intakeAttention, OCR_STUCK_MAX_AGE_MS } from '../ingest/attention';
import { resetDb, seedTenant, type Tenant } from './fixtures';

/** AU-02 (acceptance 7): what waits in intake. Counts and ages, this restaurant only, never ₪. */
const db = createDb(testDbUrl());
const NOW = new Date('2026-10-25T11:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const HOUR = 3_600_000;
let A: Tenant;
let B: Tenant;
let n = 0;

async function doc(t: Tenant, status: 'needs_review' | 'registered', createdAt: Date, over: { error?: string; invoiceId?: string } = {}) {
  n += 1;
  // One active channel per restaurant and kind.
  const [open] = await db.select().from(ingestChannels).where(eq(ingestChannels.restaurantId, t.restaurantId));
  const c = open ?? (await db.insert(ingestChannels).values({ restaurantId: t.restaurantId, kind: 'email', tokenHash: `att-${n}`, tokenHint: 'x' }).returning())[0];
  const [m] = await db
    .insert(ingestMessages)
    .values({ restaurantId: t.restaurantId, channelId: c!.id, kind: 'email', provider: 'test', providerMessageId: `att-${n}`, sender: 'a@b.test', senderAllowed: true, status: 'accepted' })
    .returning();
  await db.insert(ingestDocuments).values({ restaurantId: t.restaurantId, messageId: m!.id, status, createdAt, ...over });
}
async function invoice(t: Tenant, over: Partial<typeof invoices.$inferInsert> = {}) {
  n += 1;
  return (await db.insert(invoices).values({ restaurantId: t.restaurantId, supplierId: null, invoiceNumber: `ATT-${n}`, status: 'parsed', source: 'email', createdAt: ago(HOUR), ...over }).returning())[0]!.id;
}

describe('intakeAttention', () => {
  beforeAll(() => resetDb(db));
  beforeEach(async () => {
    await resetDb(db);
    A = await seedTenant(db, 'A');
    B = await seedTenant(db, 'B');
  });
  afterAll(() => resetDb(db));

  it('nothing waits: zeros, no age, and the digest leaves its line out', async () => {
    const a = await intakeAttention(db, A.restaurantId, NOW);
    expect(a).toEqual({ needsReview: { count: 0, oldestAt: null }, ocrStuck: { count: 0 }, supplierUnknown: { count: 0 } });
    expect(eveningIntake(a, NOW)).toBeNull();
  });

  it('counts documents in review and open page questions, stuck reads and supplierless reads of this restaurant only', async () => {
    await doc(A, 'needs_review', ago(3 * HOUR));
    const page = await invoice(A, { ocrPayload: { raw: { pageOf: { invoiceId: A.invoiceId } } } as never });
    await doc(A, 'registered', ago(26 * HOUR + 5 * 60_000), { error: 'page_not_merged', invoiceId: page });
    await doc(A, 'registered', ago(90 * HOUR));
    await invoice(A, { status: 'ocr_pending', createdAt: ago(OCR_STUCK_MAX_AGE_MS + 1000) });
    await invoice(A, { status: 'ocr_pending', createdAt: ago(OCR_STUCK_MAX_AGE_MS - 1000) });
    await invoice(A);
    await invoice(A, { status: 'paid' });
    await invoice(A, { ocrPayload: { raw: { ocrFailed: true } } as never });
    for (let i = 0; i < 4; i += 1) await doc(B, 'needs_review', ago(200 * HOUR));
    await invoice(B);
    await invoice(B);
    const a = await intakeAttention(db, A.restaurantId, NOW);
    expect(a).toEqual({
      needsReview: { count: 2, oldestAt: ago(26 * HOUR + 5 * 60_000) },
      ocrStuck: { count: 1 },
      supplierUnknown: { count: 1 },
    });
    expect(JSON.stringify(a)).not.toMatch(/₪|ils|agorot|total/i);
    expect(eveningIntake(a, NOW)).toEqual({ count: 2, oldestHours: 26 });

    const ask = async () => (await runOpsTool('intake_stuck', {}, { db, restaurantId: A.restaurantId, role: 'owner', now: NOW, locale: 'he' })).data;
    // No channel is on: the inbox is not theirs to open, so its count is unknown, not 0.
    expect(await ask()).toMatchObject({ available: true, needsReviewCount: null, ocrStuckCount: 1, ocrFailedCount: 1, noSupplierCount: 1, totalCount: 3 });
    await db.update(restaurants).set({ settings: { features: { ingestEmail: true } } as never }).where(eq(restaurants.id, A.restaurantId));
    expect(await ask()).toMatchObject({ needsReviewCount: 2, oldestReviewAgeHours: 26, totalCount: 5 });
  });
});
