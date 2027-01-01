'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { cn } from '@/lib/components/cn';

/** The month of the report. A choice acts at once: the address changes, and the report on screen stays until the new one is ready. */
export function MonthPicker({
  label,
  value,
  options,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string; href: string }>;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [chosen, setChosen] = useState(value);
  // Back and Forward bring another month without a choice here.
  useEffect(() => setChosen(value), [value]);
  return (
    <select
      aria-label={label}
      data-testid="report-month"
      aria-busy={pending}
      value={chosen}
      onChange={(e) => {
        const next = options.find((o) => o.value === e.target.value);
        if (!next) return;
        setChosen(next.value);
        startTransition(() => router.push(next.href, { scroll: false }));
      }}
      className={cn(
        'min-h-9 rounded-control border border-line-strong bg-surface px-3 text-body-sm text-fg transition-opacity duration-short ease-standard max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11',
        pending && 'opacity-60',
      )}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
