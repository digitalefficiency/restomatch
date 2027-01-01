/**
 * The offline read snapshot of the receiving field route (W2-05 slice A,
 * acceptance 9): the receiving board and today's PO pages, fetched by the
 * signed-in page while online and kept in ONE Cache Storage cache, so
 * `/dashboard/receiving/[poId]` still renders with zero bars. The receiver
 * service worker only READS it, and only when the network fails.
 *
 * A receiver's "היום" is kept too (UNSLOP-08): it is where their deliveries wait.
 * Its address, `/dashboard`, is also the home of the owner, with amounts, so:
 * - only a receiver's list of pages may name it (snapshotPathAllowed);
 * - a page is stored only when the server drew it for this very person, branch
 *   and role (SNAPSHOT_OWNER_ATTR). Another tab may have signed someone else in
 *   or changed branch since, and the same address then answers with their home;
 * - the worker serves it only under a receiver's owner stamp.
 *
 * It is this user's tenant data, so:
 * - the cache records whose snapshot it is (person, branch, role); a refresh as
 *   anyone else wipes it before writing their own, and so does the signed-in
 *   shell on its first mount as another person, in another branch or role;
 * - sign-out purges it, and the parked shares with it (PwaSessionGuard), and so does any 401 while refreshing it;
 * - a refresh never runs on into a sign-out or a branch switch (stopSnapshotRefresh);
 * - nothing but those same-origin GET pages ever goes in.
 *
 * A page is kept only together with the scripts and styles it runs on. They are public build files, so they go to
 * the worker's own static cache: a delivery that was never opened on this phone must still open without a connection.
 */

import type { UserRole } from '@restomatch/db';
import { formatDay } from '@/lib/components/money/format';
import type { Locale } from '@/lib/i18n/config';
import { dropShareOwner, purgeShares } from './shareInbox';

export const SNAPSHOT_CACHE = 'rm-receiver-snapshot-v1';
/** Synthetic entry that names the snapshot's owner (snapshotOwnerKey). */
export const SNAPSHOT_OWNER_PATH = '/dashboard/receiving/__snapshot-owner';
/** On every page that keeps a copy (ReceiverPwa): the owner key the server drew it for. */
export const SNAPSHOT_OWNER_ATTR = 'data-snapshot-owner';
/** The worker's cache of Next's build files (content-hashed, public). The worker writes it, as each file is asked for. */
export const STATIC_CACHE = 'rm-receiver-static-v1';
const STATIC_PREFIX = '/_next/static/';
/** At most this many pages (a board day is ~3–15 deliveries). */
export const SNAPSHOT_MAX_PAGES = 30;
const SCOPE = '/dashboard/receiving';
/** A receiver's "היום". For every other role the same address is their own home; the owner's shows amounts. */
const TODAY = '/dashboard';

/** Whose copy it is. What a page shows depends on all three. */
export interface SnapshotOwner {
  userId: string;
  restaurantId: string;
  role: UserRole;
}

/** `<userId>:<restaurantId>:<role>`. The worker reads the first and the last part. */
export function snapshotOwnerKey(o: SnapshotOwner): string {
  return `${o.userId}:${o.restaurantId}:${o.role}`;
}

export function snapshotPathAllowed(path: string, role?: UserRole): boolean {
  if (path === TODAY) return role === 'receiver';
  return (
    path === SCOPE ||
    (/^\/dashboard\/receiving\/[0-9a-f-]{36}$/i.test(path) && !path.includes('..'))
  );
}

/** What this role keeps readable: its lists, then every delivery that is still open. */
export function snapshotPathsFor(role: UserRole, rows: ReadonlyArray<{ poId: string; receiptStatus: string | null }>): string[] {
  const open = rows.filter((r) => r.receiptStatus === null || r.receiptStatus === 'pending');
  return [TODAY, SCOPE, ...open.map((r) => `${SCOPE}/${r.poId}`)].filter((p) => snapshotPathAllowed(p, role));
}

function cachesApi(): CacheStorage | null {
  return typeof caches === 'undefined' ? null : caches;
}

/** The refresh this tab is running, if any. */
let refreshing: AbortController | null = null;

/**
 * Stop the refresh, the page on its way included. The middleware renews the login cookie on every answer, so
 * a page asked for before a branch switch and answered after it would bring the old branch back. (A cookie that
 * comes back after a sign-out is refused by the server: lib/signOutTombstone.ts.) The next screen starts it
 * afresh, also when the same person signs in again a minute later.
 */
export function stopSnapshotRefresh(): void {
  refreshing?.abort();
  refreshing = null;
  markSnapshot(null);
}

/** Sign-out: this user's snapshot AND the shares they parked on this device (W3-03b) both go. */
export async function purgeFieldSnapshot(): Promise<void> {
  stopSnapshotRefresh();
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
  stopSnapshotRefresh();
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
 * The snapshot is not this person's, or not of the branch and role they are in
 * now (another user signed in on this device, even without our sign-out; they
 * switched branch; their role changed): wipe it before anything can read it.
 * Run on every mount of the signed-in shell. The sign-in screen knows only the
 * person, so it leaves `at` out. Returns whether it purged.
 */
export async function purgeSnapshotIfNotOwner(userId: string, at?: Omit<SnapshotOwner, 'userId'>): Promise<boolean> {
  const api = cachesApi();
  if (!api) return false;
  try {
    if (!(await api.keys()).includes(SNAPSHOT_CACHE)) return false;
    const stamp = await (await api.open(SNAPSHOT_CACHE)).match(SNAPSHOT_OWNER_PATH);
    const owner = stamp ? await stamp.text() : '';
    if (at ? owner === snapshotOwnerKey({ userId, ...at }) : owner.split(':')[0] === userId) return false;
    await api.delete(SNAPSHOT_CACHE); // no stamp at all is not trusted either
    return true;
  } catch {
    return false;
  }
}

/**
 * Make the cache this owner's: whatever anyone else left (or nobody signed)
 * goes first, then the pages no longer on today's list. Works on the handle the
 * refresh opened, so a purge that ran meanwhile (sign-out, a branch switch)
 * stays final: the writes land in a cache nobody can open any more.
 */
async function claimCache(cache: Cache, ownerKey: string, wanted: string[]): Promise<void> {
  const prev = await cache.match(SNAPSHOT_OWNER_PATH);
  const mine = prev ? (await prev.text()) === ownerKey : false;
  for (const req of await cache.keys()) {
    const p = new URL(req.url).pathname;
    if (!mine || (p !== SNAPSHOT_OWNER_PATH && !wanted.includes(p))) await cache.delete(req);
  }
  if (!mine) await cache.put(SNAPSHOT_OWNER_PATH, new Response(ownerKey, { headers: { 'content-type': 'text/plain' } }));
}

/**
 * The build files this page names in its own HTML: everything it loads, but the polyfills of browsers without
 * workers. A name without its ending was cut off where Next splits the page's data; the tags name it in full.
 */
export function buildFilesOf(html: string): string[] {
  const named = html.match(/\/_next\/static\/[^"'\\\s<>)]+/g) ?? [];
  return [...new Set(named)].filter((file) => {
    const { pathname } = new URL(file, 'https://kept.invalid');
    return pathname.startsWith(STATIC_PREFIX) && /\.(js|css|woff2)$/.test(pathname) && !pathname.includes('/polyfills-');
  });
}

/**
 * Ask for the build files of this page that the phone does not have yet; the worker keeps what it hands out.
 * Rejects without a connection, and when the refresh is stopped. A file the server does not have is no reason
 * to lose the page: it is kept as it was before the files were asked for at all.
 */
async function askForBuildFiles(api: CacheStorage, html: string, signal: AbortSignal): Promise<void> {
  if (process.env.NODE_ENV === 'development') return; // a dev server's files are never kept (receiver-sw.js)
  const missing: string[] = [];
  for (const file of buildFilesOf(html)) if (!(await api.match(file, { cacheName: STATIC_CACHE }))) missing.push(file);
  // To the last byte, so that the browser's own cache has each file too.
  await Promise.all(missing.map(async (file) => (await fetch(file, { signal })).arrayBuffer()));
}

/**
 * Refresh the snapshot with these pages (best effort, sequential: a phone on
 * a weak link). Returns how many pages were stored.
 */
export async function refreshFieldSnapshot(owner: SnapshotOwner, paths: string[]): Promise<number> {
  const api = cachesApi();
  if (!api || typeof fetch === 'undefined') return 0;
  const ownerKey = snapshotOwnerKey(owner);
  const drawnForMe = `${SNAPSHOT_OWNER_ATTR}="${ownerKey}"`;
  refreshing?.abort(); // one at a time
  const { signal } = (refreshing = new AbortController());
  try {
    const cache = await api.open(SNAPSHOT_CACHE);
    const wanted = [...new Set(paths)].filter((p) => snapshotPathAllowed(p, owner.role)).slice(0, SNAPSHOT_MAX_PAGES);
    let stored = 0;
    for (const path of wanted) {
      const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', redirect: 'manual', signal }).catch(() => null);
      if (!res || signal.aborted) break; // offline, or stopped: keep what we have
      if (res.status === 401 || res.type === 'opaqueredirect' || res.redirected) {
        // Signed out under us (redirect to /login): nothing of this user stays.
        await purgeFieldSnapshot();
        return 0;
      }
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('text/html')) continue;
      // Someone else's page, another branch's, or one that failed to load its list: keep what we have.
      const html = await res.clone().text();
      if (!html.includes(drawnForMe)) continue;
      const asked = await askForBuildFiles(api, html, signal).then(() => true, () => false);
      if (!asked || signal.aborted) break; // offline, or stopped: keep what we have
      if (stored === 0) await claimCache(cache, ownerKey, wanted);
      await cache.put(path, res);
      stored += 1;
    }
    return stored;
  } catch {
    return 0;
  }
}

/**
 * The day a kept list is from, when that is not today; null while it is today's. "היום" opened from the
 * phone's copy on a later day (a cold start, no reception) must not pass for today's deliveries.
 */
export function keptDay(listedAt: number, locale: Locale, now = Date.now()): string | null {
  const day = formatDay(listedAt, locale);
  return day === formatDay(now, locale) ? null : day;
}

/** The snapshot is refreshed at most this often per tab, and at once when its owner or today's list changed. */
export const SNAPSHOT_EVERY_MS = 5 * 60_000;
const SNAPSHOT_STAMP = 'rm-rcv-snapshot-at';

/** Is it time to refresh this snapshot (`what` = its owner and its pages)? */
export function snapshotDue(what: string, now = Date.now()): boolean {
  try {
    const last = JSON.parse(sessionStorage.getItem(SNAPSHOT_STAMP) ?? 'null') as { at: number; what: string } | null;
    return last?.what !== what || now - last.at >= SNAPSHOT_EVERY_MS;
  } catch {
    return true; // storage blocked: refresh anyway
  }
}

/** A refresh of `what` started, or (null) stored nothing, so the next screen tries again. */
export function markSnapshot(what: string | null, now = Date.now()): void {
  try {
    if (what === null) sessionStorage.removeItem(SNAPSHOT_STAMP);
    else sessionStorage.setItem(SNAPSHOT_STAMP, JSON.stringify({ at: now, what }));
  } catch {
    /* storage blocked */
  }
}
