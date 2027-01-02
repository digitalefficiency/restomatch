'use client';

import { useRef } from 'react';
import Link from 'next/link';
import { useDir, useLocale } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { cnMerge as cn } from '../cn';
import { useCurrentInSight } from './useCurrentInSight';

/**
 * One row of tabs for every screen, in the clean finish (DS3 kit "לשוניות ומסננים"): quiet words on a hairline, the
 * current one in ink over a 2 px ink line, 40 px tall and 44 under a finger. The look is one; what a row *is* stays
 * with the screen:
 *  - `Tabs`: links, each view with an address of its own, `aria-current="page"` on the current one;
 *  - `PanelTabs`: a `tablist` that switches a panel on the same page, with the arrow keys.
 * A row that does not fit scrolls sideways and opens with the current tab seen whole (`useCurrentInSight`).
 */

const ROW = 'min-w-0 border-b border-line-rule';
/** The part that scrolls: 4 px of room around the tabs, or it cuts the focus ring; the ink line stands on the hairline. */
const SCROLLER = '-mx-1 -mb-[5px] -mt-1 flex gap-5 overflow-x-auto p-1';
const TAB =
  'inline-flex min-h-10 shrink-0 items-center justify-center whitespace-nowrap border-b-2 pb-2.5 pt-2 text-body-sm font-medium transition-colors duration-micro ease-standard [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11';
/** A page from the server opens with the row at this tab before any code runs, where the browser knows how. */
const OPENS_HERE = 'snap-center [scroll-initial-target:nearest]';
const tab = (current: boolean) =>
  cn(
    TAB,
    current
      ? cn('border-fg text-fg', OPENS_HERE)
      : 'border-transparent text-fg-secondary hover:text-fg forced-colors:border-[color:Canvas]',
  );

/** How many wait in a tab: a quiet number, also when it is zero. */
function Count({ value }: { value: number | undefined }) {
  const locale = useLocale();
  return typeof value === 'number' && Number.isFinite(value) ? (
    <span className="num ms-1.5 font-normal text-fg-tertiary">{formatNumber(value, locale)}</span>
  ) : null;
}

export interface TabItem {
  href: string;
  label: React.ReactNode;
  count?: number;
  current?: boolean;
  testId?: string;
}

/** In-page navigation: links, so each view has an address. */
export function Tabs({
  items,
  label,
  className,
  scroll,
  testId,
}: {
  items: TabItem[];
  /** The name of the landmark. */
  label: string;
  className?: string;
  /** `false`: the page keeps its place when a tab opens (views of one screen). */
  scroll?: boolean;
  testId?: string;
}) {
  const row = useRef<HTMLElement>(null);
  useCurrentInSight(row, items.find((it) => it.current)?.href, items.length);
  return (
    <nav ref={row} aria-label={label} className={cn(ROW, className)} data-testid={testId}>
      <ul className={SCROLLER}>
        {items.map((it) => (
          <li key={it.href} className="shrink-0">
            <Link
              href={it.href}
              scroll={scroll}
              aria-current={it.current ? 'page' : undefined}
              className={tab(!!it.current)}
              data-testid={it.testId}
            >
              {it.label}
              <Count value={it.count} />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export interface PanelTab<K extends string> {
  key: K;
  label: React.ReactNode;
  count?: number;
}

/**
 * Tabs that switch a panel. One stop for the Tab key; an arrow opens the tab on that side, Home and End the first and
 * the last. The screen draws its panels: `role="tabpanel"`, `id` = `<idBase>panel-<key>` and `aria-labelledby` =
 * `<idBase>tab-<key>`.
 */
export function PanelTabs<K extends string>({
  tabs,
  active,
  onSelect,
  label,
  idBase = '',
  className,
}: {
  tabs: ReadonlyArray<PanelTab<K>>;
  active: K;
  onSelect: (key: K) => void;
  /** The name of the list of tabs. */
  label: string;
  idBase?: string;
  className?: string;
}) {
  const rtl = useDir() === 'rtl';
  const row = useRef<HTMLDivElement>(null);
  useCurrentInSight(row, active, tabs.length);

  function onKeyDown(e: React.KeyboardEvent) {
    const at = tabs.findIndex((x) => x.key === active);
    const to = { [rtl ? 'ArrowLeft' : 'ArrowRight']: at + 1, [rtl ? 'ArrowRight' : 'ArrowLeft']: at - 1, Home: 0, End: -1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = (to + tabs.length) % tabs.length;
    onSelect(tabs[next]!.key);
    // The row brings the tab into sight by itself; the page stays where it is.
    row.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus({ preventScroll: true });
  }

  return (
    <div ref={row} className={cn(ROW, className)}>
      <div role="tablist" aria-label={label} className={SCROLLER} onKeyDown={onKeyDown}>
        {tabs.map((x) => (
          <button
            key={x.key}
            type="button"
            role="tab"
            id={`${idBase}tab-${x.key}`}
            aria-selected={x.key === active}
            aria-controls={`${idBase}panel-${x.key}`}
            tabIndex={x.key === active ? 0 : -1}
            onClick={() => onSelect(x.key)}
            className={tab(x.key === active)}
          >
            {x.label}
            <Count value={x.count} />
          </button>
        ))}
      </div>
    </div>
  );
}
