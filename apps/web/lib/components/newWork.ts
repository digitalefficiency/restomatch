import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';

/**
 * What the server tells this role about NEW paid work (`settings.newWork`, `settings.planUsage`).
 * The server trims it per role: only the owner's carries a reason and dates.
 */
export type NewWorkInput = NonNullable<inferRouterOutputs<AppRouter>['settings']['newWork']>;

/** New invoices are not being read now. In the days of grace they still are, so a notice alone is not enough. */
export function newWorkStopped(notice: NewWorkInput | null | undefined): boolean {
  return !!notice && !notice.open;
}

export type NewWorkLineKey =
  | 'trialGrace'
  | 'trialStopped'
  | 'paymentFailed'
  | 'canceledUntil'
  | 'canceledOn'
  | 'canceled'
  | 'management'
  | 'floor';

export interface NewWorkLine {
  key: NewWorkLineKey;
  date?: Date | string;
  until?: Date | string;
  /** Where the owner goes from here. The app takes no payment, so a failed charge leads to a person. */
  action?: 'plans' | 'contact';
}

/** The one line that is true for this role now; null when there is none. A date appears only if it is on record. */
export function newWorkLine(notice: NewWorkInput): NewWorkLine | null {
  if (notice.audience !== 'owner') return { key: notice.audience };
  const { reason, open, since, until } = notice;
  if (reason === 'trial_ended' && since) {
    return open && until
      ? { key: 'trialGrace', date: since, until, action: 'plans' }
      : { key: 'trialStopped', date: since, action: 'plans' };
  }
  if (reason === 'payment_failed') return { key: 'paymentFailed', action: 'contact' };
  if (reason === 'canceled') {
    if (open) return until ? { key: 'canceledUntil', until, action: 'plans' } : null;
    return since ? { key: 'canceledOn', date: since, action: 'plans' } : { key: 'canceled', action: 'plans' };
  }
  return null;
}
