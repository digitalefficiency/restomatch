import { StatusChip, type StatusTone } from '@/lib/components/feedback';
import { Icon } from '@/lib/components/icon';
import { CreditGlyph } from '@/lib/components/icon/glyphs';
import type { Locale } from '@/lib/i18n/config';
import { invoices } from '@/lib/i18n/messages/invoices';
import { originalProps } from '@/lib/i18n/original';
import { createTranslator } from '@/lib/i18n/translate';
import { drawnState, type StateTone } from '@/lib/invoices/state';
import type { RegisterRow } from './model';

/** INV-02 · the small pieces that a row of the table and its summary draw alike. */

const PILL: Record<Exclude<StateTone, 'quiet'>, StatusTone> = { block: 'danger', warn: 'warn', wait: 'neutral', credit: 'neutral' };

/**
 * The invoice's state (SPEC §2.3): a tinted pill while money or a document waits for somebody, else
 * a quiet word. "פער פתוח" is red when one of its open gaps blocks payment, amber when none does.
 */
export function InvoiceState({ row, locale }: { row: Pick<RegisterRow, 'state' | 'holding'> & { confirmedCopy?: boolean; creditNote?: RegisterRow['creditNote']; deliveryNoteRecorded?: boolean }; locale: Locale }) {
  const { key, look } = drawnState(row.state, row.holding?.worstSeverity ?? null, row.confirmedCopy, row.creditNote, row.deliveryNoteRecorded);
  const { tone, icon } = look;
  const word = createTranslator(locale, invoices)(key);
  return (
    <span data-testid="invoice-state" data-tone={tone} className="inline-flex">
      {tone === 'quiet' ? (
        <span className="text-sub text-fg-secondary">{word}</span>
      ) : icon === 'credit' ? (
        <StatusChip tone={PILL[tone]} icon={<Icon as={CreditGlyph} size="caption" />} label={word} />
      ) : (
        <StatusChip tone={PILL[tone]} label={word} />
      )}
    </span>
  );
}

/** A supplier's name as the invoice has it, or "ספק לא זוהה". */
export function SupplierName({ name, locale }: { name: string | null; locale: Locale }) {
  return <bdi {...originalProps(name)}>{name ?? createTranslator(locale, invoices)('needsLines.noSupplier')}</bdi>;
}

/** Figures that read left to right inside a Hebrew line: an invoice's number, a date. */
export function Ltr({ children, className }: { children: string; className?: string }) {
  return (
    <bdi dir="ltr" className={className ? `num ${className}` : 'num'}>
      {children}
    </bdi>
  );
}
