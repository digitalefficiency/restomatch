'use client';

import { useLocale, useT } from '@/lib/i18n/client';
import { formatDay } from '@/lib/i18n/format';
import { components } from '@/lib/i18n/messages/components';
import { LinkButton } from './Button';
import { cnMerge as cn } from './cn';
import { newWorkLine, newWorkStopped, type NewWorkInput } from './newWork';

/**
 * One line about new invoices when the plan no longer covers reading them. The owner reads what
 * stopped, since when and what to do; management that it stopped; receiver and kitchen that new
 * invoices wait (never a price, a debt or a reason). Calm tone: everything that exists stays open.
 */
export function NewWorkNotice({
  notice,
  newTab = false,
  className,
}: {
  notice: NewWorkInput | null | undefined;
  /** Mid-receipt the owner's link opens beside the count, not instead of it. */
  newTab?: boolean;
  className?: string;
}) {
  const t = useT(components);
  const locale = useLocale();
  const line = notice ? newWorkLine(notice) : null;
  if (!notice || !line) return null;
  return (
    <div
      role="status"
      data-testid={`new-work-${notice.audience}`}
      className={cn('flex flex-wrap items-center justify-between gap-3 rounded-md bg-surface-2 px-3 py-2 text-sm text-ink', className)}
    >
      <div className="min-w-0 flex-1 basis-60">
        <p>
          {t(`entitlement.newWork.${line.key}`, {
            date: line.date ? formatDay(line.date, locale) : '',
            until: line.until ? formatDay(line.until, locale) : '',
          })}
        </p>
        {notice.audience === 'owner' && newWorkStopped(notice) ? <p className="text-muted">{t('entitlement.newWork.kept')}</p> : null}
      </div>
      {line.action ? (
        <LinkButton
          href={line.action === 'plans' ? '/pricing' : '/#lead'}
          variant="secondary"
          size="lg"
          {...(newTab ? { target: '_blank', rel: 'noopener' } : {})}
        >
          {t(`entitlement.newWork.actions.${line.action}`)}
        </LinkButton>
      ) : null}
    </div>
  );
}
