import { and, discrepancies, eq, invoiceLines, invoices, matchRuns, products, type Database, type UserRole } from '@restomatch/db';
import { heldRolesOf, holderFor, waitingOnOf, type HeldRoles } from '../invoices/holders';
import { byUrgency, GAP_ROLES } from '../invoices/holding';
import { canSee, type GapAuthority } from '../lib/roles';
import { openGapsWhere, type AwaitingContext } from './awaiting';

/**
 * The open gaps of one invoice BY NAME: which item, and what kind of gap. For a message that says what waits for a
 * decision instead of only how much (the mail of `apps/worker` matchInvoice).
 *
 * The rows are the ones `awaitingDecision` counts (`openGapsWhere`, scope `all`): never a list of its own. A role gets
 * only what it may READ in the queue (`canSee`): the owner, the management and the bookkeeper every routing, a
 * receiver and a chef nothing. No ₪ and no words leave here.
 */
export interface NamedGap {
  id: string;
  type: (typeof discrepancies.$inferSelect)['type'];
  /** The queue's title: the catalog's name, else the invoice line's own text. Null: the gap is the invoice's own (its VAT, its total). */
  item: string | null;
  /** The English name of the same item, when there is one. */
  itemEn: string | null;
}

type Ordered = GapAuthority & { id: string; severity: string; createdAt: Date };

/**
 * Pure: the order in which the desk shows the gaps to `viewer` (apps/web `compareInDeskOrder`; a web test holds the
 * two together): the viewer's own first, then the owner's, the management's and the bookkeeper's; in each, the gaps
 * routed there before the ones with no routed role; then blocking first and the longest wait first (`byUrgency`).
 */
export function inDeskOrder(viewer: UserRole, held: HeldRoles): (a: Ordered, b: Ordered) => number {
  const group = (g: Ordered) => {
    const role = holderFor(viewer, g, held);
    return role === viewer ? 0 : 1 + GAP_ROLES.indexOf(role);
  };
  const unrouted = (g: Ordered) => Number(waitingOnOf(g.requiredRole, held) !== holderFor(viewer, g, held));
  const urgency = byUrgency<Ordered>((g) => g.createdAt);
  return (a, b) => group(a) - group(b) || unrouted(a) - unrouted(b) || urgency(a, b);
}

const text = (v: string | null) => v?.trim() || null;

export async function openGapsByName(db: Database, ctx: AwaitingContext, invoiceId: string): Promise<NamedGap[]> {
  const { restaurantId: rid, role } = ctx.session;
  const rows = await db
    .select({
      id: discrepancies.id,
      type: discrepancies.type,
      severity: discrepancies.severity,
      status: discrepancies.resolutionStatus,
      requiredRole: discrepancies.requiresRole,
      ruleId: discrepancies.ruleId,
      createdAt: discrepancies.createdAt,
      product: products.canonicalName,
      productEn: products.nameEn,
      line: invoiceLines.rawDescription,
      lineEn: invoiceLines.rawDescriptionEn,
    })
    .from(discrepancies)
    .innerJoin(matchRuns, and(eq(matchRuns.id, discrepancies.matchRunId), eq(matchRuns.restaurantId, rid)))
    .leftJoin(invoices, and(eq(invoices.id, matchRuns.invoiceId), eq(invoices.restaurantId, rid)))
    .leftJoin(products, and(eq(products.id, discrepancies.productId), eq(products.restaurantId, rid)))
    // A line carries no restaurant of its own: it is reached through this restaurant's invoice.
    .leftJoin(invoiceLines, and(eq(invoiceLines.id, discrepancies.invoiceLineId), eq(invoiceLines.invoiceId, invoices.id)))
    .where(openGapsWhere(rid, { invoiceIds: [invoiceId] }));
  const theirs = rows.filter((r) => canSee(role, r.requiredRole));
  if (theirs.length === 0) return [];
  const held = await heldRolesOf(db, rid);
  return theirs.sort(inDeskOrder(role, held)).map((r) => {
    const product = text(r.product);
    return product
      ? { id: r.id, type: r.type, item: product, itemEn: text(r.productEn) }
      : { id: r.id, type: r.type, item: text(r.line), itemEn: text(r.lineEn) };
  });
}
