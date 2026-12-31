import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserRole } from '@restomatch/db';
import {
  SNAPSHOT_CACHE,
  SNAPSHOT_EVERY_MS,
  SNAPSHOT_OWNER_ATTR,
  SNAPSHOT_OWNER_PATH,
  markSnapshot,
  purgeFieldSnapshot,
  purgeSignedOutSnapshot,
  purgeSnapshotIfNotOwner,
  refreshFieldSnapshot,
  snapshotDue,
  snapshotOwnerKey,
  snapshotPathAllowed,
  snapshotPathsFor,
  type SnapshotOwner,
} from '../fieldSnapshot';

const TODAY = '/dashboard';
const RECEIPTS = '/dashboard/receiving';
const PO1 = '/dashboard/receiving/11111111-1111-4111-8111-111111111111';
const PO2 = '/dashboard/receiving/22222222-2222-4222-8222-222222222222';
/** A receiver in one branch; `as` changes the person, the branch or the role. */
const as = (o: Partial<SnapshotOwner> = {}): SnapshotOwner => ({ userId: 'u1', restaurantId: 'r1', role: 'receiver', ...o });
const at = (o: Partial<SnapshotOwner> = {}) => {
  const { restaurantId, role } = as(o);
  return { restaurantId, role };
};

function installCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const path = (r: Request | string) => (typeof r === 'string' ? r : new URL(r.url).pathname);
  vi.stubGlobal('caches', {
    open: async (n: string) => {
      if (!stores.has(n)) stores.set(n, new Map());
      const m = stores.get(n)!;
      return {
        match: async (r: Request | string) => m.get(path(r))?.clone(),
        put: async (r: Request | string, res: Response) => void m.set(path(r), res),
        keys: async () => [...m.keys()].map((p) => new Request(`https://app.test${p}`)),
        delete: async (r: Request | string) => m.delete(path(r)),
      };
    },
    delete: async (n: string) => stores.delete(n),
    keys: async () => [...stores.keys()],
  });
  return stores;
}

const page = (body: string) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
/** The server's answer for whoever is signed in now: every page says whom it was drawn for (ReceiverPwa). */
const serverFor = (session: SnapshotOwner) => vi.fn(async (p: string) => page(`<div ${SNAPSHOT_OWNER_ATTR}="${snapshotOwnerKey(session)}">${p}</div>`));
/** The owner's home: amounts, and no word about a phone copy. */
const ownerHome = () => page('<main data-home="owner">₪18,450</main>');

describe('field snapshot (offline read copy of today’s deliveries)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('stores only allowed receiving pages, stamped with their owner', async () => {
    const stores = installCaches();
    vi.stubGlobal('fetch', serverFor(as({ role: 'owner' })));
    const n = await refreshFieldSnapshot(as({ role: 'owner' }), [RECEIPTS, PO1, '/dashboard/approvals']);
    expect(n).toBe(2);
    const snap = stores.get(SNAPSHOT_CACHE)!;
    expect([...snap.keys()].sort()).toEqual([RECEIPTS, PO1, SNAPSHOT_OWNER_PATH].sort());
    expect(await snap.get(SNAPSHOT_OWNER_PATH)!.clone().text()).toBe('u1:r1:owner');
  });

  it('another user (or branch) never reads the previous snapshot: it is wiped first', async () => {
    for (const next of [as({ userId: 'u2' }), as({ restaurantId: 'r2' }), as({ role: 'manager' })]) {
      const stores = installCaches();
      vi.stubGlobal('fetch', serverFor(as()));
      await refreshFieldSnapshot(as(), [PO1]);
      vi.stubGlobal('fetch', serverFor(next));
      await refreshFieldSnapshot(next, [PO2]);
      const snap = stores.get(SNAPSHOT_CACHE)!;
      expect(snap.has(PO1)).toBe(false);
      expect(snap.has(PO2)).toBe(true);
      expect(await snap.get(SNAPSHOT_OWNER_PATH)!.clone().text()).toBe(snapshotOwnerKey(next));
    }
  });

  it('a page that left today’s list leaves the snapshot', async () => {
    const stores = installCaches();
    vi.stubGlobal('fetch', serverFor(as()));
    await refreshFieldSnapshot(as(), [PO1, PO2]);
    await refreshFieldSnapshot(as(), [PO2]);
    expect(stores.get(SNAPSHOT_CACHE)!.has(PO1)).toBe(false);
  });

  it('signed out while refreshing (401 / redirect to login): nothing of the user stays', async () => {
    const stores = installCaches();
    vi.stubGlobal('fetch', serverFor(as()));
    await refreshFieldSnapshot(as(), [PO1]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));
    expect(await refreshFieldSnapshot(as(), [PO1])).toBe(0);
    expect(stores.has(SNAPSHOT_CACHE)).toBe(false);
  });

  it('no connection: what is already kept stays as it was', async () => {
    const stores = installCaches();
    vi.stubGlobal('fetch', serverFor(as()));
    await refreshFieldSnapshot(as(), [TODAY, PO1]);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    expect(await refreshFieldSnapshot(as(), [TODAY, PO2])).toBe(0);
    expect([...stores.get(SNAPSHOT_CACHE)!.keys()].sort()).toEqual([TODAY, PO1, SNAPSHOT_OWNER_PATH].sort());
  });

  it('sign-out purges it', async () => {
    const stores = installCaches();
    vi.stubGlobal('fetch', serverFor(as()));
    await refreshFieldSnapshot(as(), [PO1]);
    await purgeFieldSnapshot();
    expect(stores.has(SNAPSHOT_CACHE)).toBe(false);
  });

  it('a user switch on the same device (no sign-out) wipes the previous snapshot before anything reads it', async () => {
    const stores = installCaches();
    vi.stubGlobal('fetch', serverFor(as()));
    await refreshFieldSnapshot(as(), [PO1]);
    // The sign-in screen knows only the person; the signed-in shell knows the branch and the role too.
    expect(await purgeSnapshotIfNotOwner('u1')).toBe(false); // the owner keeps it
    expect(await purgeSnapshotIfNotOwner('u1', at())).toBe(false);
    expect(stores.get(SNAPSHOT_CACHE)!.has(PO1)).toBe(true);
    expect(await purgeSnapshotIfNotOwner('u2')).toBe(true); // anyone else: gone
    expect(stores.has(SNAPSHOT_CACHE)).toBe(false);
  });

  it('a snapshot without an owner stamp is never trusted', async () => {
    const stores = installCaches();
    const c = await caches.open(SNAPSHOT_CACHE);
    await c.put(PO1, page('x'));
    expect(await purgeSnapshotIfNotOwner('u1')).toBe(true);
    expect(stores.has(SNAPSHOT_CACHE)).toBe(false);
    // …nor taken over by a refresh: the unsigned page goes before this user's stamp comes.
    await (await caches.open(SNAPSHOT_CACHE)).put(PO1, page('x'));
    vi.stubGlobal('fetch', serverFor(as()));
    await refreshFieldSnapshot(as(), [PO2]);
    expect([...stores.get(SNAPSHOT_CACHE)!.keys()].sort()).toEqual([PO2, SNAPSHOT_OWNER_PATH].sort());
  });
});

/**
 * UNSLOP-08: a receiver's "היום" is kept too. Its address, /dashboard, is also
 * the owner's home, with amounts: the copy is a receiver's or it does not exist.
 */
describe('a receiver’s "היום" (/dashboard) on the phone', () => {
  afterEach(() => vi.unstubAllGlobals());

  const everyone: UserRole[] = ['owner', 'manager', 'bookkeeper', 'chef', 'receiver'];
  const kept = async (session: SnapshotOwner = as()) => {
    const stores = installCaches();
    vi.stubGlobal('fetch', serverFor(session));
    await refreshFieldSnapshot(session, [TODAY, RECEIPTS, PO1]);
    return stores;
  };

  it('only a receiver’s list of pages names it, and no other role’s is ever fetched', async () => {
    for (const role of everyone) expect(snapshotPathAllowed(TODAY, role), role).toBe(role === 'receiver');
    expect(snapshotPathAllowed(TODAY)).toBe(false); // role unknown: no
    for (const role of everyone.filter((r) => r !== 'receiver')) {
      const stores = installCaches();
      const server = serverFor(as({ role }));
      vi.stubGlobal('fetch', server);
      await refreshFieldSnapshot(as({ role }), [TODAY, RECEIPTS]);
      expect(server.mock.calls.map(([p]) => p), role).toEqual([RECEIPTS]);
      expect(stores.get(SNAPSHOT_CACHE)!.has(TODAY), role).toBe(false);
    }
  });

  it('keeps "היום", "קבלות" and every delivery that is still open', async () => {
    const rows = [
      { poId: '11111111-1111-4111-8111-111111111111', receiptStatus: null },
      { poId: '22222222-2222-4222-8222-222222222222', receiptStatus: 'pending' },
      { poId: '33333333-3333-4333-8333-333333333333', receiptStatus: 'received' },
      { poId: '44444444-4444-4444-8444-444444444444', receiptStatus: 'partial' },
    ];
    expect(snapshotPathsFor('receiver', rows)).toEqual([TODAY, RECEIPTS, PO1, PO2]);
    // The owner and the manager keep what they kept before.
    for (const role of ['owner', 'manager'] as const) expect(snapshotPathsFor(role, rows)).toEqual([RECEIPTS, PO1, PO2]);
    const stores = await kept();
    expect([...stores.get(SNAPSHOT_CACHE)!.keys()].sort()).toEqual([TODAY, RECEIPTS, PO1, SNAPSHOT_OWNER_PATH].sort());
    expect(await stores.get(SNAPSHOT_CACHE)!.get(SNAPSHOT_OWNER_PATH)!.clone().text()).toBe('u1:r1:receiver');
  });

  it('someone else signed in from another tab: their home, with amounts, is never written into the receiver’s copy', async () => {
    const stores = await kept();
    const before = await stores.get(SNAPSHOT_CACHE)!.get(TODAY)!.clone().text();
    // The receiver's old tab is still open and its refresh runs; the session behind it is now the owner's.
    vi.stubGlobal('fetch', vi.fn(async (p: string) => (p === TODAY ? ownerHome() : serverFor(as({ userId: 'boss', role: 'owner' }))(p))));
    expect(await refreshFieldSnapshot(as(), [TODAY, RECEIPTS, PO1])).toBe(0);
    for (const res of stores.get(SNAPSHOT_CACHE)!.values()) expect(await res.clone().text()).not.toMatch(/₪|boss/);
    expect(await stores.get(SNAPSHOT_CACHE)!.get(TODAY)!.clone().text()).toBe(before);
  });

  it('the same person as a manager in another branch: that home is not written either', async () => {
    const stores = installCaches();
    vi.stubGlobal('fetch', vi.fn(async (p: string) => (p === TODAY ? ownerHome() : serverFor(as({ restaurantId: 'r2', role: 'manager' }))(p))));
    expect(await refreshFieldSnapshot(as(), [TODAY, RECEIPTS])).toBe(0);
    expect(stores.get(SNAPSHOT_CACHE)?.size ?? 0).toBe(0); // not even an owner stamp
  });

  it('a "היום" whose list failed to load never replaces the good copy', async () => {
    const stores = await kept();
    vi.stubGlobal('fetch', vi.fn(async () => page('<main>לא הצלחנו לטעון</main>')));
    await refreshFieldSnapshot(as(), [TODAY]);
    expect(await stores.get(SNAPSHOT_CACHE)!.get(TODAY)!.clone().text()).toContain(SNAPSHOT_OWNER_ATTR);
  });

  it('sign-out takes it, and so does a session the server ended', async () => {
    for (const leave of [purgeFieldSnapshot, purgeSignedOutSnapshot]) {
      const stores = await kept();
      expect(stores.get(SNAPSHOT_CACHE)!.has(TODAY)).toBe(true);
      await leave();
      expect(stores.has(SNAPSHOT_CACHE)).toBe(false);
    }
  });

  it('sign-out during a refresh is final: a page that arrives after it is not kept', async () => {
    const stores = installCaches();
    let answer: (res: Response) => void = () => undefined;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
    const refresh = refreshFieldSnapshot(as(), [TODAY]);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await purgeFieldSnapshot();
    answer(await serverFor(as())(TODAY));
    await refresh;
    expect(stores.has(SNAPSHOT_CACHE)).toBe(false);
  });

  it('another person, another branch or another role: the first signed-in screen wipes it', async () => {
    for (const [who, place] of [
      ['u2', at()],
      ['u1', at({ restaurantId: 'r2' })],
      ['u1', at({ role: 'manager' })],
    ] as const) {
      const stores = await kept();
      expect(await purgeSnapshotIfNotOwner(who, place)).toBe(true);
      expect(stores.has(SNAPSHOT_CACHE)).toBe(false);
    }
    const stores = await kept();
    expect(await purgeSnapshotIfNotOwner('u1', at())).toBe(false);
    expect(stores.get(SNAPSHOT_CACHE)!.has(TODAY)).toBe(true);
  });

  it('a copy from before this change (stamped without a role) goes on the first signed-in screen', async () => {
    const stores = installCaches();
    const c = await caches.open(SNAPSHOT_CACHE);
    await c.put(RECEIPTS, page('old'));
    await c.put(SNAPSHOT_OWNER_PATH, new Response('u1:r1'));
    expect(await purgeSnapshotIfNotOwner('u1', at())).toBe(true);
    expect(stores.has(SNAPSHOT_CACHE)).toBe(false);
  });
});

describe('when the copy is refreshed', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('at most every five minutes, but at once when the person, the branch, the role or today’s list changed', () => {
    const kv = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => kv.get(k) ?? null,
      setItem: (k: string, v: string) => void kv.set(k, v),
      removeItem: (k: string) => void kv.delete(k),
    });
    const what = (o: SnapshotOwner, paths: string[]) => `${snapshotOwnerKey(o)}|${paths.join('|')}`;
    const now = 1_800_000_000_000;
    const mine = what(as(), [TODAY, PO1]);
    expect(snapshotDue(mine, now)).toBe(true);
    markSnapshot(mine, now);
    expect(snapshotDue(mine, now + SNAPSHOT_EVERY_MS - 1)).toBe(false);
    expect(snapshotDue(mine, now + SNAPSHOT_EVERY_MS)).toBe(true);
    for (const other of [what(as({ userId: 'u2' }), [TODAY, PO1]), what(as({ restaurantId: 'r2' }), [TODAY, PO1]), what(as({ role: 'manager' }), [TODAY, PO1]), what(as(), [TODAY])]) {
      expect(snapshotDue(other, now + 1), other).toBe(true);
    }
    markSnapshot(null); // the refresh stored nothing: the next screen tries again
    expect(snapshotDue(mine, now + 1)).toBe(true);
    // The stamp an older build left in this tab (a bare time) never blocks.
    kv.set('rm-rcv-snapshot-at', String(now));
    expect(snapshotDue(mine, now + 1)).toBe(true);
  });

  it('blocked storage: refresh anyway, never throw', () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    vi.stubGlobal('sessionStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
    expect(snapshotDue('x')).toBe(true);
    expect(() => markSnapshot('x')).not.toThrow();
    expect(() => markSnapshot(null)).not.toThrow();
  });
});
