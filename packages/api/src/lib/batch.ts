import { sql, type inArray } from '@restomatch/db';

/**
 * Many questions, one query of each kind.
 *
 * Work that runs side by side (one comparison per invoice, one coverage per supplier) asks the database
 * the same few questions, each for its own row. Here every question waits until all that runs is waiting
 * too; then each kind goes out once, for all its keys, and all the answers come back together. So the
 * number of queries follows the steps of the work and the kinds of question, never the number of rows.
 *
 * Make one per unit of work, on one tenant transaction, and let it go with it: it remembers its answers.
 * Never share one between requests or restaurants, and never read through it after a write.
 */

/** `column IN (ids)` as one parameter: a list of a thousand ids costs no more to build and send than one. */
export const idIn = (column: Parameters<typeof inArray>[0], ids: readonly string[]) => sql`${column} = ANY(${`{${ids.join(',')}}`}::uuid[])`;

/** Bound at load: a test that freezes the clock does not freeze the reads. */
const afterAllThatRuns = setImmediate;

export type Batched = <K, V>(keyOf: (key: K) => string, load: (keys: K[]) => Promise<(key: K) => V>) => (key: K) => Promise<V>;

export function batches(): Batched {
  let waiting: Array<() => Promise<() => void>> = [];
  const flush = async () => {
    const kinds = waiting;
    waiting = [];
    // All the answers of a round are handed out together, so that what runs side by side stays so.
    for (const answer of await Promise.all(kinds.map((run) => run()))) answer();
  };
  return <K, V>(keyOf: (key: K) => string, load: (keys: K[]) => Promise<(key: K) => V>): ((key: K) => Promise<V>) => {
    const known = new Map<string, Promise<V>>();
    let asked: Array<{ key: K; resolve: (v: V) => void; reject: (e: unknown) => void }> = [];
    const run = async () => {
      const now = asked;
      asked = [];
      try {
        const answers = await load(now.map((a) => a.key));
        const values = now.map((a) => answers(a.key));
        return () => now.forEach((a, i) => a.resolve(values[i]!));
      } catch (e) {
        return () => now.forEach((a) => a.reject(e));
      }
    };
    return (key: K) => {
      const id = keyOf(key);
      const before = known.get(id);
      if (before) return before;
      const answer = new Promise<V>((resolve, reject) => asked.push({ key, resolve, reject }));
      known.set(id, answer);
      if (asked.length === 1) {
        if (waiting.length === 0) afterAllThatRuns(() => void flush());
        waiting.push(run);
      }
      return answer;
    };
  };
}

/** Rows by a key of theirs, each group in the order the rows came. */
export function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const k = keyOf(r);
    const group = out.get(k);
    if (group) group.push(r);
    else out.set(k, [r]);
  }
  return out;
}

export const unique = <T>(values: Iterable<T>): T[] => [...new Set(values)];
