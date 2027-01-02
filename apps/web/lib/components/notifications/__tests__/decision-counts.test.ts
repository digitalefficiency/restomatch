// UI-13 · when the numbers that count open gaps are read again after a decision.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GIVE_UP_MS, READ_AFTER_MS, createDecisionCounts } from '../decision-counts';

/** A promise answered by the test. */
function later<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  return { promise, resolve, reject };
}

const moment = () => vi.advanceTimersByTimeAsync(0);
const readsStart = () => vi.advanceTimersByTimeAsync(READ_AFTER_MS);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** The numbers' reader: what it was asked, in order, and each read's own answer. */
function reader() {
  const log: string[] = [];
  const reads: Array<ReturnType<typeof later<void>>> = [];
  return {
    log,
    reads,
    cancel: async () => void log.push('cancel'),
    read: () => {
      log.push('read');
      const one = later<void>();
      reads.push(one);
      return one.promise;
    },
  };
}

describe('the numbers are read again after the server answered', () => {
  it('not before the answer; first what is on its way is dropped, then the numbers are asked', async () => {
    const counts = createDecisionCounts();
    const r = reader();
    counts.readWith(r);
    const request = later<string>();
    expect(counts.track(request.promise)).toBe(request.promise);
    await readsStart();
    expect(r.log).toEqual([]);
    expect(counts.pending()).toBe(true);
    request.resolve('ok');
    await moment();
    expect(r.log, 'a moment apart from the screen’s own read').toEqual([]);
    await readsStart();
    expect(r.log).toEqual(['cancel', 'read']);
    expect(counts.pending(), 'until the numbers are in').toBe(true);
    r.reads[0]!.resolve();
    await moment();
    expect(counts.pending()).toBe(false);
  });

  it('a refusal and a lost answer too: somebody else may have decided meanwhile', async () => {
    const counts = createDecisionCounts();
    const r = reader();
    counts.readWith(r);
    const request = later<void>();
    const refused = counts.track(request.promise).catch((e: unknown) => e);
    request.reject(new Error('CONFLICT'));
    expect(await refused).toBeInstanceOf(Error);
    await readsStart();
    expect(r.log).toEqual(['cancel', 'read']);
  });

  it('two decisions in quick succession are read once', async () => {
    const counts = createDecisionCounts();
    const r = reader();
    counts.readWith(r);
    const [a, b] = [later<void>(), later<void>()];
    void counts.track(a.promise);
    void counts.track(b.promise);
    a.resolve();
    await vi.advanceTimersByTimeAsync(READ_AFTER_MS / 2);
    b.resolve();
    await readsStart();
    expect(r.log).toEqual(['cancel', 'read']);
  });

  it('a decision during the read of the last one: that read is dropped, and only the newest ends the wait', async () => {
    const counts = createDecisionCounts();
    const r = reader();
    counts.readWith(r);
    await counts.track(Promise.resolve());
    await readsStart();
    await counts.track(Promise.resolve());
    await readsStart();
    expect(r.log).toEqual(['cancel', 'read', 'cancel', 'read']);
    r.reads[0]!.resolve();
    await moment();
    expect(counts.pending(), 'the older read says nothing').toBe(true);
    r.reads[1]!.resolve();
    await moment();
    expect(counts.pending()).toBe(false);
  });

  it('numbers that never come are not waited for without end', async () => {
    const counts = createDecisionCounts();
    counts.readWith(reader());
    await counts.track(Promise.resolve());
    await readsStart();
    await vi.advanceTimersByTimeAsync(GIVE_UP_MS);
    expect(counts.pending()).toBe(false);
  });

  it('says when the wait begins and ends, and nothing in between', async () => {
    const counts = createDecisionCounts();
    const r = reader();
    counts.readWith(r);
    const heard: boolean[] = [];
    counts.subscribe(() => heard.push(counts.pending()));
    const request = later<void>();
    void counts.track(request.promise);
    request.resolve();
    await readsStart();
    r.reads[0]!.resolve();
    await moment();
    expect(heard).toEqual([true, false]);
  });

  it('a screen without the numbers (no reader) decides as before', async () => {
    const counts = createDecisionCounts();
    await counts.track(Promise.resolve());
    await moment();
    expect(counts.pending()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('one’s own doing (the bell)', () => {
  it('counted once the old answers are dropped, before the new numbers land', async () => {
    const counts = createDecisionCounts();
    const r = reader();
    const cancelled = later<void>();
    counts.readWith({ ...r, cancel: () => cancelled.promise });
    await counts.track(Promise.resolve());
    await readsStart();
    expect(counts.own(), 'an answer that lands now was asked before the decision').toBe(0);
    cancelled.resolve();
    await moment();
    expect(counts.own()).toBe(1);
    expect(r.log).toEqual(['read']);
  });
});

describe('a page drawn before a decision (`useRedrawAfterDecision`; Back itself is in e2e/UI-13.spec.ts)', () => {
  it('a request counts as sent at once, and as answered with its answer, a refusal too', async () => {
    const counts = createDecisionCounts();
    const first = later<void>();
    const second = later<void>();
    void counts.track(first.promise);
    counts.track(second.promise).catch(() => undefined);
    expect([counts.sent(), counts.answered()]).toEqual([2, 0]);
    first.resolve();
    await moment();
    expect([counts.sent(), counts.answered()]).toEqual([2, 1]);
    expect(counts.pending(), 'one is still on its way').toBe(true);
    second.reject(new Error('CONFLICT'));
    await moment();
    expect([counts.sent(), counts.answered()]).toEqual([2, 2]);
  });
});
