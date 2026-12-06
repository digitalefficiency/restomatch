'use client';

import { useCallback, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { InvoiceScanViewer, type ScanViewerCopy, type ScanViewerHandle } from '@/lib/components/invoice';
import { isTypingTarget } from '@/lib/components/desk';
import { useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { LookFor } from './look-for';
import type { LookFor as LookForFacts } from './screen-model';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])';

/**
 * INV-01 · the whole-screen document (SPEC §4.4): a real dialog, the native `<dialog>` opened with
 * `showModal()` (as `lib/components/overlay/Sheet.tsx` does), so the page behind is out of reach. Named
 * "המסמך מהספק במסך מלא"; Escape and "סגרו את המסמך" close it; Tab stays inside (Chromium lets Tab leave
 * a modal dialog for the page's body, so the dialog wraps it); the focus returns to the control that
 * opened it. The header names the invoice; the viewer is its own (fit stops at a 920 px reading width at
 * a desk; a phone opens at the reading size); above the foot is the place for the message (S7, the slot
 * `message`); the foot speaks for the screen's current gap.
 */
export function DocDialog({
  open,
  onClose,
  title,
  src,
  mimeType,
  docKey,
  viewerCopy,
  lookFor,
  narrow,
  singleKeys,
  message,
  foot,
  live,
  onFailed,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  src: string;
  mimeType: string | null;
  docKey: string;
  viewerCopy: ScanViewerCopy;
  lookFor: LookForFacts | null;
  /** Under a 1024 px window: no reading-width cap, the reading size of a phone. */
  narrow: boolean;
  singleKeys: () => boolean;
  /** The message slot (gap-actions `message`), mounted while the dialog is open. */
  message: React.ReactNode;
  /** The gap in one line and the action (gap-actions `dialog`). */
  foot: React.ReactNode;
  /**
   * The screen's one announcer while the dialog is open: `showModal()` makes the rest of the page inert,
   * so a live region outside the dialog would say nothing.
   */
  live?: React.ReactNode;
  /** The picture could not load: the screen may fetch a new address. */
  onFailed?: () => void;
}) {
  const t = useT(invoices);
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const viewerRef = useRef<ScanViewerHandle>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      d.showModal();
      document.documentElement.style.overflow = 'hidden';
      closeRef.current?.focus();
    } else if (!open && d.open) {
      d.close();
    }
  }, [open]);

  // However it closes (the button, Escape, a decision of INV-05): the page scrolls again and the focus
  // goes back to the control that opened it, or to the opener that is still on the screen.
  const onClosed = useCallback(() => {
    document.documentElement.style.overflow = '';
    const back =
      opener.current && opener.current.isConnected
        ? opener.current
        : document.querySelector<HTMLElement>('[data-testid="viewer-full"], [data-testid="doc-window-open"]');
    back?.focus();
    onClose();
  }, [onClose]);

  useEffect(() => () => void (document.documentElement.style.overflow = ''), []);

  const onKeyDown = (e: React.KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === 'Tab') {
      const d = ref.current;
      if (!d) return;
      const items = [...d.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (!d.contains(active) || active === d) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
      return;
    }
    // The viewer's keys act anywhere in the dialog (on "סגרו את המסמך" too).
    if (!isTypingTarget(e.target)) viewerRef.current?.onKey(e);
  };

  return (
    <dialog
      ref={ref}
      aria-label={t('screen.dialog.aria.label')}
      data-testid="doc-dialog"
      onCancel={(e) => {
        e.preventDefault();
        ref.current?.close();
      }}
      onClose={onClosed}
      onKeyDown={onKeyDown}
      className="m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden border-0 bg-surface p-0 text-ink backdrop:bg-transparent"
    >
      {open ? (
        <div className="flex h-full flex-col">
          <header className="flex shrink-0 items-center gap-2 border-b border-line-rule px-4 py-2">
            <b className="min-w-0 truncate text-title-sm text-ink">{title}</b>
            <span className="flex-1" />
            <button
              ref={closeRef}
              type="button"
              aria-label={t('screen.dialog.aria.close')}
              title={t('screen.dialog.aria.close')}
              data-testid="doc-dialog-close"
              onClick={() => ref.current?.close()}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control text-muted transition-colors duration-micro ease-standard hover:bg-surface-hover hover:text-ink max-lg:min-h-11 max-lg:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </header>
          <InvoiceScanViewer
            ref={viewerRef}
            src={src}
            mimeType={mimeType}
            copy={viewerCopy}
            docKey={docKey}
            variant="dialog"
            readingCap={!narrow}
            singleKeys={singleKeys}
            onFailed={onFailed}
            className="min-h-0 flex-1"
          />
          {message}
          <footer
            data-testid="doc-dialog-foot"
            className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-2 border-t border-line-rule px-4 py-3 lg:px-[max(1rem,calc((100%-920px)/2))]"
          >
            <div className="min-w-0 flex-1 space-y-1">
              {lookFor ? <LookFor facts={lookFor} variant="line" testId="look-for-dialog" /> : null}
              {foot}
            </div>
          </footer>
          {live}
        </div>
      ) : null}
    </dialog>
  );
}
