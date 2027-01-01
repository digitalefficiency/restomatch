import { formatIlsAgorot, type ReportLocale } from '../reports/money';

/** Money and dates as plain text, for the PDF and the reply: the server's one ₪ formatter, without the marks a PDF font cannot draw. */
const plain = (s: string) => s.replace(/[\u200e\u200f\u061c]/g, '').replace(/\u00a0/g, ' ').trim();
/** A sum, to the agora. */
export const sumText = (agorot: number, locale: ReportLocale = 'he'): string => plain(formatIlsAgorot(agorot, { locale, maximumFractionDigits: 2 }));
/** A price per unit: a price per gram needs four decimals. */
export const priceText = (ils: number, locale: ReportLocale = 'he'): string => plain(formatIlsAgorot(ils * 100, { locale, maximumFractionDigits: 4 }));
/** 'YYYY-MM-DD' → 'dd.MM.yyyy'. */
export const dayText = (day: string): string => day.split('-').reverse().join('.');
/** "לק״ג", "ל-kg", "per kg"; '' without a unit. */
export function perUnit(unit: string | null, locale: ReportLocale = 'he'): string {
  if (!unit) return '';
  if (locale === 'en') return `per ${unit}`;
  return /^[\u0590-\u05ff]/.test(unit) ? `ל${unit}` : `ל-${unit}`;
}
