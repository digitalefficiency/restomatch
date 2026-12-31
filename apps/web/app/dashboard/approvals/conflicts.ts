/**
 * The CONFLICT texts of a decision (DS3-04 spec §1.1): `parseAmountChanged` and `conflictText`, moved from
 * list.tsx:1544-1569. Pure: the controller's failureOutcome (desk-state.ts) reads them. INV-04 slice 9 (decision 4):
 * "כבר הוחלט" names the role that decided ("ע״י הניהול", INV-00's words), never the person's name, never "משתמש אחר".
 */
import { formatDateTime } from '@/lib/i18n/format';
import type { he as approvalsHe } from '@/lib/i18n/messages/approvals/he';
import type { Translator } from '@/lib/i18n/translate';
import { roleWord } from '@/lib/invoices/words';
import { resolutionLabel } from './vocab';

type T = Translator<typeof approvalsHe>;

export function conflictText(
  t: T,
  c: { status: string; role: string | null; name: string | null; at: string | null; self: boolean },
  locale: 'he' | 'en',
): string {
  const time = c.at ? formatDateTime(c.at, locale) : '';
  const status = resolutionLabel(t, c.status);
  if (c.self) return t('card.decidedBySelf', { time, status });
  // The server's `name` is never printed: the role that decided, or no one named at all.
  const role = c.role === 'owner' || c.role === 'manager' || c.role === 'bookkeeper' ? c.role : null;
  return role
    ? t('card.decidedBy', { who: roleWord(role, 'the', locale), time, status })
    : t('card.decidedByUnknown', { time, status });
}

/** CONFLICT `approvals.amountChanged:{seenAgorot, nowAgorot}` → the new figure. */
export function parseAmountChanged(message: string | undefined): { seenAgorot: number; nowAgorot: number } | null {
  const prefix = 'approvals.amountChanged:';
  if (!message?.startsWith(prefix)) return null;
  try {
    const v = JSON.parse(message.slice(prefix.length)) as { seenAgorot?: unknown; nowAgorot?: unknown };
    return typeof v.nowAgorot === 'number' && typeof v.seenAgorot === 'number'
      ? { seenAgorot: v.seenAgorot, nowAgorot: v.nowAgorot }
      : null;
  } catch {
    return null;
  }
}
