import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { TRPCError } from '@trpc/server';
import { auth } from '@/auth';
import { getLocale, getT } from '@/lib/i18n/server';
import { invoices } from '@/lib/i18n/messages/invoices';
import { enabledFeatures } from '@/lib/ingest/features';
import type { GapRole } from '@/lib/invoices/types';
import { createServerCaller } from '@/lib/trpc/server';
import { noDataCtaFor } from '../../leaks/states';
import { readMonth } from './read-month';
import { RegisterClient } from './register-client';
import { RegisterSkeleton } from './register-skeleton';

export const dynamic = 'force-dynamic';

/**
 * No route-level loading.tsx here: on a same-route navigation (the previous or the next month) it
 * replaced the whole page and could leave the transition suspended (W1-04's soft-nav gate, as
 * `approvals/page.tsx` records). An un-keyed Suspense inside the page streams the skeleton on the
 * first load only; a later month keeps the current one on screen until the new one is ready.
 */
// Cast wrapper: two @types/react majors are hoisted in the workspace (STATE.md).
const SuspenseBoundary = Suspense as unknown as React.ComponentType<{
  fallback: React.ReactNode;
  children?: React.ReactNode;
}>;

type SearchParams = Promise<{ month?: string | string[] }>;

/** The roles that enter this area, each with its own "אצלכם". The receiver and the chef never do. */
const viewerOf = (role: string | null | undefined): GapRole | null =>
  role === 'owner' || role === 'manager' || role === 'bookkeeper' ? role : null;

/**
 * INV-02 · the invoices list (W2-02's register, SPEC §3): where each invoice of the month stands.
 * One sentence, one card per place with sums that add up to the month, and rows that say with whom
 * their gap is and why. It reads only: a decision is made on the approvals desk.
 */
export default async function InvoicesListPage({ searchParams }: { searchParams: SearchParams }) {
  const session = await auth();
  const viewer = viewerOf(session?.user?.role);
  if (!viewer) notFound();
  return (
    <SuspenseBoundary fallback={<RegisterSkeleton />}>
      <Register searchParams={searchParams} viewer={viewer} restaurantId={session?.user?.restaurantId} />
    </SuspenseBoundary>
  );
}

async function Register({
  searchParams,
  viewer,
  restaurantId,
}: {
  searchParams: SearchParams;
  viewer: GapRole;
  restaurantId: Parameters<typeof enabledFeatures>[0];
}) {
  const { month: monthParam } = await searchParams;
  const month = (Array.isArray(monthParam) ? monthParam[0] : monthParam) ?? null;
  const [caller, locale, t] = await Promise.all([createServerCaller(), getLocale(), getT(invoices)]);
  const [read, features] = await Promise.all([
    readMonth(caller.invoices, { month, viewer, locale, now: new Date() }, (err) => {
      if (err instanceof TRPCError && err.code === 'FORBIDDEN') notFound();
    }),
    enabledFeatures(restaurantId),
  ]);
  return (
    <>
      {/* Paper alone: Chromium cuts a side off a right-to-left page that is not printed at 100 %. The list keeps its direction. */}
      <style>{'@page { direction: ltr; }'}</style>
      <RegisterClient
        sent={read}
        intakeOn={features.includes('ingestWhatsapp') || features.includes('ingestEmail')}
        releases={features.includes('consolidatedMatch')}
        viewer={viewer}
        monthParam={month}
        firstInvoice={noDataCtaFor(viewer, t('list.actions.firstInvoice'))}
      />
    </>
  );
}
