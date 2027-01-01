import { describe, expect, it, vi } from 'vitest';
import { createHeldStore } from '../heldStore';

interface Ui {
  rail: boolean;
  viewport: 'narrow' | 'wide' | null;
}
const ui = (over: Partial<Ui>): Ui => ({ rail: false, viewport: null, ...over });

describe('a held store (one context value for the life of the page)', () => {
  it('starts from what the server drew with, and keeps it for a part taken over late', () => {
    const drawn = ui({ viewport: null });
    const store = createHeldStore(drawn);
    store.set(ui({ viewport: 'wide' }));
    expect(store.first()).toBe(drawn);
    expect(store.get().viewport).toBe('wide');
  });

  it('tells its parts of a new state once, and of the same state never', () => {
    const store = createHeldStore(ui({}));
    const heard = vi.fn();
    const stop = store.subscribe(heard);
    const next = ui({ rail: true });
    store.set(next);
    store.set(next);
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
    store.set(ui({ rail: false }));
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('a part that leaves while the others are told breaks nothing', () => {
    const store = createHeldStore(ui({}));
    const second = vi.fn();
    const stopFirst = store.subscribe(() => stopFirst());
    store.subscribe(second);
    store.set(ui({ rail: true }));
    store.set(ui({ rail: false }));
    expect(second).toHaveBeenCalledTimes(2);
  });
});
