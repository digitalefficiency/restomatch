'use client';

import { useRef } from 'react';
import { cn } from '@/lib/components/cn';
import { DOC_MIN, docFromPointer, docValueNow, docValueText, dividerKey, defaultDoc, type Dir } from './divider-math';

/**
 * INV-01 · the divider between the data and the document (SPEC §4.4): a vertical separator named
 * "רוחב המסמך", with the tooltip "גררו לשינוי רוחב המסמך", a 32 px grip at rest and a 44 px target
 * under a finger. Dragged; ← and → move it 2 %; Home and End go to its stops; Enter or a double press
 * puts it back. `aria-valuenow`, `aria-valuemax` and `aria-valuetext` stay true to what is drawn.
 */
export function Divider({
  value,
  stop,
  dir,
  onChange,
  frameRef,
  controls,
  label,
  tip,
}: {
  value: number;
  stop: number;
  dir: Dir;
  onChange: (value: number) => void;
  /** The frame the share is measured on. */
  frameRef: React.RefObject<HTMLElement | null>;
  /** The document pane's id. */
  controls: string;
  label: string;
  tip: string;
}) {
  const dragging = useRef<number | null>(null);

  const fromPointer = (clientX: number) => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (rect) onChange(docFromPointer(clientX, rect, dir));
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-controls={controls}
      aria-valuemin={DOC_MIN}
      aria-valuemax={docValueNow(stop)}
      aria-valuenow={docValueNow(value)}
      aria-valuetext={docValueText(value)}
      title={tip}
      data-testid="invoice-divider"
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        const next = dividerKey(value, e.key, dir, stop);
        if (next == null) return;
        e.preventDefault();
        onChange(next);
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        dragging.current = e.pointerId;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        e.currentTarget.focus({ preventScroll: true });
      }}
      onPointerMove={(e) => {
        if (dragging.current !== e.pointerId) return;
        if ((e.buttons & 1) === 0) {
          dragging.current = null;
          return;
        }
        fromPointer(e.clientX);
      }}
      onPointerUp={(e) => {
        if (dragging.current === e.pointerId) e.currentTarget.releasePointerCapture?.(e.pointerId);
        dragging.current = null;
      }}
      onPointerCancel={() => {
        dragging.current = null;
      }}
      onDoubleClick={() => onChange(defaultDoc(stop))}
      className={cn(
        'group relative flex cursor-col-resize touch-none select-none items-center justify-center rounded-control print:hidden',
        // a 44 px target under a finger
        '[@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:-inset-x-3 [@media(pointer:coarse)]:before:inset-y-0 [@media(pointer:coarse)]:before:content-[""]',
      )}
    >
      {/* the line, and the 32 px grip on it; the whole line darkens on hover, while dragged and on focus */}
      {/* In forced colours the line and the grip keep the system's text colour (a background alone would go). */}
      <span
        aria-hidden="true"
        className="absolute inset-y-2.5 w-0.5 rounded-pill bg-line-rule transition-colors duration-short ease-standard group-hover:bg-line-strong group-focus-visible:bg-line-strong forced-colors:bg-[GrayText]"
      />
      <span aria-hidden="true" className="relative h-8 w-0.5 rounded-pill bg-line-strong forced-colors:bg-[CanvasText]" />
    </div>
  );
}
