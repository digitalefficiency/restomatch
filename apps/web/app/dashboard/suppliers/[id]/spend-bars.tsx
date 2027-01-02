import { cn } from '@/lib/components/cn';
import { formatDate } from '@/lib/i18n/format';
import { formatIls } from '@/lib/money';

/** One column a month (literal classes, so Tailwind writes them). */
const MONTH_COLS = ['', 'grid-cols-1', 'grid-cols-2', 'grid-cols-3', 'grid-cols-4', 'grid-cols-5', 'grid-cols-6'];
/** From ₪100,000 a sum is wider than a sixth of a phone: in a chart this narrow the months stand in rows of three. */
const LONG_SUM_AGOROT = 100_000_00;
const ROWS_OF_THREE = '[@container(max-width:29.9375rem)]:grid-cols-3';

/**
 * The checked spend as labelled bars, from the first month with purchases: each month with its ₪ (0 dp). Drawn as the
 * leak's months are (leaks/month-strip.tsx): time runs left to right in both languages, so the newest month stands on
 * the same side in both; the bars are grey (green is for money that came back) and stand on a baseline, which a month
 * with no purchases has alone. Few months keep the width of a bar instead of stretching.
 */
export function SpendBars({ spend, locale, label }: { spend: { month: string; agorot: number }[]; locale: 'he' | 'en'; label?: string }) {
  const max = Math.max(1, ...spend.map((s) => s.agorot));
  const monthName = (m: string) => formatDate(`${m}-15T12:00:00Z`, locale, { month: 'short' });
  return (
    <figure aria-label={label} className="[container-type:inline-size]">
      <ol
        dir="ltr"
        data-testid="spend-bars"
        className={cn(
          'grid items-end gap-x-2 gap-y-3 text-center text-caption',
          MONTH_COLS[spend.length],
          max >= LONG_SUM_AGOROT && spend.length > 4 && ROWS_OF_THREE,
        )}
        style={{ maxWidth: `${spend.length * 8}rem` }}
      >
        {spend.map((s) => {
          const amount = formatIls(s.agorot / 100, { locale });
          return (
            <li key={s.month} data-month={s.month}>
              {/* Read as the leak's months are: the month with its year, then the sum. */}
              <span className="sr-only">{`${monthName(s.month)} ${s.month.slice(0, 4)}: ${amount}`}</span>
              <span aria-hidden="true" className="flex flex-col items-center gap-1">
                <bdi className="whitespace-nowrap tabular-nums text-fg">{amount}</bdi>
                <span className="flex w-full max-w-8 items-end border-b border-line-strong">
                  {s.agorot > 0 ? (
                    <span className="block w-full rounded-t-xs bg-viz-prev" style={{ height: `${Math.max(2, Math.round((s.agorot / max) * 64))}px` }} />
                  ) : null}
                </span>
                <span className="text-fg-tertiary">{monthName(s.month)}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </figure>
  );
}
