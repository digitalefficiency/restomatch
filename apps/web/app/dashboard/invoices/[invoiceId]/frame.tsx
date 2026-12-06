'use client';

import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { DATA_FLOOR_PX, GUTTER_PX, chooseDoc, clampDoc, docStop, shownDoc, type Dir } from './divider-math';
import { Divider } from './divider';

/** The frame's height (SPEC §4.1): as tall as the window lets it be, between 480 and 860 px. */
const FRAME_MIN_PX = 480;
const FRAME_MAX_PX = 860;
/** Room kept under the frame, so its foot is in sight. */
const FRAME_FOOT_PX = 24;

export interface FrameHandle {
  /** The data pane, which scrolls on its own. */
  dataPane: HTMLDivElement | null;
}

/**
 * INV-01 · two panes in a frame as tall as the window (SPEC §4.1): the data at the start edge, the
 * document at the end edge, a 20 px divider between them; each pane scrolls on its own and hands the
 * wheel back to the page at its ends. The data pane never goes under 448 px. The document's share is
 * remembered for the browser tab (a module value: it survives `[` and `]`, and a reload forgets it).
 */
export const DocFrame = forwardRef<FrameHandle, { data: React.ReactNode; doc: React.ReactNode; dir: Dir }>(function DocFrame(
  { data, doc, dir },
  ref,
) {
  const t = useT(invoices);
  const frameRef = useRef<HTMLDivElement>(null);
  const dataRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState<number | null>(null);
  const [, rerender] = useState(0);
  useImperativeHandle(ref, () => ({ get dataPane() { return dataRef.current; } }), []);

  useLayoutEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const measure = () => {
      setWidth(el.clientWidth);
      // As tall as the window lets it be, from where the frame starts on the page.
      const top = el.getBoundingClientRect().top + window.scrollY;
      setHeight(Math.round(Math.max(FRAME_MIN_PX, Math.min(FRAME_MAX_PX, window.innerHeight - top - FRAME_FOOT_PX))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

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
      data-testid="invoice-frame"
      className="grid min-h-0 print:block print:h-auto"
      style={{
        gridTemplateColumns: `minmax(${DATA_FLOOR_PX}px, 1fr) ${GUTTER_PX}px minmax(0, ${value}%)`,
        height: height ?? `clamp(${FRAME_MIN_PX}px, calc(100dvh - 15rem), ${FRAME_MAX_PX}px)`,
      }}
    >
      <div ref={dataRef} data-testid="invoice-data-pane" className="min-h-0 min-w-0 overflow-y-auto overscroll-auto pe-1 print:overflow-visible">
        {data}
      </div>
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
      <div id="invoice-doc-pane" data-testid="invoice-doc-pane" className="flex min-h-0 min-w-0 flex-col print:hidden">
        {doc}
      </div>
    </div>
  );
});
