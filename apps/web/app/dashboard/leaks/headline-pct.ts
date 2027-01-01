import type { Locale } from '@/lib/i18n/config';
import { formatPercent } from '@/lib/i18n/format';
import type { he as overviewHe } from '@/lib/i18n/messages/overview/he';
import type { Translator } from '@/lib/i18n/translate';
import { THIN_BASE_INVOICES, showsPct, type HeroFigures } from '@/lib/components/hero';

/**
 * The sentence under a headline leak, by the home's rule: the share of the purchases, or the home's own
 * "too early for a percent" while few invoices were checked. null when nothing was bought.
 */
export function headlinePct(h: HeroFigures, locale: Locale, th: Translator<typeof overviewHe>, words: (pct: string) => string): string | null {
  if (showsPct(h) && h.leakPct != null) return words(formatPercent(h.leakPct, locale, 1));
  return h.matchedInvoiceCount > 0 && h.matchedInvoiceCount < THIN_BASE_INVOICES
    ? th('hero.thinBase', { count: h.matchedInvoiceCount })
    : null;
}
