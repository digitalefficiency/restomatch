import type { ColumnDef } from '@/lib/components/table/types';
import { displayName } from '@/lib/components';
import type { Locale } from '@/lib/i18n/config';
import type { suppliers as suppliersNs } from '@/lib/i18n/messages/suppliers';
import type { Translator } from '@/lib/i18n/translate';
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
 * The supplier list's columns. On a phone every value stands beside its name (UNSLOP-06, item 14): the three amounts side
 * by side with the short names of the leak card, and a line each for the delivery and the terms. On a tablet those two
 * stand under the supplier's name, and the amounts keep their columns.
 */
export function vendorColumns(t: T, locale: Locale): ColumnDef<VendorRow>[] {
  return [
    {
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
    },
    {
      id: 'monthSpend',
      header: t('table.monthSpend'),
      kind: 'money',
      decimals: 0,
      sortable: true,
      value: (r) => r.monthSpendAgorot,
      mobile: 'secondary',
      mobileHeader: t('table.phoneMonthSpend'),
    },
    {
      id: 'leak',
      header: t('table.leak'),
      kind: 'money',
      decimals: 0,
      sortable: true,
      value: (r) => r.leakAgorot,
      mobile: 'secondary',
      mobileHeader: t('table.phoneLeak'),
    },
    {
      id: 'open',
      header: t('table.open'),
      kind: 'money',
      decimals: 0,
      sortable: true,
      value: (r) => r.openAgorot,
      mobile: 'secondary',
      mobileHeader: t('table.phoneOpen'),
    },
    {
      id: 'nextDelivery',
      header: t('table.nextDelivery'),
      kind: 'date',
      sortable: true,
      value: (r) => (r.nextDeliveryAt ? new Date(r.nextDeliveryAt).getTime() : null),
      cell: (r) => nextDelivery(r, t, locale),
      exportValue: (r) => r.nextDeliveryAt?.slice(0, 10) ?? '',
      fold: true,
    },
    { id: 'terms', header: t('table.terms'), sortable: true, value: (r) => termsLabel(r.paymentTerms, t, locale), fold: true },
  ];
}
