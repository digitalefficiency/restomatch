/**
 * The frame's state as a store its parts subscribe to. The frame's context carries the store and never
 * changes: when a context above server HTML that React has not taken over yet changes, React throws that
 * HTML away and draws it again. With the state itself in the context, every page that streamed in was
 * drawn twice (the state changes right after the start: the viewport, the favourites).
 */
export interface ShellStore<T> {
  get: () => T;
  /** What the server drew with: a part React takes over late starts from it, then moves to `get()`. */
  first: () => T;
  set: (next: T) => void;
  subscribe: (onChange: () => void) => () => void;
}

export function createShellStore<T>(initial: T): ShellStore<T> {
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
