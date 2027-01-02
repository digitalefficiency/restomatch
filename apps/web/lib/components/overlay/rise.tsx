'use client';

import {
  createContext,
  Fragment,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';

/**
 * A window on the bottom edge of a phone rises from below and leaves faster (docs/ux/ds3/SPEC.md §8). The motion is
 * `dialog.rm-rise` in `app/globals.css`; here is what a style sheet cannot do:
 *
 *  - It leaves with what stood in it: the content stays until the motion is over, and then the closed dialog is empty as ever.
 *  - While it leaves nobody reaches it. `close()` has freed the page and given the focus back before its first step.
 *  - While it rises a press finds it where it will stand. The number pad counts a hundred deliveries a week, and whoever knows
 *    it by heart presses the first digit before it has arrived.
 *
 * Where nothing moves (a desk, a device that asks for less motion, a browser that cannot) none of this does anything.
 */
export function useRise(ref: RefObject<HTMLDialogElement | null>, wanted: boolean) {
  const gone = useContext(Leaving);
  const open = wanted && !gone;
  const { leaving, keep, done } = useKept(open);

  useEffect(() => {
    const d = ref.current;
    if (!leaving || !d) return;
    let waiting = true;
    const wait = () =>
      void Promise.allSettled(d.getAnimations().map((a) => a.finished)).then(() => {
        if (!waiting) return;
        done();
        gone?.();
      });
    // The window's own effect closes the dialog: before this one, or after it.
    if (d.open) d.addEventListener('close', wait, { once: true });
    else wait();
    return () => {
      waiting = false;
      d.removeEventListener('close', wait);
    };
  }, [leaving, ref, done, gone]);

  /** The press that is going on came down while the window was still on its way. */
  const early = useRef(false);

  return {
    /** What the window is to be: a window that `UntilGone` holds is told to close while its screen still says open. */
    open,
    /** Around the content, which is given only while the window is open. */
    keep,
    props: {
      inert: leaving || undefined,
      onPointerDownCapture: (e: PointerEvent<HTMLDialogElement>) => {
        const rising = ref.current?.getAnimations().filter((a) => (a as CSSTransition).transitionProperty === 'transform') ?? [];
        early.current = rising.length > 0;
        if (!early.current) return;
        for (const a of rising) a.finish();
        // The focus stays where the window put it, as with every key of the number pad, unless the press is for a field.
        if (!document.elementFromPoint(e.clientX, e.clientY)?.closest(FIELD)) e.preventDefault();
      },
      // A finger's tap is looked up when it ends, and finds the window in its place. A mouse went down on what stood there
      // before: the browser gives its click to the window around both, which would take it for a press on the ground and close.
      onClickCapture: (e: MouseEvent<HTMLDialogElement>) => {
        if (!early.current || e.detail === 0) return;
        early.current = false;
        const at = document.elementFromPoint(e.clientX, e.clientY);
        if (!at || at === e.target || at === ref.current || !ref.current?.contains(at)) return;
        e.preventDefault();
        e.stopPropagation();
        at.closest<HTMLElement>(FIELD)?.focus({ preventScroll: true });
        (at.closest<HTMLElement>('button, a[href], summary, label') ?? (at as HTMLElement)).click();
      },
    },
  };
}

const FIELD = 'input, select, textarea';

/** Said to the window inside `UntilGone`: close, and say when you have left. */
const Leaving = createContext<(() => void) | null>(null);

/** Around a window that its screen draws only while it is open: it is taken away when it has left, not before. */
export function UntilGone({ children }: { children: ReactNode }) {
  const { keep, done } = useKept(!!children);
  return <Leaving.Provider value={children ? null : done}>{keep(children)}</Leaving.Provider>;
}

/** Keeps what was given last from the moment nothing is given until `done`. Each opening is drawn anew. */
function useKept(open: boolean) {
  const last = useRef<ReactNode>(null);
  const [was, set] = useState({ open, time: 0, leaving: false });
  const now = was.open === open ? was : { open, time: was.time + (open ? 1 : 0), leaving: !open };
  if (now !== was) set(now);
  const { leaving, time } = now;
  return {
    leaving,
    keep: (node: ReactNode) => {
      if (open) last.current = node;
      const shown = open ? node : leaving ? last.current : null;
      return shown ? <Fragment key={time}>{shown}</Fragment> : null;
    },
    done: useCallback(() => {
      last.current = null;
      set((s) => (s.leaving ? { ...s, leaving: false } : s));
    }, []),
  };
}
