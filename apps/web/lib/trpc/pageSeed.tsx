import 'server-only';
import type { ReactNode } from 'react';
import { QueryClient, dehydrate } from '@tanstack/react-query';
import { serverQueryKey } from './queryKey';
import { SeededQueries } from './SeededQueries';
import { createServerCaller } from './server';

type Caller = Awaited<ReturnType<typeof createServerCaller>>;

/**
 * The same procedures as `caller`, and every answer is also kept in `answers` under the key the
 * client's `useQuery` reads. The same question is asked once. A failed read rejects and is not kept.
 */
export function seeding(caller: Caller, answers: QueryClient): Caller {
  const at = (path: string[]): unknown =>
    new Proxy(() => undefined, {
      // `then`: a proxy that answers it would be taken for a promise.
      get: (_target, key) => (typeof key === 'string' && key !== 'then' ? at([...path, key]) : undefined),
      apply: (_target, _self, [input]: [unknown]) =>
        answers.fetchQuery({
          queryKey: serverQueryKey(path, input),
          queryFn: () =>
            (path.reduce<unknown>((part, key) => (part as Record<string, unknown>)[key], caller) as (i: unknown) => Promise<unknown>)(input),
          staleTime: Infinity,
        }),
    });
  return at([]) as Caller;
}

/**
 * What the client parts of a page ask for first, answered together with the page.
 *
 * A part that asks only once the page is open comes late: it stands small and then pushes everything
 * under it down. How tall it will be is known only with the answer, so a placeholder can only guess.
 * Read through `seed` and the answer comes with the page; the part itself does not change:
 *
 *     const { seed, Seeded } = await createPageSeed();
 *     await Promise.allSettled([seed.inventory.period()]);
 *     return <Seeded>…</Seeded>;
 *
 * - Read here only what a part of THIS page asks for the signed-in role: it is sent to the browser.
 *   What only the page itself needs is read through `caller`, and stays on the server.
 * - Wait for the reads before returning. A read that fails is left out: the part then asks by itself
 *   and shows its own error with its own way to try again.
 * - `Seeded` goes around every part that asks the same question. One that stands outside and asks
 *   first leaves the answer unused, and the page comes with its placeholders after all.
 */
export async function createPageSeed() {
  const caller = await createServerCaller();
  const answers = new QueryClient();
  return {
    caller,
    seed: seeding(caller, answers),
    Seeded: ({ children }: { children: ReactNode }) => <SeededQueries state={dehydrate(answers)}>{children}</SeededQueries>,
  };
}
