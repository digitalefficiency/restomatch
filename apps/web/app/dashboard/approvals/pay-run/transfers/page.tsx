import { notFound } from 'next/navigation';
import Link from 'next/link';
import { auth } from '@/auth';
import { EmptyState, SectionHeader } from '@/lib/components';
import { getT } from '@/lib/i18n/server';
import { bankTransfers as ns } from '@/lib/i18n/messages/bankTransfers';
import { createServerCaller } from '@/lib/trpc/server';
import { idsFrom, leaveOutFrom } from './ids';
import { Transfers } from './transfers';

/**
 * AU-19 · what to transfer to each supplier for the invoices chosen in the pay run, and, for a restaurant
 * with the bank file, the file and marking it as paid. Nothing here sends money.
 */
export default async function TransfersPage({ searchParams }: { searchParams: Promise<{ i?: string | string[]; o?: string | string[] }> }) {
  const q = await searchParams;
  const ids = idsFrom(q.i);
  const leaveOut = leaveOutFrom(q.o);
  const [t, data, session] = await Promise.all([getT(ns), createServerCaller().then((c) => c.bankTransfers.list({ invoiceIds: ids, leaveOut })), auth()]);
  if (!data.enabled) notFound();
  return (
    <div className="mx-auto max-w-5xl">
      <Link href="/dashboard/approvals/pay-run" className="touch-target mb-1 inline-flex min-h-6 items-center text-sub text-fg-secondary underline-offset-2 hover:text-fg hover:underline">
        {t('list.back')}
      </Link>
      <SectionHeader level={1} title={t('list.title')} />
      {ids.length === 0 && data.files.length === 0 ? (
        <EmptyState
          title={t('list.none')}
          action={
            <Link href="/dashboard/approvals/pay-run" className="font-medium text-fg underline underline-offset-2">
              {t('list.choose')}
            </Link>
          }
        />
      ) : (
        <Transfers data={data} ids={ids} leaveOut={leaveOut} isOwner={session?.user?.role === 'owner'} />
      )}
    </div>
  );
}
