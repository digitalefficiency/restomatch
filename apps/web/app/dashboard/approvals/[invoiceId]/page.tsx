import { notFound } from 'next/navigation';
import { auth } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { LinkButton, SectionHeader, cn } from '@/lib/components';
import { enabledFeatures } from '@/lib/ingest/features';
import { getT } from '@/lib/i18n/server';
import { approvals } from '@/lib/i18n/messages/approvals';
import { ApprovalsList } from '../list';
import { PAGE_TOP, TITLE_ROW } from '../phone-head';
import { WalkInReview } from '../../receiving/walk-in-review';
import { whoDecidesData } from '../who-decides-data';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * W2-04 §5.7 — the mobile landing of a push / e-mail ("דרושה החלטה"): ONE
 * invoice's gaps, one thumb card at a time, the 50/50 48 px pair pinned to
 * the bottom; deciding brings up the next card. The same decision path as the
 * queue (`ApprovalsList` in landing mode). A foreign invoice id simply has no
 * rows (the queue's `invoiceIds` filter is tenant-scoped) → the done state.
 */
export default async function ApprovalInvoicePage({ params }: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = await params;
  if (!UUID.test(invoiceId)) notFound();
  const filters = { invoiceIds: [invoiceId] };
  const caller = await createServerCaller();
  const [t, queue, summary, decided, effective, session, memberships] = await Promise.all([
    getT(approvals),
    caller.approvals.myQueue({ limit: 50, ...filters, scope: 'all' }),
    caller.approvals.queueSummary(filters),
    // INV-04 slice 7: the invoice's decisions of today, stepped through after its open gaps.
    caller.approvals.decided({ period: 'today', ...filters }).catch(() => null),
    caller.settings.effective().catch(() => null),
    auth(),
    caller.onboarding.myMemberships(),
  ]);
  const features = await enabledFeatures(session?.user?.restaurantId);
  const viewerRole =
    (memberships.find((m) => m.restaurantId === session?.user?.restaurantId) ?? memberships[0])?.role ?? null;
  // The goods of this invoice came without an order (owner decision 21): the answer comes before the invoice's own.
  const walkIn = viewerRole === 'owner' || viewerRole === 'manager' ? await caller.walkIn.forInvoice({ invoiceId }).catch(() => null) : null;
  return (
    <div className={cn('mx-auto max-w-xl', PAGE_TOP)}>
      <SectionHeader
        level={1}
        className={TITLE_ROW}
        title={t('desk.landingTitle')}
        action={
          <LinkButton href="/dashboard/approvals" variant="secondary" size="sm" className="touch-target">
            {t('desk.landingBack')}
          </LinkButton>
        }
      />
      {walkIn && walkIn.state !== 'confirmed' ? (
        <div className="mb-4">
          <WalkInReview review={walkIn} invoiceId={invoiceId} place="invoice" />
        </div>
      ) : null}
      <ApprovalsList
        initial={queue}
        initialSummary={summary}
        initialDecided={decided}
        whoDecides={effective ? whoDecidesData(effective, features.includes('consolidatedMatch')) : null}
        filters={filters}
        filtered
        // INV-04 (SPEC §5.5): the empty landing's title is "כל הפערים בחשבונית טופלו" (never "הכול מטופל"); it was the
        // description, and is not said twice. No way out in the state: the header links back to the queue.
        filteredTitle={t('desk.landingDone')}
        viewerRole={viewerRole}
        // #418: the server's clock for this render — the deadline days hydrate unchanged.
        nowMs={Date.now()}
        landing
      />
    </div>
  );
}
