/**
 * The offline read snapshot of the receiving field route (W2-05 slice A,
 * acceptance 9): the receiving board and today's PO pages, fetched by the
 * signed-in page while online and kept in ONE Cache Storage cache, so
 * `/dashboard/receiving/[poId]` still renders with zero bars. The receiver
 * service worker only READS it, and only when the network fails.
 *
 * It is this user's tenant data, so:
 * - the cache records whose snapshot it is; a different user (or branch)
 *   wipes it before writing their own;
 * - sign-out purges it, and the parked shares with it (PwaSessionGuard), and so does any 401 while refreshing it;
 * - nothing but same-origin `/dashboard/receiving` GET pages ever goes in.
 */

import { dropShareOwner, purgeShares } from './shareInbox';

export const SNAPSHOT_CACHE = 'rm-receiver-snapshot-v1';
/** Synthetic entry that names the snapshot's owner (`<userId>:<restaurantId>`). */
export const SNAPSHOT_OWNER_PATH = '/dashboard/receiving/__snapshot-owner';
/** At most this many pages (a board day is ~3–15 deliveries). */
export const SNAPSHOT_MAX_PAGES = 30;
const SCOPE = '/dashboard/receiving';

export function snapshotPathAllowed(path: string): boolean {
  return (
    path === SCOPE ||
    (/^\/dashboard\/receiving\/[0-9a-f-]{36}$/i.test(path) && !path.includes('..'))
  );
}

function cachesApi(): CacheStorage | null {
  return typeof caches === 'undefined' ? null : caches;
}

/** Sign-out: this user's snapshot AND the shares they parked on this device (W3-03b) both go. */
export async function purgeFieldSnapshot(): Promise<void> {
  try {
    await cachesApi()?.delete(SNAPSHOT_CACHE);
  } catch {
    /* storage blocked */
  }
  await purgeShares();
}

/**
 * The server says nobody is signed in (the signed-out sign-in screen, online):
 * the session ended without our sign-out (it lapsed, or was revoked: "sign out
 * everywhere", a password change). The snapshot goes, and so does the login
 * stamp the worker checks before it serves any snapshot offline. Parked shares
 * stay (each is owner-stamped; the next sign-in claims or drops them).
 */
export async function purgeSignedOutSnapshot(): Promise<void> {
  try {
    await cachesApi()?.delete(SNAPSHOT_CACHE);
  } catch {
    /* storage blocked */
  }
  await dropShareOwner();
}

export type SessionProbe = (signal?: AbortSignal) => Promise<Response>;
const probeSession: SessionProbe = (signal) => fetch('/api/auth/session', { cache: 'no-store', credentials: 'same-origin', signal });

/**
 * The signed-out sign-in screen's purge, confirmed with the server at the
 * moment it runs: a client-side router can replay a cached signed-out render
 * (Back after a soft navigation) while this person is signed in again in
 * another tab, and that must not wipe their live snapshot. Purges only when
 * the server answers without a user id (null, {}, or a capped/revoked token's
 * {"user":{}}); an error, a non-OK answer, an unreadable body or a session
 * with a user id keeps everything. Returns whether it purged. Never throws.
 */
export async function purgeSnapshotIfSignedOut(probe: SessionProbe = probeSession, signal?: AbortSignal): Promise<boolean> {
  try {
    const res = await probe(signal);
    if (signal?.aborted) return false; // the sign-in screen left before the answer
    if (!res.ok) return false;
    const body = (await res.json().catch(() => undefined)) as { user?: { id?: unknown } | null } | null | undefined;
    if (body === undefined) return false; // unreadable: not a confirmed sign-out
    // Live only with a user id. A capped or revoked token keeps its cookie and
    // Auth.js still answers {"user":{},"expires":…}: that is signed out.
    const id = body && typeof body === 'object' ? body.user?.id : undefined;
    if (typeof id === 'string' && id !== '') return false;
  } catch {
    return false;
  }
  await purgeSignedOutSnapshot();
  return true;
}

/**
 * The signed-in user is not the snapshot's owner (another user signed in on
 * this device, even without our sign-out): wipe it before anything can read it.
 * Run on every mount of the signed-in shell. Returns whether it purged.
 */
export async function purgeSnapshotIfNotOwner(userId: string): Promise<boolean> {
  const api = cachesApi();
  if (!api) return false;
  try {
    if (!(await api.keys()).includes(SNAPSHOT_CACHE)) return false;
    const stamp = await (await api.open(SNAPSHOT_CACHE)).match(SNAPSHOT_OWNER_PATH);
    const owner = stamp ? (await stamp.text()).split(':')[0] : null;
    if (owner === userId) return false;
    await api.delete(SNAPSHOT_CACHE); // no stamp at all is not trusted either
    return true;
  } catch {
    return false;
  }
}

/**
 * Refresh the snapshot with these pages (best effort, sequential: a phone on
 * a weak link). Returns how many pages were stored.
 */
export async function refreshFieldSnapshot(owner: { userId: string; restaurantId: string }, paths: string[]): Promise<number> {
  const api = cachesApi();
  if (!api || typeof fetch === 'undefined') return 0;
  const ownerKey = `${owner.userId}:${owner.restaurantId}`;
  try {
    const cache = await api.open(SNAPSHOT_CACHE);
    const prev = await cache.match(SNAPSHOT_OWNER_PATH);
    if (prev && (await prev.text()) !== ownerKey) {
      await api.delete(SNAPSHOT_CACHE);
      return refreshFieldSnapshot(owner, paths);
    }
    await cache.put(SNAPSHOT_OWNER_PATH, new Response(ownerKey, { headers: { 'content-type': 'text/plain' } }));
    const wanted = [...new Set(paths)].filter(snapshotPathAllowed).slice(0, SNAPSHOT_MAX_PAGES);
    // Pages no longer on today's list leave the snapshot.
    for (const req of await cache.keys()) {
      const p = new URL(req.url).pathname;
      if (p !== SNAPSHOT_OWNER_PATH && !wanted.includes(p)) await cache.delete(req);
    }
    let stored = 0;
    for (const path of wanted) {
      const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', redirect: 'manual' }).catch(() => null);
      if (!res) break; // offline: keep what we have
      if (res.status === 401 || res.type === 'opaqueredirect' || res.redirected) {
        // Signed out under us (redirect to /login): nothing of this user stays.
        await purgeFieldSnapshot();
        return 0;
      }
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/html')) continue;
      await cache.put(path, res);
      stored += 1;
    }
    return stored;
  } catch {
    return 0;
  }
}
