import { auditLog, type Database, type sql } from '@restomatch/db';

/**
 * Anything that can INSERT — the tenant `ctx.db`, the owner `adminDb`, or a
 * transaction handle (`tx`) from `db.transaction(...)`. A bare PgTransaction is
 * not assignable to `Database` (no `$client`), so we depend only on `insert`.
 */
type AuditDb = Pick<Database, 'insert'>;

/**
 * Append-only security/PII audit trail (Epic D2.2 + 0.4).
 *
 * Every sensitive action — plan/billing changes, role changes, invites, member
 * changes — emits exactly one immutable audit_log row recording WHO did WHAT to
 * WHICH entity, with optional before/after images. The row is append-only at the
 * DB level (drizzle/rls/0003_audit_immutable.sql): the tenant app role may
 * INSERT + SELECT but never UPDATE/DELETE.
 *
 * Writes go through whatever connection the caller already holds:
 *   - member/owner procedures pass ctx.db (the RLS-scoped tenant tx). The
 *     audit_log_insert policy requires restaurant_id = the active GUC, so the
 *     restaurantId here MUST be the caller's own restaurant.
 *   - admin / userScoped paths pass the owner connection (bypasses RLS).
 *
 * Amendment-13 access logging duty: this is the canonical, taxonomy-stable entry
 * point — do not hand-roll audit_log inserts in new code.
 */

/**
 * Stable action taxonomy. `<domain>.<event>` — extend deliberately; existing
 * values are part of the audit contract and must not be renamed.
 */
export type AuditAction =
  // W3-10: price-list imports (written by catalog/commit.ts and catalog/revert.ts).
  | 'catalog.import_committed'
  | 'catalog.import_reverted'
  | 'catalog.import_chunk_committed'
  // Platform admin (cross-tenant, owner connection)
  | 'admin.plan_assigned'
  | 'admin.overrides_set'
  | 'admin.role_set'
  | 'admin.features'
  // A platform admin read a tenant's data (cross-tenant console reads)
  | 'admin.viewed'
  // Team & membership (tenant connection)
  | 'team.member_invited'
  | 'team.invite_resent'
  | 'team.invite_revoked'
  | 'team.invite_accepted'
  | 'team.member_role_changed'
  | 'team.member_removed'
  | 'team.member_locale_changed'
  | 'settings.my_locale_changed'
  | 'settings.letterhead_updated'
  // Approvals (already emitted by the approvals router)
  | 'discrepancy.approved'
  | 'discrepancy.rejected'
  | 'discrepancy.escalated'
  // Chain / branches (chain router)
  | 'chain.branch_added'
  | 'chain.branch_renamed'
  // Inventory counts (inventory router, flag inventoryCount)
  | 'inventory.count_closed'
  | 'inventory.count_discarded'
  | 'inventory.line_amended'
  // Invoice edits (receiving router): OCR corrections and hand-entered lines
  | 'receiving.invoice_header_updated'
  | 'receiving.invoice_line_updated'
  | 'receiving.invoice_line_added'
  | 'receiving.invoice_line_deleted'
  | 'receiving.invoice_retaken'
  // ── Wave 2 (G-05): pre-added for the lifecycle kernel's adopters, so no
  // adopter edits this file. Values are emitted only once a package adopts
  // the transition. Request new ones through the orchestrator.
  // Invoice lifecycle (lifecycle/machines.ts `invoiceMachine`)
  | 'invoice.approved_for_payment'
  | 'invoice.marked_paid'
  | 'invoice.unmarked_paid'
  | 'invoice.rematch_locked'
  | 'invoice.external_sync'
  | 'invoice.corrected'
  | 'invoice.ocr_parsed'
  | 'invoice.match_completed'
  | 'invoice.reocr_requested' // G-09
  | 'invoice.retired' // G-09 (reserved edge until the invoice_status value exists)
  // Replay records (lib/idempotency.ts interim, until G-03's idempotency_keys)
  | 'idempotency.recorded'
  // Intake, discrepancy decisions, recovery claims
  | 'intake.approved'
  | 'intake.supplier_set' // AU-02: a read invoice linked to its supplier by a person
  | 'discrepancy.decided'
  | 'discrepancy.reopened'
  | 'recovery.transitioned'
  | 'recovery.credit_settled'
  | 'recovery.credit_settle_undone'
  | 'recovery.credit_document_undone'
  | 'recovery.credit_document_recorded' // a supplier's credit note, recorded by a person
  | 'recovery.credit_document_is_invoice' // a person ruled it a regular invoice
  // Receiving
  | 'receipt.walk_in_confirmed'
  | 'receipt.walk_in_started'
  | 'receipt.walk_in_line_removed'
  | 'receipt.walk_in_discarded'
  | 'receipt.walk_in_rejected'
  | 'receipt.walk_in_undone'
  | 'receipt.delivery_note_number' // the number of the paper that came with the goods: typed, or read from its photo
  | 'receipt.delivery_note_is_invoice' // a person ruled that the paper is a regular invoice
  // Settings and team (W2-14)
  | 'settings.updated'
  | 'settings.profile_updated'
  | 'team.ownership_transferred'
  // Integrations (W2-14)
  | 'integrations.accounting_config_changed'
  | 'integrations.pos_import_replaced'
  // Orders (W2-06)
  | 'order.sent'
  | 'order.sent_manually'
  | 'order.amended'
  | 'order.supplier_changes_handled'
  | 'order.supplier_changes_reopened'
  | 'order.stock_asked' // the question about what did not come, taken out to the person's own WhatsApp, mail or clipboard
  // Order autopilot (W3-09 / AU-11, orchestrator 14.11)
  | 'order.prepared_draft_created'
  | 'order.prepared_draft_opened'
  | 'order.prepared_draft_dismissed'
  | 'order.backorder_draft_created'
  | 'order.backorder_draft_opened'
  | 'order.backorder_draft_dismissed'
  // Inventory (W2-07)
  | 'inventory.sales_set'
  | 'inventory.count_submitted'
  // Contracts and price alerts (W2-12)
  | 'contracts.price_set'
  | 'contracts.prices_locked'
  | 'price_alert.dismissed'
  | 'price_alert.reopened'
  // AU-10: intake with less handwork
  | 'ingest.loose_registered'
  | 'ingest.bulk_approved'
  | 'ingest.sender_proposal_accepted'
  | 'ingest.sender_proposal_dismissed'
  | 'ingest.copy_held'
  | 'ingest.copy_resolved'
  // AU-09: a person checked which delivery notes a consolidated invoice covers, and took it back
  | 'consolidated.set_chosen'
  | 'consolidated.set_undone'
  // Owner decision 01.01.2027: the owner or management released a consolidated invoice for payment, and took it back
  | 'consolidated.released'
  | 'consolidated.release_undone'
  // The first day: old invoices marked as paid in one batch, the batch undone, the offer dismissed
  | 'pay_run.past_marked'
  | 'pay_run.past_undone'
  | 'pay_run.past_dismissed'
  // Supplier VAT rate (the owner pay-approval raiser reads it — review 4 of #380)
  | 'supplier.vat_rate_changed'
  | 'purchase_order.vat_rate_changed'
  // AU-12: a gap nobody decided was told to its holder (level 24) or to the owner (level 48)
  | 'approvals.sla_nudged'
  // AU-15: a proposed contract price (after: key, contractPrice, validFrom, waives, automationId 'A20')
  | 'suggestion.accepted'
  | 'suggestion.dismissed'
  | 'suggestion.restored'
  // AU-22: the page for a supplier meeting (after: period, sections; never a price)
  | 'supplier.pack_opened'
  | 'supplier.pack_exported'
  | 'supplier.reply_drafted'
  // AU-18: the missing-documents list was sent to a person, had nothing in it, or a supplier's text was opened
  | 'missingDocs.sent'
  | 'missingDocs.clean'
  | 'missingDocs.request_opened'
  // AU-19: a supplier's bank details (masked: bank, branch, last digits), the owner's word that a change was
  // checked by phone, a bank file (after: a keyed fingerprint, count, total, invoices), the Masav codes
  | 'supplier.bank_details_set'
  | 'supplier.bank_change_confirmed'
  | 'payrun.bank_file_built'
  // A file that was not uploaded to the bank, and its undo (after: its reference).
  | 'payrun.bank_file_set_aside'
  | 'payrun.bank_file_set_aside_undone'
  | 'settings.masav_codes_updated';

export interface AuditEntry {
  /** Tenant the action belongs to. On a tenant connection this must equal the GUC. */
  restaurantId: string;
  /** Acting user (null for system/automated actions). */
  userId?: string | null;
  action: AuditAction;
  entityType: string;
  entityId?: string | null;
  /** Prior state, for change events (omit for pure creations). */
  before?: unknown;
  /** New state. */
  after?: unknown;
  /** When it happened, if not the start of the transaction (the column's default): e.g. the time a lock was taken, or to order two rows. */
  at?: Date | ReturnType<typeof sql>;
}

/**
 * Insert one audit row. Pass the SAME db/tx the surrounding mutation uses so the
 * record commits or rolls back atomically with the action it describes.
 */
export async function recordAudit(db: AuditDb, entry: AuditEntry): Promise<void> {
  await db.insert(auditLog).values({
    restaurantId: entry.restaurantId,
    userId: entry.userId ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    before: (entry.before ?? null) as never,
    after: (entry.after ?? null) as never,
    ...(entry.at ? { at: entry.at as never } : {}),
  });
}
