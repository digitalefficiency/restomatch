'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useT } from '@/lib/i18n/client';
import { components } from '@/lib/i18n/messages/components';
import { cnMerge as cn } from '../cn';
import { useRise } from './rise';

/** `auto`: as tall as its content (up to the screen), for a sheet whose content has one size, like the number pad. */
export type SheetDetent = 'half' | 'full' | 'auto';

/** What the keys can stand on. */
const STOPS = 'a[href], button:enabled, input:enabled, select:enabled, textarea:enabled, summary, [tabindex="0"]';

/**
 * Modal bottom sheet (lens-mobile-field §3.8). A native `<dialog>` opened with
 * showModal(): focus is trapped inside, Esc closes, focus returns to the
 * trigger, the scrim is `::backdrop`. Detents 50 % / 92 % with a grabber (tap
 * to toggle, drag down to shrink or close, drag up to expand). The primary
 * action is pinned at the bottom (56 px). Replaces `window.confirm` and inline
 * expansions on phones; on wide screens it is a centred, bottom-anchored panel.
 * On a phone it rises from below and leaves faster (`useRise`).
 */
export function Sheet({
  id,
  open,
  onClose,
  title,
  description,
  children,
  primary,
  detent: initialDetent = 'half',
  className,
}: {
  /**
   * Names its title and text, for a sheet that stands closed on every page of the shell. `useId()` there came out
   * different on the server and in the browser on a route's first render in development, and React logged it (as in
   * ShellResilience, DashboardSearch and the branch switcher).
   */
  id?: string;
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  children?: React.ReactNode;
  /** Pinned footer action(s) — usually one `<Button size="xl">`. */
  primary?: React.ReactNode;
  detent?: SheetDetent;
  className?: string;
}) {
  const t = useT(components);
  const ref = useRef<HTMLDialogElement>(null);
  const own = useId();
  const titleId = `${id ?? own}-title`;
  const descId = `${id ?? own}-text`;
  const [detent, setDetent] = useState<SheetDetent>(initialDetent);
  const drag = useRef<{ y: number; moved: boolean } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const [stop, setStop] = useState(false);
  const rise = useRise(ref, open);

  useEffect(() => {
    const d = ref.current;
    if (!d || typeof d.showModal !== 'function') return;
    if (open && !d.open) {
      setDetent(initialDetent);
      d.showModal();
    } else if (!open && d.open) d.close();
  }, [open, initialDetent]);

  // A list that scrolls and holds only text is a stop for the keyboard, or its end could be reached by a finger alone. Looked
  // at whenever its height or its text changes: the handle and a turned tablet make it lower.
  useEffect(() => {
    const el = list.current;
    if (!open || !el) return;
    const size = new ResizeObserver(() => setStop(el.scrollHeight > el.clientHeight && !el.querySelector(STOPS)));
    for (const e of [el, ...el.children]) size.observe(e);
    return () => size.disconnect();
  }, [open, children]);

  function onPointerDown(e: React.PointerEvent) {
    drag.current = { y: e.clientY, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }
  function onPointerUp(e: React.PointerEvent) {
    const start = drag.current;
    drag.current = null;
    if (!start) return;
    const dy = e.clientY - start.y;
    const rest = initialDetent === 'full' ? 'half' : initialDetent; // where a shrink returns to
    if (Math.abs(dy) < 8) return setDetent((d) => (d === 'full' ? rest : 'full')); // a tap toggles
    if (dy > 80) return detent === 'full' ? setDetent(rest) : onClose();
    if (dy < -60) setDetent('full');
  }

  return (
    <dialog
      ref={ref}
      // Named only while it is open, as its heading is. On a closed sheet the browser's `useId()` was not the server's now
      // and then (see useFold in hero/HeroFold.tsx); React keeps the server's, which names nothing once the sheet opens.
      aria-labelledby={open ? titleId : undefined}
      aria-describedby={open && description ? descId : undefined}
      aria-modal="true"
      {...rise.props}
      // React hands both events on to the parents, where a sheet may stand that opened this one: that one stays.
      onClose={(e) => {
        e.stopPropagation();
        onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
      onClick={(e) => e.target === ref.current && onClose()}
      data-detent={detent}
      className={cn(
        'rm-sheet rm-rise fixed inset-x-0 bottom-0 top-auto z-sheet m-0 mx-auto w-full max-w-xl flex-col rounded-t-overlay bg-surface p-0 text-ink shadow-e3 open:flex',
        'transition-[height] duration-long ease-standard',
        detent === 'full' ? 'h-[92dvh]' : detent === 'half' ? 'h-[50dvh]' : 'max-h-[calc(100dvh-0.75rem)]',
        className,
      )}
    >
      {rise.keep(open ? (
        <>
          <div className="relative flex shrink-0 items-start gap-2 px-4 pb-2 pt-1">
            <button
              type="button"
              aria-label={t('ds.sheet.resize')}
              onPointerDown={onPointerDown}
              onPointerUp={onPointerUp}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp') setDetent('full');
                if (e.key === 'ArrowDown') setDetent(initialDetent === 'full' ? 'half' : initialDetent);
              }}
              className="absolute inset-x-0 top-0 mx-auto flex h-12 w-24 touch-none items-start justify-center pt-2"
            >
              <span aria-hidden="true" className="h-1 w-8 rounded-pill bg-line-strong" />
            </button>
            <div className="min-w-0 flex-1 pt-8">
              <h2 id={titleId} className="text-title-sm text-ink">
                {title}
              </h2>
              {description ? (
                <p id={descId} className="mt-1 text-body-sm text-muted">
                  {description}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('ds.sheet.close')}
              className="relative mt-5 inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-control text-muted transition-colors duration-micro hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
          {/* `relative`: what stands in the list for a screen reader only stays in it, or the sheet had room to scroll its own head away. */}
          <div
            ref={list}
            className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4"
            {...(stop ? { tabIndex: 0, role: 'region', 'aria-labelledby': titleId, 'data-focus': 'inset' } : {})}
          >
            {children}
          </div>
          {primary ? (
            <div className="shrink-0 border-t border-line bg-surface px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3">
              {primary}
            </div>
          ) : null}
        </>
      ) : null)}
    </dialog>
  );
}
