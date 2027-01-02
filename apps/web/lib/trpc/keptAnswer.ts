import { useState } from 'react';

/**
 * After Back a part shows the answer the browser kept, and asks again (`SeededQueries`). To read from
 * it is fine; an editing form must not start from it: what is typed on top of an old answer would be
 * lost, or would overwrite a newer one. True until the fresh answer (or its error) is here: the form
 * keeps its place and is `inert` until then.
 */
export function useKeptAnswer(q: { isStale: boolean; isFetchedAfterMount: boolean }): boolean {
  const [kept] = useState(q.isStale);
  return kept && !q.isFetchedAfterMount;
}
