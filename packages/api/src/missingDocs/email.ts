import { goLink } from '../briefs/links';
import { briefHtml } from '../briefs/render';
import type { BriefLocale } from '../briefs/types';
import type { AgorotByBasis } from '../invoices/holding';
import type { VatBasis } from '../lib/claims';
import { bidiName } from '../notifications/copy';
import { formatIlsAgorot } from '../reports/money';
import { monthText, type MissingDocsReport, type MissingDocsSupplier } from './report';

/** More suppliers than this are a number and the link. */
const SHOWN = 15;

const WORDS = {
  he: {
    subject: (m: string) => `מה חסר לחודש ${m}`,
    lead: 'המסמכים שעוד לא הגיעו, לפי ספק.',
    notes: (n: number) => (n === 1 ? 'תעודת משלוח אחת בלי חשבונית' : `${n} תעודות משלוח בלי חשבונית`),
    invoices: (n: number) => (n === 1 ? 'חשבונית אחת בלי תעודת משלוח' : `${n} חשבוניות בלי תעודת משלוח`),
    allocation: (n: number) => (n === 1 ? 'חשבונית אחת בלי מספר הקצאה' : `${n} חשבוניות בלי מספר הקצאה`),
    credits: (n: number) => (n === 1 ? 'זיכוי אחד שעוד לא התקבל' : `${n} זיכויים שעוד לא התקבלו`),
    basis: { excl: 'לפני מע״מ', incl: 'כולל מע״מ', vat: 'מע״מ' } satisfies Record<VatBasis, string>,
    bySupplier: 'לפי ספק:',
    unknown: 'ספק לא מזוהה',
    more: (n: number) => (n === 1 ? 'ועוד ספק אחד' : `ועוד ${n} ספקים`),
    cta: 'פתחו את הרשימה',
  },
  en: {
    subject: (m: string) => `What is missing for ${m}`,
    lead: 'Documents that have not arrived yet, by supplier.',
    notes: (n: number) => (n === 1 ? '1 delivery note without an invoice' : `${n} delivery notes without an invoice`),
    invoices: (n: number) => (n === 1 ? '1 invoice without a delivery note' : `${n} invoices without a delivery note`),
    allocation: (n: number) => (n === 1 ? '1 invoice without an allocation number' : `${n} invoices without an allocation number`),
    credits: (n: number) => (n === 1 ? '1 credit not received yet' : `${n} credits not received yet`),
    basis: { excl: 'before VAT', incl: 'incl. VAT', vat: 'VAT' } satisfies Record<VatBasis, string>,
    bySupplier: 'By supplier:',
    unknown: 'Unknown supplier',
    more: (n: number) => (n === 1 ? 'and 1 more supplier' : `and ${n} more suppliers`),
    cta: 'Open the list',
  },
} as const;

export interface MissingDocsEmail {
  subject: string;
  text: string;
  html: string;
}

/** The report as one e-mail to a person of the restaurant, or null when nothing is missing. */
export function missingDocsEmail(
  report: MissingDocsReport,
  opts: { restaurantId: string; baseUrl: string; locale: BriefLocale },
): MissingDocsEmail | null {
  if (report.openItems === 0) return null;
  const w = WORDS[opts.locale];
  const ils = (agorot: number, basis: VatBasis) =>
    `${formatIlsAgorot(agorot, { locale: opts.locale, maximumFractionDigits: 2 })} ${w.basis[basis]}`;
  // Each basis on its own: they are never added.
  const byBasis = (o: AgorotByBasis) => (['excl', 'incl', 'vat'] as const).filter((b) => o[b] > 0).map((b) => ils(o[b], b));
  const { notes, invoices, allocation, credits } = report.totals;

  const totals: string[] = [];
  if (notes?.count) totals.push([w.notes(notes.count), ...(notes.valueExclAgorot > 0 ? [ils(notes.valueExclAgorot, 'excl')] : [])].join(' · '));
  if (invoices.count) totals.push(`${w.invoices(invoices.count)} · ${ils(invoices.totalInclAgorot, 'incl')}`);
  if (allocation?.count) totals.push(`${w.allocation(allocation.count)} · ${ils(allocation.vatAgorot, 'vat')}`);
  if (credits?.count) totals.push([w.credits(credits.count), ...byBasis(credits.owed)].join(' · '));

  const supplierLine = (s: MissingDocsSupplier) => {
    const name = bidiName((opts.locale === 'en' ? s.nameEn : null) ?? s.name ?? w.unknown, opts.locale);
    const what = [
      ...(s.notesWithoutInvoice.length ? [w.notes(s.notesWithoutInvoice.length)] : []),
      ...(s.invoicesWithoutNote.length ? [w.invoices(s.invoicesWithoutNote.length)] : []),
      ...(s.missingAllocation.length ? [w.allocation(s.missingAllocation.length)] : []),
      ...(s.creditsOwed ? [w.credits(s.creditsOwed.count)] : []),
    ];
    return `${name}: ${what.join(', ')}`;
  };
  const people = report.suppliers.slice(0, SHOWN).map(supplierLine);
  if (report.suppliers.length > SHOWN) people.push(w.more(report.suppliers.length - SHOWN));

  const url = goLink(opts.baseUrl, opts.restaurantId, `/dashboard/close/missing-docs?month=${report.month}`);
  const subject = w.subject(monthText(report.month));
  return {
    subject,
    text: [w.lead, '', ...totals, '', w.bySupplier, ...people, '', `${w.cta}: ${url}`].join('\n'),
    html: briefHtml({
      locale: opts.locale,
      preview: totals[0] ?? w.lead,
      heading: subject,
      lead: w.lead,
      lines: [...totals, ...people].map((text) => ({ text })),
      cta: { label: w.cta, url },
    }),
  };
}
