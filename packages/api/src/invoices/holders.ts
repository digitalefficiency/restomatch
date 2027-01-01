import type { SQL } from 'drizzle-orm';
import { eq, memberships, sql, type Database, type UserRole } from '@restomatch/db';
import { isSharedArrival, LARGE_WITHOUT_ORDER_RULE, type GapAuthority } from '../lib/roles';
import type { AwaitingRouting } from '../approvals/awaiting';
import type { GapRole } from './holding';

/**
 * INV-02, second round · WHOSE a gap is: the one answer that the invoices list, the invoice's own
 * screen, the approvals desk and the pay run read, so that no two of them name different people.
 *
 * The approval rules route a gap to a role (`discrepancies.requires_role`) without looking at who
 * works in the restaurant: a price rise goes to the manager, a duplicate to the bookkeeper. A new
 * customer is often an owner alone, and such a gap waited "with the management" for a person who
 * does not exist. A role that nobody holds has nobody to decide, so its gap is the OWNER'S, as the
 * badge and the home count it already (`approvals/awaiting.ts`: the owner's "mine" is every routing).
 *
 * Only what is SAID changes. `requires_role` keeps the rule's answer, `canActOn` (lib/roles) decides
 * on that stored role who may decide, and the audit trail records it: when the two differ, a
 * decision works exactly as before. The answer is read at each request and never stored, so a
 * manager who joins has the gaps from then on, and one who leaves does not keep them.
 *
 * "Holds a role" = a row in `memberships` with that role in this restaurant. The table knows no
 * inactive member: who is removed or moved to another role loses the row (`routers/team.ts`), and
 * an invited person gets one only on accepting.
 *
 * One gap is two roles' at once: an invoice without an order under the owner's limit (owner decision
 * 01.01.2027, `isSharedArrival`). It is counted with the manager's own for the manager (`holderFor`)
 * and with the owner's for everybody else, so that each count still adds up to the open gaps.
 *
 * Import rule: types only from holding.ts and approvals/** (holding.ts reads this module).
 */
export type HeldRoles = ReadonlySet<UserRole>;

/** One person's role in the restaurant. */
export interface Member {
  userId: string;
  role: UserRole;
}

/** Who works in the restaurant now: one row for each role a person has. */
export async function membersOf(db: Database, restaurantId: string): Promise<Member[]> {
  return db
    .select({ userId: memberships.userId, role: memberships.role })
    .from(memberships)
    .where(eq(memberships.restaurantId, restaurantId));
}

/** Pure: the roles that somebody holds. */
export const rolesHeldBy = (members: readonly Member[]): HeldRoles => new Set(members.map((m) => m.role));

/**
 * The roles that somebody holds in the restaurant now. Read it ONCE in a procedure and hand it on:
 * every part of one answer then speaks of the same staff.
 */
export async function heldRolesOf(db: Database, restaurantId: string): Promise<HeldRoles> {
  return rolesHeldBy(await membersOf(db, restaurantId));
}

/**
 * Pure: the role a stored routing NAMES (`requires_role`, or a lane of `awaitingDecision`), whoever
 * works there. No routing (null, 'unrouted') is the manager's: see `Holding`. This is what the rule
 * said and not whose the gap is: a screen shows `holderOf`.
 */
export function routedRoleOf(routing: string | null | undefined): GapRole {
  return routing === 'owner' || routing === 'bookkeeper' ? routing : 'manager';
}

/** Pure: whose a gap with this routing is, with this staff: the routed role, or the owner when nobody holds it. */
export function holderOf(routing: string | null | undefined, held: HeldRoles): GapRole {
  const role = routedRoleOf(routing);
  return held.has(role) ? role : 'owner';
}

/** `isSharedArrival` (lib/roles.ts) as SQL, on the `discrepancies` row `d`. */
export const managerArrivalSql = (d: SQL) =>
  sql`(${d}.type = 'UNORDERED_ARRIVAL' AND ${d}.resolution_status = 'open' AND ${d}.requires_role = 'owner' AND ${d}.rule_id <> ${LARGE_WITHOUT_ORDER_RULE})`;

/** Pure: the gap is the owner's and the manager's alike, and somebody is the manager here. */
export function isShared(g: GapAuthority, held: HeldRoles): boolean {
  return held.has('manager') && isSharedArrival(g);
}

/** Pure: whose one gap is for `viewer`: `holderOf`, and for the manager also what they share with the owner. */
export function holderFor(viewer: UserRole, g: GapAuthority, held: HeldRoles): GapRole {
  return viewer === 'manager' && isShared(g, held) ? 'manager' : holderOf(g.requiredRole, held);
}

/** Pure: whom a desk row waits for: its holder, or 'unrouted' for a gap with no routed role (nobody's "mine"). */
export function waitingOnOf(routing: string | null | undefined, held: HeldRoles): AwaitingRouting {
  return routing == null || routing === 'unrouted' ? 'unrouted' : holderOf(routing, held);
}
