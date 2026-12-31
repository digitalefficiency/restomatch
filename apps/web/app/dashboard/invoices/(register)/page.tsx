import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import { TRPCError } from '@trpc/server';
import { auth } from '@/auth';
import { getLocale, getT } from '@/lib/i18n/server';
import { invoices as invoicesNs } from '@/lib/i18n/messages/invoices';
import { enabledFeatures } from '@/lib/ingest/features';
import { ddmmyyyy } from '@/lib/invoices/state';
import type { GapRole } from '@/lib/invoices/types';
import { AREA_TIME_ZONE } from '@/lib/invoices/words';
import { createServerCaller } from '@/lib/trpc/server';
import { holdReasonKeys } from '../hold-reasons';
import type { ListData, UnreadReason } from './model';
import { monthName, pickRegisterMonth } from './month';
import type { LinesView } from './other-views';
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
  const month = Array.isArray(monthParam) ? monthParam[0] : monthParam;
  const [caller, t, locale] = await Promise.all([createServerCaller(), getT(invoicesNs), getLocale()]);
  const now = new Date();
  // The invoices waiting for a person's reading (a failed or empty read, or a held one), of every
  // month, with their own error state: a failed read is never "none".
  const linesRead = caller.invoices.needsLines().then(
    (v) => v,
    () => null,
  );
  // An intake channel is on: only then "נכנסות" and its link (with both off the inbox is a 404).
  const featuresRead = enabledFeatures(restaurantId);

  let { monthOffset } = pickRegisterMonth({ param: month, now, currentMonthCount: 1 });
  let fellBack = false;
  let list: ListData | null = null;
  let intakeCount: number | null = null;
  let timeZone: string = AREA_TIME_ZONE;
  try {
    let data = await caller.invoices.list({ monthOffset });
    // The first days of a month: an empty current month opens the previous one, with a way back.
    const pick = pickRegisterMonth({ param: month, now, currentMonthCount: data.rows.length });
    if (pick.fellBack) {
      monthOffset = pick.monthOffset;
      fellBack = true;
      data = await caller.invoices.list({ monthOffset });
    }
    timeZone = data.timeZone;
    intakeCount = data.counts.intake;
    list = { rows: data.rows, places: data.places, open: data.open, totalInclVatAgorot: data.totals.totalInclVatAgorot };
  } catch (err) {
    if (err instanceof TRPCError && err.code === 'FORBIDDEN') notFound();
    // An error state with a retry inside the screen, never an empty month of ₪0.
  }

  const [needsLines, features] = await Promise.all([linesRead, featuresRead]);
  const lines: LinesView | null = needsLines && {
    count: needsLines.count,
    rows: needsLines.rows.map((r) => {
      const held = r.reason === 'held';
      return {
        id: r.id,
        supplier: (locale === 'en' && r.supplierNameEn ? r.supplierNameEn : r.supplierName) ?? t('needsLines.noSupplier'),
        meta: [ddmmyyyy(r.invoiceDate, locale, timeZone), r.invoiceNumber ?? t('needsLines.noNumber')].filter(Boolean).join(' · '),
        held,
        reason: held ? null : t(`needsLines.reason.${r.reason}`),
        chips: holdReasonKeys(r.reviewReasons).map((k) => t(`needsLines.held.${k}`)),
        open: t(viewer === 'bookkeeper' ? 'needsLines.openReadOnly' : held ? 'needsLines.openHeld' : 'needsLines.open'),
      };
    }),
  };
  const unread: Record<string, UnreadReason> = Object.fromEntries((needsLines?.rows ?? []).map((r) => [r.id, r.reason]));

  return (
    <RegisterClient
      list={list}
      lines={lines}
      unread={unread}
      intake={features.includes('ingestWhatsapp') || features.includes('ingestEmail') ? { count: intakeCount } : null}
      viewer={viewer}
      monthParam={month ?? null}
      monthOffset={monthOffset}
      monthLabel={monthName(monthOffset, now, locale)}
      fellBack={fellBack}
      timeZone={timeZone}
      nowMs={now.getTime()}
    />
  );
}
