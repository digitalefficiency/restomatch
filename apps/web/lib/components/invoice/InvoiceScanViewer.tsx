'use client';

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { ExternalLink, FileWarning, Maximize2, Minus, MoveHorizontal, Plus, RotateCw } from 'lucide-react';
import { cn } from '../cn';
import { isTypingTarget } from '../desk';
import {
  DIALOG_READING_PX,
  DRAG_THRESHOLD_PX,
  atMax,
  atMin,
  centreOf,
  clampZoom,
  fitWidth,
  isFitted,
  layoutPage,
  nextTurn,
  pinchZoom,
  readingZoom,
  scrollForCentre,
  stepZoom,
  wheelZoom,
  zoomPercent,
  type Turn,
} from './viewer-math';
import { VIEWER_SHORTCUTS, viewerAction, type KeyLike, type ViewerAction } from './viewer-keys';

/** Every word the viewer prints, from the screen's messages (`messages/invoices/screen.ts`). */
export interface ScanViewerCopy {
  /** The kind of file in the toolbar: "תמונה". */
  kindImage: string;
  /** "PDF". */
  kindPdf: string;
  /**
   * "PDF · עמוד {page} מתוך {count}", used only when a page count is given (SPEC §4.2: the page the
   * frame opens on, 1; none reaches the invoice screen today). `INV-06` reuses the key.
   */
  kindPdfPages: string;
  /** The toolbar's name: "כלי המסמך". */
  toolbar: string;
  zoomOut: string;
  zoomIn: string;
  /** The size's name: "גודל התצוגה". */
  size: string;
  fit: string;
  turn: string;
  /** "פתחו במסך מלא" (the pane's viewer only). */
  full: string;
  openOriginal: string;
  /** The canvas group's name: "המסמך מהספק". */
  canvas: string;
  /** The picture's name: "המסמך כפי שהגיע מ<ספק>, <מספר>". */
  picture: string;
  /** The PDF frame's title. */
  frame: string;
  /** One calm line for a file that cannot be drawn here (an expired address, a PDF on a phone). */
  cannotShow: string;
}

export interface ScanViewerHandle {
  /** Apply a viewer key (the whole-screen dialog sends the keys pressed anywhere inside it). */
  act: (action: ViewerAction) => void;
  /** The key handler, for a host that listens on a wider element (the dialog). */
  onKey: (e: KeyLike & { target: EventTarget | null; preventDefault: () => void }) => void;
}

export interface ScanViewerProps {
  src: string;
  mimeType: string | null;
  /** A PDF's page count, when one reaches the page (none does today: WORKPLAN INV-01 slice 4). */
  pageCount?: number | null;
  copy: ScanViewerCopy;
  /** The document's identity (the invoice): a new one opens fresh, at fit or at the reading size. */
  docKey: string;
  /** `pane` beside the data; `dialog` inside the whole-screen dialog (fit stops at a reading width at a desk). */
  variant?: 'pane' | 'dialog';
  /** Cap "fit" at the 920 px reading width (the dialog at a desk). */
  readingCap?: boolean;
  /** Opens the whole-screen dialog ("פתחו במסך מלא"); absent: no such button. */
  onOpenFull?: () => void;
  /** Read at key time: the personal switch for single-character keys. */
  singleKeys: () => boolean;
  /** The picture could not load (most often its short-lived address expired): the host may fetch a new one. */
  onFailed?: () => void;
  className?: string;
}

const TOOL =
  'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-control text-muted transition-colors duration-micro ease-standard hover:bg-surface-hover hover:text-ink aria-disabled:cursor-default aria-disabled:text-subtle aria-disabled:opacity-40 aria-disabled:hover:bg-transparent aria-pressed:text-ink max-lg:min-h-11 max-lg:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11';

/**
 * INV-01 · the supplier's document (SPEC §4.4). An image: fit to width, 50 to 400 % kept as a
 * fraction, quarter turns that lay the page out again, a mouse drags it, two fingers and Ctrl + wheel
 * change the size, the keys + − 0 R with the focus anywhere in the viewer; the size, the turn and the
 * place scrolled to stay until another document opens. A PDF keeps the browser's sandboxed frame
 * (no PDF library: INV-06 is optional). "פתחו את המקור" is always there. The address is short-lived
 * and never stored; when the picture cannot load again one calm line says so, never a broken image.
 */
export const InvoiceScanViewer = forwardRef<ScanViewerHandle, ScanViewerProps>(function InvoiceScanViewer(
  { src, mimeType, pageCount = null, copy, docKey, variant = 'pane', readingCap = false, onOpenFull, singleKeys, onFailed, className },
  ref,
) {
  const pdf = mimeType === 'application/pdf';
  const canvasRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [turn, setTurn] = useState<Turn>(0);
  const [canvasW, setCanvasW] = useState(0);
  const [dragging, setDragging] = useState(false);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  // The point of the page in the middle of what is seen, kept across every new layout.
  const centre = useRef<{ x: number; y: number }>({ x: 0.5, y: 0 });
  // What the next layout does with the scroll: keep the centre, or open at the head of the page.
  const after = useRef<'centre' | 'head-start' | 'head-centre'>('centre');
  const opened = useRef<string | null>(null);

  // A new document opens fresh.
  useEffect(() => {
    setNatural(null);
    setFailed(false);
    setZoom(100);
    setTurn(0);
    opened.current = null;
  }, [docKey]);
  // A new address of the same document (a signed address is made again on every server render, after
  // each save of the reading correction too): the size, the turn and the place on the page stay; only a
  // picture that failed is tried again at the new address.
  useEffect(() => {
    setFailed(false);
  }, [src]);

  // The canvas width: fit to width follows it, and the looked-at point stays in the middle.
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const measure = () => setCanvasW(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pdf, failed]);

  const cap = readingCap ? DIALOG_READING_PX : undefined;
  const fit = canvasW > 0 ? fitWidth(canvasW, cap) : 0;
  const layout = natural && fit > 0 ? layoutPage(natural, turn, zoom, fit) : null;

  // The reading size, decided once per opening (SPEC §4.1): a page too small to read at fit opens
  // larger, at the head of the page with its start (right) edge in sight.
  useEffect(() => {
    if (!natural || fit <= 0 || opened.current === docKey) return;
    opened.current = docKey;
    const reading = readingZoom(fit);
    if (reading) {
      after.current = 'head-start';
      setZoom(reading);
    } else {
      after.current = 'head-centre';
      setZoom(100);
    }
  }, [natural, fit, docKey]);

  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el || !layout) return;
    const mode = after.current;
    after.current = 'centre';
    if (mode === 'head-start') {
      el.scrollTop = 0;
      el.scrollLeft = el.scrollWidth - el.clientWidth;
    } else if (mode === 'head-centre') {
      el.scrollTop = 0;
      el.scrollLeft = Math.max(0, (el.scrollWidth - el.clientWidth) / 2);
    } else {
      const s = scrollForCentre(centre.current, el);
      el.scrollLeft = s.left;
      el.scrollTop = s.top;
    }
    centre.current = centreOf(el);
    // Re-run on every new layout of the page.
  }, [layout?.box.width, layout?.box.height, turn]); // eslint-disable-line react-hooks/exhaustive-deps

  const remember = () => {
    const el = canvasRef.current;
    if (el) centre.current = centreOf(el);
  };

  const zoomTo = useCallback((next: number) => {
    remember();
    after.current = 'centre';
    setZoom(clampZoom(next));
  }, []);

  const act = useCallback(
    (action: ViewerAction) => {
      if (pdf || failed) return;
      if (action === 'in') zoomTo(stepZoom(zoomRef.current, 1));
      else if (action === 'out') zoomTo(stepZoom(zoomRef.current, -1));
      else if (action === 'fit') {
        remember();
        after.current = 'centre';
        centre.current = { ...centre.current, x: 0.5 };
        setZoom(100);
      } else {
        after.current = 'head-centre';
        setTurn((t) => nextTurn(t));
      }
    },
    [pdf, failed, zoomTo],
  );

  const onKey = useCallback(
    (e: KeyLike & { target: EventTarget | null; preventDefault: () => void }) => {
      const action = viewerAction(e, isTypingTarget(e.target), singleKeys());
      if (!action || pdf || failed) return;
      e.preventDefault();
      act(action);
    },
    [act, singleKeys, pdf, failed],
  );

  useImperativeHandle(ref, () => ({ act, onKey }), [act, onKey]);

  // Ctrl/⌘ + wheel sizes the page (passive: false, to keep the browser's own zoom out of it).
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || pdf) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomTo(wheelZoom(zoomRef.current, e));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [pdf, failed, zoomTo]);

  // Two fingers on a touch screen change the size; one finger scrolls (touch-action pan-x pan-y).
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || pdf) return;
    let pinch: { d0: number; z0: number } | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY);
    const start = (e: TouchEvent) => {
      if (e.touches.length === 2) pinch = { d0: dist(e.touches), z0: zoomRef.current };
    };
    const move = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      zoomTo(pinchZoom(pinch.z0, pinch.d0, dist(e.touches)));
    };
    const end = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    };
  }, [pdf, failed, zoomTo]);

  // A mouse drags the page; a drag cannot stick (it ends as soon as no button is held).
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number; on: boolean } | null>(null);
  const endDrag = (el: HTMLElement | null) => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (d && el?.hasPointerCapture?.(d.id)) el.releasePointerCapture(d.id);
    remember();
  };
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = e.currentTarget;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop, on: false };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    const el = e.currentTarget;
    if ((e.buttons & 1) === 0) return endDrag(el);
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.on) {
      if (Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD_PX) return;
      d.on = true;
      setDragging(true);
      el.setPointerCapture?.(e.pointerId);
    }
    el.scrollLeft = d.left - dx;
    el.scrollTop = d.top - dy;
  };

  const kind = pdf ? (pageCount ? fill(copy.kindPdfPages, { page: 1, count: pageCount }) : copy.kindPdf) : copy.kindImage;
  const pct = zoomPercent(zoom);
  const tools = !pdf && !failed;

  return (
    <div
      data-testid={variant === 'dialog' ? 'doc-dialog-viewer' : 'scan-viewer'}
      onKeyDown={(e) => onKey(e)}
      className={cn('flex min-h-0 flex-col overflow-hidden bg-surface', className)}
    >
      <div role="toolbar" aria-label={copy.toolbar} className="flex shrink-0 flex-wrap items-center gap-1 border-b border-line-rule px-2 py-1">
        <span data-testid="viewer-kind" className="me-auto truncate px-1 text-sub text-muted">
          {kind}
        </span>
        {tools ? (
          <>
            <ToolButton label={copy.zoomOut} shortcut={VIEWER_SHORTCUTS.out} off={atMin(zoom)} onPress={() => act('out')} testId="viewer-zoom-out">
              <Minus className="h-4 w-4" aria-hidden="true" />
            </ToolButton>
            <output aria-label={copy.size} data-testid="viewer-size" className="num min-w-12 text-center text-sub text-ink">
              {pct}%
            </output>
            <ToolButton label={copy.zoomIn} shortcut={VIEWER_SHORTCUTS.in} off={atMax(zoom)} onPress={() => act('in')} testId="viewer-zoom-in">
              <Plus className="h-4 w-4" aria-hidden="true" />
            </ToolButton>
            <ToolButton label={copy.fit} shortcut={VIEWER_SHORTCUTS.fit} pressed={isFitted(zoom)} onPress={() => act('fit')} testId="viewer-fit">
              <MoveHorizontal className="h-4 w-4" aria-hidden="true" />
            </ToolButton>
            <ToolButton label={copy.turn} shortcut={VIEWER_SHORTCUTS.turn} onPress={() => act('turn')} testId="viewer-turn">
              <RotateCw className="h-4 w-4" aria-hidden="true" />
            </ToolButton>
          </>
        ) : null}
        {onOpenFull ? (
          <ToolButton label={copy.full} onPress={onOpenFull} testId="viewer-full">
            <Maximize2 className="h-4 w-4" aria-hidden="true" />
          </ToolButton>
        ) : null}
        <a
          href={src}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="viewer-open-original"
          className="inline-flex min-h-9 items-center gap-1 rounded-control px-2 text-sub font-medium text-primary underline-offset-4 hover:underline max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11"
        >
          <ExternalLink className="h-4 w-4" aria-hidden="true" />
          {copy.openOriginal}
        </a>
      </div>
      {failed ? (
        <p data-testid="viewer-cannot-show" className="m-4 flex items-start gap-2 text-sub text-muted">
          <FileWarning className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {copy.cannotShow}
        </p>
      ) : pdf ? (
        // Inside the whole-screen dialog the frame takes no Tab stop: keys pressed inside a frame never
        // reach the dialog (its Tab wrap, its Escape).
        <iframe
          src={src}
          title={copy.frame}
          sandbox="allow-same-origin"
          tabIndex={variant === 'dialog' ? -1 : undefined}
          className="min-h-0 w-full flex-1 border-0 bg-surface-2"
        />
      ) : (
        <div
          ref={canvasRef}
          dir="ltr"
          tabIndex={0}
          role="group"
          aria-label={copy.canvas}
          // the canvas fills a clipped pane: its focus outline is drawn inside it (globals.css)
          data-focus="inset"
          data-testid="viewer-canvas"
          onScroll={remember}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endDrag(e.currentTarget)}
          onPointerCancel={(e) => endDrag(e.currentTarget)}
          onLostPointerCapture={() => {
            if (drag.current?.on) endDrag(null);
          }}
          className={cn(
            'relative min-h-0 flex-1 select-none overflow-auto overscroll-auto bg-surface-2 p-4 [touch-action:pan-x_pan-y]',
            variant === 'dialog' && 'overscroll-contain',
            dragging ? 'cursor-grabbing' : 'cursor-grab',
          )}
        >
          <div
            className="relative mx-auto"
            style={layout ? { width: layout.box.width, height: layout.box.height } : { width: fit || undefined }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- a short-lived signed address of a private scan */}
            <img
              src={src}
              alt={copy.picture}
              draggable={false}
              data-testid="viewer-picture"
              onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth || 1, height: e.currentTarget.naturalHeight || 1 })}
              onError={() => {
                setFailed(true);
                onFailed?.();
              }}
              className={cn('block max-w-none bg-surface shadow-e1', layout ? 'absolute start-0 top-0' : 'w-full')}
              style={
                layout
                  ? { width: layout.picture.width, height: layout.picture.height, transform: layout.picture.transform, transformOrigin: '0 0', left: 0 }
                  : undefined
              }
            />
          </div>
        </div>
      )}
    </div>
  );
});

function ToolButton({
  label,
  shortcut,
  off = false,
  pressed,
  onPress,
  testId,
  children,
}: {
  label: string;
  shortcut?: string;
  /** At a stop: stays in the Tab order and says it is off (`aria-disabled`), so the focus is not dropped. */
  off?: boolean;
  pressed?: boolean;
  onPress: () => void;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-keyshortcuts={shortcut}
      aria-disabled={off || undefined}
      aria-pressed={pressed}
      data-testid={testId}
      onClick={() => {
        if (!off) onPress();
      }}
      className={TOOL}
    >
      {children}
    </button>
  );
}

function fill(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`));
}
