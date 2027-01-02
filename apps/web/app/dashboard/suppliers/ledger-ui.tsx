'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ChevronDown, Download } from 'lucide-react';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { Badge, Button, cn } from '@/lib/components';
import { PlainTable, type PlainColumn } from '@/lib/components/table/PlainTable';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatDate } from '@/lib/i18n/format';
import { suppliers as suppliersNs } from '@/lib/i18n/messages/suppliers';
import { formatIls } from '@/lib/money';
import { downloadCsv, type CsvColumn, type CsvRow } from '@/lib/components/views/csv';

type Outputs = inferRouterOutputs<AppRouter>;
export type SupplierLedgerData = Outputs['suppliers']['ledger'];
export type LedgerGridData = Outputs['suppliers']['ledgerGrid'];
type Status = SupplierLedgerData['months'][number]['status'];

// A null amount is a role without ₪ (G-07 strip, typed by H-11 slice b): show nothing, never ₪0.
const ils = (agorot: number | null, locale: 'he' | 'en') =>
  agorot === null ? '' : formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
/** Agorot → shekels for the CSV; null (no ₪ for this role) stays an empty cell. */
const shekels = (agorot: number | null) => (agorot === null ? null : agorot / 100);

function useMonthLabel() {
  const locale = useLocale();
  return (key: string) => formatDate(`${key}-15T12:00:00Z`, locale, { month: 'long', year: 'numeric' });
}

/**
 * Month status. A tag marks the exception only (UNSLOP-06, item 18): open (the
 * current month is still being billed) and pending (notes held by a consolidated
 * invoice that awaits its match) are neutral, never red; a real gap is red, not
 * the solid fill, which is kept for "חוסם תשלום". A month in order has no tag:
 * its words are plain text in the supplier's own table, which has a status
 * column, and in the grid only a screen reader hears them.
 */
export function LedgerStatusChip({ status, inGrid = false }: { status: Status; inGrid?: boolean }) {
  const t = useT(suppliersNs);
  const locale = useLocale();
  // In the grid the tag stands in a column of amounts: it wraps there, an amount never does.
  const wraps = inGrid ? 'whitespace-normal rounded-card' : undefined;
  switch (status.kind) {
    case 'matched':
      return <span className={inGrid ? 'sr-only' : 'text-xs text-muted'}>{t('ledger.matched')}</span>;
    case 'open':
      return <Badge tone="neutral" className={wraps}>{t('ledger.open', { count: status.uninvoicedNotes })}</Badge>;
    case 'pending':
      return <Badge tone="neutral" className={wraps}>{t('ledger.pending', { count: status.inConsolidated })}</Badge>;
    case 'diff':
      return <Badge tone="danger" className={wraps}>{t('ledger.diff', { amount: status.diffAgorot === null ? '' : ils(Math.abs(status.diffAgorot), locale) })}</Badge>;
    default:
      return <span className="text-xs text-subtle">{t('ledger.empty')}</span>;
  }
}

type LedgerMonth = SupplierLedgerData['months'][number];

/** One supplier's months (newest first), each expandable to its delivery notes → covering invoice. */
export function SupplierLedgerTable({ data }: { data: SupplierLedgerData }) {
  const t = useT(suppliersNs);
  const locale = useLocale();
  const monthLabel = useMonthLabel();
  const [open, setOpen] = useState<string | null>(data.months.find((m) => m.status.kind !== 'empty')?.month ?? null);
  const toggle = (month: string) => setOpen(open === month ? null : month);
  const toggleLabel = (month: string) => `${open === month ? t('ledger.hideDetails') : t('ledger.details')}: ${monthLabel(month)}`;
  const invoiced = (m: LedgerMonth) =>
    m.invoices.regular.exclVatAgorot === null || m.invoices.consolidated.exclVatAgorot === null
      ? null
      : m.invoices.regular.exclVatAgorot + m.invoices.consolidated.exclVatAgorot;

  const columns: PlainColumn<LedgerMonth>[] = [
    { id: 'month', header: t('ledger.month'), identity: true, cell: (m) => <span className="font-semibold">{monthLabel(m.month)}</span> },
    { id: 'notes', header: t('ledger.notesValue'), kind: 'money', cell: (m) => ils(m.notes.agorot, locale) },
    { id: 'invoiced', header: t('ledger.invoicedExcl'), kind: 'money', cell: (m) => ils(invoiced(m), locale) },
    {
      id: 'leak',
      header: t('ledger.leak'),
      kind: 'money',
      cell: (m) => <span className={(m.leakAgorot ?? 0) > 0 ? 'font-semibold text-ink' : 'text-subtle'}>{ils(m.leakAgorot, locale)}</span>,
    },
    { id: 'credits', header: t('ledger.creditsAsked'), kind: 'money', fold: true, cell: (m) => ils(m.creditsAskedAgorot, locale) },
    { id: 'paid', header: t('ledger.paid'), kind: 'money', cell: (m) => ils(m.paidAgorot, locale) },
    { id: 'open', header: t('ledger.openBalance'), kind: 'money', cell: (m) => ils(m.openBalanceAgorot, locale) },
    { id: 'status', header: t('ledger.status'), kind: 'status', mobile: 'primary', fold: true, cell: (m) => <LedgerStatusChip status={m.status} /> },
    {
      id: 'details',
      header: t('ledger.details'),
      quiet: true,
      cell: (m) =>
        m.status.kind === 'empty' ? null : (
          <Button size="sm" variant="ghost" aria-expanded={open === m.month} aria-label={toggleLabel(m.month)} onClick={() => toggle(m.month)}>
            <ChevronDown className={cn('h-4 w-4 transition-transform', open === m.month && 'rotate-180')} aria-hidden="true" />
          </Button>
        ),
    },
  ];

  return (
    <PlainTable
      testId="supplier-ledger"
      caption={t('ledger.title')}
      rows={data.months}
      rowKey={(m) => m.month}
      columns={columns}
      tight
      className="[--cell-px:12px]"
      // A no-break space keeps each count on the line of its word.
      note={(m) => `${t('ledger.notes')}:\u00a0${m.notes.count} · ${t('ledger.regular')}:\u00a0${m.invoices.regular.count} · ${t('ledger.consolidated')}:\u00a0${m.invoices.consolidated.count}`}
      under={(m) => (open === m.month && data.detail[m.month] ? <MonthDetails month={m} detail={data.detail[m.month]!} /> : null)}
      card={(m) => (m.status.kind === 'empty' ? {} : { onOpen: () => toggle(m.month), expanded: open === m.month, openLabel: toggleLabel(m.month) })}
    />
  );
}

/** A month from inside: every delivery note with the invoice that covers it, and every invoice with its notes. */
function MonthDetails({ month: m, detail: d }: { month: LedgerMonth; detail: NonNullable<SupplierLedgerData['detail'][string]> }) {
  const t = useT(suppliersNs);
  const locale = useLocale();
  const day = (iso: string) => formatDate(iso, locale, { day: '2-digit', month: '2-digit', year: 'numeric' });
  const link = 'text-primary underline underline-offset-2';
  // In a phone's card the amount ends the first line and the rest of the entry stands under it. On a tablet an entry has
  // one line, so the lines stand 44 px apart: no link lies on the next one. (Not `max-md`: a sheet of paper is as narrow
  // as a phone, and it has the table.)
  const list = 'space-y-1 [[data-row-card]_&]:space-y-2.5 md:[@media(pointer:coarse)]:space-y-6';
  const second = 'text-xs [[data-row-card]_&]:order-last [[data-row-card]_&]:basis-full';
  return (
    <div className="rounded-lg bg-surface-2 p-3">
      <div className="grid gap-4 md:grid-cols-2">
        <section aria-label={t('ledger.notes')}>
          <h3 className="mb-1 text-xs font-semibold text-muted">{t('ledger.notes')}</h3>
          {d.notes.length === 0 ? (
            <p className="text-xs text-subtle">{t('ledger.noActivity')}</p>
          ) : (
            <ul className={list}>
              {d.notes.map((n) => (
                <li key={n.grId} className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="text-ink">{t('ledger.noteRow', { date: day(n.receivedAt) })}</span>
                  <span className={second}>
                    {n.state === 'not_invoiced' || !n.invoiceId ? (
                      <span className="text-muted">{t('ledger.notBilled')}</span>
                    ) : (
                      <Link href={`/dashboard/invoices/${n.invoiceId}`} data-row-link="inline" className={link}>
                        {n.state === 'in_consolidated'
                          ? t('ledger.proposed', { number: n.invoiceNumber ?? '—' })
                          : n.invoiceNumber
                            ? t('ledger.coveredBy', { number: n.invoiceNumber })
                            : t('ledger.coveredByNoNumber')}
                      </Link>
                    )}
                  </span>
                  <span className="text-xs tabular-nums text-ink">{ils(n.valueAgorot, locale)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-label={t('ledger.invoices')}>
          <h3 className="mb-1 text-xs font-semibold text-muted">{t('ledger.invoices')}</h3>
          {d.invoices.length === 0 ? (
            <p className="text-xs text-subtle">{t('ledger.noActivity')}</p>
          ) : (
            <ul className={list}>
              {d.invoices.map((i) => (
                <li key={i.invoiceId} className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <Link href={`/dashboard/invoices/${i.invoiceId}`} data-row-link="inline" className={link}>
                    {t('ledger.invoiceRow', { number: i.invoiceNumber ?? '—' })}
                  </Link>
                  <span className={cn(second, 'text-muted')}>
                    {i.consolidated ? `${t('ledger.consolidatedTag')} · ` : ''}
                    {t('ledger.notesCovered', { count: i.deliveryNotes })}
                    {i.invoiceDate ? ` · ${day(i.invoiceDate)}` : ''}
                  </span>
                  <span className="text-xs tabular-nums text-ink">{ils(i.exclVatAgorot, locale)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {(m.uninvoicedNotes.count > 0 || m.invoicesWithoutNote.count > 0) && (
        <p className="mt-3 text-xs text-muted">
          {t('ledger.uninvoiced')}: {m.uninvoicedNotes.count} ({ils(m.uninvoicedNotes.agorot, locale)}) · {t('ledger.withoutNote')}:{' '}
          {m.invoicesWithoutNote.count} ({ils(m.invoicesWithoutNote.agorot, locale)})
        </p>
      )}
    </div>
  );
}

type GridSupplier = LedgerGridData['suppliers'][number];

/** One supplier in one month: what was billed, the leak when there is one, and the exception when the month has one. */
function GridCell({ cell: c }: { cell: GridSupplier['cells'][number] }) {
  const t = useT(suppliersNs);
  const locale = useLocale();
  const small = 'block text-xs font-normal [[data-row-card]_&]:text-sm';
  if (c.status.kind === 'empty') return <span className={cn(small, 'text-subtle')}>—</span>;
  return (
    <span className={cn(small, 'space-y-0.5')}>
      <span className="block">{ils(c.invoicedExclVatAgorot, locale)}</span>
      {(c.leakAgorot ?? 0) > 0 && (
        <span className="block font-semibold">
          {t('ledger.leak')} {ils(c.leakAgorot, locale)}
        </span>
      )}
      <LedgerStatusChip status={c.status} inGrid />
    </span>
  );
}

/** All suppliers × months, with the bookkeeper CSV (BOM, injection-safe, amounts as numbers). */
export function LedgerGridTable({ data }: { data: LedgerGridData }) {
  const t = useT(suppliersNs);
  const locale = useLocale();
  const monthLabel = useMonthLabel();
  const name = (s: LedgerGridData['suppliers'][number]) => (locale === 'en' && s.nameEn ? s.nameEn : s.name);

  function exportCsv() {
    const statusText = (st: Status) =>
      st.kind === 'matched'
        ? t('ledger.matched')
        : st.kind === 'open'
          ? t('ledger.open', { count: st.uninvoicedNotes })
          : st.kind === 'pending'
            ? t('ledger.pending', { count: st.inConsolidated })
          : st.kind === 'diff'
            ? t('ledger.diff', { amount: st.diffAgorot === null ? '' : (Math.abs(st.diffAgorot) / 100).toFixed(2) })
            : t('ledger.empty');
    const columns: CsvColumn[] = [
      { key: 'supplier', label: t('ledger.allSuppliers') },
      { key: 'month', label: t('ledger.month') },
      { key: 'notes', label: t('ledger.notesValue') },
      { key: 'invoiced', label: t('ledger.invoicedExcl') },
      { key: 'leak', label: t('ledger.leak') },
      { key: 'open', label: t('ledger.openBalance') },
      { key: 'status', label: t('ledger.status') },
    ];
    const rows: CsvRow[] = data.suppliers.flatMap((s) =>
      s.cells.map((c) => ({
        supplier: name(s),
        month: c.month,
        notes: shekels(c.notesAgorot),
        invoiced: shekels(c.invoicedExclVatAgorot),
        leak: shekels(c.leakAgorot),
        open: shekels(c.openBalanceAgorot),
        status: statusText(c.status),
      })),
    );
    // ASCII name: Chromium drops a Hebrew download name (the file arrives as "download", no .csv).
    downloadCsv(`${t('ledger.csvFile')}-${data.months[0]?.key ?? ''}`, columns, rows);
  }

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button size="sm" variant="secondary" onClick={exportCsv} data-testid="ledger-csv">
          <Download className="h-4 w-4" aria-hidden="true" /> {t('ledger.csv')}
        </Button>
      </div>
      <PlainTable
        testId="ledger-grid"
        caption={t('ledger.gridTitle')}
        rows={data.suppliers}
        rowKey={(s) => s.supplierId}
        href={(s) => `/dashboard/suppliers/${s.supplierId}?tab=ledger`}
        align="top"
        perLine={2}
        tight
        columns={[
          { id: 'supplier', header: t('ledger.allSuppliers'), identity: true, cell: name },
          ...data.months.map((m): PlainColumn<GridSupplier> => ({
            id: m.key,
            header: monthLabel(m.key),
            kind: 'money',
            cell: (s) => {
              const cell = s.cells.find((c) => c.month === m.key);
              return cell ? <GridCell cell={cell} /> : null;
            },
          })),
        ]}
      />
    </div>
  );
}
