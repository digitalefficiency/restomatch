/**
 * DS3-09 · the two reads the credits and export screens added: what a supplier answered through the
 * letter's link page, and what is inside the export file by status. The wrong restaurant, the wrong
 * role, and the same figures as the procedures they stand beside.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, eq, inArray, invoices, recoveryClaims, recoveryEvents, restaurants, testDbUrl } from '@restomatch/db';
import { appRouter } from '../index';
import type { AppContext, Session } from '../context';
import { submitClaimAnswer } from '../claimPortal/service';
import { ANSWER_PREFIX, parseAnswerNote } from '../recovery/answers';
import { resetDb, seedTenant, type Tenant } from './fixtures';

const db = createDb(testDbUrl());
const PERIOD = { from: '2000-01-01', to: '2100-12-31' };
const SENT = new Date('2026-10-20T08:00:00.000Z');
const ANSWERED = new Date('2026-10-21T09:40:00.000Z');
let A: Tenant;
let B: Tenant;
const claimOf = new Map<Tenant, string>();

const callerFor = (t: Tenant, role: Session['role'] = 'owner') =>
  appRouter.createCaller({ db, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } } as AppContext);

beforeAll(async () => {
  await resetDb(db);
  A = await seedTenant(db, 'DA');
  B = await seedTenant(db, 'DB');
  for (const t of [A, B]) {
    await db.update(restaurants).set({ settings: { features: { all: true } } as never }).where(eq(restaurants.id, t.restaurantId));
    const [c] = await db
      .insert(recoveryClaims)
      .values({
        restaurantId: t.restaurantId,
        discrepancyId: t.discrepancyId,
        supplierId: t.supplierId,
        invoiceId: t.invoiceId,
        amountAgorot: 10_000,
        status: 'letter_sent',
        letterSentAt: SENT,
      })
      .returning({ id: recoveryClaims.id });
    claimOf.set(t, c!.id);
  }
  // Only B's supplier answered.
  const link = { restaurantId: B.restaurantId, supplierId: B.supplierId, issuedAt: new Date(SENT.getTime() + 1000), expiresAt: new Date('2026-12-01T00:00:00Z') };
  const res = await submitClaimAnswer(
    db,
    link as never,
    { lines: [{ claimId: claimOf.get(B)!, answer: 'agree', note: 'נבדק · מאושר' }], creditNoteNumber: 'CN-77', note: 'תודה' },
    ANSWERED,
  );
  expect(res).toMatchObject({ ok: true, acknowledged: 1 });
});

afterAll(async () => {
  const ids = [A, B].map((t) => t.restaurantId);
  await db.delete(recoveryEvents).where(inArray(recoveryEvents.restaurantId, ids));
  await db.delete(recoveryClaims).where(inArray(recoveryClaims.restaurantId, ids));
  await resetDb(db);
});

describe('recovery.supplierAnswers', () => {
  it('reads back what the supplier wrote on the link page, part by part', async () => {
    const answers = await callerFor(B, 'bookkeeper').recovery.supplierAnswers({ supplierId: B.supplierId });
    expect(answers).toEqual([
      {
        answeredAt: ANSWERED.toISOString(),
        creditNoteNumber: 'CN-77',
        note: 'תודה',
        lines: [{ claimId: claimOf.get(B), invoiceNumber: B.invoiceNumber, answer: 'agree', note: 'נבדק · מאושר' }],
      },
    ]);
  });

  it('the wrong restaurant: another restaurant gets nothing for that supplier', async () => {
    expect(await callerFor(A).recovery.supplierAnswers({ supplierId: B.supplierId })).toEqual([]);
    expect(await callerFor(A).recovery.supplierAnswers({ supplierId: A.supplierId })).toEqual([]);
  });

  it('a note a person wrote is never read as the supplier’s', async () => {
    const [e] = await db
      .insert(recoveryEvents)
      .values({
        restaurantId: A.restaurantId,
        claimId: claimOf.get(A)!,
        fromStatus: 'letter_sent',
        toStatus: 'acknowledged',
        actorId: A.ownerUserId,
        note: `${ANSWER_PREFIX}מאשרים`,
      })
      .returning({ id: recoveryEvents.id });
    expect(await callerFor(A).recovery.supplierAnswers({ supplierId: A.supplierId })).toEqual([]);
    await db.delete(recoveryEvents).where(eq(recoveryEvents.id, e!.id));
  });

  it.each(['receiver', 'chef'] as const)('the wrong role: %s is refused', async (role) => {
    await expect(callerFor(B, role).recovery.supplierAnswers({ supplierId: B.supplierId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('parses every shape the link page writes, and nothing else', () => {
    expect(parseAnswerNote(`${ANSWER_PREFIX}נבדוק יחד`)).toEqual({ answer: 'check', note: null, creditNoteNumber: null, generalNote: null });
    expect(parseAnswerNote(`${ANSWER_PREFIX}מאשרים · מס׳ חשבונית זיכוי: 12 · הערה כללית: א · ב`)).toEqual({
      answer: 'agree',
      note: null,
      creditNoteNumber: '12',
      generalNote: 'א · ב',
    });
    expect(parseAnswerNote('קוזז בחשבונית 12')).toBeNull();
    expect(parseAnswerNote(null)).toBeNull();
  });
});

describe('exports.contents', () => {
  it('adds up to exports.summary, and its first rows are the file’s first rows', async () => {
    const caller = callerFor(A, 'bookkeeper');
    const [contents, summary, csv] = await Promise.all([
      caller.exports.contents(PERIOD),
      caller.exports.summary(PERIOD),
      caller.exports.invoicesCsv(PERIOD),
    ]);
    expect(contents.byStatus.reduce((s, x) => s + x.count, 0)).toBe(summary.invoiceCount);
    expect(contents.byStatus.reduce((s, x) => s + x.totalInclVatAgorot, 0)).toBe(Math.round(Number(summary.totalInclVat) * 100));
    expect(contents.byStatus.every((s) => s.count > 0)).toBe(true);
    const lines = csv.content.replace(/^\uFEFF/, '').trim().split(/\r?\n/).slice(1);
    expect(contents.firstRows).toHaveLength(Math.min(5, csv.rowCount));
    contents.firstRows.forEach((r, i) => {
      expect(lines[i]).toContain(r.invoiceNumber!);
      expect(lines[i]).toContain(r.date!);
      expect(lines[i]).toContain((r.inclVatAgorot! / 100).toFixed(2));
      expect(lines[i]).toContain(r.status);
    });
  });

  it('a row with no total counts, adds ₪0 and says so', async () => {
    const [before] = await db.select().from(invoices).where(eq(invoices.id, A.invoiceId));
    await db.update(invoices).set({ totalInclVat: null }).where(eq(invoices.id, A.invoiceId));
    const c = await callerFor(A).exports.contents(PERIOD);
    expect(c.byStatus).toEqual([{ status: before!.status, count: 1, totalInclVatAgorot: 0 }]);
    expect(c.firstRows[0]!.inclVatAgorot).toBeNull();
    await db.update(invoices).set({ totalInclVat: before!.totalInclVat }).where(eq(invoices.id, A.invoiceId));
  });

  it('the wrong restaurant: no invoice or supplier of another restaurant', async () => {
    const text = JSON.stringify(await callerFor(A).exports.contents(PERIOD));
    expect(text).toContain(A.invoiceNumber);
    expect(text).not.toContain(B.invoiceNumber);
    expect(text).not.toContain(B.supplierName);
  });

  it.each(['manager', 'receiver', 'chef'] as const)('the wrong role: %s is refused', async (role) => {
    await expect(callerFor(A, role).exports.contents(PERIOD)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
