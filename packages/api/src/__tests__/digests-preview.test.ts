import { beforeAll, describe, expect, it } from 'vitest';
import { auditLog, discrepancies, eq, notificationsOutbox, restaurants, type Database, type RestaurantSettings } from '@restomatch/db';
import { addGap, addInvoice, type Desk } from './approvals-desk.fixtures';
import { areaDbs, callerOn, seedTwo } from './invoice-area.fixtures';

/** AU-12 criterion 7–8 · the preview: each role its own message, the owner any, nothing sent or written. */
let ownerDb: Database;
let appDb: Database;
let A: Desk;
let B: Desk;

beforeAll(async () => {
  ({ ownerDb, appDb } = await areaDbs());
  ({ A, B } = await seedTwo(ownerDb, 'prev'));
  const a = await addInvoice(ownerDb, A, 'MINE');
  const id = await addGap(ownerDb, A, a.matchRunId, { deltaAmount: '38.70', requiresRole: 'manager' });
  await ownerDb.update(discrepancies).set({ createdAt: new Date(Date.now() - 72 * 3_600_000) }).where(eq(discrepancies.id, id));
  const b = await addInvoice(ownerDb, B, 'THEIRS');
  await addGap(ownerDb, B, b.matchRunId, { deltaAmount: '77.00', requiresRole: 'manager' });
}, 120_000);

const preview = (T: Desk, role: Parameters<typeof callerOn>[2], input: { kind: 'evening' | 'weekly'; asRole?: 'owner' | 'manager' | 'bookkeeper' }) =>
  callerOn(appDb, T, role).digests.preview(input);

describe('digests.preview', () => {
  it('shows the manager their reminder and the owner who holds it, and writes nothing', async () => {
    const count = async () => [
      (await ownerDb.select().from(notificationsOutbox)).length,
      (await ownerDb.select().from(auditLog)).length,
    ];
    const before = await count();
    const m = await preview(A, 'manager', { kind: 'evening' });
    expect(m).toMatchObject({ kind: 'evening', role: 'manager', enabled: true });
    expect(m.message!.text).toContain('עבר יום בלי החלטה שלכם');
    expect(m.message!.text).toContain('חשבונית DESK-MINE');
    const o = await preview(A, 'owner', { kind: 'evening' });
    expect(o.message!.text).toContain('עברו יומיים בלי החלטה, אצל הניהול');
    expect(o.message!.html).toContain('dir="rtl"');
    expect(await count()).toEqual(before);
  });

  it('never another restaurant’s: each reads its own, and no input names a restaurant', async () => {
    for (const role of ['owner', 'manager'] as const) {
      expect((await preview(A, role, { kind: 'evening' })).message!.text).not.toContain('THEIRS');
      expect((await preview(B, role, { kind: 'evening' })).message!.text).not.toContain('DESK-MINE');
    }
    const forged = { kind: 'evening', restaurantId: B.restaurantId } as { kind: 'evening' };
    expect((await callerOn(appDb, A, 'owner').digests.preview(forged)).message!.text).not.toContain('THEIRS');
  });

  it('the owner looks as any finance role; the others only as themselves; receiver and chef never', async () => {
    expect((await preview(A, 'owner', { kind: 'evening', asRole: 'manager' })).role).toBe('manager');
    expect((await preview(A, 'owner', { kind: 'weekly', asRole: 'bookkeeper' })).role).toBe('bookkeeper');
    expect((await preview(A, 'bookkeeper', { kind: 'weekly' })).role).toBe('bookkeeper');
    const no = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await no(preview(A, 'manager', { kind: 'evening', asRole: 'owner' }));
    await no(preview(A, 'bookkeeper', { kind: 'evening', asRole: 'manager' }));
    await no(preview(A, 'manager', { kind: 'weekly' }));
    await no(preview(A, 'receiver', { kind: 'evening' }));
    await no(preview(A, 'chef', { kind: 'evening' }));
  });

  it('follows the owner’s switches', async () => {
    const set = (automations: Record<string, boolean>) =>
      ownerDb.update(restaurants).set({ settings: { automations } as RestaurantSettings }).where(eq(restaurants.id, A.restaurantId));
    await set({ slaNudge: false });
    expect((await preview(A, 'manager', { kind: 'evening' })).message!.text).not.toContain('עבר יום');
    await set({ eveningDigest: false });
    const only = await preview(A, 'manager', { kind: 'evening' });
    expect(only.message!.text).toContain('עבר יום בלי החלטה שלכם');
    expect(only.message!.text).not.toContain('מחכים להחלטה');
    await set({ eveningDigest: false, slaNudge: false });
    expect(await preview(A, 'manager', { kind: 'evening' })).toMatchObject({ enabled: false, message: null });
  });
});
