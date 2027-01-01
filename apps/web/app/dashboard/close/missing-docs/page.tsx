import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Check, ChevronLeft, ChevronRight } from 'lucide-react';
import { auth } from '@/auth';
import { Breadcrumbs } from '@/lib/components';
import { formatDate } from '@/lib/i18n/format';
import { components } from '@/lib/i18n/messages/components';
import { missingDocs } from '@/lib/i18n/messages/missingDocs';
import { nav } from '@/lib/i18n/messages/nav';
import { getLocale, getT } from '@/lib/i18n/server';
import { createServerCaller } from '@/lib/trpc/server';
import { currentMonth, MAX_MONTHS_BACK, resolveMonth, shiftMonth } from '../steps';
import { MissingDocsTable } from './missing-docs-table';
import { SendReport } from './send-report';

const PATH = '/dashboard/close/missing-docs';
/** Receiving and the kitchen see no purchase ₪ (the procedures refuse them too). */
const ROLES = new Set(['owner', 'manager', 'bookkeeper']);

/** AU-18 · what is missing for a month, per supplier. Opens on last month. */
export default async function MissingDocsPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const { month: rawMonth } = await searchParams;
  const caller = await createServerCaller();
  const [session, memberships, locale, t, tn, tc] = await Promise.all([
    auth(),
    caller.onboarding.myMemberships(),
    getLocale(),
    getT(missingDocs),
    getT(nav),
    getT(components),
  ]);
  if (memberships.length === 0) redirect('/onboarding');
  const active = memberships.find((m) => m.restaurantId === session?.user?.restaurantId) ?? memberships[0]!;
  if (!ROLES.has(active.role)) notFound();

  const now = new Date();
  const thisMonth = currentMonth(now);
  const month = rawMonth ? resolveMonth(rawMonth, now) : shiftMonth(thisMonth, -1);
  const report = await caller.missingDocs.report({ month });

  const [y, m] = month.split('-').map(Number) as [number, number];
  const monthName = formatDate(new Date(Date.UTC(y, m - 1, 15)), locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const prev = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);
  const hasPrev = prev >= shiftMonth(thisMonth, -MAX_MONTHS_BACK);
  const hasNext = next <= thisMonth;
  const arrow =
    'inline-flex h-9 w-9 items-center justify-center rounded-control text-fg-secondary transition-colors duration-micro ease-standard hover:bg-surface-2 hover:text-fg max-lg:h-11 max-lg:w-11';
  const { notes, allocation, credits } = report.totals;

  return (
    <div data-testid="missing-docs-page">
      {/* At the desk the top bar already carries this trail. */}
      <div className="lg:hidden">
        <Breadcrumbs
          label={tc('breadcrumbs.label')}
          items={[{ label: tn('links.close'), href: `/dashboard/close?month=${month}` }, { label: t('title') }]}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <h1 tabIndex={-1} className="text-title-lg text-fg outline-none">
          {t('title')}
        </h1>
        <nav aria-label={t('monthLabel')} className="flex items-center">
          {hasPrev ? (
            <Link href={`${PATH}?month=${prev}`} aria-label={t('prevMonth')} className={arrow}>
              {/* RTL: "previous" points right. */}
              <ChevronRight className="h-5 w-5 ltr:-scale-x-100" aria-hidden />
            </Link>
          ) : (
            <span className="h-9 w-9 max-lg:h-11 max-lg:w-11" aria-hidden />
          )}
          <h2 className="min-w-32 text-center text-title-sm text-fg" data-testid="missing-docs-month">
            {monthName}
          </h2>
          {hasNext ? (
            <Link href={`${PATH}?month=${next}`} aria-label={t('nextMonth')} className={arrow}>
              <ChevronLeft className="h-5 w-5 ltr:-scale-x-100" aria-hidden />
            </Link>
          ) : (
            <span className="h-9 w-9 max-lg:h-11 max-lg:w-11" aria-hidden />
          )}
        </nav>
        {report.closed ? null : (
          <p className="text-body-sm text-fg-secondary" data-testid="missing-docs-open-month">
            {t('notClosed')}
          </p>
        )}
        {report.canSend && report.openItems > 0 ? <SendReport key={month} month={month} /> : null}
      </div>

      {report.openItems === 0 ? (
        <div
          className="mt-4 flex items-start gap-3 rounded-card border border-line-rule bg-surface px-4 py-5 shadow-e1"
          data-testid="missing-docs-empty"
        >
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-surface-2 text-fg-secondary">
            <Check className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <p className="text-row-title text-fg">{t('empty', { month: month.split('-').reverse().join('/') })}</p>
            <p className="mt-0.5 text-body-sm text-fg-secondary">
              {t(notes === null || allocation === null || credits === null ? 'emptyPartial' : 'emptyBody')}
            </p>
          </div>
        </div>
      ) : (
        <MissingDocsTable key={month} report={report} opensNotes={active.role !== 'bookkeeper'} />
      )}
    </div>
  );
}
