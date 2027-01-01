import { expect, it, vi } from 'vitest';
import type { Database } from '@restomatch/db';
import { oncePerTx, rememberReads, shareReads } from '../lib/perTx';

const tx = () => ({}) as Database;

it('a transaction that remembers reads once, by key; another transaction reads for itself', async () => {
  const [a, b] = [tx(), tx()];
  rememberReads(a);
  rememberReads(b);
  const read = vi.fn(async () => ({}));
  const first = await oncePerTx(a, 'settings 1', read);
  expect(await oncePerTx(a, 'settings 1', read)).toBe(first);
  expect(read).toHaveBeenCalledTimes(1);
  await oncePerTx(a, 'settings 2', read);
  expect(await oncePerTx(b, 'settings 1', read)).not.toBe(first);
  expect(read).toHaveBeenCalledTimes(3);
});

it('a mutation, a job or the root connection never asked to remember: every call reads', async () => {
  const db = tx();
  const read = vi.fn(async () => 1);
  await oncePerTx(db, 'k', read);
  await oncePerTx(db, 'k', read);
  shareReads(db, tx());
  expect(read).toHaveBeenCalledTimes(2);
});

it('a savepoint shares; a read that failed is asked again', async () => {
  const [db, savepoint] = [tx(), tx()];
  rememberReads(db);
  shareReads(db, savepoint);
  const read = vi.fn<() => Promise<number>>().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(7);
  await expect(oncePerTx(savepoint, 'k', read)).rejects.toThrow('timeout');
  expect(await oncePerTx(db, 'k', read)).toBe(7);
  expect(await oncePerTx(savepoint, 'k', read)).toBe(7);
  expect(read).toHaveBeenCalledTimes(2);
});
