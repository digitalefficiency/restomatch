'use client';

import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { cn } from '@/lib/components';

export interface MonthChoice {
  href: string;
  label: string;
  current: boolean;
  testId: string;
}

/**
 * INV-03 · the reference's quiet chip "כל מה שפתוח" (SPEC §6.1): the period in force, with main's month
 * filter (`?m=`, kept) one tap away. Esc or a tap outside closes it and focus returns to the chip. The
 * choices are plain document links: same-route search-param soft navigations stalled under a loading
 * boundary. Closed, it shows the one choice in force (DS3-01's toolbar popover pins its panel to the
 * inline end, which would run off the page from here).
 */
export function MonthChip({ filterLabel, choices }: { filterLabel: string; choices: MonthChoice[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const current = choices.find((c) => c.current) ?? choices[0]!;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  return (
    <div
      ref={root}
      className="relative mb-5 inline-block"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        data-testid="payrun-month"
        // No min-h-* utility: it would win over the base layer's 44 px on a touch screen (globals.css).
        className="touch-target inline-flex items-center gap-1 rounded-full border border-line-rule bg-surface px-3 py-1 text-body-sm font-medium text-fg-secondary hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-info"
      >
        {/* The chip names the filter for a screen reader; the eye reads the period in force. */}
        <span className="sr-only">{filterLabel}: </span>
        {current.label}
        <ChevronDown aria-hidden="true" className={cn('h-4 w-4 transition-transform motion-reduce:transition-none', open && 'rotate-180')} />
      </button>
      {open ? (
        <nav
          id={id}
          aria-label={filterLabel}
          className="absolute start-0 top-full z-[46] mt-1 flex min-w-44 flex-col rounded-card bg-surface p-1 shadow-e2 ring-1 ring-line-rule"
        >
          {choices.map((c) => (
            <a
              key={c.testId}
              href={c.href}
              aria-current={c.current ? 'page' : undefined}
              data-testid={c.testId}
              className={cn(
                'touch-target flex items-center rounded-control px-3 py-2 text-body-sm',
                c.current ? 'font-semibold text-fg' : 'text-fg-secondary hover:bg-surface-sunken hover:text-fg',
              )}
            >
              {c.label}
            </a>
          ))}
        </nav>
      ) : null}
    </div>
  );
}
