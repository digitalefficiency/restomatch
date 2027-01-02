'use client';

import { useRef, useState } from 'react';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatDate } from '@/lib/i18n/format';
import { leaks } from '@/lib/i18n/messages/leaks';
import { formatIls } from '@/lib/money';
import { cn } from '@/lib/components/cn';
import type { StripMonth } from './months';

/**
 * Six months of the leak as small columns. One line above them says the month under the mouse, the finger or the
 * focus, and the shown period's last month when there is none. Time runs left to right in both languages (as every
 * line chart here), so ← is an earlier month.
 */
export function MonthStrip({ months }: { months: StripMonth[] }) {
  const t = useT(leaks);
  const locale = useLocale();
  const resting = Math.max(0, months.map((m) => m.current).lastIndexOf(true));
  const [at, setAt] = useState<number | null>(null);
  const [stop, setStop] = useState(resting);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const max = Math.max(...months.map((m) => m.leakIls ?? 0), 0.01);
  const name = (m: StripMonth, month: 'long' | 'short') =>
    formatDate(`${m.key}-15T12:00:00Z`, locale, month === 'long' ? { month, year: 'numeric' } : { month });
  const said = (m: StripMonth) => (m.leakIls === null ? t('hub.strip.none') : formatIls(m.leakIls, { locale }));
  const shown = months[at ?? resting]!;

  const move = (e: React.KeyboardEvent, i: number) => {
    const to = e.key === 'ArrowLeft' ? i - 1 : e.key === 'ArrowRight' ? i + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? months.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    buttons.current[Math.min(months.length - 1, Math.max(0, to))]?.focus();
  };

  return (
    <div role="group" aria-label={t('hub.strip.label')} data-testid="leak-strip" onPointerLeave={() => setAt(null)}>
      <p className="flex items-baseline justify-between gap-3 text-caption text-fg-secondary" aria-hidden="true" data-testid="leak-strip-said">
        <span>{name(shown, 'long')}</span>
        <bdi className="font-medium tabular-nums text-fg">{said(shown)}</bdi>
      </p>
      <div dir="ltr" className="mt-1 grid grid-cols-6">
        {months.map((m, i) => (
          <button
            key={m.key}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            tabIndex={i === stop ? 0 : -1}
            // Begins with the words on the button, so a spoken command finds it.
            aria-label={`${name(m, 'short')} ${m.key.slice(0, 4)}: ${said(m)}`}
            data-testid="leak-strip-month"
            data-month={m.key}
            data-amount={m.leakIls ?? undefined}
            onPointerEnter={() => setAt(i)}
            onClick={() => setAt(i)}
            onFocus={() => {
              setAt(i);
              setStop(i);
            }}
            onBlur={() => setAt(null)}
            onKeyDown={(e) => move(e, i)}
            className="group flex flex-col items-center gap-1 rounded-xs px-1"
          >
            <span className="flex h-14 w-full max-w-8 max-sm:h-8 items-end border-b border-line-strong">
              {m.leakIls === null ? null : (
                <span
                  className={cn(
                    'block w-full rounded-t-xs transition-colors duration-micro ease-standard',
                    m.current ? 'bg-fg' : 'bg-viz-prev group-hover:bg-fg-tertiary group-focus-visible:bg-fg-tertiary',
                  )}
                  style={{ height: `${Math.max(m.leakIls > 0 ? 4 : 0, (m.leakIls / max) * 100)}%` }}
                />
              )}
            </span>
            <span className={cn('text-caption', m.current ? 'font-medium text-fg' : 'text-fg-tertiary')}>{name(m, 'short')}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
