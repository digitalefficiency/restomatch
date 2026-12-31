import { cn } from './cn';
import { StatusDot } from './feedback/StatusChip';
import type { PillTone } from './tone';

export type StatTone = 'neutral' | 'primary' | 'gold' | 'danger' | 'warn' | 'info';

/** The tones that need a sign. The rest draw none: colour appears only when something waits for a person. */
const SIGN: Partial<Record<StatTone, PillTone>> = { danger: 'leak', warn: 'warn' };

/**
 * @deprecated v1 compact metric tile — new code uses `MetricTile`
 * (lib/components/money). Kept as a compatibility wrapper so existing call
 * sites keep working until their area migrates. Interface face with tabular
 * figures (the mono subset has no ₪ glyph); Hebrew labels are never letter-spaced.
 *
 * UNSLOP-07 (item 17 of the report): no side bar and no coloured figure. A tone that needs a sign is a
 * dot beside the label (DS3 SPEC §2) and the figure is always in ink.
 */
export function StatCard({
  label,
  value,
  hint,
  tone = 'neutral',
  icon,
  className,
  emphasis = false,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  /** `danger` and `warn` put the red or the amber dot beside the label; the others draw no sign. */
  tone?: StatTone;
  icon?: React.ReactNode;
  className?: string;
  /** T1 "the one number": the red dot beside the label and a figure one step larger. */
  emphasis?: boolean;
}) {
  const sign = emphasis ? 'leak' : SIGN[tone];
  return (
    <div className={cn('rounded-card border border-line-rule bg-surface p-4', className)}>
      <div className="flex items-center gap-2">
        {sign ? <StatusDot tone={sign} /> : null}
        {icon ? <span className="text-muted">{icon}</span> : null}
        <p className="text-xs font-semibold text-subtle ltr:uppercase ltr:tracking-wider">{label}</p>
      </div>
      <p className={cn('num mt-1.5 text-ink', emphasis ? 'text-money-card' : 'text-2xl font-semibold')}>{value}</p>
      {hint ? <p className="mt-1 text-xs tabular-nums text-muted">{hint}</p> : null}
    </div>
  );
}
