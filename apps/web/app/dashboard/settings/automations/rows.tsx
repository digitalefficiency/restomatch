'use client';

import type { UserRole } from '@restomatch/db';
import { Badge, cn } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatDateTime, formatNumber } from '@/lib/i18n/format';
import { automations as ns } from '@/lib/i18n/messages/automations';
import { labelForRole } from '@/lib/roles';

/** One row of automations.list / listForAdmin (dates arrive serialised). */
export interface AutomationRowView {
  id: string;
  key: string;
  kind: 'flag' | 'option' | 'always';
  controlKey: string | null;
  audience: ReadonlyArray<UserRole>;
  carriesIls: boolean;
  on: boolean;
  controllable: boolean;
  killed: boolean;
  blockedBy: string | null;
  measured: boolean;
  lastRunAt: Date | string | null;
  countThisWeek: number | null;
}

type T = ReturnType<typeof useT<typeof ns.he>>;

/** Typed access to the per-row copy (keys come from the server registry). */
export function itemText(t: T, key: string, part: 'name' | 'what' | 'when'): string {
  return t(`items.${key}.${part}` as Parameters<T>[0]);
}

/** Who gets it, ready for a sentence: "לבעלים ולניהול" / "to the owner and manager". */
export function audienceText(t: T, audience: ReadonlyArray<UserRole>, locale: 'he' | 'en'): string {
  return audience
    .map((r, i) => {
      const label = labelForRole(r, locale);
      const role = locale === 'en' ? label.toLowerCase() : label;
      return t(i === 0 ? 'audience.first' : i === audience.length - 1 ? 'audience.last' : 'audience.middle', { role });
    })
    .join('');
}

/**
 * The read-only part of a row: name, one sentence, and a grey line that says when,
 * to whom, with or without amounts, and the last run. The switch (owner only) is
 * passed in as `control` and carries on / off by itself; a reader without a switch
 * gets the state as a tag instead.
 */
export function AutomationRowBody({ row, control }: { row: AutomationRowView; control?: React.ReactNode }) {
  const t = useT(ns);
  const locale = useLocale();
  // Off, and why: said in words under the row, so no tag repeats it.
  const reason = row.killed ? t('row.killed') : row.blockedBy ? t('row.blocked') : null;
  const always = row.kind === 'always';
  const adminOnly = !always && !row.controllable;
  const showState = !control && !always && !reason && (!adminOnly || !row.on);
  const run = !row.measured
    ? t('row.notMeasured')
    : !row.lastRunAt
      ? t('row.neverRan')
      : row.countThisWeek === null
        ? t('row.lastRun', { when: formatDateTime(row.lastRunAt, locale) })
        : t('row.lastRunWeek', {
            when: formatDateTime(row.lastRunAt, locale),
            count: formatNumber(row.countThisWeek, locale),
          });

  return (
    <li data-automation={row.key} className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-ink">{itemText(t, row.key, 'name')}</h3>
          {showState ? <Badge tone={row.on ? 'accent' : 'neutral'}>{row.on ? t('row.on') : t('row.off')}</Badge> : null}
          {always ? <Badge tone="neutral">{t('row.always')}</Badge> : null}
          {adminOnly && !reason ? <Badge tone="neutral">{t('row.adminOnly')}</Badge> : null}
        </div>
        <p className="text-sm text-ink">{itemText(t, row.key, 'what')}</p>
        <p className="text-sm text-muted">
          {t('row.line', {
            when: itemText(t, row.key, 'when'),
            audience: audienceText(t, row.audience, locale),
            amounts: row.carriesIls ? t('row.withIls') : t('row.noIls'),
            run,
          })}
        </p>
        {reason ? <p className={cn('text-sm', row.killed ? 'text-warn' : 'text-muted')}>{reason}</p> : null}
      </div>
      {control ? <div className="shrink-0">{control}</div> : null}
    </li>
  );
}
