import { notFound } from 'next/navigation';
import { auth } from '@/auth';
import Link from 'next/link';
import { SectionHeader } from '@/lib/components';
import { getT } from '@/lib/i18n/server';
import { payRun as payRunNs } from '@/lib/i18n/messages/payRun';
import { createServerCaller } from '@/lib/trpc/server';
import { PastInvoices } from './past-invoices';

/** The first day: the owner marks together the invoices that were paid before anything here recorded it. */
export default async function PastPaymentsPage() {
  const session = await auth();
  if (session?.user?.role !== 'owner') notFound();
  const [t, data] = await Promise.all([getT(payRunNs), createServerCaller().then((c) => c.payRun.list({ monthOffset: 0 }))]);
  if (!data.enabled || !data.markPaidEnabled) notFound();
  // Up to the end of last month by default: this month's are marked one by one, with their day.
  const [y, m] = data.today.split('-').map(Number);
  const until = new Date(Date.UTC(y!, m! - 1, 0)).toISOString().slice(0, 10);
  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/dashboard/approvals/pay-run" className="touch-target mb-1 inline-flex min-h-6 items-center text-sub text-fg-secondary underline-offset-2 hover:text-fg hover:underline">
        {t('past.back')}
      </Link>
      <SectionHeader level={1} title={t('past.title')} />
      <PastInvoices initialUntil={until} today={data.today} />
    </div>
  );
}
