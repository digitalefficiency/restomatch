import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { amountBasisOf } from '@/app/dashboard/approvals/desk-facts';

export type Pack = inferRouterOutputs<AppRouter>['supplierPack']['get'];
export const MONTHS = [3, 6, 12] as const;
export type Months = (typeof MONTHS)[number];
/** In the order of the PDF. Mirrors `PACK_SECTIONS` and `SHARED_BY_DEFAULT` of the api (a test holds them together). */
export const SECTIONS = ['purchases', 'prices', 'risen', 'agreed', 'record', 'deliveries'] as const;
export type Section = (typeof SECTIONS)[number];
export const SHARED: readonly Section[] = ['prices', 'agreed', 'record'];

const first = (v: string | string[] | undefined | null) => (Array.isArray(v) ? v[0] : v);
export const monthsParam = (v: string | string[] | undefined | null): Months => MONTHS.find((m) => String(m) === first(v)) ?? 6;
/** Known sections only, each once. */
export const sectionsParam = (v: string | null): Section[] => SECTIONS.filter((s) => (v ?? '').split(',').includes(s));
export const pdfHref = (supplierId: string, months: Months, sections: ReadonlySet<Section>): string =>
  `/dashboard/suppliers/${supplierId}/pack/pdf?m=${months}&s=${SECTIONS.filter((s) => sections.has(s)).join(',')}`;
/** 'YYYY-MM-DD' → 'dd.MM.yyyy' */
export const dayText = (day: string): string => day.split('-').reverse().join('.');
/** Is every gap in the sum measured before VAT? A whole copy holds its VAT, and a gap in the VAT is VAT. */
export const beforeVatOnly = (byType: Pack['record']['byType']): boolean => byType.every((g) => amountBasisOf(g.type) === 'excl');
/** The link of the draft with the text as the owner left it. */
export const withText = (href: string, text: string): string => href.replace(/([?&](?:text|body)=)[^&]*$/, (_, head: string) => head + encodeURIComponent(text));
