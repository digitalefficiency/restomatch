'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { cn } from '@/lib/components';

export interface RowMenuItem {
  key: string;
  label: string;
  icon?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

/** Room between the list and its button, and between the list and the window's edges. */
const GAP = 4;
const EDGE = 8;

/**
 * A row's "⋯" menu (WAI-ARIA menu button), in the catalogue and in the team: edit, turn off, delete,
 * remove. The list is pinned to the window, as the account menu is, because the catalogue's table
 * scrolls sideways and a list inside it is cut at the card's edge, so the last rows would lose
 * "מחיקה". It opens above the button when there is no room below, and closes when the page moves
 * under it.
 */
export function RowMenu({ label, items }: { label: string; items: RowMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  }, []);

  // Straight onto the element, from no position at all: a position kept in state would start from the
  // last one, and with reduced motion (every change is a 0.01 ms transition) that shows for a frame.
  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !button.current || !el) return;
    const at = button.current.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = el;
    const below = at.bottom + GAP;
    const top = below + h <= window.innerHeight - EDGE ? below : Math.max(EDGE, at.top - GAP - h);
    const atEnd = getComputedStyle(button.current).direction === 'rtl' ? at.left : at.right - w;
    const left = Math.max(EDGE, Math.min(atEnd, document.documentElement.clientWidth - EDGE - w));
    el.style.top = `${top}px`;
    el.style.left = `${left}px`;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const at = button.current?.getBoundingClientRect();
    // Only when this row moved: bringing it into view with the keyboard sends a late scroll event,
    // and other parts of the page scroll on their own.
    const onScroll = () => {
      const now = button.current?.getBoundingClientRect();
      if (now?.top !== at?.top || now?.left !== at?.left) close();
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!list.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [open, close]);

  function onKeyDown(e: React.KeyboardEvent) {
    const all = [...(list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      e.preventDefault();
      all[(n + all.length) % all.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Tab') close(); // Close, and let Tab go on from the button.
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown') return;
          e.preventDefault();
          setOpen(true);
        }}
        className="inline-flex h-8 w-8 items-center justify-center rounded-control text-muted transition-colors duration-micro hover:bg-surface-hover hover:text-ink [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
      </button>
      {open ? (
        <div
          ref={list}
          id={id}
          role="menu"
          aria-label={label}
          onKeyDown={onKeyDown}
          className="fixed z-sheet min-w-44 max-w-[calc(100vw-1rem)] rounded-card bg-surface p-1 shadow-e2 ring-1 ring-line-rule"
        >
          {items.map((it) => (
            <button
              key={it.key}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-disabled={it.disabled || undefined}
              onClick={() => {
                if (it.disabled) return;
                // Back to the button first: a question the action opens returns the focus there.
                close();
                it.onSelect();
              }}
              className={cn(
                'flex min-h-9 w-full items-center gap-2 rounded-control px-3 text-start text-sm hover:bg-surface-hover aria-disabled:cursor-not-allowed aria-disabled:text-subtle [@media(pointer:coarse)]:min-h-11',
                it.danger ? 'text-danger' : 'text-ink',
              )}
            >
              {it.icon}
              {it.label}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}
