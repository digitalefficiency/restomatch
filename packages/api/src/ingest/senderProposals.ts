import { and, auditLog, eq, gte, ingestChannels, ingestSenders, sql, suppliers, type Database } from '@restomatch/db';
import { normalizeSender, type IngestKind } from '@restomatch/ingest';
import { recordAudit } from '../audit';
import { appError } from '../errors';

/**
 * AU-10 (A15a) · a sender the restaurant already knows is proposed for the approved list, with what
 * it knows it from. A proposal only: every row of the list is one press of the owner or management,
 * and for e-mail the sender check (DMARC) still decides what is read without a person.
 */
export type ProposalBasis = 'supplier_contact' | 'approved_twice';

export interface SenderProposal {
  kind: IngestKind;
  /** As `normalizeSender` writes it: the key of the list. */
  sender: string;
  supplierId: string;
  supplierName: string;
  supplierNameEn: string | null;
  basis: ProposalBasis;
  /** Documents of this sender that people approved for this supplier in the window. */
  approved: number;
}

export const PROPOSAL_LIMIT = 10;
const WINDOW_DAYS = 90;
const MIN_APPROVED = 2;
const DAY_MS = 86_400_000;
const keyOf = (kind: string, sender: string) => `${kind}:${sender}`;

/** Every proposal that stands now, the strongest evidence first (before the limit). */
async function allProposals(db: Database, restaurantId: string, now: Date, on: Record<IngestKind, boolean>): Promise<SenderProposal[]> {
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY_MS);
  const channels = await db
    .select({ kind: ingestChannels.kind })
    .from(ingestChannels)
    .where(and(eq(ingestChannels.restaurantId, restaurantId), eq(ingestChannels.active, true)));
  const open = new Set(channels.map((c) => c.kind).filter((k) => on[k]));
  if (open.size === 0) return [];
  const listed = new Set(
    (await db.select({ kind: ingestSenders.kind, sender: ingestSenders.sender }).from(ingestSenders).where(eq(ingestSenders.restaurantId, restaurantId))).map((s) => keyOf(s.kind, s.sender)),
  );
  const dismissed = new Set(
    (
      await db
        .select({ after: auditLog.after })
        .from(auditLog)
        .where(and(eq(auditLog.restaurantId, restaurantId), eq(auditLog.action, 'ingest.sender_proposal_dismissed'), gte(auditLog.at, since)))
    ).map((a) => String((a.after as { key?: unknown } | null)?.key ?? '')),
  );
  const active = await db
    .select({ id: suppliers.id, name: suppliers.name, nameEn: suppliers.nameEn, email: suppliers.contactEmail, whatsapp: suppliers.contactWhatsapp })
    .from(suppliers)
    .where(and(eq(suppliers.restaurantId, restaurantId), eq(suppliers.active, true)));
  const byId = new Map(active.map((s) => [s.id, s]));
  const free = (kind: IngestKind, sender: string) => open.has(kind) && !listed.has(keyOf(kind, sender)) && !dismissed.has(keyOf(kind, sender));

  const rows = (await db.execute(sql`
    select m.kind, m.sender, i.supplier_id, count(*)::int as n
      from ingest_documents d
      join ingest_messages m on m.id = d.message_id and m.restaurant_id = d.restaurant_id
      join invoices i on i.id = d.invoice_id and i.restaurant_id = d.restaurant_id
     where d.restaurant_id = ${restaurantId}::uuid and d.status = 'registered' and not m.sender_allowed
       and i.supplier_id is not null and m.received_at >= ${since.toISOString()}::timestamptz
     group by m.kind, m.sender, i.supplier_id
  `)) as unknown as Array<{ kind: IngestKind; sender: string; supplier_id: string; n: number }>;
  const approvals = new Map<string, Array<{ supplierId: string; n: number }>>();
  for (const r of rows) approvals.set(keyOf(r.kind, r.sender), [...(approvals.get(keyOf(r.kind, r.sender)) ?? []), { supplierId: r.supplier_id, n: Number(r.n) }]);

  const out = new Map<string, SenderProposal>();
  const propose = (kind: IngestKind, sender: string, s: (typeof active)[number], basis: ProposalBasis, approved: number) =>
    out.set(keyOf(kind, sender), { kind, sender, supplierId: s.id, supplierName: s.name, supplierNameEn: s.nameEn, basis, approved });

  for (const r of rows) {
    const found = approvals.get(keyOf(r.kind, r.sender))!;
    const s = byId.get(r.supplier_id);
    // Two suppliers from one sender (a distributor's office): nobody knows whose the next one is.
    if (found.length !== 1 || Number(r.n) < MIN_APPROVED || !s) continue;
    if (normalizeSender(r.kind, r.sender) === r.sender && free(r.kind, r.sender)) propose(r.kind, r.sender, s, 'approved_twice', Number(r.n));
  }
  const contacts = new Map<string, typeof active>();
  for (const s of active) {
    for (const [kind, raw] of [['whatsapp', s.whatsapp], ['email', s.email]] as const) {
      const sender = normalizeSender(kind, raw);
      if (sender) contacts.set(keyOf(kind, sender), [...(contacts.get(keyOf(kind, sender)) ?? []), s]);
    }
  }
  for (const [key, owners] of contacts) {
    const kind = key.slice(0, key.indexOf(':')) as IngestKind;
    const sender = key.slice(key.indexOf(':') + 1);
    // One contact on two supplier cards, or approved for another supplier: not a known sender.
    if (owners.length !== 1 || out.has(key) || !free(kind, sender)) continue;
    const seen = approvals.get(key) ?? [];
    if (seen.some((x) => x.supplierId !== owners[0]!.id)) continue;
    propose(kind, sender, owners[0]!, 'supplier_contact', seen[0]?.n ?? 0);
  }
  return [...out.values()].sort((a, b) => b.approved - a.approved || a.supplierName.localeCompare(b.supplierName, 'he') || a.sender.localeCompare(b.sender));
}

export async function senderProposals(db: Database, restaurantId: string, now: Date, on: Record<IngestKind, boolean>): Promise<SenderProposal[]> {
  return (await allProposals(db, restaurantId, now, on)).slice(0, PROPOSAL_LIMIT);
}

/** The press: the basis is checked again, and a sender already on the list is never overwritten. */
export async function acceptProposal(
  db: Database,
  args: { restaurantId: string; userId: string; kind: IngestKind; sender: string; supplierId: string; basis: ProposalBasis; now: Date; on: Record<IngestKind, boolean> },
): Promise<{ senderId: string }> {
  const { restaurantId, kind, sender, supplierId, basis } = args;
  const stale = () => appError('CONFLICT', 'intake.proposalStale', 'ההצעה כבר לא עדכנית');
  const now = (await allProposals(db, restaurantId, args.now, args.on)).find((p) => p.kind === kind && p.sender === sender);
  if (!now || now.supplierId !== supplierId || now.basis !== basis) throw stale();
  const [row] = await db
    .insert(ingestSenders)
    .values({ restaurantId, kind, sender, supplierId, createdBy: args.userId })
    .onConflictDoNothing()
    .returning({ id: ingestSenders.id });
  if (!row) throw stale();
  await recordAudit(db, {
    restaurantId,
    userId: args.userId,
    action: 'ingest.sender_proposal_accepted',
    entityType: 'ingest_sender',
    entityId: row.id,
    after: { key: keyOf(kind, sender), supplierId, basis, automationId: 'A15' },
  });
  return { senderId: row.id };
}

export async function dismissProposal(db: Database, args: { restaurantId: string; userId: string; kind: IngestKind; sender: string }): Promise<void> {
  await recordAudit(db, {
    restaurantId: args.restaurantId,
    userId: args.userId,
    action: 'ingest.sender_proposal_dismissed',
    entityType: 'ingest_sender',
    entityId: null,
    after: { key: keyOf(args.kind, args.sender), automationId: 'A15' },
  });
}
