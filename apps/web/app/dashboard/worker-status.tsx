import { Clock } from 'lucide-react';
import { withDeadline } from '@restomatch/queue';
import { getT } from '@/lib/i18n/server';
import { nav } from '@/lib/i18n/messages/nav';
import { evaluateHeartbeat, type HeartbeatStatus } from '@/lib/workerHeartbeat';
import { readHeartbeatRaw } from '@/lib/workerHeartbeatStore';

/** The banner may add at most this much to a dashboard render. */
export const HEARTBEAT_READ_DEADLINE_MS = 1_500;

/**
 * Starts the heartbeat read. It never rejects: a DB hiccup or the deadline
 * resolves to null (no banner), so the layout can start it early and drop it on a
 * redirect.
 */
export function readWorkerStatus(): Promise<HeartbeatStatus | null> {
  return withDeadline(readHeartbeatRaw(), HEARTBEAT_READ_DEADLINE_MS, () => new Error('heartbeat read timed out')).then(
    (raw) => evaluateHeartbeat(raw),
    () => null, // DB hiccup: don't block the dashboard on a status banner.
  );
}

/**
 * "Processing delayed" note (plan v2, Wave 0; one neutral line since UX wave 1). Renders nothing while the worker
 * beats. When the heartbeat is missing/stale, tells the receiver that uploaded
 * invoices are queued and will be processed once the worker is back — instead of
 * the silent 30-second spinner the audit found.
 * It renders in the shell, never in a Suspense boundary: streamed in after the
 * page, it pushed every page ~110 px down (CLS 0.10–0.12 at 390 px; W1-06 budget
 * ≤ 0.05).
 */
export async function WorkerStatusBanner({ status: pending }: { status: Promise<HeartbeatStatus | null> }) {
  const status = await pending;
  if (!status || status.state === 'ok') return null;
  const t = await getT(nav);
  const minutes = status.state === 'stale' ? Math.round(status.ageMs / 60_000) : null;
  // A calm one-line note, not a warning: nothing is lost and nobody has to act
  // (UX wave 1). The minutes since the last beat go in the tooltip, not the line.
  return (
    <p
      role="status"
      title={minutes !== null ? t('worker.lastBeat', { minutes }) : undefined}
      className="mb-4 flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted print:hidden"
    >
      <Clock className="h-4 w-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
      <span className="min-w-0 sm:truncate">
        <span className="font-medium text-ink">{t('worker.title')}</span> {t('worker.body')} {t('worker.ownerNotified')}
      </span>
    </p>
  );
}
