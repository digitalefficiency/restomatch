import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { TRANSFERS_MAX } from '@restomatch/api/bank';
import { idsFrom, leaveOutFrom, transfersHref } from '../ids';

const param = (href: string) => new URL(href, 'http://x').searchParams.get('i') ?? undefined;

describe('the chosen invoices in the address', () => {
  it('come back in their order, up to the most a list takes', () => {
    const ids = Array.from({ length: TRANSFERS_MAX }, () => randomUUID());
    const href = transfersHref(ids);
    expect(href.length).toBeLessThan(7_000);
    expect(idsFrom(param(href))).toEqual(ids);
    expect(idsFrom(param(transfersHref([...ids, randomUUID()])))).toHaveLength(TRANSFERS_MAX);
  });
  it('what was taken out of the payment comes back with them', () => {
    const keys = [`credit:${randomUUID()}`, `gap:${randomUUID()}`];
    const q = new URL(transfersHref([randomUUID()], keys), 'http://x').searchParams;
    expect([leaveOutFrom(q.get('o')!), idsFrom(q.get('i')!).length]).toEqual([keys, 1]);
    for (const bad of [undefined, '', 'x', `c${'g'.repeat(32)}`, ['a']]) expect(leaveOutFrom(bad)).toEqual([]);
  });
  it('an address that is not ours has none, and a repeat counts once', () => {
    const id = randomUUID();
    expect(idsFrom(param(transfersHref([id, id])))).toEqual([id]);
    for (const bad of [undefined, '', 'abc', `${id}`, 'g'.repeat(32), ['a', 'b'], `${'a'.repeat(32)}'--`]) expect(idsFrom(bad)).toEqual([]);
  });
});
