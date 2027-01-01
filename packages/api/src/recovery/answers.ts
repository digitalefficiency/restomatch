import { sql, type Database } from '@restomatch/db';
import type { ClaimAnswer } from '../claimPortal/service';

/**
 * What a supplier answered through the letter's link page (claimPortal), read back for the credits
 * desk. The link page moves no ₪ and keeps the supplier's words only in `recovery_events`, in one
 * note per line: "תשובת הספק בקישור: מאשרים · הערה: … · מס׳ חשבונית זיכוי: … · הערה כללית: …".
 * This module reads that note and writes nothing.
 */
export const ANSWER_PREFIX = 'תשובת הספק בקישור: ';
const ANSWERS: Record<string, ClaimAnswer> = { מאשרים: 'agree', 'נבדוק יחד': 'check' };
const PARTS = [
  ['note', 'הערה: '],
  ['creditNoteNumber', 'מס׳ חשבונית זיכוי: '],
  ['generalNote', 'הערה כללית: '],
] as const;

export interface ParsedAnswer {
  answer: ClaimAnswer;
  note: string | null;
  creditNoteNumber: string | null;
  generalNote: string | null;
}

/**
 * The parts of one answer note, in the order the link page writes them; null for any other note.
 * A part the supplier typed may itself hold " · ", so a label counts only after the one before it.
 */
export function parseAnswerNote(note: string | null): ParsedAnswer | null {
  if (!note?.startsWith(ANSWER_PREFIX)) return null;
  const pieces = note.slice(ANSWER_PREFIX.length).split(' · ');
  const answer = ANSWERS[pieces[0] ?? ''];
  if (!answer) return null;
  const out: ParsedAnswer = { answer, note: null, creditNoteNumber: null, generalNote: null };
  let at = -1;
  for (const piece of pieces.slice(1)) {
    const next = PARTS.findIndex(([, label], i) => i > at && piece.startsWith(label));
    if (next >= 0) {
      at = next;
      const [key, label] = PARTS[next]!;
      out[key] = piece.slice(label.length);
    } else if (at >= 0) {
      const key = PARTS[at]![0];
      out[key] = `${out[key]} · ${piece}`;
    }
  }
  return out;
}

export interface SupplierAnswer {
  /** When the supplier pressed send on the link page. */
  answeredAt: string;
  creditNoteNumber: string | null;
  note: string | null;
  lines: Array<{ claimId: string; invoiceNumber: string | null; answer: ClaimAnswer; note: string | null }>;
}

/**
 * The supplier's answers, newest first, one entry per visit (every line of a visit carries the same
 * time). Only events with no actor: a person's own note that happens to start the same way is theirs.
 * A supplier of another restaurant has no events here, so the answer is an empty list.
 */
export async function supplierAnswers(db: Database, restaurantId: string, supplierId: string): Promise<SupplierAnswer[]> {
  const res = await db.execute(sql`
    SELECT e.claim_id, e.note, e.created_at, i.invoice_number
    FROM recovery_events e
    JOIN recovery_claims c ON c.id = e.claim_id AND c.restaurant_id = ${restaurantId}
    LEFT JOIN invoices i ON i.id = c.invoice_id AND i.restaurant_id = ${restaurantId}
    WHERE e.restaurant_id = ${restaurantId}
      AND c.supplier_id = ${supplierId}::uuid
      AND e.actor_id IS NULL
      AND e.from_status = 'letter_sent'
      AND e.note LIKE ${`${ANSWER_PREFIX}%`}
    ORDER BY e.created_at DESC, i.invoice_number, e.id
  `);
  const rows = (Array.isArray(res) ? res : (res as { rows: unknown[] }).rows) as Array<Record<string, unknown>>;
  const visits = new Map<string, SupplierAnswer>();
  for (const r of rows) {
    const parsed = parseAnswerNote((r.note as string | null) ?? null);
    if (!parsed) continue;
    const answeredAt = new Date(r.created_at as string | Date).toISOString();
    const visit = visits.get(answeredAt) ?? {
      answeredAt,
      creditNoteNumber: parsed.creditNoteNumber,
      note: parsed.generalNote,
      lines: [],
    };
    visit.lines.push({
      claimId: String(r.claim_id),
      invoiceNumber: (r.invoice_number as string | null) ?? null,
      answer: parsed.answer,
      note: parsed.note,
    });
    visits.set(answeredAt, visit);
  }
  return [...visits.values()];
}
