'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import type { MissingDocsReport } from '@restomatch/api';
import { Button, Money, UntilGone, cn } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import { missingDocs } from '@/lib/i18n/messages/missingDocs';
import { originalProps } from '@/lib/i18n/original';
import { basisText } from '@/lib/invoices/words';
import { trpc } from '@/lib/trpc/client';
import { RequestSheet } from './request-sheet';

type Report = MissingDocsReport;
type Supplier = Report['suppliers'][number];
type Basis = 'excl' | 'incl' | 'vat';

/** The VAT comes last, behind a rule: it is never read together with the other amounts. */
const PARTS = ['notes', 'invoices', 'credits', 'allocation'] as const;
type Part = (typeof PARTS)[number];

/** Supplier, the four parts, the action: one set of columns for the head and every line. */
const LINE =
  'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 lg:grid-cols-[minmax(0,1.3fr)_repeat(4,minmax(7.5rem,1fr))_8.5rem] lg:gap-x-6';
/** The VAT is its own figure: a rule before its column, on every line. */
const VAT_COLUMN = 'lg:self-stretch lg:border-s lg:border-line-rule lg:ps-6';
const LINK = 'touch-target inline-flex items-center text-fg-link underline-offset-2 hover:underline';

function Amount({ agorot, basis }: { agorot: number; basis: Basis }) {
  const locale = useLocale();
  return (
    <span className="whitespace-nowrap" data-basis={basis}>
      <Money agorot={agorot} context="line" split quietParts />{' '}
      <span className="text-caption text-fg-tertiary">{basisText(basis, locale)}</span>
    </span>
  );
}

const amountsOf = (r: Report, part: Part): Array<[Basis, number]> => {
  const { notes, invoices, allocation, credits } = r.totals;
  const all: Array<[Basis, number]> =
    part === 'notes'
      ? [['excl', notes?.valueExclAgorot ?? 0]]
      : part === 'invoices'
        ? [['incl', invoices.totalInclAgorot]]
        : part === 'allocation'
          ? [['vat', allocation?.vatAgorot ?? 0]]
          : (['excl', 'incl', 'vat'] as const).map((b) => [b, credits?.owed[b] ?? 0]);
  return all.filter(([, agorot]) => agorot > 0);
};
const countOf = (s: Supplier, part: Part): number =>
  part === 'notes'
    ? s.notesWithoutInvoice.length
    : part === 'invoices'
      ? s.invoicesWithoutNote.length
      : part === 'allocation'
        ? s.missingAllocation.length
        : (s.creditsOwed?.count ?? 0);
/** Something a supplier can answer: an unbilled note, or a number while its VAT can still be deducted. */
const canAsk = (s: Supplier) => s.supplierId !== null && (s.notesWithoutInvoice.length > 0 || s.missingAllocation.some((a) => a.daysLeft >= 0));

/**
 * The month's list: the head carries each part's count and amount on its own VAT basis, each supplier
 * one line of counts that opens into its documents. Nothing is added across parts.
 */
export function MissingDocsTable({ report, opensNotes }: { report: Report; opensNotes: boolean }) {
  const t = useT(missingDocs);
  const locale = useLocale();
  const n = (v: number) => formatNumber(v, locale);
  // One supplier alone has nothing to compare with: its documents show at once.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(report.suppliers.length === 1 ? [report.suppliers[0]!.supplierId ?? ''] : []));
  const [asking, setAsking] = useState<{ id: string; name: string } | null>(null);
  const draft = trpc.missingDocs.requestDraft.useMutation();
  const ask = (id: string, name: string) => {
    setAsking({ id, name });
    draft.mutate({ supplierId: id, month: report.month });
  };
  const nameOf = (s: Supplier) => (locale === 'en' ? s.nameEn : null) ?? s.name ?? t('noSupplier');
  const totalOf = (part: Part) => report.totals[part];

  return (
    <div className="mt-4 overflow-hidden rounded-card border border-line-rule bg-surface shadow-e1" data-testid="missing-docs">
      <div className={cn(LINE, 'border-b border-line-rule py-3 lg:items-start')}>
        <p className="text-sub text-fg-secondary max-lg:hidden">{t('supplier')}</p>
        <dl className="contents">
          {PARTS.map((part) => {
            const total = totalOf(part);
            return (
              <div
                key={part}
                data-part={part}
                className={cn(
                  'max-lg:col-span-2 max-lg:flex max-lg:items-baseline max-lg:justify-between max-lg:gap-4 max-lg:py-1.5',
                  part === 'allocation' && cn(VAT_COLUMN, 'max-lg:mt-1 max-lg:border-t max-lg:border-line-rule max-lg:pt-2.5'),
                )}
              >
                <dt className="text-sub text-fg-secondary">{t(`part.${part}`)}</dt>
                <dd className="max-lg:text-end lg:mt-0.5" data-testid={`missing-docs-total-${part}`}>
                  {total === null ? (
                    <span className="text-body-sm text-fg-tertiary">{t('off')}</span>
                  ) : (
                    <>
                      <span className="text-metric-sm text-fg">{n(total.count)}</span>
                      {amountsOf(report, part).map(([basis, agorot]) => (
                        <span key={basis} className="block text-body-sm text-fg-secondary">
                          <Amount agorot={agorot} basis={basis} />
                        </span>
                      ))}
                    </>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      </div>

      <ul className="divide-y divide-line-rule" aria-label={t('table')}>
        {report.suppliers.map((s) => {
          const key = s.supplierId ?? '';
          const isOpen = open.has(key);
          const name = nameOf(s);
          const detail = `missing-docs-${key || 'none'}`;
          return (
            <li key={key} data-supplier={key} data-testid="missing-docs-supplier">
              <div className={cn(LINE, 'min-h-12 py-1.5')}>
                <div className="min-w-0">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={detail}
                    onClick={() =>
                      setOpen((was) => {
                        const now = new Set(was);
                        if (!now.delete(key)) now.add(key);
                        return now;
                      })
                    }
                    className="touch-target inline-flex max-w-full items-center gap-1.5 rounded-control text-start text-row-title text-fg"
                  >
                    <span className="truncate" {...originalProps(name)}>
                      {name}
                    </span>
                    <ChevronDown
                      className={cn('h-4 w-4 shrink-0 text-fg-tertiary transition-transform duration-micro ease-standard motion-reduce:transition-none', isOpen && 'rotate-180')}
                      aria-hidden="true"
                    />
                  </button>
                  <span className="block text-sub text-fg-secondary lg:hidden">{t('items', { count: s.openItems })}</span>
                </div>
                {PARTS.map((part) => {
                  const count = countOf(s, part);
                  return (
                    <span
                      key={part}
                      className={cn('flex items-center text-body-sm tabular-nums max-lg:hidden', count > 0 ? 'text-fg' : 'text-fg-tertiary', part === 'allocation' && VAT_COLUMN)}
                    >
                      <span className="sr-only">{t(`part.${part}`)}: </span>
                      {totalOf(part) === null ? '—' : n(count)}
                    </span>
                  );
                })}
                <span className="text-end">
                  {canAsk(s) ? (
                    <Button variant="secondary" size="sm" onClick={() => ask(s.supplierId!, name)} aria-label={`${t('request.cta')}: ${name}`} data-testid="missing-docs-ask">
                      {t('request.cta')}
                    </Button>
                  ) : null}
                </span>
              </div>
              <div id={detail} hidden={!isOpen} className="space-y-4 px-4 pb-4 pt-1">
                {isOpen ? <Documents supplier={s} opensNotes={opensNotes} /> : null}
              </div>
            </li>
          );
        })}
      </ul>
      <UntilGone>
        {asking ? (
          <RequestSheet
            key={asking.id}
            name={asking.name}
            draft={draft.data}
            failed={draft.isError}
            onRetry={() => ask(asking.id, asking.name)}
            onClose={() => setAsking(null)}
          />
        ) : null}
      </UntilGone>
    </div>
  );
}

/** One supplier's documents, a section for each part that has any. */
function Documents({ supplier: s, opensNotes }: { supplier: Supplier; opensNotes: boolean }) {
  const t = useT(missingDocs);
  const locale = useLocale();
  const day = (iso: string | null) => (iso ? formatDate(iso, locale) : t('noDate'));
  const invoiceLabel = (number: string | null) => (number ? t('invoice', { number }) : t('invoiceNoNumber'));
  const invoiceHref = (id: string) => `/dashboard/invoices/${id}`;
  return (
    <>
      <Section part="notes" count={s.notesWithoutInvoice.length}>
        {s.notesWithoutInvoice.map((d) => (
          <Row
            key={d.grId}
            // The bookkeeper does not open receiving: the supplier's ledger lists the same note, by month.
            href={opensNotes && d.poId ? `/dashboard/receiving/${d.poId}` : `/dashboard/suppliers/${s.supplierId}?tab=ledger`}
            label={d.number ? t('note', { number: d.number }) : t('noteNoNumber')}
            about={day(d.day)}
            amount={d.valueExclAgorot > 0 ? <Amount agorot={d.valueExclAgorot} basis="excl" /> : null}
          />
        ))}
      </Section>
      <Section part="invoices" count={s.invoicesWithoutNote.length}>
        {s.invoicesWithoutNote.map((d) => (
          <Row
            key={d.invoiceId}
            href={invoiceHref(d.invoiceId)}
            label={invoiceLabel(d.invoiceNumber)}
            about={day(d.day)}
            amount={<Amount agorot={d.totalInclAgorot} basis="incl" />}
          />
        ))}
      </Section>
      <Section
        part="credits"
        count={s.creditsOwed?.count ?? 0}
        action={
          <Link href={`/dashboard/recovery?tab=track${s.supplierId ? `&open=${s.supplierId}` : ''}`} className={cn(LINK, 'text-sub')}>
            {t('toCredits')}
          </Link>
        }
      >
        {s.creditsOwed?.claims.map((c) => (
          <Row
            key={c.claimId}
            href={c.invoiceId ? invoiceHref(c.invoiceId) : null}
            label={invoiceLabel(c.invoiceNumber)}
            about={t('asked', { days: c.days })}
            amount={<Amount agorot={c.owedAgorot} basis={c.basis} />}
          />
        ))}
      </Section>
      <Section part="allocation" count={s.missingAllocation.length}>
        {s.missingAllocation.map((d) => (
          <Row
            key={d.invoiceId}
            href={invoiceHref(d.invoiceId)}
            label={invoiceLabel(d.invoiceNumber)}
            about={[day(d.day), d.daysLeft < 0 ? t('deductClosed') : d.requestedAt ? t('numberAsked', { date: formatDate(d.requestedAt, locale) }) : null]
              .filter(Boolean)
              .join(' · ')}
            amount={<Amount agorot={d.vatAgorot} basis="vat" />}
          />
        ))}
      </Section>
    </>
  );
}

function Section({ part, count, action, children }: { part: Part; count: number; action?: ReactNode; children: ReactNode }) {
  const t = useT(missingDocs);
  if (count === 0) return null;
  return (
    <section data-section={part} aria-label={t(`part.${part}`)}>
      <div className="flex items-baseline gap-4">
        <h3 className="text-sub font-medium text-fg">{t(`part.${part}`)}</h3>
        {action}
      </div>
      <ul className="mt-1 divide-y divide-line-rule border-t border-line-rule">{children}</ul>
    </section>
  );
}

function Row({ href, label, about, amount }: { href: string | null; label: string; about: string; amount: ReactNode }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 py-2 text-body-sm max-lg:min-h-11 lg:grid-cols-[14rem_minmax(0,1fr)_auto]">
      {href ? (
        <Link href={href} className={cn(LINK, 'justify-self-start')}>
          {label}
        </Link>
      ) : (
        <span className="text-fg">{label}</span>
      )}
      <span className="tabular-nums text-fg-secondary max-lg:col-start-1 max-lg:row-start-2 max-lg:text-sub">{about}</span>
      <span className="text-end text-fg max-lg:col-start-2 max-lg:row-start-1">{amount}</span>
    </li>
  );
}
