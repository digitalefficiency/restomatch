import { notFound } from 'next/navigation';
import { createServerCaller } from '@/lib/trpc/server';
import { formatIls } from '@/lib/money';
import { formatDate } from '@/lib/i18n/format';
import { getLocale, getT } from '@/lib/i18n/server';
import { recovery as recoveryNs } from '@/lib/i18n/messages/recovery';
import { Card, PrintButton, SectionHeader } from '@/lib/components';
import { displayName } from '../../../approvals/vocab';
import { ALL_CLAIMS } from '../../logic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Per-supplier printable sheet of credit requests (W2-10 acceptance 11): every
 * request of ONE supplier, any status, with its ₪ and dates — the page the
 * owner prints (browser PDF) for a call or a meeting with the supplier.
 * On a phone the day and the state stand under the item, so that the two sums
 * are in sight; paper has room for a column each.
 * Finance tier (recovery.list); a foreign / unknown supplier is a 404.
 */
export default async function SupplierSheetPage({ params }: { params: Promise<{ supplierId: string }> }) {
  const { supplierId } = await params;
  if (!UUID_RE.test(supplierId)) notFound();
  const caller = await createServerCaller();
  const flags = await caller.recovery.flags();
  if (!flags.recovery) notFound();
  const [t, locale] = await Promise.all([getT(recoveryNs), getLocale()]);
  const claims = await caller.recovery.list({ supplierId, limit: ALL_CLAIMS });
  if (claims.length === 0) notFound();
  const ils = (agorot: number) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
  const supplier = displayName(locale, claims[0]!.supplierName, claims[0]!.supplierNameEn) || '—';
  const totals = claims.reduce(
    (a, c) => ({ asked: a.asked + c.amountAgorot, credited: a.credited + c.creditedAgorot, open: a.open + c.outstandingAgorot }),
    { asked: 0, credited: 0, open: 0 },
  );
  return (
    <div className="space-y-4" data-print-root="supplier-sheet">
      <SectionHeader level={1} title={t('sheet.title', { supplier })} action={<PrintButton label={t('sheet.print')} scope="supplier-sheet" />} />
      <Card padding="none" className="p-4 sm:p-6">
        <table className="w-full text-sm" data-testid="supplier-sheet">
          <thead className="border-b border-line text-xs text-subtle">
            <tr>
              <th scope="col" className="py-2 pe-3 text-start font-semibold">{t('tracker.colInvoice')}</th>
              <th scope="col" className="py-2 pe-3 text-start font-semibold">{t('tracker.colItem')}</th>
              <th scope="col" className="hidden py-2 pe-3 text-start font-semibold sm:table-cell">{t('sheet.date')}</th>
              <th scope="col" className="hidden py-2 pe-3 text-start font-semibold sm:table-cell">{t('tracker.colStatus')}</th>
              <th scope="col" className="py-2 pe-3 text-right font-semibold">{t('peek.claimed')}</th>
              <th scope="col" className="py-2 text-right font-semibold">{t('peek.owed')}</th>
            </tr>
          </thead>
          <tbody>
            {claims.map((c) => {
              const day = <bdi>{formatDate(c.letterSentAt ?? c.claimedAt, locale)}</bdi>;
              const state = t(`status.${c.status}`);
              return (
                <tr key={c.id} className="border-b border-line/60 align-top">
                  <td className="py-2 pe-3"><bdi>{c.invoiceNumber ?? '—'}</bdi></td>
                  <td className="py-2 pe-3">
                    {displayName(locale, c.productName, c.productNameEn) || displayName(locale, c.lineDescription, c.lineDescriptionEn) || '—'}
                    <span className="block text-xs text-muted sm:hidden">{day}</span>
                    <span className="block text-xs text-muted sm:hidden">{state}</span>
                  </td>
                  <td className="hidden py-2 pe-3 sm:table-cell">{day}</td>
                  <td className="hidden py-2 pe-3 sm:table-cell">{state}</td>
                  <td className="whitespace-nowrap py-2 pe-3 text-right tabular-nums">{ils(c.amountAgorot)}</td>
                  <td className="whitespace-nowrap py-2 text-right font-semibold tabular-nums">{ils(c.outstandingAgorot)}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td className="pt-2" colSpan={2}>{t('sheet.total', { count: String(claims.length) })}</td>
              <td className="hidden sm:table-cell" colSpan={2} />
              <td className="whitespace-nowrap pe-3 pt-2 text-right tabular-nums" data-testid="sheet-asked" data-agorot={totals.asked}>{ils(totals.asked)}</td>
              <td className="whitespace-nowrap pt-2 text-right tabular-nums" data-testid="sheet-open" data-agorot={totals.open}>{ils(totals.open)}</td>
            </tr>
          </tfoot>
        </table>
      </Card>
    </div>
  );
}
