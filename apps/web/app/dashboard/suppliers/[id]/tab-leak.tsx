import { Card, LinkButton } from '@/lib/components';
import { auth } from '@/auth';
import { getLocale, getT } from '@/lib/i18n/server';
import { suppliers as suppliersNs } from '@/lib/i18n/messages/suppliers';
import { supplierPack } from '@/lib/i18n/messages/supplierPack';
import { approvals as approvalsNs } from '@/lib/i18n/messages/approvals';
import { loadLeakCardOnce } from './overview-data';
import { LeakCardBody } from './leak-card-view';

/** "Leak" tab (flag `supplierLeakCard`): this supplier's last 90 days in ₪, and for the owner the way to the meeting page (AU-22). */
export async function SupplierLeakTab({ supplierId }: { supplierId: string }) {
  const [card, t, ta, tp, locale, session] = await Promise.all([
    loadLeakCardOnce(supplierId),
    getT(suppliersNs),
    getT(approvalsNs),
    getT(supplierPack),
    getLocale(),
    auth(),
  ]);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-ink">{t('leakCard.title')}</h2>
        {(session?.user as { role?: string } | undefined)?.role === 'owner' ? (
          <LinkButton href={`/dashboard/suppliers/${supplierId}/pack`} size="sm" variant="secondary">
            {tp('link')}
          </LinkButton>
        ) : null}
      </div>
      <Card elevated padding="lg">
        <LeakCardBody card={card} supplierId={supplierId} locale={locale} t={t} ta={ta} />
      </Card>
    </div>
  );
}
