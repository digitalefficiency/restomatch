import { sql, type Database } from '@restomatch/db';
import { shareReads } from '../lib/perTx';

/** First row of a raw `execute()` result (postgres-js array or pg `{ rows }`). */
function firstRow(res: unknown): Record<string, string> | undefined {
  const rows = Array.isArray(res) ? res : (res as { rows?: unknown[] }).rows;
  return rows?.[0] as Record<string, string> | undefined;
}

/**
 * Run a heavy pay-run read with Postgres JIT off, scoped to THIS read (review 4 of #384/#390).
 * The full-span leak breakdown is seconds slower under JIT on a large tenant.
 *
 * `fn` runs in its own transaction — a SAVEPOINT when `db` is already a transaction (a member
 * procedure, a chain `inBranch`) — so a DB-level error rolls back only this read and the local
 * setting can never outlive it: the previous value is restored before the savepoint is released,
 * and a rollback restores it anyway. Every caller of the shared pay-run readers that may hit a
 * large span (nav.badges' desk read, the chain strip) goes through here.
 */
export async function withJitOff<T>(db: Database, fn: (tx: Database) => Promise<T>): Promise<T> {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Database;
    shareReads(db, tx);
    const prev = firstRow(await tx.execute(sql`select current_setting('jit') as old, set_config('jit', 'off', true)`))?.old ?? 'on';
    const out = await fn(tx);
    await tx.execute(sql`select set_config('jit', ${prev}, true)`);
    return out;
  });
}
