'use client';

import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/components/cn';
import { useFold } from '@/lib/components/hero/HeroFold';

/**
 * The band of a leak screen: the amount, the facts beside it with "איך הגענו לסכום?", and six months. The calculation
 * opens inside the same card. Its rows are read on the first open and then kept. By the card's own width (the side
 * menu takes 184 px of the same window): three parts in a row, then the months under, then one column.
 */
export function LeakBand({
  amount,
  facts,
  strip,
  label,
  panelLabel,
  children,
}: {
  amount: React.ReactNode;
  facts: React.ReactNode;
  strip: React.ReactNode;
  /** The words of the toggle. */
  label: string;
  panelLabel: string;
  /** The calculation. */
  children: React.ReactNode;
}) {
  const fold = useFold('leak-calc');
  const { ref, ...panel } = fold.panelProps;
  return (
    <div
      data-testid="explorer-why"
      data-open={fold.open ? 'true' : 'false'}
      className="[container-type:inline-size]"
    >
      <div className="grid gap-x-8 gap-y-3 px-4 py-4 max-sm:gap-y-2 max-sm:py-3 sm:px-6 [@container(min-width:36rem)]:grid-cols-[auto_minmax(0,1fr)] [@container(min-width:58rem)]:grid-cols-[auto_minmax(0,1fr)_17rem]">
        <div className="min-w-0">{amount}</div>
        <div className="flex min-w-0 flex-col justify-end gap-1 [@container(min-width:58rem)]:border-s [@container(min-width:58rem)]:border-line-rule [@container(min-width:58rem)]:ps-8">
          {facts}
          <button
            {...fold.buttonProps}
            data-testid="explorer-why-toggle"
            className="-ms-2 inline-flex min-h-8 items-center gap-1 self-start rounded-control px-2 text-body-sm font-medium text-fg transition-colors duration-micro ease-standard hover:bg-surface-hover [@media(pointer:coarse)]:min-h-11"
          >
            {label}
            <ChevronDown
              className={cn(
                'h-4 w-4 shrink-0 transition-transform duration-short ease-standard',
                fold.open && 'rotate-180',
              )}
              aria-hidden="true"
            />
          </button>
        </div>
        {strip ? (
          <div className="min-w-0 self-end [@container(min-width:36rem)]:col-span-full [@container(min-width:58rem)]:col-span-1">
            {strip}
          </div>
        ) : null}
      </div>
      <div {...fold.gridProps}>
        <div {...panel} ref={ref} role="region" aria-label={panelLabel}>
          <div className="border-t border-line-rule bg-surface-sunken px-4 pb-4 pt-3.5 sm:px-6 sm:pb-5 sm:pt-4">
            {fold.opened ? children : null}
          </div>
        </div>
      </div>
    </div>
  );
}
