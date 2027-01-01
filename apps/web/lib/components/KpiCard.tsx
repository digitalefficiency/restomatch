import { Card } from './Card';
import { cn } from './cn';
import { StatusDot } from './feedback/StatusChip';
import { Delta } from './money/Delta';
import { Sparkline } from './Sparkline';
import type { PillTone } from './tone';

export type KpiTone = 'accent' | 'warning' | 'danger' | 'neutral' | 'gold';

/** The tones that need a sign. The rest draw none: colour appears only when something waits for a person. */
const SIGN: Partial<Record<KpiTone, PillTone>> = { danger: 'leak', warning: 'warn' };

const GOOD_WHEN = { good: 'up', bad: 'down', neutral: 'neutral' } as const;

/**
 * @deprecated v1 KPI card — new code uses `MetricTile` (lib/components/money).
 * Kept as a compatibility wrapper so existing call sites keep working until their area migrates.
 *
 * UNSLOP-07 (item 17 of the report): no line on top, no side bar, no tile around the icon, no glow. A
 * tone that needs a sign is a dot beside the label (DS3 SPEC §2) and the figure is always in ink. The
 * value is in the interface face with tabular figures (`.num`), not mono: the mono subset has no ₪
 * glyph (design-system-02). Hebrew labels are never letter-spaced (design-system-14).
 */
export function KpiCard({
  label,
  value,
  subtitle,
  tone = 'neutral',
  icon,
  delta,
  deltaTone = 'neutral',
  sparkline,
  emphasis = false,
}: {
  label: string;
  value: React.ReactNode;
  subtitle?: React.ReactNode;
  /** `danger` and `warning` put the red or the amber dot beside the label; the others draw no sign. */
  tone?: KpiTone;
  icon?: React.ReactNode;
  /** Optional percentage change, written by the shared `Delta`: ink with a red arrow when it is bad, green when good. */
  delta?: number;
  /** Whether a positive delta is good or bad. */
  deltaTone?: 'good' | 'bad' | 'neutral';
  /** Optional trend series, drawn as one quiet line. */
  sparkline?: number[];
  /** T1 "the one number": the red dot beside the label and a figure one step larger. */
  emphasis?: boolean;
}) {
  const sign = emphasis ? 'leak' : SIGN[tone];
  const trend = sparkline && sparkline.length > 1 ? sparkline : null;

  return (
    <Card padding="md" className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-start justify-between gap-2">
        <p className="flex min-w-0 items-center gap-2 text-xs font-semibold text-subtle ltr:uppercase ltr:tracking-wider">
          {sign ? <StatusDot tone={sign} /> : null}
          <span>{label}</span>
        </p>
        {icon ? (
          <span className="shrink-0 text-muted" aria-hidden="true">
            {icon}
          </span>
        ) : null}
      </div>

      <p className={cn('num text-ink', emphasis ? 'text-money-card' : 'text-2xl font-semibold')}>{value}</p>

      {subtitle ? <p className="text-xs tabular-nums text-muted">{subtitle}</p> : null}
      {typeof delta === 'number' || trend ? (
        <div className="mt-auto flex items-end justify-between gap-3 pt-1">
          {typeof delta === 'number' ? (
            <Delta current={delta} previous={0} kind="pct" goodWhen={GOOD_WHEN[deltaTone]} className="text-xs" />
          ) : (
            <span />
          )}
          {trend ? <Sparkline data={trend} tone="muted" className="h-7 w-24 shrink-0" /> : null}
        </div>
      ) : null}
    </Card>
  );
}
