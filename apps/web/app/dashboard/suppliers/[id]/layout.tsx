import { notFound } from 'next/navigation';
import { auth } from '@/auth';
import { TRPCError } from '@trpc/server';
import { createServerCaller } from '@/lib/trpc/server';
import Link from 'next/link';
import { MessageCircle, Phone } from 'lucide-react';
import { Badge, Breadcrumbs, LinkButton, displayName } from '@/lib/components';
import { waLink } from '@/lib/messageTemplates';
import { components } from '@/lib/i18n/messages/components';
import { suppliers as suppliersNs } from '@/lib/i18n/messages/suppliers';
import { getLocale, getT } from '@/lib/i18n/server';
import { formatPercent } from '@/lib/i18n/format';
import { SupplierTabBar } from './tab-bar';
import { waitsForDecision } from './act-now';
import { loadSupplierOverview, loadSupplierQueue } from './overview-data';
import { ServerMoney } from './server-money';
import { telHref } from '../terms';

export const dynamic = 'force-dynamic';

/**
 * Supplier-as-hub shell. Loads the supplier (404 via notFound() when missing —
 * ownership is enforced server-side in suppliers.get), renders the breadcrumb +
 * header (name, the 90-day leak ₪ with "איך הגענו לסכום?" under it, [וואטסאפ]
 * [חיוג] [הזמנה חדשה]) and the URL-driven tab bar (W2-11). The tab panels
 * render as `children` per ?tab=.
 *
 * One filled button per page (UNSLOP-06, item 14): while something waits for a
 * decision it is the overview's [להחלטה] and [הזמנה חדשה] is outlined; with
 * nothing to decide [הזמנה חדשה] is the filled one.
 */
export default async function SupplierDetailLayout({
  params,
  children,
}: {
  params: Promise<{ id: string }>;
  children: React.ReactNode;
}) {
  const { id } = await params;
  const caller = await createServerCaller();
  const [t, tc, locale] = await Promise.all([getT(suppliersNs), getT(components), getLocale()]);

  let supplier;
  try {
    supplier = await caller.suppliers.get({ supplierId: id });
  } catch (err) {
    if (err instanceof TRPCError && (err.code === 'NOT_FOUND' || err.code === 'BAD_REQUEST')) {
      notFound();
    }
    throw err;
  }

  // W2-11 · ONE 90-day leak ₪ — suppliers.overview, the same figure as the
  // leak card and owner.leakGrouped for this supplier (finance roles; null =
  // unavailable, never ₪0). The overview tab reuses this cached load.
  const [overview, queue] = await Promise.all([loadSupplierOverview(id), loadSupplierQueue(id)]);
  const somethingToDecide = waitsForDecision(queue);
  const role = ((await auth())?.user as { role?: string } | undefined)?.role;
  const canOrder = role === 'owner' || role === 'manager' || role === 'chef';

  const name = displayName(supplier.name, supplier.nameEn, locale);
  const phone = supplier.contactWhatsapp?.trim() || null;

  return (
    <div className="space-y-6">
      <Breadcrumbs
        label={tc('breadcrumbs.label')}
        items={[{ label: t('detail.breadcrumb'), href: '/dashboard/suppliers' }, { label: name.primary }]}
      />

      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 basis-72">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h1 className="min-w-0 break-words text-2xl font-semibold text-ink">{name.primary}</h1>
            {supplier.active ? null : <Badge tone="neutral">{t('detail.inactive')}</Badge>}
            {supplier.sourcePlatform && <Badge tone="info">{supplier.sourcePlatform}</Badge>}
            <Badge tone="neutral">
              <span className="tabular-nums" data-testid="supplier-vat">
                {supplier.vatRate === null
                  ? t('detail.vatDefault')
                  : t('detail.vat', { rate: formatPercent(Number(supplier.vatRate), locale, 2) })}
              </span>
            </Badge>
          </div>
          {name.secondary ? (
            <p className="mt-1 text-sm text-subtle" lang="he">
              {name.secondary}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 flex-col items-stretch gap-3 sm:items-end">
          <div className="sm:text-end" data-testid="supplier-leak-header" data-agorot={overview?.leakAgorot}>
            <p className="text-xs text-subtle">{t('overview.leakLabel')}</p>
            {overview ? (
              <>
                <p>
                  <ServerMoney agorot={overview.leakAgorot} decimals={2} locale={locale} unavailableText={t('overview.unavailable')} className="text-metric-hero text-[28px] font-semibold" hero />
                </p>
                {overview.leakAgorot > 0 && supplier.leakCardEnabled ? (
                  <p>
                    <Link
                      href={`/dashboard/suppliers/${id}?tab=overview#leak-card`}
                      className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline-offset-2 hover:underline [@media(pointer:fine)]:min-h-6"
                    >
                      {t('overview.leakHow')}
                    </Link>
                  </p>
                ) : null}
              </>
            ) : (
              <p className="text-sm text-subtle">{t('overview.unavailable')}</p>
            )}
          </div>
          <div className="flex flex-wrap gap-2 sm:justify-end">
            {phone ? (
              <>
                <LinkButton href={waLink(phone, '')} variant="secondary" size="md" target="_blank" rel="noopener noreferrer">
                  <MessageCircle className="h-4 w-4" aria-hidden="true" /> {t('overview.whatsapp')}
                </LinkButton>
                <LinkButton href={telHref(phone)} variant="secondary" size="md">
                  <Phone className="h-4 w-4" aria-hidden="true" /> {t('overview.call')}
                </LinkButton>
              </>
            ) : null}
            {canOrder ? (
              <LinkButton href={`/dashboard/orders/new?supplierId=${id}`} variant={somethingToDecide ? 'secondary' : 'primary'} size="md">
                {t('overview.newOrder')}
              </LinkButton>
            ) : null}
          </div>
        </div>
      </header>

      <SupplierTabBar supplierId={id} ledgerTab={supplier.ledgerEnabled && overview !== null} />

      <div>{children}</div>
    </div>
  );
}
