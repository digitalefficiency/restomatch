import { notFound } from 'next/navigation';
import { auth } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { Breadcrumbs, SectionHeader, displayName } from '@/lib/components';
import { getLocale } from '@/lib/i18n/server';
import { ProductEditor } from './product-client';
import { MergePanel } from './merge-panel';

export default async function ProductPage({ params }: { params: Promise<{ productId: string }> }) {
  const { productId } = await params;
  const caller = await createServerCaller();

  let detail: Awaited<ReturnType<typeof caller.catalog.productDetail>>;
  try {
    detail = await caller.catalog.productDetail({ productId });
  } catch {
    notFound(); // malformed id → BAD_REQUEST; treat like a missing product
  }
  const [suppliers, memberships, session, locale] = await Promise.all([
    caller.suppliers.list({ includeInactive: true }),
    caller.onboarding.myMemberships(),
    auth(),
    getLocale(),
  ]);
  if (!detail) notFound();

  const active =
    memberships.find((m) => m.restaurantId === session?.user?.restaurantId) ?? memberships[0];
  const canEdit = active?.role === 'owner' || active?.role === 'manager';
  const name = displayName(detail.product.canonicalName, detail.product.nameEn, locale);

  return (
    <div>
      <Breadcrumbs name={name.primary} />
      <SectionHeader
        level={1}
        title={name.primary}
        subtitle={
          name.secondary ? (
            <span className="mb-1 block text-base text-subtle" lang="he">
              {name.secondary}
            </span>
          ) : undefined
        }
      />
      <ProductEditor detail={detail} suppliers={suppliers} canEdit={canEdit} />
      {canEdit && <MergePanel productId={detail.product.id} />}
    </div>
  );
}
