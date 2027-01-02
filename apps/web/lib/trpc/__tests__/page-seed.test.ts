import { QueryClient, dehydrate, hashKey, hydrate } from '@tanstack/react-query';
import { createTRPCReact, getQueryKey } from '@trpc/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { AppRouter } from '@restomatch/api';
import { asOld } from '../SeededQueries';
import { seeding } from '../pageSeed';
import { createAppQueryClient, onRouteChange } from '../queryClient';
import { serverQueryKey } from '../queryKey';

vi.mock('../server', () => ({ createServerCaller: vi.fn() }));

const trpc = createTRPCReact<AppRouter>();
const range = { from: '2026-12-01', to: '2026-12-31' };

/** A caller as tRPC makes it, with the procedures these tests ask. */
function fakeCaller() {
  const summary = vi.fn(async (input: unknown) => ({ invoiceCount: 53, input }));
  const status = vi.fn(async () => ({ enabled: true }));
  const contents = vi.fn(async () => {
    throw new Error('FORBIDDEN');
  });
  return { summary, status, contents, caller: { exports: { summary, contents }, integrations: { status } } as unknown as Parameters<typeof seeding>[0] };
}

describe('the answers a page brings for its client parts', () => {
  it('are kept under the very key the client reads', () => {
    expect(hashKey(serverQueryKey(['exports', 'summary'], range))).toBe(hashKey(getQueryKey(trpc.exports.summary, range, 'query')));
    expect(hashKey(serverQueryKey(['integrations', 'status'], undefined))).toBe(hashKey(getQueryKey(trpc.integrations.status, undefined, 'query')));
  });

  it('come back to the page too, and the same question is asked once', async () => {
    const { caller, summary } = fakeCaller();
    const answers = new QueryClient();
    const seed = seeding(caller, answers);
    const [first, second] = await Promise.all([seed.exports.summary(range), seed.exports.summary({ ...range })]);
    expect(first).toEqual({ invoiceCount: 53, input: range });
    expect(second).toBe(first);
    expect(summary).toHaveBeenCalledTimes(1);
    expect(answers.getQueryData(getQueryKey(trpc.exports.summary, range, 'query'))).toBe(first);
  });

  it('a read that failed is left out, so the part asks by itself and shows its own error', async () => {
    const { caller } = fakeCaller();
    const answers = new QueryClient();
    const seed = seeding(caller, answers);
    await expect(seed.exports.contents(range)).rejects.toThrow('FORBIDDEN');
    await seed.integrations.status();
    expect(dehydrate(answers).queries.map((q) => q.queryKey)).toEqual([[['integrations', 'status'], { type: 'query' }]]);
  });

  it('are fresh when the page opens, and only hold the room when Back shows that page again', async () => {
    const { caller } = fakeCaller();
    const answers = new QueryClient();
    await seeding(caller, answers).integrations.status();
    const state = dehydrate(answers);
    const key = getQueryKey(trpc.integrations.status, undefined, 'query');

    const opening = createAppQueryClient();
    hydrate(opening, state);
    expect(opening.getQueryCache().find({ queryKey: key })?.isStaleByTime(30_000)).toBe(false);

    const back = createAppQueryClient();
    hydrate(back, asOld(state));
    expect(back.getQueryData(key)).toEqual({ enabled: true });
    expect(back.getQueryCache().find({ queryKey: key })?.isStaleByTime(30_000)).toBe(true);
    // What no part of the page reads does not wait in the browser for a later screen.
    onRouteChange(back);
    expect(back.getQueryData(key)).toBeUndefined();
  });
});
