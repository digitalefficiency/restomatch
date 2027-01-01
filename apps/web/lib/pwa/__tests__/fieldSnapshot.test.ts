import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserRole } from '@restomatch/db';
import {
  SNAPSHOT_CACHE,
  SNAPSHOT_EVERY_MS,
  SNAPSHOT_OWNER_ATTR,
  SNAPSHOT_OWNER_PATH,
  STATIC_CACHE,
  buildFilesOf,
  keptDay,
  markSnapshot,
  purgeFieldSnapshot,
  purgeSignedOutSnapshot,
  purgeSnapshotIfNotOwner,
  refreshFieldSnapshot,
  snapshotDue,
  snapshotOwnerKey,
  snapshotPathAllowed,
  snapshotPathsFor,
  stopSnapshotRefresh,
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
    match: async (r: string, o: { cacheName: string }) => stores.get(o.cacheName)?.get(path(r))?.clone(),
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
    // What the page really gets for a redirect it does not follow (`redirect: 'manual'`): no status, no body.
    const toLogin = { type: 'opaqueredirect', status: 0, ok: false, redirected: false, headers: new Headers() } as Response;
    for (const answer of [new Response(null, { status: 401 }), toLogin]) {
      const stores = installCaches();
      vi.stubGlobal('fetch', serverFor(as()));
      await refreshFieldSnapshot(as(), [TODAY, PO1]);
      expect(stores.get(SNAPSHOT_CACHE)!.has(TODAY)).toBe(true);
      const signedOut = vi.fn<typeof fetch>(async () => answer);
      vi.stubGlobal('fetch', signedOut);
      expect(await refreshFieldSnapshot(as(), [TODAY, PO1])).toBe(0);
      expect(signedOut.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' });
      expect(stores.has(SNAPSHOT_CACHE)).toBe(false);
    }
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

describe('a refresh never runs on into a sign-out or a branch switch', () => {
  afterEach(() => vi.unstubAllGlobals());

  // Every answer renews the login cookie: one that lands after a branch switch brings the old branch back.
  it.each([
    ['a branch switch', async () => stopSnapshotRefresh()],
    ['a sign-out', () => purgeFieldSnapshot()],
  ])('%s cancels the page on its way, and no other page is asked for', async (_, leave) => {
    const stores = installCaches();
    const asked: string[] = [];
    const cancelled: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((path: string, init: RequestInit) => {
        asked.push(path);
        if (path === TODAY) return serverFor(as())(path);
        return new Promise((_resolve, reject) =>
          init.signal!.addEventListener('abort', () => {
            cancelled.push(path);
            reject(new DOMException('stopped', 'AbortError'));
          }),
        );
      }),
    );
    const refresh = refreshFieldSnapshot(as(), [TODAY, RECEIPTS, PO1]);
    await vi.waitFor(() => expect(asked).toEqual([TODAY, RECEIPTS]));
    await leave();
    expect(await refresh).toBe(1);
    expect(cancelled).toEqual([RECEIPTS]);
    expect(asked).toEqual([TODAY, RECEIPTS]);
    // The next one, in the new branch or after the next sign-in, starts afresh.
    vi.stubGlobal('fetch', serverFor(as({ restaurantId: 'r2' })));
    expect(await refreshFieldSnapshot(as({ restaurantId: 'r2' }), [TODAY, RECEIPTS])).toBe(2);
    expect([...stores.get(SNAPSHOT_CACHE)!.keys()].sort()).toEqual([TODAY, RECEIPTS, SNAPSHOT_OWNER_PATH].sort());
  });
});

/**
 * A delivery that was never opened on this phone still opens without a connection: the page is kept only
 * together with the files it runs on. The worker keeps those as they are asked for (receiver-sw.js).
 */
describe('the files a kept page runs on', () => {
  afterEach(() => vi.unstubAllGlobals());

  const SHARED = '/_next/static/chunks/main-app-5c1f0e2a7b9d4c31.js';
  const LIST = '/_next/static/chunks/app/dashboard/page-0aa1bb2cc3dd4ee5.js';
  const DELIVERY = '/_next/static/chunks/app/dashboard/receiving/%5BpoId%5D/page-1c0245b989d954d2.js';
  const tags = (...files: string[]) => files.map((f) => `<script src="${f}" async=""></script>`).join('');
  const filesOf = (path: string) => (path.startsWith(`${RECEIPTS}/`) ? [SHARED, DELIVERY] : [SHARED, LIST]);

  /** The server and, for build files, the worker in front of it. `build` answers for a file. */
  function phone(build: (file: string, init?: RequestInit) => Promise<Response> | Response = () => new Response('js')) {
    const stores = installCaches();
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: string, init?: RequestInit) => {
        if (!path.startsWith('/_next/')) return page(`<div ${SNAPSHOT_OWNER_ATTR}="${snapshotOwnerKey(as())}">${path}</div>${tags(...filesOf(path))}`);
        asked.push(path);
        const res = await build(path, init);
        if (res.ok) await (await caches.open(STATIC_CACHE)).put(path, res.clone());
        return res;
      }),
    );
    const kept = () => [...(stores.get(SNAPSHOT_CACHE)?.keys() ?? [])].filter((p) => p !== SNAPSHOT_OWNER_PATH);
    return { stores, asked, kept };
  }

  it('each is asked for once, and never again while the phone has it', async () => {
    const { asked, kept } = phone();
    expect(await refreshFieldSnapshot(as(), [TODAY, PO1, PO2])).toBe(3);
    expect(asked).toEqual([SHARED, LIST, DELIVERY]);
    expect(kept()).toEqual([TODAY, PO1, PO2]);
    await refreshFieldSnapshot(as(), [TODAY, PO1, PO2]);
    expect(asked).toHaveLength(3);
  });

  it('the connection goes before a delivery’s files are here: that delivery is not kept, the list before it is', async () => {
    const { kept } = phone((file) => (file === DELIVERY ? Promise.reject(new TypeError('Failed to fetch')) : new Response('js')));
    expect(await refreshFieldSnapshot(as(), [TODAY, PO1, PO2])).toBe(1);
    expect(kept()).toEqual([TODAY]);
  });

  it('a file the server does not have never costs a page its copy', async () => {
    const { kept } = phone((file) => (file === DELIVERY ? new Response('', { status: 404 }) : new Response('js')));
    expect(await refreshFieldSnapshot(as(), [TODAY, PO1, PO2])).toBe(3);
    expect(kept()).toEqual([TODAY, PO1, PO2]);
  });

  it('a sign-out while they are on their way: the page is not kept', async () => {
    const { stores, asked } = phone(
      (_file, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')))),
    );
    const refresh = refreshFieldSnapshot(as(), [TODAY]);
    await vi.waitFor(() => expect(asked).toEqual([SHARED, LIST]));
    await purgeFieldSnapshot();
    expect(await refresh).toBe(0);
    expect(stores.has(SNAPSHOT_CACHE)).toBe(false);
  });

  it('only Next’s build files, spelled as the page itself asks for them; no other address a page may contain', () => {
    const font = '/_next/static/media/4473ecc91f70f139-s.p.woff2';
    const html = [
      tags(SHARED, DELIVERY, SHARED, '/_next/static/chunks/polyfills-42372ed130431b0a.js', `${LIST}?dpl=dpl_1`),
      `<link rel="preload" href="${font}" as="font"/><script>self.__next_f.push([1,":HL[\\"/_next/static/css/ab12.css\\",\\"style\\"]"])</script>`,
      // Next splits this data anywhere, also inside a name: the first half names no file.
      '<script>self.__next_f.push([1,"b:[\\"/_next/static/css/ab12.c"])</script><script>self.__next_f.push([1,"ss\\"]"])</script>',
      '<p>/_next/static/../../dashboard/x.js /_next/static/%2e%2e/%2e%2e/api/x.js /_next/static/chunks /_next/image?url=a.js /dashboard/approvals</p>',
    ].join('');
    expect(buildFilesOf(html)).toEqual([SHARED, DELIVERY, `${LIST}?dpl=dpl_1`, font, '/_next/static/css/ab12.css']);
    expect(buildFilesOf('<main>₪</main>')).toEqual([]);
  });
});

describe('which day a kept list is from', () => {
  const evening = Date.parse('2026-12-30T21:50:00.000Z'); // 23:50 in Israel

  it('nothing while it is today’s, and its date from the first minute of the next day in Israel', () => {
    expect(keptDay(evening, 'he', evening + 9 * 60_000)).toBeNull();
    expect(keptDay(evening, 'he', evening + 10 * 60_000)).toBe('30.12.2026');
    expect(keptDay(evening, 'en', evening + 9 * 24 * 60 * 60_000)).toBe('30/12/2026');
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

  it.each([
    ['a sign-out', () => purgeFieldSnapshot()],
    ['a login that ended by itself', () => purgeSignedOutSnapshot()],
    ['a branch switch', async () => stopSnapshotRefresh()],
  ])('%s: the same person back within a minute gets the copy made again', async (_, leave) => {
    installCaches();
    const kv = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => kv.get(k) ?? null,
      setItem: (k: string, v: string) => void kv.set(k, v),
      removeItem: (k: string) => void kv.delete(k),
    });
    vi.stubGlobal('fetch', serverFor(as()));
    markSnapshot('mine');
    expect(await refreshFieldSnapshot(as(), [TODAY])).toBe(1);
    expect(snapshotDue('mine')).toBe(false); // a refresh that ran through counts for five minutes
    await leave();
    expect(snapshotDue('mine')).toBe(true);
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
