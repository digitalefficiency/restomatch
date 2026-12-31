import { describe, expect, it } from 'vitest';
import { paletteCopy } from '../../components/palette/copy';
import { defaultActions } from '../../components/palette/actions';
import { branchSafeTarget } from '../../net/branchSafeTarget';
import { resolveGo, type GoDeps } from '../../net/goResolver';
import { NEXT_STEP } from '../../roleLens';
import { ALL_ROLES } from '../../roles';
import { deliveriesHref, RECEIVING_PATH } from '../deliveries';

const BRANCH_A = '11111111-1111-4111-8111-111111111111';
const BRANCH_B = '22222222-2222-4222-8222-222222222222';

/**
 * UNSLOP-08: a receiver's waiting deliveries are on "היום"; /dashboard/receiving shows them only
 * what was already received. Whatever says "to the deliveries" must follow, or it would drop a
 * receiver on a list of closed receipts.
 */
describe('where a role’s deliveries wait', () => {
  it('a receiver’s are on their home; everyone else keeps the receiving board', () => {
    for (const role of ALL_ROLES) expect(deliveriesHref(role), role).toBe(role === 'receiver' ? '/dashboard' : RECEIVING_PATH);
    expect(deliveriesHref(null)).toBe(RECEIVING_PATH);
    expect(deliveriesHref(undefined)).toBe(RECEIVING_PATH);
  });

  it('the palette’s "קבלת משלוח" and the no-access page lead there', () => {
    const receive = (role?: Parameters<typeof defaultActions>[1]) => defaultActions(paletteCopy.he, role).find((a) => a.id === 'receive')!.href;
    expect(receive('receiver')).toBe('/dashboard');
    expect(receive('manager')).toBe(RECEIVING_PATH);
    expect(receive()).toBe(RECEIVING_PATH);
    expect(NEXT_STEP.receiver.href).toBe('/dashboard');
  });

  it('switching branch inside a delivery lands a receiver on the other branch’s deliveries', () => {
    expect(branchSafeTarget('/dashboard/receiving/0b5e', '', 'receiver')).toEqual({ href: '/dashboard', reason: 'parent', fromPath: '/dashboard/receiving/0b5e' });
    expect(branchSafeTarget('/dashboard/receiving/0b5e', '', 'manager').href).toBe(RECEIVING_PATH);
    // The list itself keeps its own address for everyone.
    expect(branchSafeTarget(RECEIVING_PATH, '', 'receiver').href).toBe(RECEIVING_PATH);
  });

  describe('a mail that links to the receiving page (the 06:00 delivery list, a late truck)', () => {
    const deps = (role: 'receiver' | 'manager'): GoDeps => ({
      checkMembership: async (restaurantId) => ({ restaurantId, role }),
      switchTo: async () => undefined,
    });
    const go = (r: string | null, activeRole: 'receiver' | 'manager', targetRole: 'receiver' | 'manager', to: string = RECEIVING_PATH) =>
      resolveGo({ r, to, activeRestaurantId: BRANCH_A, activeRole }, deps(targetRole)).then((x) => x.location);

    it('opens a receiver’s home, by their role in the branch the mail is about', async () => {
      expect(await go(BRANCH_A, 'receiver', 'manager')).toBe('/dashboard');
      expect(await go(null, 'receiver', 'manager')).toBe('/dashboard');
      expect(await go(BRANCH_B, 'manager', 'receiver')).toBe('/dashboard');
    });

    it('opens the board for everyone else, and never moves a link to one delivery or receipt', async () => {
      expect(await go(BRANCH_A, 'manager', 'receiver')).toBe(RECEIVING_PATH);
      expect(await go(BRANCH_B, 'receiver', 'manager')).toBe(RECEIVING_PATH);
      for (const to of [`${RECEIVING_PATH}/0b5e`, `${RECEIVING_PATH}?receipt=0b5e`]) expect(await go(BRANCH_A, 'receiver', 'receiver', to)).toBe(to);
    });
  });
});
