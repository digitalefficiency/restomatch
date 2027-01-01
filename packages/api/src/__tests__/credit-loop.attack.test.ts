/**
 * The credit, end to end: the letter that goes out in one press, its link, the way back, the
 * reminder and the supplier's "נבדוק יחד". Add-only. Every case asks one of two things: can a link
 * open anything but the one letter it was sent in, and can a press move a claim it did not show?
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { claimLetters, discrepancies, eq, recoveryClaims, recoveryEvents, restaurants, suppliers, withRestaurant } from '@restomatch/db';
import { letterIsOut, loadClaimLetter, resolveClaimLink, submitClaimAnswer } from '../claimPortal/service';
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
    expect(row.contentSnapshot).toMatchObject({ totalAgorot: 2050, text: `message ${l.handoff!.replyUrl}`, hasLink: true, sentBy: A.ownerUserId });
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
