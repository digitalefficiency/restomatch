import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  claimLetters,
  createDb,
  discrepancies,
  eq,
  recoveryClaims,
  recoveryEvents,
  restaurants,
  sql,
  testDbUrl,
  withRestaurant,
} from '@restomatch/db';
import { loadClaimLetter, mintClaimLink, resolveClaimLink, submitClaimAnswer } from '../claimPortal/service';
import { signClaimToken } from '../claimPortal/token';
import { openClaimLetters, sendLetter } from '../recovery/letters';
import { resetDb, seedTenant, type Tenant } from './fixtures';

/**
 * H-06ʰ public-route attack suite: the supplier's reply link for a
 * "מכתב בקשת זיכוי". Add-only (tenant-security-warden reviews).
 *
 * The token is the only credential, so every test asks: can a link reach a row
 * that is not (its restaurant, its supplier, its letter)? Can it move ₪? Can it
 * answer twice? Does anything internal leak into the supplier's view?
 */

const db = createDb(testDbUrl());
const ENV = { CLAIM_PORTAL_SECRET: 's'.repeat(48) } as NodeJS.ProcessEnv;
const SENT = new Date('2026-10-20T08:00:00.000Z');
const NOW = new Date('2026-10-21T09:40:00.000Z');
const INTERNAL = 'INTERNAL-NOTE-do-not-show';

let A: Tenant;
let B: Tenant;

async function claim(t: Tenant, over: Partial<typeof recoveryClaims.$inferInsert> = {}): Promise<string> {
  const [d] = await db
    .insert(discrepancies)
    .values({
      matchRunId: t.matchRunId,
      restaurantId: t.restaurantId,
      invoiceLineId: t.invoiceLineId,
      productId: t.productId,
      type: 'PRICE_HIGHER',
      severity: 'block',
      deltaAmount: '17.00',
      resolutionStatus: 'accepted',
    })
    .returning({ id: discrepancies.id });
  const [c] = await db
    .insert(recoveryClaims)
    .values({
      restaurantId: t.restaurantId,
      discrepancyId: d!.id,
      supplierId: t.supplierId,
      invoiceId: t.invoiceId,
      amountAgorot: 1700,
      status: 'letter_sent',
      letterSentAt: SENT,
      note: INTERNAL,
      ...over,
    })
    .returning({ id: recoveryClaims.id });
  return c!.id;
}

async function wipe(t: Tenant) {
  await db.delete(recoveryEvents).where(eq(recoveryEvents.restaurantId, t.restaurantId));
  const cs = await db.select({ d: recoveryClaims.discrepancyId }).from(recoveryClaims).where(eq(recoveryClaims.restaurantId, t.restaurantId));
  await db.delete(recoveryClaims).where(eq(recoveryClaims.restaurantId, t.restaurantId));
  for (const c of cs) if (c.d !== t.discrepancyId) await db.delete(discrepancies).where(eq(discrepancies.id, c.d));
}

async function setRecovery(t: Tenant, on: boolean) {
  await db
    .update(restaurants)
    .set({ settings: { features: on ? { all: true } : { all: true, recovery: false } } as never })
    .where(eq(restaurants.id, t.restaurantId));
}

function linkFor(t: Tenant, supplierId = t.supplierId, now = NOW) {
  return signClaimToken({ restaurantId: t.restaurantId, supplierId, now }, ENV).token;
}

async function resolved(token: string) {
  const r = await resolveClaimLink(db, token, NOW, ENV);
  if (!r.ok) throw new Error(`expected a link, got ${r.error}`);
  return r.link;
}

const statusOf = async (id: string) =>
  (await db.select().from(recoveryClaims).where(eq(recoveryClaims.id, id)))[0]!;

beforeAll(async () => {
  await resetDb(db);
  A = await seedTenant(db, 'A');
  B = await seedTenant(db, 'B');
});

beforeEach(async () => {
  await wipe(A);
  await wipe(B);
  await setRecovery(A, true);
  await setRecovery(B, true);
});

afterAll(async () => {
  await wipe(A);
  await wipe(B);
  await resetDb(db);
});

describe('claim portal: resolve', () => {
  it('a valid link of an existing, flag-on restaurant resolves to its own ids', async () => {
    const link = await resolved(linkFor(A));
    expect(link.restaurantId).toBe(A.restaurantId);
    expect(link.supplierId).toBe(A.supplierId);
  });

  it('flag off, FEATURES_OFF kill-switch, unknown restaurant and no secret are all NOT_FOUND', async () => {
    const token = linkFor(A);
    await setRecovery(A, false);
    expect(await resolveClaimLink(db, token, NOW, ENV)).toEqual({ ok: false, error: 'NOT_FOUND' });
    await setRecovery(A, true);
    expect(await resolveClaimLink(db, token, NOW, { ...ENV, FEATURES_OFF: 'recovery' })).toEqual({ ok: false, error: 'NOT_FOUND' });
    const ghost = signClaimToken({ restaurantId: '00000000-0000-4000-8000-000000000000', supplierId: A.supplierId, now: NOW }, ENV).token;
    expect(await resolveClaimLink(db, ghost, NOW, ENV)).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(await resolveClaimLink(db, token, NOW, {})).toEqual({ ok: false, error: 'NOT_FOUND' });
  });

  it('a link past 72 h is EXPIRED', async () => {
    const token = linkFor(A, A.supplierId, new Date(NOW.getTime() - 73 * 3600 * 1000));
    expect(await resolveClaimLink(db, token, NOW, ENV)).toEqual({ ok: false, error: 'EXPIRED' });
  });
});

describe('claim portal: the view is this letter only, supplier-safe', () => {
  it('shows only this restaurant + supplier, letter_sent, sent ≤ issuedAt — and no internal words', async () => {
    const mine = await claim(A);
    await claim(A, { status: 'claimed', letterSentAt: null }); // not sent
    await claim(A, { status: 'acknowledged' }); // already answered
    await claim(A, { letterSentAt: new Date(NOW.getTime() + 60_000) }); // sent after the link
    await claim(B); // other tenant
    const link = await resolved(linkFor(A));
    const view = await withRestaurant(db, A.restaurantId, (tx) => loadClaimLetter(tx, link));
    expect(view!.lines.map((l) => l.claimId)).toEqual([mine]);
    expect(view!.totalAgorot).toBe(1700);
    expect(view!.lines[0]!.reason).toBe('price');
    const json = JSON.stringify(view);
    expect(json).not.toContain(INTERNAL);
    expect(json).not.toContain('PRICE_HIGHER');
    expect(json).not.toContain('letter_sent');
    expect(json).not.toContain(B.restaurantId);
  });

  it('a price nobody agreed on is told as the usual price', async () => {
    const id = await claim(A);
    await db
      .update(discrepancies)
      .set({ toleranceUsed: 'actual exceeds historical p90' })
      .where(eq(discrepancies.id, (await statusOf(id)).discrepancyId));
    const link = await resolved(linkFor(A));
    const view = await withRestaurant(db, A.restaurantId, (tx) => loadClaimLetter(tx, link));
    expect(view!.lines[0]!.reason).toBe('usualPrice');
  });

  it('a link that pairs tenant A with tenant B’s supplier shows nothing', async () => {
    await claim(A);
    await claim(B);
    const link = await resolved(linkFor(A, B.supplierId));
    const view = await withRestaurant(db, A.restaurantId, (tx) => loadClaimLetter(tx, link));
    expect(view!.lines).toEqual([]);
    expect(view!.supplierName).toBeNull();
  });

  it('a fully credited line is not shown (nothing left to ask for)', async () => {
    await claim(A, { creditedAgorot: 1700 });
    const link = await resolved(linkFor(A));
    const view = await withRestaurant(db, A.restaurantId, (tx) => loadClaimLetter(tx, link));
    expect(view!.lines).toEqual([]);
  });
});

describe('claim portal: the answer', () => {
  it('moves letter_sent → acknowledged / disputed, writes events with actor NULL, keeps the internal note and every ₪', async () => {
    const yes = await claim(A);
    const check = await claim(A);
    const link = await resolved(linkFor(A));
    const res = await withRestaurant(db, A.restaurantId, (tx) =>
      submitClaimAnswer(
        tx,
        link,
        {
          lines: [
            { claimId: yes, answer: 'agree' },
            { claimId: check, answer: 'check', note: 'יש תעודה חתומה‮' },
          ],
          creditNoteNumber: 'CN-77',
        },
        NOW,
      ),
    );
    expect(res).toEqual({ ok: true, acknowledged: 1, checking: 1 });
    const a = await statusOf(yes);
    const c = await statusOf(check);
    expect([a.status, c.status]).toEqual(['acknowledged', 'disputed']);
    expect(a.acknowledgedAt?.toISOString()).toBe(NOW.toISOString());
    for (const row of [a, c]) {
      expect(row.note).toBe(INTERNAL);
      expect(row.amountAgorot).toBe(1700);
      expect(row.creditedAgorot).toBe(0);
      expect(row.creditNoteId).toBeNull();
    }
    const events = await db.select().from(recoveryEvents).where(eq(recoveryEvents.claimId, check));
    expect(events).toHaveLength(1);
    expect(events[0]!.actorId).toBeNull();
    expect(events[0]!.note).toContain('נבדוק יחד');
    expect(events[0]!.note).toContain('CN-77');
    expect(events[0]!.note).not.toContain('‮');
  });

  it('a replay is ALREADY_ANSWERED and writes nothing', async () => {
    const id = await claim(A);
    const link = await resolved(linkFor(A));
    const answer = { lines: [{ claimId: id, answer: 'agree' as const }] };
    await withRestaurant(db, A.restaurantId, (tx) => submitClaimAnswer(tx, link, answer, NOW));
    const again = await withRestaurant(db, A.restaurantId, (tx) =>
      submitClaimAnswer(tx, link, { lines: [{ claimId: id, answer: 'check' }] }, NOW),
    );
    expect(again).toEqual({ ok: false, error: 'ALREADY_ANSWERED' });
    expect((await statusOf(id)).status).toBe('acknowledged');
    expect(await db.select().from(recoveryEvents).where(eq(recoveryEvents.claimId, id))).toHaveLength(1);
  });

  it('a foreign claim id (other tenant) in the body refuses the WHOLE answer; nothing moves on either side', async () => {
    const mine = await claim(A);
    const theirs = await claim(B);
    const link = await resolved(linkFor(A));
    const res = await withRestaurant(db, A.restaurantId, (tx) =>
      submitClaimAnswer(
        tx,
        link,
        { lines: [{ claimId: mine, answer: 'agree' }, { claimId: theirs, answer: 'agree' }] },
        NOW,
      ),
    );
    expect(res).toEqual({ ok: false, error: 'INVALID_LINES' });
    expect((await statusOf(mine)).status).toBe('letter_sent');
    expect((await statusOf(theirs)).status).toBe('letter_sent');
    expect(await db.select().from(recoveryEvents).where(eq(recoveryEvents.restaurantId, B.restaurantId))).toHaveLength(0);
  });

  it('A’s link carrying B’s supplier id cannot touch B’s claim even when run in B’s tenant', async () => {
    const theirs = await claim(B);
    const forged = await resolved(linkFor(A, B.supplierId));
    const res = await withRestaurant(db, B.restaurantId, (tx) =>
      submitClaimAnswer(tx, forged, { lines: [{ claimId: theirs, answer: 'agree' }] }, NOW),
    );
    expect(res).toEqual({ ok: false, error: 'INVALID_LINES' });
    expect((await statusOf(theirs)).status).toBe('letter_sent');
  });

  it('same tenant, another supplier, a line sent after issuedAt, empty and duplicate lists are INVALID_LINES', async () => {
    const later = await claim(A, { letterSentAt: new Date(NOW.getTime() + 60_000) });
    const link = await resolved(linkFor(A));
    const otherSupplier = await resolved(linkFor(A, B.supplierId));
    const mine = await claim(A);
    const run = (l: typeof link, lines: { claimId: string; answer: 'agree' | 'check' }[]) =>
      withRestaurant(db, A.restaurantId, (tx) => submitClaimAnswer(tx, l, { lines }, NOW));
    expect(await run(link, [{ claimId: later, answer: 'agree' }])).toEqual({ ok: false, error: 'INVALID_LINES' });
    expect(await run(otherSupplier, [{ claimId: mine, answer: 'agree' }])).toEqual({ ok: false, error: 'INVALID_LINES' });
    expect(await run(link, [])).toEqual({ ok: false, error: 'INVALID_LINES' });
    expect(
      await run(link, [
        { claimId: mine, answer: 'agree' },
        { claimId: mine, answer: 'check' },
      ]),
    ).toEqual({ ok: false, error: 'INVALID_LINES' });
    expect((await statusOf(mine)).status).toBe('letter_sent');
    expect((await statusOf(later)).status).toBe('letter_sent');
  });
});

describe('claim portal: the answer touches only lines the page shows (warden review)', () => {
  it('a fully credited letter_sent line is not answerable', async () => {
    const credited = await claim(A, { creditedAgorot: 1700 });
    const link = await resolved(linkFor(A));
    const res = await withRestaurant(db, A.restaurantId, (tx) =>
      submitClaimAnswer(tx, link, { lines: [{ claimId: credited, answer: 'agree' }] }, NOW),
    );
    expect(res).toEqual({ ok: false, error: 'INVALID_LINES' });
    expect((await statusOf(credited)).status).toBe('letter_sent');
  });

  it('strips bidi / zero-width / line-separator characters from the supplier note', async () => {
    const id = await claim(A);
    const link = await resolved(linkFor(A));
    await withRestaurant(db, A.restaurantId, (tx) =>
      submitClaimAnswer(tx, link, { lines: [{ claimId: id, answer: 'check', note: 'a\u061Cb\u200Bc\u2028d\u2067e\uFEFF' }] }, NOW),
    );
    const [ev] = await db.select().from(recoveryEvents).where(eq(recoveryEvents.claimId, id));
    expect(ev!.note).toContain('הערה: abcde');
  });
});

describe('claim portal: mint', () => {
  it('mints only for this tenant’s supplier with a sent line, and only with the secret set', async () => {
    await claim(A);
    const ok = await withRestaurant(db, A.restaurantId, (tx) => mintClaimLink(tx, A.restaurantId, A.supplierId, { now: NOW, env: ENV }));
    expect(ok?.token).toMatch(/^c1\./);
    expect((await resolveClaimLink(db, ok!.token, NOW, ENV)).ok).toBe(true);
    // B's supplier, through A's scope → nothing.
    await claim(B);
    expect(
      await withRestaurant(db, A.restaurantId, (tx) => mintClaimLink(tx, A.restaurantId, B.supplierId, { now: NOW, env: ENV })),
    ).toBeNull();
    // Portal off → nothing.
    expect(
      await withRestaurant(db, A.restaurantId, (tx) => mintClaimLink(tx, A.restaurantId, A.supplierId, { now: NOW, env: {} })),
    ).toBeNull();
  });

  it('no sent line → no link', async () => {
    await claim(A, { status: 'claimed', letterSentAt: null });
    expect(
      await withRestaurant(db, A.restaurantId, (tx) => mintClaimLink(tx, A.restaurantId, A.supplierId, { now: NOW, env: ENV })),
    ).toBeNull();
  });
});

describe('claim portal: how a sum was reached, as the letter told it', () => {
  const APP = { ...ENV, APP_URL: 'https://app.example' } as NodeJS.ProcessEnv;
  const PRICE = { type: 'PRICE_HIGHER', severity: 'warn', expectedValue: '138.3100', actualValue: '145.0000', deltaAmount: '53.52' } as const;
  const gapOf = async (claimId: string) => (await statusOf(claimId)).discrepancyId;

  /** A letter that went out by the real press: one line for each gap. */
  async function sent(t: Tenant, gaps: Partial<typeof discrepancies.$inferInsert>[]) {
    for (const gap of gaps) {
      const id = await claim(t, { status: 'claimed', letterSentAt: null, amountAgorot: Math.round(Number(gap.deltaAmount) * 100) });
      await db.update(discrepancies).set(gap).where(eq(discrepancies.id, await gapOf(id)));
    }
    const [l] = await openClaimLetters(db, t.restaurantId, { supplierId: t.supplierId, env: APP });
    const { token, letterId, fingerprint } = l!.handoff!;
    await db.transaction((tx) =>
      sendLetter(tx as never, t.restaurantId, { supplierId: t.supplierId, claimIds: l!.claimIds, channel: 'whatsapp', token, letterId, fingerprint, text: 'message', actorId: t.ownerUserId, env: APP }),
    );
    return { token: token!, letterId };
  }
  async function page(token: string) {
    const r = await resolveClaimLink(db, token, new Date(), ENV);
    if (!r.ok) throw new Error(`expected a link, got ${r.error}`);
    return withRestaurant(db, r.link.restaurantId, (tx) => loadClaimLetter(tx, r.link));
  }

  beforeEach(async () => {
    for (const t of [A, B]) await db.delete(claimLetters).where(eq(claimLetters.restaurantId, t.restaurantId));
  });

  it('is what the letter printed, and stays so when the numbers in the database change', async () => {
    const { token } = await sent(A, [PRICE]);
    const before = (await page(token))!;
    expect(before.lines[0]!.facts).toEqual({
      math: { kind: 'price', qty: 8, charged: 145, expected: 138.31 },
      priceBasis: expect.stringMatching(/^(order|agreed|usual|ours)$/),
      poRef: null,
      orderDate: null,
    });
    await db.update(discrepancies).set({ expectedValue: '1.0000', actualValue: '999.0000', severity: 'block' }).where(eq(discrepancies.id, await gapOf(before.lines[0]!.claimId)));
    expect((await page(token))!.lines).toEqual(before.lines);
  });

  it('holds the printed numbers and no more: no type code, no raw value, nothing of ours', async () => {
    const { token } = await sent(A, [PRICE, { type: 'QTY_OVER', severity: 'block', expectedValue: '17', actualValue: '19', deltaAmount: '77.80' }]);
    const v = (await page(token))!;
    expect(v.lines.map((l) => l.facts?.math)).toEqual(
      expect.arrayContaining([
        { kind: 'price', qty: 8, charged: 145, expected: 138.31 },
        { kind: 'qty', billed: 19, received: 17, unitPrice: 38.9 },
      ]),
    );
    for (const l of v.lines) {
      expect(Object.keys(l).sort()).toEqual(['amountAgorot', 'basis', 'claimId', 'facts', 'invoiceDate', 'invoiceNumber', 'item', 'itemEn', 'reason']);
      expect(Object.keys(l.facts!).sort()).toEqual(['math', 'orderDate', 'poRef', 'priceBasis']);
    }
    expect(JSON.stringify(v)).not.toMatch(new RegExp(`PRICE_HIGHER|QTY_OVER|severity|deltaAmount|tolerance|evidence|sentBy|fingerprint|${INTERNAL}`));
  });

  it('a gap the letter printed no calculation for tells none, whatever the database holds', async () => {
    const { token } = await sent(A, [{ type: 'DUPLICATE_INVOICE', severity: 'block', expectedValue: '11.0000', actualValue: '22.0000', deltaAmount: '53.52' }]);
    expect((await page(token))!.lines.map((l) => l.facts)).toEqual([null]);
  });

  it('a letter that went out before it kept them shows what it showed', async () => {
    const { token, letterId } = await sent(A, [PRICE]);
    const now = (await page(token))!;
    // As every letter until 02.01.2027 was kept: the raw numbers were there already, and the page never told them.
    await db.execute(sql`
      UPDATE claim_letters SET content_snapshot = jsonb_set(content_snapshot, '{lines}',
        (SELECT jsonb_agg(l - 'facts') FROM jsonb_array_elements(content_snapshot -> 'lines') l))
      WHERE id = ${letterId}::uuid AND restaurant_id = ${A.restaurantId}`);
    expect(await page(token)).toEqual({ ...now, lines: now.lines.map((l) => ({ ...l, facts: null })) });
  });

  it('a link that names no letter tells none; another tenant’s and another supplier’s link open nothing', async () => {
    const { letterId } = await sent(A, [PRICE]);
    await sent(B, [PRICE]);
    const bare = signClaimToken({ restaurantId: A.restaurantId, supplierId: A.supplierId, now: new Date() }, ENV).token;
    expect((await page(bare))!.lines.map((l) => l.facts)).toEqual([null]);
    for (const pair of [
      { restaurantId: B.restaurantId, supplierId: B.supplierId },
      { restaurantId: B.restaurantId, supplierId: A.supplierId },
      { restaurantId: A.restaurantId, supplierId: B.supplierId },
    ]) {
      expect(await page(signClaimToken({ ...pair, letterId, now: new Date() }, ENV).token)).toBeNull();
    }
  });
});
