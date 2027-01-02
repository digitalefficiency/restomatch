/**
 * The credit, end to end: the letter that goes out in one press, its link, the way back, the
 * reminder and the supplier's "נבדוק יחד". Add-only. Every case asks one of two things: can a link
 * open anything but the one letter it was sent in, and can a press move a claim it did not show?
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  activityEvents,
  applyAuditImmutableRls,
  applyAuthCredentialTables,
  applyCoreTenantRls,
  claimLetters,
  createDb,
  discrepancies,
  ensureRlsAppRole,
  eq,
  recoveryClaims,
  recoveryEvents,
  restaurants,
  sql,
  suppliers,
  testDbUrl,
  withRestaurant,
  type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import { SUPPLIER_AGREED, letterIsOut, loadClaimLetter, resolveClaimLink, submitClaimAnswer } from '../claimPortal/service';
import { CLAIM_LETTER_LINK_TTL_MS, CLAIM_LINK_TTL_MS, signClaimToken, verifyClaimToken } from '../claimPortal/token';
import { openClaimLetters, sendLetter, unsendLetter } from '../recovery/letters';
import { recordReminder, supplierReminderDraft } from '../recovery/reminders';
import { listClaims, materializeClaims, transitionClaim } from '../recovery/service';
import { as, db, fresh, seedStaffed, type Staffed } from './tasks-fixtures';

const ENV = { CLAIM_PORTAL_SECRET: 't'.repeat(48), APP_URL: 'https://app.example' } as NodeJS.ProcessEnv;
const OFF = { APP_URL: 'https://app.example' } as NodeJS.ProcessEnv;
const DAY = 24 * 3600 * 1000;
const NOT_FOUND = { ok: false, error: 'NOT_FOUND' };

let A: Staffed;
let B: Staffed;

async function claimFor(t: Staffed, supplierId = t.supplierId, delta = '17.00'): Promise<string> {
  const [d] = await db
    .insert(discrepancies)
    .values({ matchRunId: t.matchRunId, restaurantId: t.restaurantId, invoiceLineId: t.invoiceLineId, productId: t.productId, type: 'PRICE_HIGHER', severity: 'block', deltaAmount: delta, resolutionStatus: 'accepted', resolvedAt: new Date() })
    .returning({ id: discrepancies.id });
  await materializeClaims(db, { restaurantId: t.restaurantId, discrepancyIds: [d!.id], actorId: t.ownerUserId });
  const [c] = await db.select().from(recoveryClaims).where(eq(recoveryClaims.discrepancyId, d!.id));
  if (supplierId !== t.supplierId) await db.update(recoveryClaims).set({ supplierId }).where(eq(recoveryClaims.id, c!.id));
  return c!.id;
}

const open = async (t: Staffed, supplierId = t.supplierId, env = ENV) => (await openClaimLetters(db, t.restaurantId, { supplierId, env }))[0]!;
const claimRow = async (id: string) => (await db.select().from(recoveryClaims).where(eq(recoveryClaims.id, id)))[0]!;
const letterRow = async (id: string) => (await db.select().from(claimLetters).where(eq(claimLetters.id, id)))[0];

type Opened = Awaited<ReturnType<typeof open>>;
const press = (t: Staffed, l: Opened, over: Partial<Parameters<typeof sendLetter>[2]> = {}) =>
  db.transaction((tx) =>
    sendLetter(tx as never, t.restaurantId, {
      supplierId: l.supplierId!,
      claimIds: l.claimIds,
      channel: 'whatsapp',
      token: l.handoff!.token,
      letterId: l.handoff!.letterId,
      fingerprint: l.handoff!.fingerprint,
      text: `message ${l.handoff!.replyUrl ?? ''}`,
      actorId: t.ownerUserId,
      env: ENV,
      ...over,
    }),
  );

/** What the public page answers: the same steps as `apps/web/app/api/claims/data.ts`. */
async function view(token: string, now = new Date(), env = ENV) {
  const r = await resolveClaimLink(db, token, now, env);
  if (!r.ok) {
    const gone = r.link ? !(await withRestaurant(db, r.link.restaurantId, (tx) => letterIsOut(tx, r.link!))) : false;
    return { ok: false as const, error: gone ? 'NOT_FOUND' : r.error };
  }
  const v = await withRestaurant(db, r.link.restaurantId, (tx) => loadClaimLetter(tx, r.link));
  return v ? { ok: true as const, view: v } : { ok: false as const, error: 'NOT_FOUND' };
}
async function answer(token: string, lines: { claimId: string; answer: 'agree' | 'check'; note?: string }[], now = new Date()) {
  const r = await resolveClaimLink(db, token, now, ENV);
  if (!r.ok) return r;
  return withRestaurant(db, r.link.restaurantId, (tx) => submitClaimAnswer(tx, r.link, { lines }, now));
}

beforeEach(async () => {
  await fresh();
  A = await seedStaffed('CA');
  B = await seedStaffed('CB');
  for (const t of [A, B]) {
    await db.update(restaurants).set({ settings: { features: { all: true } } as never }).where(eq(restaurants.id, t.restaurantId));
  }
});
afterAll(fresh);

describe('the lifetime follows the version', () => {
  it('c1 lives 72 hours and c2 14 days, and neither says so itself', () => {
    const now = new Date('2026-12-01T10:00:00Z');
    const base = { restaurantId: A.restaurantId, supplierId: A.supplierId, now };
    const c1 = signClaimToken(base, ENV);
    const c2 = signClaimToken({ ...base, letterId: A.invoiceId }, ENV);
    expect(c1.expiresAt.getTime() - now.getTime()).toBe(CLAIM_LINK_TTL_MS);
    expect(c2.expiresAt.getTime() - now.getTime()).toBe(CLAIM_LETTER_LINK_TTL_MS);
    expect([CLAIM_LINK_TTL_MS / DAY, CLAIM_LETTER_LINK_TTL_MS / DAY]).toEqual([3, 14]);
    const day4 = new Date(now.getTime() + 4 * DAY);
    expect(verifyClaimToken(c1.token, day4, ENV)).toEqual({ ok: false, error: 'EXPIRED' });
    expect(verifyClaimToken(c2.token, day4, ENV).ok).toBe(true);
    expect(verifyClaimToken(c2.token, c2.expiresAt, ENV)).toMatchObject({ ok: false, error: 'EXPIRED' });
  });
});

describe('the press', () => {
  it('opening writes nothing; the press writes the letter, its number, its snapshot and the claims in one go', async () => {
    const ids = [await claimFor(A), await claimFor(A, A.supplierId, '3.50')];
    const l = await open(A);
    expect(l.handoff!.replyUrl).toBe(`https://app.example/s/c/${l.handoff!.token}`);
    expect(await db.select().from(claimLetters)).toEqual([]);
    expect(await view(l.handoff!.token!)).toEqual(NOT_FOUND); // before the press
    expect(await answer(l.handoff!.token!, [{ claimId: ids[0]!, answer: 'agree' }])).toEqual(NOT_FOUND);

    const sent = await press(A, l);
    expect(sent).toMatchObject({ letterId: l.handoff!.letterId, seqNo: 1 });
    const row = (await letterRow(sent.letterId))!;
    expect(row).toMatchObject({ status: 'sent', channel: 'whatsapp', supplierId: A.supplierId, restaurantId: A.restaurantId, seqNo: 1 });
    expect(row.contentSnapshot).toMatchObject({ totalAgorot: 2050, text: 'message https://app.example/s/c/…', hasLink: true, sentBy: A.ownerUserId });
    expect((row.contentSnapshot!.lines as { claimId: string; amountAgorot: number }[]).map((x) => [x.claimId, x.amountAgorot]).sort()).toEqual(
      [[ids[0], 1700], [ids[1], 350]].sort(),
    );
    for (const id of ids) expect(await claimRow(id)).toMatchObject({ status: 'letter_sent', letterId: sent.letterId });
    const v = await view(l.handoff!.token!);
    expect(v.ok && v.view.lines.map((x) => x.claimId).sort()).toEqual([...ids].sort());
    expect(v.ok && v.view.totalAgorot).toBe(l.totalAgorot);
  });

  it('the same press twice is one letter and one answer', async () => {
    const id = await claimFor(A);
    const l = await open(A);
    const first = await press(A, l);
    expect(await press(A, l)).toEqual(first);
    expect(await db.select().from(claimLetters)).toHaveLength(1);
    const events = (await db.select().from(recoveryEvents).where(eq(recoveryEvents.claimId, id))).filter((e) => e.toStatus === 'letter_sent');
    expect(events).toHaveLength(1);
  });

  it('two presses of the same letter at once still make one letter; two letters take two numbers', async () => {
    await claimFor(A);
    const [s2] = await db.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ספק שני' }).returning();
    await claimFor(A, s2!.id, '5.00');
    const [l1, l2] = [await open(A), await open(A, s2!.id)];
    const out = await Promise.all([press(A, l1), press(A, l1), press(A, l2)]);
    expect(out[0]).toEqual(out[1]);
    expect(new Set(out.map((o) => o.seqNo))).toEqual(new Set([1, 2]));
    expect(await db.select().from(claimLetters)).toHaveLength(2);
  });

  it('a letter that changed since it was opened is refused: a new claim, or only a changed ₪', async () => {
    const id = await claimFor(A);
    const stale = await open(A);
    const late = await claimFor(A, A.supplierId, '4.00');
    await expect(press(A, stale)).rejects.toMatchObject({ code: 'CONFLICT' });
    const two = await open(A);
    await db.update(recoveryClaims).set({ amountAgorot: 1600 }).where(eq(recoveryClaims.id, id));
    await expect(press(A, two)).rejects.toMatchObject({ code: 'CONFLICT' });
    for (const c of [id, late]) expect(await claimRow(c)).toMatchObject({ status: 'claimed', letterId: null });
    expect(await db.select().from(claimLetters)).toEqual([]);
    expect(await view(two.handoff!.token!)).toEqual(NOT_FOUND);
  });

  it("another tenant's, another supplier's, a forged and an expired token are all refused and nothing moves", async () => {
    const id = await claimFor(A);
    await claimFor(B);
    const [s2] = await db.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ספק שני' }).returning();
    const l = await open(A);
    const foreign = (await open(B)).handoff!.token!;
    const mint = (o: object) => signClaimToken({ restaurantId: A.restaurantId, supplierId: A.supplierId, letterId: l.handoff!.letterId, ...o }, ENV).token;
    const bad = [
      foreign,
      mint({ supplierId: s2!.id }),
      mint({ letterId: null }), // a c1 names no letter
      mint({ now: new Date(Date.now() - 15 * DAY) }),
      `${l.handoff!.token!.slice(0, -1)}${l.handoff!.token!.endsWith('A') ? 'E' : 'A'}`,
      'not-a-token',
    ];
    for (const token of bad) await expect(press(A, l, { token }), token).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(press(A, l, { env: OFF })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await claimRow(id)).toMatchObject({ status: 'claimed', letterId: null });
    expect(await db.select().from(claimLetters)).toEqual([]);
  });

  it("an id that is already another tenant's letter is refused, and that letter is untouched", async () => {
    await claimFor(A);
    await claimFor(B);
    const sentB = await press(B, await open(B));
    const before = await letterRow(sentB.letterId);
    const l = await open(A);
    await expect(press(A, l, { token: null, letterId: sentB.letterId })).rejects.toMatchObject({ code: 'CONFLICT' });
    const token = signClaimToken({ restaurantId: A.restaurantId, supplierId: A.supplierId, letterId: sentB.letterId }, ENV).token;
    await expect(press(A, l, { token })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await view(token)).toEqual(NOT_FOUND);
    expect(await letterRow(sentB.letterId)).toEqual(before);
  });
});

describe('one link, one letter', () => {
  it('another letter of the same supplier is out of reach, to read and to answer', async () => {
    const c1 = await claimFor(A);
    const first = await open(A);
    await press(A, first);
    const c2 = await claimFor(A, A.supplierId, '9.00');
    const second = await open(A);
    await press(A, second);
    const v1 = await view(first.handoff!.token!);
    const v2 = await view(second.handoff!.token!);
    expect(v1.ok && v1.view.lines.map((l) => l.claimId)).toEqual([c1]);
    expect(v2.ok && v2.view.lines.map((l) => l.claimId)).toEqual([c2]);
    expect(await answer(first.handoff!.token!, [{ claimId: c2, answer: 'agree' }])).toEqual({ ok: false, error: 'INVALID_LINES' });
    expect((await claimRow(c2)).status).toBe('letter_sent');
  });

  it("a real letter's id signed for another tenant or another supplier is not found", async () => {
    await claimFor(A);
    const sent = await press(A, await open(A));
    const [s2] = await db.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ספק שני' }).returning();
    for (const who of [{ restaurantId: B.restaurantId, supplierId: B.supplierId }, { restaurantId: A.restaurantId, supplierId: s2!.id }]) {
      expect(await view(signClaimToken({ ...who, letterId: sent.letterId }, ENV).token)).toEqual(NOT_FOUND);
    }
  });

  it('the ₪ on the page are the ones of the letter, not of a claim that changed later', async () => {
    const id = await claimFor(A);
    const l = await open(A);
    await press(A, l);
    await db.update(recoveryClaims).set({ amountAgorot: 9900 }).where(eq(recoveryClaims.id, id));
    const v = await view(l.handoff!.token!);
    expect(v.ok && v.view.totalAgorot).toBe(1700);
  });

  it('each line of the page says its VAT basis, by the rule of the letter, and two bases are never one sum', async () => {
    const before = [await claimFor(A), await claimFor(A, A.supplierId, '3.50')];
    const vat = await claimFor(A, A.supplierId, '5.00');
    await db
      .update(discrepancies)
      .set({ type: 'VAT_MISMATCH' })
      .where(eq(discrepancies.id, (await claimRow(vat)).discrepancyId));
    const l = await open(A);
    await press(A, l);
    const v = await view(l.handoff!.token!);
    if (!v.ok) throw new Error('not found');
    const letterBasis = new Map([...l.beforePayment, ...l.forCredit].map((x) => [x.claimId, x.basis]));
    for (const line of v.view.lines) expect(line.basis).toBe(letterBasis.get(line.claimId));
    expect(before.map((id) => letterBasis.get(id))).toEqual(['excl', 'excl']);
    expect(v.view.totals).toEqual([
      { basis: 'excl', agorot: 2050 },
      { basis: 'vat', agorot: 500 },
    ]);
  });

  it('an answered line is not answered twice; the letter is answered when its last line is', async () => {
    const ids = [await claimFor(A), await claimFor(A, A.supplierId, '2.00')];
    const l = await open(A);
    const sent = await press(A, l);
    const token = l.handoff!.token!;
    expect(await answer(token, [{ claimId: ids[0]!, answer: 'agree' }])).toMatchObject({ ok: true, acknowledged: 1 });
    expect((await letterRow(sent.letterId))!.status).toBe('sent');
    expect(await answer(token, [{ claimId: ids[0]!, answer: 'check' }])).toEqual({ ok: false, error: 'ALREADY_ANSWERED' });
    expect(await answer(token, [{ claimId: ids[1]!, answer: 'check' }])).toMatchObject({ ok: true, checking: 1 });
    expect((await letterRow(sent.letterId))!.status).toBe('answered');
    expect([(await claimRow(ids[0]!)).status, (await claimRow(ids[1]!)).status]).toEqual(['acknowledged', 'disputed']);
  });

  it('expired is said of a letter that went out; the secret off says nothing at all', async () => {
    await claimFor(A);
    const l = await open(A);
    const day15 = new Date(Date.now() + 15 * DAY);
    expect(await view(l.handoff!.token!, day15)).toEqual(NOT_FOUND); // never sent
    await press(A, l);
    expect(await view(l.handoff!.token!, day15)).toEqual({ ok: false, error: 'EXPIRED' });
    expect(await view(l.handoff!.token!, new Date(), OFF)).toEqual(NOT_FOUND);
  });
});

describe('the way back', () => {
  it('closes the link for good; the same id never goes out again and the next press takes a fresh one', async () => {
    const id = await claimFor(A);
    const l = await open(A);
    const sent = await press(A, l);
    await unsendLetter(db, A.restaurantId, { claimIds: [id], actorId: A.ownerUserId });
    expect(await claimRow(id)).toMatchObject({ status: 'claimed', letterId: null, letterSentAt: null });
    expect(await letterRow(sent.letterId)).toMatchObject({ status: 'closed', version: 2 });
    expect(await view(l.handoff!.token!)).toEqual(NOT_FOUND);
    expect(await view(l.handoff!.token!, new Date(Date.now() + 15 * DAY))).toEqual(NOT_FOUND);
    expect(await answer(l.handoff!.token!, [{ claimId: id, answer: 'agree' }])).toEqual(NOT_FOUND);
    await expect(press(A, l)).rejects.toMatchObject({ code: 'CONFLICT' });
    const again = await open(A);
    expect(again.handoff!.letterId).not.toBe(sent.letterId);
    expect((await press(A, again)).seqNo).toBe(2);
    expect(await view(l.handoff!.token!)).toEqual(NOT_FOUND);
    expect((await view(again.handoff!.token!)).ok).toBe(true);
  });

  it('a letter goes back whole, inside ten minutes, and never after the supplier answered', async () => {
    const ids = [await claimFor(A), await claimFor(A, A.supplierId, '2.00')];
    const l = await open(A);
    await press(A, l);
    const back = (claimIds: string[], now = new Date()) => unsendLetter(db, A.restaurantId, { claimIds, actorId: A.ownerUserId, now });
    await expect(back([ids[0]!])).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(back(ids, new Date(Date.now() + 11 * 60_000))).rejects.toMatchObject({ code: 'CONFLICT' });
    const row = (await listClaims(db, A.restaurantId)).find((c) => c.id === ids[0])!;
    expect(row).toMatchObject({ letterId: l.handoff!.letterId, letterChannel: 'whatsapp' });
    expect(Date.parse(row.takeBackUntil!)).toBeGreaterThan(Date.now());
    expect((await listClaims(db, A.restaurantId, { now: new Date(Date.now() + 11 * 60_000) })).every((c) => c.takeBackUntil === null)).toBe(true);
    await answer(l.handoff!.token!, [{ claimId: ids[0]!, answer: 'agree' }]);
    await expect(back(ids)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await claimRow(ids[1]!)).letterId).toBe(l.handoff!.letterId);
  });

  it('a request that is opened again is out of its old letter', async () => {
    const id = await claimFor(A);
    const l = await open(A);
    await press(A, l);
    await transitionClaim(db, A.restaurantId, { claimId: id, to: 'written_off', note: 'x', actorId: A.ownerUserId });
    await transitionClaim(db, A.restaurantId, { claimId: id, to: 'claimed', actorId: A.ownerUserId });
    expect((await claimRow(id)).letterId).toBeNull();
    await transitionClaim(db, A.restaurantId, { claimId: id, to: 'letter_sent', actorId: A.ownerUserId });
    const v = await view(l.handoff!.token!);
    expect(v.ok && v.view.lines).toEqual([]);
  });
});

describe('the reply page is off', () => {
  it('no token and no url, and the press still records the letter under the prepared id', async () => {
    const id = await claimFor(A);
    const l = await open(A, A.supplierId, OFF);
    expect(l.handoff).toMatchObject({ token: null, replyUrl: null });
    const sent = await press(A, l, { env: OFF });
    expect(sent.letterId).toBe(l.handoff!.letterId);
    expect((await letterRow(sent.letterId))!.contentSnapshot).toMatchObject({ hasLink: false });
    expect((await claimRow(id)).letterId).toBe(sent.letterId);
    expect(await press(A, l, { env: OFF })).toEqual(sent);
    await db.update(restaurants).set({ settings: { features: { all: true, recovery: false } } as never }).where(eq(restaurants.id, B.restaurantId));
    await claimFor(B);
    expect((await open(B)).handoff!.token).toBeNull(); // the feature off, the secret on
  });
});

describe('the hand-off address', () => {
  it("is the supplier's own number and mail, or null; never another tenant's", async () => {
    await claimFor(A);
    await claimFor(B);
    await db.update(suppliers).set({ contactWhatsapp: '052-1110101', contactEmail: 'a@supplier.test' }).where(eq(suppliers.id, A.supplierId));
    await db.update(suppliers).set({ contactWhatsapp: null, contactEmail: 'nonsense' }).where(eq(suppliers.id, B.supplierId));
    expect((await open(A)).handoff).toMatchObject({ whatsapp: '972521110101', email: 'a@supplier.test' });
    expect((await open(B)).handoff).toMatchObject({ whatsapp: null, email: null });
  });
});

describe('reminders', () => {
  const week = 9 * DAY;
  async function lateLetter() {
    const id = await claimFor(A);
    const l = await open(A);
    const sent = await press(A, l, { at: new Date(Date.now() - week), token: null, env: ENV });
    await db.update(recoveryClaims).set({ letterSentAt: new Date(Date.now() - week) }).where(eq(recoveryClaims.id, id));
    return { id, sent };
  }

  it('the draft carries a fresh link to the same letter, and none while the page is off', async () => {
    const { id, sent } = await lateLetter();
    const d = await supplierReminderDraft(db, A.restaurantId, A.supplierId, new Date(), ENV);
    expect(d.claimIds).toEqual([id]);
    expect(d.replyUrls).toHaveLength(1);
    const token = d.replyUrls[0]!.split('/s/c/')[1]!;
    const t = verifyClaimToken(token, new Date(), ENV);
    expect(t.ok && t.claims.letterId).toBe(sent.letterId);
    const v = await view(token);
    expect(v.ok && v.view.lines.map((x) => x.claimId)).toEqual([id]);
    expect((await supplierReminderDraft(db, A.restaurantId, A.supplierId, new Date(), OFF)).replyUrls).toEqual([]);
  });

  it('the press is recorded once a day, moves no status and no ₪', async () => {
    const { id } = await lateLetter();
    const before = await claimRow(id);
    const go = (now = new Date()) => recordReminder(db, A.restaurantId, { supplierId: A.supplierId, claimIds: [id], channel: 'whatsapp', actorId: A.ownerUserId, now });
    expect((await go()).recorded).toBe(1);
    expect((await go()).recorded).toBe(0);
    expect((await go(new Date(Date.now() + 2 * DAY))).recorded).toBe(1);
    const after = await claimRow(id);
    expect(after).toMatchObject({ status: before.status, amountAgorot: before.amountAgorot, letterId: before.letterId });
    expect(after.lastReminderAt).not.toBeNull();
    expect((await supplierReminderDraft(db, A.restaurantId, A.supplierId, new Date(), ENV)).remindedAt).not.toBeNull();
  });

  it("recovery.recordReminder: another tenant's claim is NOT_FOUND, another supplier's a CONFLICT, staff are refused", async () => {
    const { id } = await lateLetter();
    await expect(as(B, 'owner').recovery.recordReminder({ supplierId: B.supplierId, claimIds: [id], channel: 'whatsapp' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(as(A, 'owner').recovery.recordReminder({ supplierId: B.supplierId, claimIds: [id], channel: 'whatsapp' })).rejects.toMatchObject({ code: 'CONFLICT' });
    for (const role of ['receiver', 'chef'] as const) {
      await expect(as(A, role).recovery.recordReminder({ supplierId: A.supplierId, claimIds: [id], channel: 'whatsapp' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(as(A, role).recovery.letters()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
    expect((await claimRow(id)).lastReminderAt).toBeNull();
    expect((await db.select().from(recoveryEvents).where(eq(recoveryEvents.claimId, id))).filter((e) => e.note?.startsWith('reminder'))).toEqual([]);
  });
});

describe('"נבדוק יחד" reaches a person', () => {
  it('is one task for the three finance roles, with the words; staff and the other tenant see none; a move ends it', async () => {
    const ids = [await claimFor(A), await claimFor(A, A.supplierId, '2.00')];
    const l = await open(A);
    await press(A, l);
    const find = async (t: Staffed, role: 'owner' | 'manager' | 'bookkeeper' | 'receiver' | 'chef') => {
      const r = await as(t, role).tasks.mine();
      expect(r.failed).toEqual([]);
      return r.tasks.filter((x) => x.type === 'supplier_disputed');
    };
    expect(await find(A, 'owner')).toEqual([]);
    await answer(l.handoff!.token!, ids.map((claimId) => ({ claimId, answer: 'check' as const, note: 'המחיר עודכן במחירון' })));
    for (const role of ['owner', 'manager', 'bookkeeper'] as const) {
      const tasks = await find(A, role);
      expect(tasks, role).toHaveLength(1);
      expect(tasks[0]).toMatchObject({ count: 2, ilsAgorot: null, scope: 'mine', deepLink: `/dashboard/recovery?doc=${A.supplierId}`, detail: { words: 'המחיר עודכן במחירון' } });
      expect(await find(B, role)).toEqual([]);
    }
    for (const role of ['receiver', 'chef'] as const) expect(await find(A, role)).toEqual([]);
    for (const claimId of ids) await transitionClaim(db, A.restaurantId, { claimId, to: 'acknowledged', actorId: A.ownerUserId });
    expect(await find(A, 'owner')).toEqual([]);
  });

  it('"מאשרים" makes no task and waits for the credit note', async () => {
    const id = await claimFor(A);
    const l = await open(A);
    await press(A, l);
    await answer(l.handoff!.token!, [{ claimId: id, answer: 'agree' }]);
    expect((await claimRow(id)).status).toBe('acknowledged');
    expect((await as(A, 'owner').tasks.mine()).tasks.some((x) => x.type === 'supplier_disputed')).toBe(false);
  });
});

describe('"מאשרים" is seen in the bell, under "מה קרה"', () => {
  const ROLES = ['owner', 'manager', 'bookkeeper'] as const;
  type Row = { title: string; detail: string | null; metadata: Record<string, unknown>; actorId: string | null; entityType: string | null; entityId: string | null };
  const written = async (t: Staffed) =>
    (await db.select().from(activityEvents).where(eq(activityEvents.restaurantId, t.restaurantId))).filter((r) => r.metadata.kind === SUPPLIER_AGREED) as unknown as Row[];
  const shown = async (t: Staffed, role: (typeof ROLES)[number] | 'receiver' | 'chef', limit = 50) =>
    (await as(t, role).activity.feed({ limit })).filter((r) => r.metadata.kind === SUPPLIER_AGREED);
  /** A letter that went out with one line for each sum. */
  async function letterOf(t: Staffed, ...sums: string[]) {
    const ids: string[] = [];
    for (const s of sums) ids.push(await claimFor(t, t.supplierId, s));
    const l = await open(t);
    return { ids, token: l.handoff!.token!, sent: await press(t, l) };
  }
  const agree = (ids: string[]) => ids.map((claimId) => ({ claimId, answer: 'agree' as const }));

  it('one row for an answer: who, how many lines, their sum on its VAT basis, and no ₪ in the words', async () => {
    await db.update(suppliers).set({ name: 'קצביית הכרם', nameEn: 'HaKerem Butchery' }).where(eq(suppliers.id, A.supplierId));
    const { ids, token, sent } = await letterOf(A, '17.00', '2.50');
    expect(await written(A)).toEqual([]);
    expect(await answer(token, agree(ids))).toMatchObject({ ok: true, acknowledged: 2 });
    const rows = await written(A);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorId: null, detail: null, entityType: 'claim_letter', entityId: sent.letterId });
    expect(rows[0]!.metadata).toEqual({
      v: 2,
      kind: SUPPLIER_AGREED,
      supplierId: A.supplierId,
      supplierName: 'קצביית הכרם',
      supplierNameEn: 'HaKerem Butchery',
      letterId: sent.letterId,
      count: 2,
      amountAgorot: 1950,
      basis: 'excl',
    });
    expect(rows[0]!.title).not.toMatch(/₪|ש["״]ח|\d/);
  });

  it('the roles that see the credits get it; a receiver, a chef and the other tenant never do, and their page of the feed stays full', async () => {
    await db.delete(activityEvents).where(eq(activityEvents.restaurantId, A.restaurantId)); // the seed's own marker row
    await db.insert(activityEvents).values(
      [1, 2, 3].map((n) => ({ restaurantId: A.restaurantId, eventType: 'sync_completed' as const, title: `older ${n}`, createdAt: new Date(Date.now() - n * DAY) })),
    );
    const { ids, token } = await letterOf(A, '17.00');
    await answer(token, agree(ids));
    for (const role of ROLES) {
      expect(await shown(A, role), role).toHaveLength(1);
      expect(await shown(B, role), role).toEqual([]);
    }
    for (const role of ['receiver', 'chef'] as const) {
      const page = await as(A, role).activity.feed({ limit: 2 });
      expect(page.map((r) => r.title), role).toEqual(['older 1', 'older 2']);
      expect(JSON.stringify(await as(A, role).activity.feed({ limit: 50 })), role).not.toContain(A.supplierId);
    }
  });

  it('the same answer again, or twice at the same moment, writes no second row; the next answer to the letter is a row of its own', async () => {
    const { ids, token } = await letterOf(A, '17.00', '2.00');
    const both = await Promise.all([answer(token, agree([ids[0]!])), answer(token, agree([ids[0]!]))]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(await answer(token, agree([ids[0]!]))).toEqual({ ok: false, error: 'ALREADY_ANSWERED' });
    expect((await written(A)).map((r) => r.metadata.amountAgorot)).toEqual([1700]);
    await answer(token, agree([ids[1]!]));
    expect((await written(A)).map((r) => r.metadata.amountAgorot).sort()).toEqual([1700, 200]);
  });

  it('"נבדוק יחד" is the task and no row; of a mixed answer the row tells only what was agreed', async () => {
    const first = await letterOf(A, '17.00');
    await answer(first.token, [{ claimId: first.ids[0]!, answer: 'check' }]);
    expect(await written(A)).toEqual([]);
    const { ids, token } = await letterOf(A, '4.00', '5.00');
    await answer(token, [
      { claimId: ids[0]!, answer: 'agree', note: 'נשלח זיכוי של ₪4' },
      { claimId: ids[1]!, answer: 'check', note: 'נבדוק את המחיר' },
    ]);
    const rows = await written(A);
    expect(rows.map((r) => [r.metadata.count, r.metadata.amountAgorot])).toEqual([[1, 400]]);
    expect(JSON.stringify(rows)).not.toMatch(/נשלח|נבדוק|₪/); // the supplier's own words stay on the desk
  });

  it('the sum is what the page asked for, less what was credited since; two VAT bases are never one sum', async () => {
    const { ids, token } = await letterOf(A, '17.00');
    await db.update(recoveryClaims).set({ amountAgorot: 9900, creditedAgorot: 500 }).where(eq(recoveryClaims.id, ids[0]!));
    const v = await view(token);
    await answer(token, agree(ids));
    expect((await written(A))[0]!.metadata.amountAgorot).toBe(v.ok ? v.view.totalAgorot : null);
    expect((await written(A))[0]!.metadata.amountAgorot).toBe(1200);

    const two = [await claimFor(B), await claimFor(B, B.supplierId, '5.00')];
    await db.update(discrepancies).set({ type: 'VAT_MISMATCH' }).where(eq(discrepancies.id, (await claimRow(two[1]!)).discrepancyId));
    const l = await open(B);
    await press(B, l);
    await answer(l.handoff!.token!, agree(two));
    const [row] = await written(B);
    expect(row!.metadata).toMatchObject({ count: 2 });
    expect(Object.keys(row!.metadata)).not.toContain('amountAgorot');
    expect(Object.keys(row!.metadata)).not.toContain('basis');
  });

  it('a row that cannot be written never takes the answer with it', async () => {
    const { ids, token, sent } = await letterOf(A, '17.00');
    const r = await resolveClaimLink(db, token, new Date(), ENV);
    if (!r.ok) throw new Error(r.error);
    // The refusing trigger lives and dies inside the answer's own transaction.
    const out = await withRestaurant(db, A.restaurantId, async (tx) => {
      await tx.execute(sql`CREATE FUNCTION pg_temp.no_room() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no room'; END $$`);
      await tx.execute(sql`CREATE TRIGGER zz_no_room BEFORE INSERT ON activity_events FOR EACH ROW EXECUTE FUNCTION pg_temp.no_room()`);
      const said = await submitClaimAnswer(tx, r.link, { lines: agree(ids) });
      await tx.execute(sql`DROP TRIGGER zz_no_room ON activity_events`);
      return said;
    });
    expect(out).toEqual({ ok: true, acknowledged: 1, checking: 0 });
    expect(await claimRow(ids[0]!)).toMatchObject({ status: 'acknowledged' });
    expect(await letterRow(sent.letterId)).toMatchObject({ status: 'answered' });
    expect(await written(A)).toEqual([]);
  });
});

/* ── Warden pass: the same guarantees under the RLS app role, in races, and against ids a client makes up ── */

describe('under the RLS app role (restomatch_app)', () => {
  let appDb: Database;
  beforeAll(async () => {
    await applyCoreTenantRls(testDbUrl());
    await applyAuditImmutableRls(testDbUrl());
    await applyAuthCredentialTables(testDbUrl());
    appDb = createDb(await ensureRlsAppRole(testDbUrl()));
  });
  const callerOf = (t: Staffed) => appRouter.createCaller({ db: appDb, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role: 'owner' } });
  const inApp = <T>(t: Staffed, fn: (tx: Database) => Promise<T>) => withRestaurant(appDb, t.restaurantId, fn);
  const pressApp = (t: Staffed, l: Opened, over: Partial<Parameters<typeof sendLetter>[2]> = {}) =>
    inApp(t, (tx) =>
      sendLetter(tx, t.restaurantId, { supplierId: l.supplierId!, claimIds: l.claimIds, channel: 'whatsapp', token: l.handoff!.token, fingerprint: l.handoff!.fingerprint, actorId: t.ownerUserId, env: ENV, ...over }),
    );
  const refusal = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return { code: (e as { code?: string }).code, message: (e as Error).message };
    }
    throw new Error('expected a refusal');
  };

  it('press, page, answer and take-back work, and the other tenant sees and moves none of it', async () => {
    const id = await claimFor(A);
    const l = await open(A);
    const sent = await pressApp(A, l);
    const r = await resolveClaimLink(db, l.handoff!.token!, new Date(), ENV);
    if (!r.ok) throw new Error(r.error);
    expect((await inApp(A, (tx) => loadClaimLetter(tx, r.link)))!.lines.map((x) => x.claimId)).toEqual([id]);
    // The same genuine link inside the wrong tenant's transaction reaches nothing, and answers nothing.
    expect(await inApp(B, (tx) => loadClaimLetter(tx, r.link))).toBeNull();
    expect(await inApp(B, (tx) => letterIsOut(tx, r.link))).toBe(false);
    expect(await inApp(B, (tx) => submitClaimAnswer(tx, r.link, { lines: [{ claimId: id, answer: 'agree' }] }))).toEqual({ ok: false, error: 'NOT_FOUND' });
    expect(await inApp(B, (tx) => tx.select({ id: claimLetters.id }).from(claimLetters))).toEqual([]);
    expect(await inApp(B, (tx) => tx.update(claimLetters).set({ status: 'closed' }).where(eq(claimLetters.id, sent.letterId)).returning({ id: claimLetters.id }))).toEqual([]);
    await inApp(A, (tx) => unsendLetter(tx, A.restaurantId, { claimIds: [id], actorId: A.ownerUserId }));
    expect(await letterRow(sent.letterId)).toMatchObject({ status: 'closed' });
    const again = await open(A);
    await pressApp(A, again);
    const r2 = await resolveClaimLink(db, again.handoff!.token!, new Date(), ENV);
    if (!r2.ok) throw new Error(r2.error);
    expect(await inApp(A, (tx) => submitClaimAnswer(tx, r2.link, { lines: [{ claimId: id, answer: 'check' }] }))).toMatchObject({ ok: true, checking: 1 });
  });

  it('the row of an agreed answer is written by the app role inside its tenant, and the other tenant reads none', async () => {
    const id = await claimFor(A);
    const l = await open(A);
    await pressApp(A, l);
    const r = await resolveClaimLink(db, l.handoff!.token!, new Date(), ENV);
    if (!r.ok) throw new Error(r.error);
    expect(await inApp(A, (tx) => submitClaimAnswer(tx, r.link, { lines: [{ claimId: id, answer: 'agree' }] }))).toMatchObject({ ok: true, acknowledged: 1 });
    const kinds = async (t: Staffed) => (await callerOf(t).activity.feed({ limit: 50 })).filter((x) => x.metadata.kind === SUPPLIER_AGREED);
    expect((await kinds(A)).map((x) => x.metadata.supplierId)).toEqual([A.supplierId]);
    expect(await kinds(B)).toEqual([]);
  });

  it("a letter id taken by a row RLS hides is the usual refusal, with the same words as a changed letter; that row is untouched", async () => {
    const id = await claimFor(A);
    await claimFor(B);
    const sentB = await pressApp(B, await open(B));
    const before = await letterRow(sentB.letterId);
    const l = await open(A);
    const taken = await refusal(pressApp(A, l, { token: null, letterId: sentB.letterId }));
    const stale = await refusal(pressApp(A, l, { fingerprint: '0'.repeat(64) }));
    expect(taken).toEqual(stale);
    expect(taken.code).toBe('CONFLICT');
    expect(await letterRow(sentB.letterId)).toEqual(before);
    expect(await claimRow(id)).toMatchObject({ status: 'claimed', letterId: null });
  });

  it("another tenant's claim or supplier id answers exactly as an id that does not exist, in every new call", async () => {
    await claimFor(A);
    const idB = await claimFor(B);
    const sentB = await press(B, await open(B));
    const ghost = '00000000-0000-4000-8000-000000000001';
    const a = callerOf(A).recovery;
    const calls: Array<(claimId: string, supplierId: string) => Promise<unknown>> = [
      (c) => a.sendLetter({ supplierId: A.supplierId, claimIds: [c], channel: 'print' }),
      (_, s) => a.sendLetter({ supplierId: s, claimIds: [ghost], channel: 'print' }),
      (c) => a.unsendLetter({ claimIds: [c] }),
      (c) => a.recordReminder({ supplierId: A.supplierId, claimIds: [c], channel: 'email' }),
      (_, s) => a.reminderDraft({ supplierId: s }),
    ];
    for (const [i, call] of calls.entries()) {
      const foreign = await refusal(call(idB, B.supplierId));
      expect(foreign, `call ${i}`).toEqual(await refusal(call(ghost, ghost)));
      expect(foreign.code, `call ${i}`).toBe('NOT_FOUND');
    }
    expect(await a.letters({ supplierId: B.supplierId })).toEqual([]);
    expect(await claimRow(idB)).toMatchObject({ status: 'letter_sent', letterId: sentB.letterId, lastReminderAt: null });
    expect(await letterRow(sentB.letterId)).toMatchObject({ status: 'sent', version: 1 });
  });
});

describe('the token, byte by byte', () => {
  it('a change in any byte of the payload or the signature, or the other version on the same bytes, is not found', async () => {
    await claimFor(A);
    const l = await open(A);
    await press(A, l);
    const [v, p, s] = l.handoff!.token!.split('.') as [string, string, string];
    const flip = (part: string, i: number) => {
      const b = Buffer.from(part, 'base64url');
      b[i] = b[i]! ^ 1;
      return b.toString('base64url');
    };
    expect((await view(l.handoff!.token!)).ok).toBe(true);
    for (let i = 0; i < 52; i++) expect(verifyClaimToken([v, flip(p, i), s].join('.'), new Date(), ENV), `payload ${i}`).toEqual(NOT_FOUND);
    for (let i = 0; i < 32; i++) expect(verifyClaimToken([v, p, flip(s, i)].join('.'), new Date(), ENV), `signature ${i}`).toEqual(NOT_FOUND);
    const c1 = signClaimToken({ restaurantId: A.restaurantId, supplierId: A.supplierId }, ENV).token.split('.');
    for (const t of [`c1.${p}.${s}`, `c2.${c1[1]}.${c1[2]}`, `c1.${Buffer.from(p, 'base64url').subarray(0, 36).toString('base64url')}.${s}`]) {
      expect(verifyClaimToken(t, new Date(), ENV)).toEqual(NOT_FOUND);
    }
    expect(verifyClaimToken(l.handoff!.token!, new Date(), { CLAIM_PORTAL_SECRET: 't'.repeat(31) } as never)).toEqual(NOT_FOUND);
  });
});

describe('at the same moment', () => {
  it('two screens with their own draft of the same letter: one goes out, the other is refused and its link opens nothing', async () => {
    const id = await claimFor(A);
    const [l1, l2] = [await open(A), await open(A)];
    const out = await Promise.allSettled([press(A, l1), press(A, l2)]);
    expect(out.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((out.find((o) => o.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'CONFLICT' });
    const [won, lost] = out[0]!.status === 'fulfilled' ? [l1, l2] : [l2, l1];
    expect((await claimRow(id)).letterId).toBe(won.handoff!.letterId);
    expect(await db.select().from(claimLetters)).toHaveLength(1);
    expect(await view(lost.handoff!.token!)).toEqual(NOT_FOUND);
  });

  it('an answer against a take-back: exactly one of them holds, and the letter and its claims agree', async () => {
    const ids = [await claimFor(A), await claimFor(A, A.supplierId, '2.00'), await claimFor(A, A.supplierId, '3.00')];
    for (let round = 0; round < 12; round++) {
      await db.update(recoveryClaims).set({ status: 'claimed', letterSentAt: null, letterId: null, acknowledgedAt: null }).where(eq(recoveryClaims.restaurantId, A.restaurantId));
      const l = await open(A);
      const sent = await press(A, l);
      const lines = [...ids].reverse().map((claimId) => ({ claimId, answer: 'agree' as const }));
      const [back, said] = await Promise.allSettled([
        db.transaction((tx) => unsendLetter(tx as never, A.restaurantId, { claimIds: ids, actorId: A.ownerUserId })),
        answer(l.handoff!.token!, lines),
      ]);
      const wentBack = back.status === 'fulfilled';
      const answered = said.status === 'fulfilled' && said.value.ok;
      expect(wentBack, `round ${round}`).toBe(!answered);
      expect((await letterRow(sent.letterId))!.status).toBe(wentBack ? 'closed' : 'answered');
      for (const id of ids) {
        expect(await claimRow(id)).toMatchObject(wentBack ? { status: 'claimed', letterId: null } : { status: 'acknowledged', letterId: sent.letterId });
      }
      if (wentBack) expect(await view(l.handoff!.token!)).toEqual(NOT_FOUND);
    }
  });

  it('the same answer twice is one answer; two reminders are one reminder', async () => {
    const id = await claimFor(A);
    const l = await open(A);
    await press(A, l);
    const go = () => db.transaction((tx) => recordReminder(tx as never, A.restaurantId, { supplierId: A.supplierId, claimIds: [id], channel: 'email', actorId: A.ownerUserId }));
    expect((await Promise.all([go(), go()])).map((r) => r.recorded).sort()).toEqual([0, 1]);
    const line = [{ claimId: id, answer: 'check' as const }];
    const both = await Promise.all([answer(l.handoff!.token!, line), answer(l.handoff!.token!, line)]);
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.find((r) => !r.ok)).toEqual({ ok: false, error: 'ALREADY_ANSWERED' });
  });
});

describe('a recorded letter id', () => {
  it('is a repeat only for the same supplier and the same lines; anything else under it is refused', async () => {
    const id = await claimFor(A);
    const l = await open(A);
    await press(A, l);
    const [s2] = await db.insert(suppliers).values({ restaurantId: A.restaurantId, name: 'ספק שני' }).returning();
    const other = await claimFor(A, s2!.id, '5.00');
    await expect(press(A, l, { claimIds: [id, other] })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(press(A, l, { claimIds: [other] })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(press(A, l, { token: null, supplierId: s2!.id, claimIds: [other] })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await claimRow(other)).toMatchObject({ status: 'claimed', letterId: null });
  });
});

describe("the supplier's words and the roles without ₪", () => {
  it('receiver and chef get no queue summary, no letters, no press and no answers, even when the words name a ₪', async () => {
    const id = await claimFor(A);
    const l = await open(A);
    await press(A, l);
    const words = 'זיכוי של ₪1,234.56 <img src=x onerror=alert(1)>';
    await answer(l.handoff!.token!, [{ claimId: id, answer: 'check', note: words }]);
    for (const role of ['receiver', 'chef'] as const) {
      const c = as(A, role);
      await expect(c.approvals.queueSummary()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.recovery.supplierAnswers({ supplierId: A.supplierId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.recovery.reminderDraft({ supplierId: A.supplierId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.recovery.sendLetter({ supplierId: A.supplierId, claimIds: [id], channel: 'print' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(c.recovery.unsendLetter({ claimIds: [id] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(JSON.stringify(await c.tasks.mine())).not.toContain('1,234.56');
    }
    // Finance sees the words as typed (the screen escapes them); the other tenant's summary holds nothing.
    expect((await as(A, 'owner').approvals.queueSummary()).supplierChecks).toMatchObject({ count: 1, suppliers: 1, supplierId: A.supplierId, words });
    expect((await as(B, 'owner').approvals.queueSummary()).supplierChecks).toBeNull();
  });
});

describe('what the security review found', () => {
  it('a letter that was answered is never taken back, even when its line returns to letter_sent days later', async () => {
    const id = await claimFor(A);
    const l = await open(A);
    const sent = await press(A, l, { at: new Date(Date.now() - 5 * DAY), token: null });
    await db.update(claimLetters).set({ status: 'answered' }).where(eq(claimLetters.id, sent.letterId));
    await db.update(recoveryClaims).set({ status: 'disputed' }).where(eq(recoveryClaims.id, id));
    const back = () => db.transaction((tx) => unsendLetter(tx as never, A.restaurantId, { claimIds: [id], actorId: A.ownerUserId }));
    await transitionClaim(db, A.restaurantId, { claimId: id, to: 'letter_sent', actorId: A.ownerUserId, note: 'again' });
    expect((await listClaims(db, A.restaurantId)).find((c) => c.id === id)).toMatchObject({ status: 'letter_sent', takeBackUntil: null });
    await expect(back()).rejects.toMatchObject({ code: 'CONFLICT' });
    // Not answered, and only old: the letter's own hour decides, not the claim's new stamp.
    await db.update(claimLetters).set({ status: 'sent' }).where(eq(claimLetters.id, sent.letterId));
    expect((await listClaims(db, A.restaurantId)).find((c) => c.id === id)!.takeBackUntil).toBeNull();
    await expect(back()).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await letterRow(sent.letterId))!.status).toBe('sent');
  });

  it('two people who answer different lines at once close the letter between them', async () => {
    const ids = [await claimFor(A), await claimFor(A, A.supplierId, '2.00')];
    for (let round = 0; round < 8; round++) {
      await db.update(recoveryClaims).set({ status: 'claimed', letterSentAt: null, letterId: null, acknowledgedAt: null }).where(eq(recoveryClaims.restaurantId, A.restaurantId));
      const l = await open(A);
      const sent = await press(A, l);
      const both = await Promise.all(ids.map((claimId) => answer(l.handoff!.token!, [{ claimId, answer: 'agree' }])));
      expect(both.every((r) => r.ok), `round ${round}`).toBe(true);
      expect((await letterRow(sent.letterId))!.status, `round ${round}`).toBe('answered');
    }
  });

  it('a letter longer than the page can show goes out without a link, in the letter and in its reminder', async () => {
    const id = await claimFor(A);
    const [src] = await db.select().from(recoveryClaims).where(eq(recoveryClaims.id, id));
    const ds = await db
      .insert(discrepancies)
      .values(Array.from({ length: 200 }, () => ({ matchRunId: A.matchRunId, restaurantId: A.restaurantId, invoiceLineId: A.invoiceLineId, productId: A.productId, type: 'PRICE_HIGHER' as const, severity: 'block' as const, deltaAmount: '0.01', resolutionStatus: 'accepted' as const, resolvedAt: new Date() })))
      .returning({ id: discrepancies.id });
    await materializeClaims(db, { restaurantId: A.restaurantId, discrepancyIds: ds.map((d) => d.id), actorId: A.ownerUserId });
    expect(src).toBeTruthy();
    const l = await open(A);
    expect(l.claimIds).toHaveLength(201);
    expect(l.handoff).toMatchObject({ token: null, replyUrl: null });
    const sent = await press(A, l, { at: new Date(Date.now() - 9 * DAY) });
    expect((await letterRow(sent.letterId))!.contentSnapshot).toMatchObject({ hasLink: false });
    expect((await supplierReminderDraft(db, A.restaurantId, A.supplierId, new Date(), ENV)).replyUrls).toEqual([]);
  });

  it('with the feature off an expired link is not found, as a live one is', async () => {
    await claimFor(A);
    const l = await open(A);
    await press(A, l);
    const late = new Date(Date.now() + 15 * DAY);
    expect(await resolveClaimLink(db, l.handoff!.token!, late, ENV)).toMatchObject({ ok: false, error: 'EXPIRED' });
    await db.update(restaurants).set({ settings: { features: { all: true, recovery: false } } as never }).where(eq(restaurants.id, A.restaurantId));
    expect(await resolveClaimLink(db, l.handoff!.token!, late, ENV)).toEqual(NOT_FOUND);
  });

  it('a prepared letter must say what it showed, and a repeat with another ₪ is not a repeat', async () => {
    const id = await claimFor(A);
    const l = await open(A);
    await expect(
      as(A, 'owner').recovery.sendLetter({ supplierId: A.supplierId, claimIds: [id], channel: 'print', letterId: l.handoff!.letterId }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await press(A, l);
    await expect(press(A, l, { fingerprint: '0'.repeat(64) })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('the stored record holds no usable link', async () => {
    await claimFor(A);
    const l = await open(A);
    const sent = await press(A, l);
    expect(JSON.stringify(await letterRow(sent.letterId))).not.toContain(l.handoff!.token!);
  });

  it('an answer that waited on a take-back is told "not found"', async () => {
    const id = await claimFor(A);
    const l = await open(A);
    await press(A, l);
    let said: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await unsendLetter(tx as never, A.restaurantId, { claimIds: [id], actorId: A.ownerUserId });
      said = answer(l.handoff!.token!, [{ claimId: id, answer: 'agree' }]);
      await new Promise((r) => setTimeout(r, 300));
    });
    expect(await said).toEqual(NOT_FOUND);
  });
});
