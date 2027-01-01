'use client';

import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { cn } from '@/lib/components/cn';
import { DATA_FLOOR_PX, GUTTER_PX, chooseDoc, clampDoc, docStop, shownDoc, type Dir } from './divider-math';
import { Divider } from './divider';

/** The frame's height (SPEC §4.1): as tall as the window lets it be, between 480 and 860 px. */
const FRAME_MIN_PX = 480;
const FRAME_MAX_PX = 860;
/** Room kept under the frame, so its foot is in sight. */
const FRAME_FOOT_PX = 24;

export interface FrameHandle {
  /** The data pane: at a desk with a document it scrolls on its own; elsewhere it is the page's column. */
  dataPane: HTMLDivElement | null;
}

/**
 * Where the screen is drawn: `frame`, a desk with a document (two panes and the divider); `single`, a
 * desk with no document to show (the data alone, at most 880 px wide); `phone`, one column.
 */
export type FrameLayout = 'frame' | 'single' | 'phone';

/** The desk's layouts as CSS alone draws them, for the first paint: `framed`'s and `single`'s own classes, from 1024 px. */
const FIRST_PAINT = {
  // DATA_FLOOR_PX, GUTTER_PX and DOC_DEFAULT: the floor wins over the 58 %, as `docStop` has it.
  frame:
    'lg:grid lg:h-[clamp(480px,calc(100dvh_/_var(--text-zoom,1)_-_15rem),860px)] lg:min-h-0 lg:grid-cols-[minmax(448px,1fr)_20px_minmax(0,58%)] print:block print:h-auto',
  single: 'lg:max-w-[55rem]',
};

/**
 * INV-01 · two panes in a frame as tall as the window (SPEC §4.1): the data at the start edge, the
 * document at the end edge, a 20 px divider between them; each pane scrolls on its own and hands the
 * wheel back to the page at its ends. The data pane never goes under 448 px. The document's share is
 * remembered for the browser tab (a module value: it survives `[` and `]`, and a reload forgets it).
 *
 * The same elements in every layout: the data pane is always the frame's first child, so the data in
 * it (the reading correction's open editor, the allocation field) is never mounted again when the
 * layout changes — the first paint follows the server's phone snapshot and a desk flips right after
 * hydration, and a tablet that turns crosses 1024 px. Only the classes and the two desk-only children
 * after it change. In that first paint CSS draws the desk already (`FIRST_PAINT`): the same columns, with
 * the document's place still empty, so nothing moves under a press when the layout flips.
 */
export const DocFrame = forwardRef<FrameHandle, { layout: FrameLayout; hasDoc: boolean; data: React.ReactNode; doc: React.ReactNode; dir: Dir }>(
  function DocFrame({ layout, hasDoc, data, doc, dir }, ref) {
    const t = useT(invoices);
    const frameRef = useRef<HTMLDivElement>(null);
    const dataRef = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(0);
    const [height, setHeight] = useState<number | null>(null);
    const [, rerender] = useState(0);
    useImperativeHandle(ref, () => ({ get dataPane() { return dataRef.current; } }), []);
    const framed = layout === 'frame';

    useLayoutEffect(() => {
      const el = frameRef.current;
      if (!el || !framed) return;
      const measure = () => {
        setWidth(el.clientWidth);
        // As tall as the window lets it be, from where the frame starts on the page. "Large text" zooms the
        // page's content: a length measured on the window is divided by the zoom to be one in here.
        const box = el.getBoundingClientRect();
        const zoom = el.offsetWidth > 0 ? box.width / el.offsetWidth : 1;
        const top = box.top + window.scrollY;
        setHeight(Math.round(Math.max(FRAME_MIN_PX, Math.min(FRAME_MAX_PX, (window.innerHeight - top - FRAME_FOOT_PX) / zoom))));
      };
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      // What stands above the frame can change its height after the first paint (the place line comes
      // with the list's answer, a banner after a failed read): the page's own size tells.
      ro.observe(document.body);
      window.addEventListener('resize', measure);
      return () => {
        ro.disconnect();
        window.removeEventListener('resize', measure);
      };
    }, [framed]);

    const stop = docStop(width);
    const value = shownDoc(stop);
    const onChange = useCallback(
      (next: number) => {
        chooseDoc(clampDoc(next, stop));
        rerender((n) => n + 1);
      },
      [stop],
    );

    return (
      <div
        ref={frameRef}
        data-testid={framed ? 'invoice-frame' : undefined}
        data-layout={layout}
        className={cn(
          framed && 'grid h-[var(--inv-frame-h,clamp(480px,calc(100dvh_/_var(--text-zoom,1)_-_15rem),860px))] min-h-0 print:block print:h-auto',
          layout === 'single' && 'max-w-[55rem]',
          layout === 'phone' && (hasDoc ? FIRST_PAINT.frame : FIRST_PAINT.single),
        )}
        style={
          framed
            ? ({
                gridTemplateColumns: `minmax(${DATA_FLOOR_PX}px, 1fr) ${GUTTER_PX}px minmax(0, ${value}%)`,
                ...(height != null ? { '--inv-frame-h': `${height}px` } : null),
              } as React.CSSProperties)
            : undefined
        }
      >
        <div
          ref={dataRef}
          data-testid="invoice-data-pane"
          className={cn(
            'min-w-0',
            // The pinned bar stands at the pane's head: a focus move or a scroll into view stops under it.
            // 4 px inside every edge: the 2 px focus outline, drawn 2 px out, is not cut by the pane's scroll.
            // `relative`: what is hidden for the eye only (the lines table's caption) is placed in the pane, not
            // on the page, which it made longer by the pane's own scroll.
            framed && 'relative min-h-0 scroll-pt-14 overflow-y-auto overscroll-auto p-1 print:overflow-visible',
            layout === 'phone' && hasDoc && 'lg:relative lg:min-h-0 lg:scroll-pt-14 lg:overflow-y-auto lg:overscroll-auto lg:p-1 print:overflow-visible',
          )}
        >
          {data}
        </div>
        {framed ? (
          <Divider
            value={value}
            stop={stop}
            dir={dir}
            onChange={onChange}
            frameRef={frameRef}
            controls="invoice-doc-pane"
            label={t('screen.divider.aria.label')}
            tip={t('screen.divider.tip')}
          />
        ) : null}
        {framed ? (
          <div id="invoice-doc-pane" data-testid="invoice-doc-pane" className="flex min-h-0 min-w-0 flex-col print:hidden">
            {doc}
          </div>
        ) : null}
      </div>
    );
  },
);
