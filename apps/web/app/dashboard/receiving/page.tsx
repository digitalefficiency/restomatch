import { redirect } from 'next/navigation';
import { TRPCError } from '@trpc/server';
import { createServerCaller } from '@/lib/trpc/server';
import { LinkButton, SectionHeader } from '@/lib/components';
import { PageHeader } from '@/lib/components/PageHeader';
import { getLocale, getT } from '@/lib/i18n/server';
import { receiving } from '@/lib/i18n/messages/receiving';
import { overview } from '@/lib/i18n/messages/overview';
import { nav } from '@/lib/i18n/messages/nav';
import { auth } from '@/auth';
import { enabledFeatures } from '@/lib/ingest/features';
import { ReceiverPwa } from '@/lib/pwa/ReceiverPwa';
import { snapshotPathsFor } from '@/lib/pwa/fieldSnapshot';
import { deliveriesHref } from '@/lib/nav/deliveries';
import { buildBoard } from '../home/board';
import { ReceivingBoard } from '../home/receiving-board';
import { ReceiptView } from '../home/receipt-view';
import { WalkInDoor } from './walk-in-door';
import { WalkInReview } from './walk-in-review';
import { ReceiptsList, receiptWords } from './receipts-list';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The receiving board (W1-05): today's trucks with one state-labelled action
 * each, late ones carried over, and closed receipts opened read-only
 * (`?receipt=<poId>`) instead of re-entering the wizard.
 *
 * That is the owner's and the manager's page. For a receiver it is the second tab,
 * "קבלות" (UNSLOP-08): only what was already received. Their deliveries wait on "היום".
 *
 * No loading.tsx beside this page: a receipt opens on this same route, and a route-level
 * skeleton leaves such a tap hanging in a production build (scripts/check-soft-nav.mjs).
 */
export default async function ReceivingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const receiptPo = typeof sp.receipt === 'string' && UUID.test(sp.receipt) ? sp.receipt : null;
  const caller = await createServerCaller();
  const session = await auth();
  const [expectations, memberships, locale, t, to, tn, features] = await Promise.all([
    caller.receiving.todayExpectations({ includeLate: true }),
    caller.onboarding.myMemberships(),
    getLocale(),
    getT(receiving),
    getT(overview),
    getT(nav),
    enabledFeatures(session?.user?.restaurantId),
  ]);

  const notFound = (err: unknown) => {
    if (err instanceof TRPCError && err.code === 'NOT_FOUND') return null;
    throw err;
  };
  const [closed, po] = receiptPo
    ? await Promise.all([
        caller.receiving.getReceipt({ poId: receiptPo }).catch(notFound),
        caller.receiving.getPo({ poId: receiptPo }).catch(notFound),
      ])
    : [null, null];
  // Who may receive goods (startReceipt's roles) may open a follow-up delivery.
  const role = (memberships.find((m) => m.restaurantId === session?.user?.restaurantId) ?? memberships[0])?.role;
  const canReopen = role === 'owner' || role === 'manager' || role === 'receiver';
  // Goods that came without an order: the owner and management see what was counted, and answer.
  const walkInAnswer = po?.walkIn && (role === 'owner' || role === 'manager') ? await caller.walkIn.review({ poId: receiptPo! }).catch(notFound) : null;
  const supplierName = po ? (locale === 'en' && po.supplierNameEn ? po.supplierNameEn : po.supplierName) : '';
  const receiver = role === 'receiver';
  // A home-screen icon from when the app started on this address (a phone never learns the new one).
  if (receiver && sp.source === 'pwa') redirect(`${deliveriesHref(role)}?source=pwa`);
  const received = receiver ? buildBoard(expectations).received : [];

  return (
    <div>
      {features.includes('receiverPwa') && session?.user?.restaurantId && session.user.id && role ? (
        <ReceiverPwa
          restaurantId={session.user.restaurantId}
          userId={session.user.id}
          role={role}
          // Offline shell (W2-05): the board and every still-open delivery stay readable with zero bars.
          snapshotPaths={snapshotPathsFor(role, expectations)}
          listedAt={receiver ? Date.now() : undefined}
        />
      ) : null}
      {receiver ? (
        <PageHeader
          route="receiving"
          // The tab's own word: one name for the place, in the bar and on the page.
          title={tn('bar.receipts')}
          context={!receiptPo && received.length > 0 ? to('board.receipts.count', { count: received.length }) : undefined}
        />
      ) : (
        <SectionHeader level={1} title={t('inbox.title')} subtitle={t('inbox.subtitle')} />
      )}

      {receiptPo && walkInAnswer ? (
        <div className="space-y-4">
          <LinkButton variant="tertiary" size="sm" className="min-h-11" href="/dashboard/receiving">
            {to('board.receipt.back')}
          </LinkButton>
          <WalkInReview review={walkInAnswer} place="receipt" />
        </div>
      ) : receiptPo ? (
        closed && closed.status !== 'pending' ? (
          <ReceiptView
            receipt={closed}
            poId={receiptPo}
            canReopen={canReopen}
            supplierName={supplierName}
            tolerance={po?.tolerance}
            t={receiver ? receiptWords(to) : to}
            locale={locale}
          />
        ) : (
          <p role="status" className="rounded-2xl border border-line bg-surface p-4 text-sm text-muted">
            {to('board.receipt.notFound')}
          </p>
        )
      ) : receiver ? (
        <ReceiptsList received={received} t={to} locale={locale} />
      ) : (
        <ReceivingBoard
          rows={expectations}
          t={to}
          locale={locale}
          door={(emptyDay) => (canReopen ? <WalkInDoor primary={emptyDay} canAddSupplier /> : null)}
        />
      )}
    </div>
  );
}
