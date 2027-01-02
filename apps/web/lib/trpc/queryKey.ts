/**
 * The key `trpc.<path>.useQuery(input)` keeps its answer under. The library's own `getQueryKey` needs
 * the browser's tRPC client, which a server page cannot load; `page-seed.test.ts` compares the two.
 */
export function serverQueryKey(path: readonly string[], input: unknown): readonly unknown[] {
  return [path, { ...(input === undefined ? {} : { input }), type: 'query' }];
}
