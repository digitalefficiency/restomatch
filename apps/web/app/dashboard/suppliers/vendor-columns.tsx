import type { ColumnDef } from '@/lib/components/table/types';
import { displayName } from '@/lib/components';
import type { Locale } from '@/lib/i18n/config';
import type { suppliers as suppliersNs } from '@/lib/i18n/messages/suppliers';
import type { Translator } from '@/lib/i18n/translate';
import { formatIls } from '@/lib/money';
import { deliveryLabel } from './delivery-label';
import { termsValueOf } from './terms';

export interface VendorRow {
  supplierId: string;
  name: string;
  nameEn: string | null;
  active: boolean;
  monthSpendAgorot: number;
  leakAgorot: number;
  openAgorot: number;
  nextDeliveryAt: string | null;
  nextDeliveryTime?: string | null;
  paymentTerms: string | null;
}

type T = Translator<(typeof suppliersNs)['he']>;

const termsLabel = (raw: string | null, t: T, locale: Locale) => {
  const v = termsValueOf(raw);
  if (v.choice === 'none') return t('table.none');
  if (v.choice === 'other') return raw ?? '';
  if (v.choice === 'eomN') return locale === 'he' ? `שוטף+${v.days}` : `EOM+${v.days}`;
  return t(`terms.${v.choice}`);
};
const nextDelivery = (r: VendorRow, t: T, locale: Locale) =>
  r.nextDeliveryAt ? deliveryLabel({ at: r.nextDeliveryAt, time: r.nextDeliveryTime ?? null }, locale) : t('table.none');

/**
 * The supplier list's columns. On a phone the shared card writes values without their names, so there
 * the five facts are one cell in which every value stands beside its name (UNSLOP-06, item 14); the
 * columns themselves stay, hidden on the card, because the list is sorted by them.
 */
export function vendorColumns(t: T, locale: Locale, phone: boolean): ColumnDef<VendorRow>[] {
  const name: ColumnDef<VendorRow> = {
    id: 'name',
    header: t('table.supplier'),
    identity: true,
    sortable: true,
    value: (r) => displayName(r.name, r.nameEn, locale).primary,
    cell: (r) => (
      <span className="font-semibold text-ink">
        {displayName(r.name, r.nameEn, locale).primary}
        {!r.active ? <span className="ms-2 text-xs font-normal text-muted">{t('table.inactive')}</span> : null}
      </span>
    ),
  };
  const facts: ColumnDef<VendorRow>[] = [
    { id: 'monthSpend', header: t('table.monthSpend'), kind: 'money', decimals: 0, sortable: true, value: (r) => r.monthSpendAgorot },
    { id: 'leak', header: t('table.leak'), kind: 'money', decimals: 0, sortable: true, value: (r) => r.leakAgorot },
    { id: 'open', header: t('table.open'), kind: 'money', decimals: 0, sortable: true, value: (r) => r.openAgorot },
    {
      id: 'nextDelivery',
      header: t('table.nextDelivery'),
      kind: 'date',
      sortable: true,
      value: (r) => (r.nextDeliveryAt ? new Date(r.nextDeliveryAt).getTime() : null),
      cell: (r) => nextDelivery(r, t, locale),
      exportValue: (r) => r.nextDeliveryAt?.slice(0, 10) ?? '',
    },
    { id: 'terms', header: t('table.terms'), sortable: true, value: (r) => termsLabel(r.paymentTerms, t, locale) },
  ];
  if (!phone) return [name, ...facts];
  return [
    name,
    ...facts.map((c) => ({ ...c, mobile: 'hidden' as const })),
    // `identity` keeps the cell on the card also under a shared link that names the columns to show.
    { id: 'facts', header: t('table.phoneFacts'), identity: true, sortable: false, cell: (r) => <VendorFacts row={r} t={t} locale={locale} /> },
  ];
}

/** Spans, not a <dl>: the shared card puts a cell inside a paragraph. */
function VendorFacts({ row, t, locale }: { row: VendorRow; t: T; locale: Locale }) {
  const money = (agorot: number) => <bdi>{formatIls(agorot / 100, { maximumFractionDigits: 0, locale })}</bdi>;
  const amounts = [
    { key: 'monthSpend', name: t('table.phoneMonthSpend'), value: money(row.monthSpendAgorot) },
    { key: 'leak', name: t('table.phoneLeak'), value: money(row.leakAgorot) },
    { key: 'open', name: t('table.phoneOpen'), value: money(row.openAgorot) },
  ];
  const lines = [
    { key: 'nextDelivery', name: t('table.nextDelivery'), value: nextDelivery(row, t, locale) },
    { key: 'terms', name: t('table.terms'), value: termsLabel(row.paymentTerms, t, locale) },
  ];
  return (
    <span className="mt-1 grid grid-cols-[repeat(3,minmax(0,6.5rem))] items-end gap-x-2 gap-y-1.5" data-testid="vendor-facts">
      {amounts.map((f) => (
        <span key={f.key} className="min-w-0 pb-1">
          <span className="block text-xs text-muted">{f.name}</span>{' '}
          <span className="mt-0.5 block text-base font-semibold text-ink">{f.value}</span>
        </span>
      ))}
      {lines.map((f) => (
        <span key={f.key} className="col-span-3">
          <span className="text-muted">{f.name}:</span> <span className="text-ink">{f.value}</span>
        </span>
      ))}
    </span>
  );
}
