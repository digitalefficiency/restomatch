import { notFound } from 'next/navigation';
import { auth } from '@/auth';
import { createPageSeed } from '@/lib/trpc/pageSeed';
import { Breadcrumbs, SectionHeader, displayName, trpcErrorCode } from '@/lib/components';
import { getLocale, getT } from '@/lib/i18n/server';
import { components } from '@/lib/i18n/messages/components';
import { orders as ordersNs } from '@/lib/i18n/messages/orders';
import { OrderDetail } from './detail-client';
import { SupplierDocumentPreview } from '../supplier-document';
import { StockQuestionCard } from './stock-question-card';
import { SupplierAnswer, SupplierConfirmCard } from './supplier-confirm-card';
import { ThreeWayCard } from './three-way-card';
import { OrderTimeline } from './order-timeline';

export default async function OrderDetailPage({ params }: { params: Promise<{ poId: string }> }) {
  const { poId } = await params;
  const { caller, seed, Seeded } = await createPageSeed();
  const [t, tc, locale] = await Promise.all([getT(ordersNs), getT(components), getLocale()]);

  let data: Awaited<ReturnType<typeof caller.orders.get>>;
  try {
    data = await caller.orders.get({ poId });
  } catch (err) {
    // Only a missing (or malformed) id is "not found"; an outage is an error with
    // retry (error.tsx), never "this order does not exist".
    const code = trpcErrorCode(err);
    if (code === 'NOT_FOUND' || code === 'BAD_REQUEST') notFound();
    throw err;
  }
  if (!data.po) notFound();
  const left = data.po.status !== 'draft' && data.po.status !== 'cancelled';

  const [memberships, session, docSettings, send, supplierSide] = await Promise.all([
    caller.onboarding.myMemberships(),
    auth(),
    caller.orders.documentSettings(),
    data.po.sentAt ? caller.orders.sendStatus({ poId }) : undefined,
    // Wave-1 `supplierConfirm`: null when the flag is off (the procedure refuses) or on any error.
    caller.supplierConfirm.responses({ poId }).catch(() => null),
    left ? Promise.allSettled([seed.orders.threeWay({ poId })]) : undefined,
  ]);
  const answer = supplierSide?.response ?? null;
  const active =
    memberships.find((m) => m.restaurantId === session?.user?.restaurantId) ?? memberships[0];
  // Owner decision 31.10 (pilot): the chef creates, edits, sends and cancels orders.
  const canManage = active?.role === 'owner' || active?.role === 'manager';
  const canEdit = canManage || active?.role === 'chef';
  // A delivery that came short, or the draft that completes it: what is missing, ready to ask the supplier about.
  const missing =
    canEdit && (data.receiptStatus === 'partial' || data.po.status === 'draft') ? await caller.orders.stockQuestion({ poId }).catch(() => null) : null;
  const supplier = data.supplierName
    ? displayName(data.supplierName, data.supplierNameEn, locale).primary
    : null;
  const title = supplier ? t('detail.title', { supplier }) : t('detail.titleNoSupplier');

  return (
    <div>
      {/* From lg up the top bar carries the same path. The code is written once, in the header card. */}
      <div className="lg:hidden">
        <Breadcrumbs
          label={tc('breadcrumbs.label')}
          items={[{ label: t('detail.breadcrumb'), href: '/dashboard/orders' }, { label: t('detail.titleNoSupplier') }]}
        />
      </div>
      <SectionHeader
        level={1}
        title={title}
        subtitle={
          <OrderTimeline
            poId={data.po.id}
            draft={data.po.status === 'draft'}
            createdAt={data.po.createdAt}
            placedAt={data.po.sentAt}
            initialSend={send}
            answeredAt={answer?.submittedAt ?? null}
          />
        }
      />
      {answer ? (
        <SupplierAnswer
          answer={answer}
          poId={data.po.id}
          open={
            (data.po.status === 'sent' || data.po.status === 'confirmed') &&
            data.receiptStatus !== 'completed' &&
            data.receiptStatus !== 'partial'
          }
          canEdit={canEdit}
          handled={data.changesHandled}
        />
      ) : null}
      {missing ? <StockQuestionCard question={missing} /> : null}
      {/* Both the order and the card below it read the comparison. */}
      <Seeded>
        <OrderDetail
          data={data}
          canEdit={canEdit}
          pricedDocument={docSettings.enabled}
          restaurantName={active?.restaurantName ?? ''}
          initialSend={send}
        />
        {canEdit && docSettings.enabled && data.lines.length > 0 ? (
          <div className="mt-6">
            {/* Keyed on the order's content so an edited line re-fetches the preview. */}
            <SupplierDocumentPreview
              key={[
                data.po.status,
                ...data.lines.map((l) => `${l.id}:${l.qtyOrdered}:${l.unit}:${l.unitPriceExpected}:${l.rawDescription}`),
              ].join('|')}
              poId={data.po.id}
              settings={canManage ? { showPrices: docSettings.showPrices } : null}
            />
          </div>
        ) : null}
        {/* W2-06 §5.5: ordered · received · billed · gap ₪, once the order left draft. */}
        {left ? <ThreeWayCard poId={data.po.id} /> : null}
      </Seeded>
      {/* The link for the supplier: only while there is no answer. */}
      {supplierSide && !answer ? (
        <SupplierConfirmCard
          poId={data.po.id}
          status={data.po.status}
          canEdit={canManage}
          restaurantName={active?.restaurantName ?? ''}
          latestLink={supplierSide.latestLink}
        />
      ) : null}
    </div>
  );
}
