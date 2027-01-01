'use client';

import { useEffect, useOptimistic, useRef, useState, useTransition } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useT } from '@/lib/i18n/client';
import { views } from '@/lib/i18n/messages/views';
import { serializeView, type ViewFilters, type ViewState } from './state';

export interface ViewNav {
  /** The view the controls show: the choice just made, else the server's (the URL is the source of truth). */
  view: ViewState;
  isPending: boolean;
  /** What the new view shows, for a polite live region. */
  announcement: string;
  pathname: string;
  go: (next: ViewState) => void;
  set: (patch: Partial<ViewState>) => void;
  setFilter: <K extends keyof ViewFilters>(key: K, values: ViewFilters[K]) => void;
}

/**
 * The view controls' one way to move: every change replaces the address with the serialized view, so
 * the server re-renders it and the link is shareable. Shared by the ViewToolbar and the leak screen's
 * ViewBar. While the server works, the data regions (`[data-view-region]`) are marked busy.
 */
export function useViewNav(serverView: ViewState): ViewNav {
  const t = useT(views);
  const router = useRouter();
  const pathname = usePathname();
  // Optimistic: the control shows the choice at once while the server re-renders the data
  // (perf-states-12); the data regions are marked busy meanwhile and the result is announced.
  const [isPending, startTransition] = useTransition();
  const [view, setOptimisticView] = useOptimistic(serverView);
  const [announcement, setAnnouncement] = useState('');
  const wasPending = useRef(false);

  useEffect(() => {
    const regions = document.querySelectorAll<HTMLElement>('[data-view-region]');
    if (isPending) {
      wasPending.current = true;
      regions.forEach((el) => el.setAttribute('aria-busy', 'true'));
      return;
    }
    regions.forEach((el) => el.removeAttribute('aria-busy'));
    if (!wasPending.current) return;
    wasPending.current = false;
    // Announce what the new view shows (pages put it on [data-view-summary]), debounced.
    const timer = setTimeout(() => {
      const summary = document.querySelector('[data-view-summary]')?.getAttribute('data-view-summary');
      setAnnouncement(summary ? t('toolbar.showing', { summary }) : t('toolbar.updated'));
    }, 500);
    return () => clearTimeout(timer);
  }, [isPending, t]);

  function go(next: ViewState) {
    const keep = new URLSearchParams(window.location.search);
    // The breakdown's legacy month offset would contradict the chosen period.
    keep.delete('m');
    const q = serializeView(next, keep).toString();
    // Same-route soft navigation. It used to stall in production builds under the
    // route-level loading.tsx boundary (removed; see scripts/check-soft-nav.mjs).
    startTransition(() => {
      setOptimisticView(next);
      router.replace(q ? `${pathname}?${q}` : pathname, { scroll: false });
    });
  }

  return {
    view,
    isPending,
    announcement,
    pathname,
    go,
    set: (patch) => go({ ...view, ...patch }),
    setFilter: (key, values) => go({ ...view, filters: { ...view.filters, [key]: values } }),
  };
}
