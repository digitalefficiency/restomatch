import type { Database } from '@restomatch/db';

/**
 * One answer for one read-only request. A page's procedure asks several parts for the same thing (the
 * restaurant's settings, the leak of an invoice); inside ONE tenant transaction the answer is read once.
 *
 * It lives and ends with the transaction of one `query` procedure: never shared by requests, users or
 * tenants. A mutation has none, so what it wrote is always read back from the database.
 */
const answers = new WeakMap<Database, Map<string, Promise<unknown>>>();

/** From here on `oncePerTx` remembers for `tx`. Only the tenant transaction of a `query` calls this. */
export function rememberReads(tx: Database): void {
  answers.set(tx, new Map());
}

/** `read()`, or what it answered before in this transaction. Every caller gets the same object: read it, never change it. */
export function oncePerTx<T>(db: Database, key: string, read: () => Promise<T>): Promise<T> {
  const known = answers.get(db);
  if (!known) return read();
  let answer = known.get(key) as Promise<T> | undefined;
  if (!answer) {
    answer = read();
    known.set(key, answer);
    // A read that failed is asked again, as it was before.
    answer.catch(() => known.delete(key));
  }
  return answer;
}

/** A savepoint inside `db` that only reads shares what `db` remembers. */
export function shareReads(db: Database, savepoint: Database): void {
  const known = answers.get(db);
  if (known) answers.set(savepoint, known);
}
