import { useLayoutEffect, useState, useSyncExternalStore } from 'react';

/**
 * A changing value for a context that stands above the pages. The context carries this store and never
 * changes: when a context above server HTML that has not arrived yet, or that React has not taken over yet,
 * changes, React gives up on that HTML and draws the page again in the browser. With the value itself in the
 * context (the shell's viewport and favourites, the menu's badges once their answer came), a page that
 * streamed in was drawn twice, most of the time.
 */
export interface HeldStore<T> {
  get: () => T;
  /** What the server drew with: a part React takes over late starts from it, then moves to `get()`. */
  first: () => T;
  set: (next: T) => void;
  subscribe: (onChange: () => void) => () => void;
}

export function createHeldStore<T>(initial: T): HeldStore<T> {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    first: () => initial,
    set: (next) => {
      if (Object.is(next, current)) return;
      current = next;
      for (const tell of [...listeners]) tell();
    },
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
  };
}

/** For the provider: one store for its whole life, given each new `value` before the paint. */
export function useHeldStore<T>(value: T): HeldStore<T> {
  const [store] = useState(() => createHeldStore(value));
  useLayoutEffect(() => store.set(value), [store, value]);
  return store;
}

/** For a reader: the value now, and again whenever it changes. */
export function useHeld<T>(store: HeldStore<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.first);
}
