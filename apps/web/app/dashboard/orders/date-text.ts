import type { Locale } from '@/lib/i18n/config';
import { formatDate } from '@/lib/i18n/format';

/** "30.12.2026 · 10:00": date and 24-hour time with one separator (orders-35). */
export function dateTimeDot(value: Date | string, locale: Locale): string {
  const date = formatDate(value, locale, { day: '2-digit', month: '2-digit', year: 'numeric' });
  const time = formatDate(value, locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return `${date} · ${time}`;
}

/** "ה׳ 31.12.2026" / "Thu 31/12/2026": the delivery day. */
export function dayAndDate(value: Date | string, locale: Locale): string {
  const day = formatDate(value, locale, { weekday: locale === 'he' ? 'narrow' : 'short' });
  return `${day} ${formatDate(value, locale, { day: '2-digit', month: '2-digit', year: 'numeric' })}`;
}
