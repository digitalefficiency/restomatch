import { heroDelta, leakHeroState, type HeroFigures } from '@/lib/components/hero/model';
import { DEFAULT_VIEW, toViewInput } from '@/lib/components/views/state';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import type { Locale } from '@/lib/i18n/config';
import type { Translator } from '@/lib/i18n/translate';
import type { he as overviewHe } from '@/lib/i18n/messages/overview/he';
import { formatIls } from '@/lib/money';

/** The view of "this month", as loadHeroPair takes it. */
export const THIS_MONTH = JSON.stringify(toViewInput(DEFAULT_VIEW));

export type SameDaysChange =
  /** No comparable days: a caption, never a figure. */
  | { none: string }
  /** `word` "עלייה של 152 ₪ (25%)" · `text` "לעומת אותם ימים באוקטובר". */
  | { direction: 'up' | 'down' | 'same'; word: string; text: string };

/**
 * The change of the open month against the same days last month, in words: the ONE sentence of the
 * home and of the monthly report (figures: loadHeroPair; difference: heroDelta, exact agorot; the %
 * unsigned, in parentheses). No comparable days — none at all, or none with a checked invoice (its
 * ₪0 is not a figure to compare with) → a caption. Null while nothing was checked this month.
 */
export function sameDaysChange(
  current: HeroFigures,
  previous: (HeroFigures & { monthStart: string }) | null,
  t: Translator<typeof overviewHe>,
  locale: Locale,
): SameDaysChange | null {
  const state = leakHeroState(current);
  if (state !== 'leak' && state !== 'clean') return null;
  const d = heroDelta(current, previous);
  if (!d || !previous || previous.matchedInvoiceCount <= 0) return { none: t('hero.delta.none') };
  const amount = formatIls(d.amountIls, { locale });
  const pct = d.pct == null ? '' : ` (${formatNumber(Math.abs(d.pct), locale, { style: 'percent', maximumFractionDigits: 0 })})`;
  const word =
    d.direction === 'up'
      ? `${t('hero.delta.upBy', { amount })}${pct}`
      : d.direction === 'down'
        ? `${t('hero.delta.downBy', { amount })}${pct}`
        : t('hero.delta.same');
  return { direction: d.direction, word, text: t('hero.delta.vsSameDays', { month: formatDate(previous.monthStart, locale, { month: 'long' }) }) };
}
