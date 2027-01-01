'use client';

import { trpc } from '@/lib/trpc/client';
import { NewWorkNotice } from './NewWorkNotice';
import { newWorkStopped } from './newWork';

/**
 * An invoice that was not read carries one reason for two causes: the month's scans ran out, or
 * new work stopped. Asks the server which one holds; `children` is the text for the month's scans,
 * and what shows when the answer cannot be had (offline, an error).
 */
export function QuotaReason({ children, newTab }: { children: React.ReactNode; newTab?: boolean }) {
  const newWork = trpc.settings.newWork.useQuery(undefined, { retry: false });
  if (newWork.isPending && newWork.fetchStatus === 'fetching') return null;
  return newWorkStopped(newWork.data) ? <NewWorkNotice notice={newWork.data} newTab={newTab} className="bg-transparent p-0 text-[length:inherit]" /> : <>{children}</>;
}
