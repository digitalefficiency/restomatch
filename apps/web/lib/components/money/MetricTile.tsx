import type { MoneyState } from '@restomatch/ui-tokens';
import Link from 'next/link';
import { moneyStates } from '@restomatch/ui-tokens';
import { cnMerge as cn } from '../cn';
import { StatusDot } from '../feedback/StatusChip';
import { Skeleton } from '../Skeleton';
import type { PillTone } from '../tone';
import { NUM_ALIGN } from './format';

const FIGURE = { ink: 'text-ink', muted: 'text-muted', gold: 'text-gold', primary: 'text-primary' } as const;

/**
 * The one number card: label → value → context → delta and small line → one link. A card like every other (DS3 SPEC §4),
 * with no icon tile, no glow and no side bar. The figure is in ink at weight 600 (SPEC §3): 24/32, and 28/32 for the one
 * that leads its screen (`leading`). What waits for a person is a dot beside the label (`sign`), never a coloured figure
 * (UNSLOP-07). `loading` keeps the same box; `unavailable` says so, never ₪0. `value` is usually a
 * <Money context="tile">, which takes its size and weight from the card. On paper the figure keeps the size the printed
 * report was laid out with.
 */
export function MetricTile({
  label,
  value,
  sign,
  leading = false,
  state,
  context,
  delta,
  sparkline,
  href,
  linkLabel,
  action,
  icon,
  loading = false,
  unavailable,
  className,
}: {
  label: React.ReactNode;
  value?: React.ReactNode;
  /** The dot beside the label: `leak` for money that left, `warn` for what waits for a person. */
  sign?: Extract<PillTone, 'leak' | 'warn'>;
  /** The one figure that leads its screen, one step larger. */
  leading?: boolean;
  state?: MoneyState;
  /** One or two lines of context (period, base, count). */
  context?: React.ReactNode;
  delta?: React.ReactNode;
  sparkline?: React.ReactNode;
  href?: string;
  linkLabel?: React.ReactNode;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  loading?: boolean;
  /** Text shown instead of the value when it failed to load (e.g. "לא זמין · נסו שוב"). */
  unavailable?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn('flex min-w-0 flex-col gap-1 rounded-card border border-line-rule bg-surface p-4 shadow-e1 md:p-5 print:shadow-none', className)}
      aria-busy={loading || undefined}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="flex min-w-0 items-center gap-2 text-caption font-semibold text-muted">
          {sign ? <StatusDot tone={sign} /> : null}
          <span>{label}</span>
        </p>
        {icon ? <span className="shrink-0 text-muted">{icon}</span> : null}
      </div>
      {loading ? (
        <Skeleton delayed variant="metric" />
      ) : unavailable ? (
        <p className="text-body-sm text-muted">{unavailable}</p>
      ) : (
        <div
          data-num
          className={cn(
            'min-w-0 break-words print:text-metric-lg',
            leading ? 'text-money-card' : 'text-2xl font-semibold',
            NUM_ALIGN,
            state ? FIGURE[moneyStates[state].figure] : 'text-ink',
            // A coloured figure keeps one colour: a <Money split> inside it does not grey its ₪ and agorot.
            state && moneyStates[state].figure !== 'ink' && '[&_[data-money]]:text-inherit',
          )}
        >
          {value}
        </div>
      )}
      {context ? <p className="line-clamp-2 text-body-sm tabular-nums text-muted">{context}</p> : null}
      {delta || sparkline ? (
        <div className="mt-1 flex items-end justify-between gap-3">
          {delta ?? <span />}
          {sparkline}
        </div>
      ) : null}
      {href && linkLabel ? (
        <Link href={href} className="mt-1 self-start text-body-sm font-semibold text-primary underline-offset-2 hover:underline">
          {linkLabel}
        </Link>
      ) : null}
      {action}
    </div>
  );
}
