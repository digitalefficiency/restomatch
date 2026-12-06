/**
 * W3-03b · the share-target inbox on this device. The service worker parks a
 * share (POST from the OS share sheet) in Cache Storage "rm-share-v1" and sends
 * the page /dashboard/share?id=… ; this module reads it back. Nothing here goes
 * to the network. A text-only share is read once and deleted; a share with
 * files stays (the worker drops it after a day) until a capture screen takes
 * the files with `takeShareFiles`.
 *
 * Shares are this user's content on a possibly shared phone, so:
 * - sign-out deletes the whole cache (`purgeFieldSnapshot` → `purgeShares`);
 * - every signed-in mount writes {userId, exp: the login's real end} to
 *   `/__share/owner` (`claimSharesFor`), and the worker copies the user into
 *   each share's meta at park time (an expired stamp = no owner), so every
 *   share carries the user it was parked under;
 * - the share page shows a parked share only if it is stamped with the viewer;
 * - `claimSharesFor` deletes only shares stamped with ANOTHER user. A share
 *   with no stamp was parked while signed out (after a sign-out purge) and goes
 *   to the first user who signs in, who is then stamped on it.
 */

export const SHARE_CACHE = 'rm-share-v1';
/** Synthetic entry naming whose shares these are (a user id). Not a share itself. */
export const SHARE_OWNER_PATH = '/__share/owner';
const ID = /^[0-9a-f]{24}$/;

export interface SharedFileMeta {
  key: string;
  name: string;
  type: string;
  size: number;
}
export interface SharedItem {
  id: string;
  at: number;
  /** The user signed in when it was parked; '' = parked while signed out. */
  owner: string;
  title: string;
  text: string;
  url: string;
  /** Files the worker refused (too many, too big, not an image or PDF). */
  skipped: number;
  files: SharedFileMeta[];
}

/** The part of CacheStorage this module needs (injectable for tests). */
export interface CacheLike {
  match(key: string): Promise<Response | undefined>;
  delete(key: string): Promise<boolean>;
}
export type OpenCache = () => Promise<CacheLike | null>;

export const browserShareCache: OpenCache = async () =>
  typeof caches === 'undefined' ? null : ((await caches.open(SHARE_CACHE)) as unknown as CacheLike);

export function isShareId(raw: unknown): raw is string {
  return typeof raw === 'string' && ID.test(raw);
}

function str(v: unknown, max: number): string {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

/** The parked share, or null (unknown id, expired, no Cache Storage, garbage). */
export async function readShare(id: unknown, open: OpenCache = browserShareCache): Promise<SharedItem | null> {
  if (!isShareId(id)) return null;
  const cache = await open().catch(() => null);
  if (!cache) return null;
  const res = await cache.match(`/__share/${id}/meta`).catch(() => undefined);
  if (!res) return null;
  const raw = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') return null;
  const prefix = `/__share/${id}/file-`;
  const files = (Array.isArray(raw.files) ? raw.files : [])
    .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object')
    .map((f) => ({ key: str(f.key, 200), name: str(f.name, 200), type: str(f.type, 100), size: Number(f.size) || 0 }))
    .filter((f) => f.key.startsWith(prefix));
  return {
    id,
    at: Number(raw.at) || 0,
    owner: str(raw.owner, 200),
    title: str(raw.title, 8000),
    text: str(raw.text, 8000),
    url: str(raw.url, 2000),
    skipped: Math.max(0, Number(raw.skipped) || 0),
    files,
  };
}

/** Delete the whole share (meta + files). */
export async function dropShare(item: Pick<SharedItem, 'id' | 'files'>, open: OpenCache = browserShareCache): Promise<void> {
  const cache = await open().catch(() => null);
  if (!cache) return;
  for (const f of item.files) await cache.delete(f.key).catch(() => false);
  await cache.delete(`/__share/${item.id}/meta`).catch(() => false);
}

/** The shared files as File objects, then the share is gone (a capture screen took them). */
export async function takeShareFiles(item: SharedItem, open: OpenCache = browserShareCache): Promise<File[]> {
  const cache = await open().catch(() => null);
  if (!cache) return [];
  const out: File[] = [];
  for (const f of item.files) {
    const res = await cache.match(f.key).catch(() => undefined);
    if (!res) continue;
    out.push(new File([await res.blob()], f.name || 'shared', { type: f.type }));
  }
  await dropShare(item, open);
  return out;
}

/** The text an order capture should start from: title, text and link, one per line, capped. */
export function shareText(item: Pick<SharedItem, 'title' | 'text' | 'url'>): string {
  return [item.title, item.text, item.url]
    .map((s) => s.trim())
    .filter((s, i, all) => s !== '' && all.indexOf(s) === i)
    .join('\n')
    .slice(0, 8000);
}

export type ShareRoute =
  | { kind: 'orderText'; text: string }
  | { kind: 'files'; count: number }
  | { kind: 'empty' };

/** Where a share goes: files → invoice capture (kept on the phone); text only → order capture. */
export function routeShare(item: SharedItem | null): ShareRoute {
  if (!item) return { kind: 'empty' };
  if (item.files.length > 0) return { kind: 'files', count: item.files.length };
  const text = shareText(item);
  return text ? { kind: 'orderText', text } : { kind: 'empty' };
}

/** The part of CacheStorage the owner checks need (injectable for tests). */
export interface CacheStorageLike {
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
  open(name: string): Promise<{
    match(key: string): Promise<Response | undefined>;
    put(key: string, res: Response): Promise<void>;
    keys(): Promise<ReadonlyArray<Request | string>>;
    delete(key: string): Promise<boolean>;
  }>;
}
const storage = (): CacheStorageLike | null => (typeof caches === 'undefined' ? null : (caches as unknown as CacheStorageLike));

/** Delete every parked share on this device. Never throws. */
export async function purgeShares(api: CacheStorageLike | null = storage()): Promise<void> {
  try {
    await api?.delete(SHARE_CACHE);
  } catch {
    /* storage blocked */
  }
}

const pathOf = (k: Request | string) => new URL(typeof k === 'string' ? k : k.url, 'https://x').pathname;

/** Login end → epoch ms, or undefined when the caller does not know it. */
function knownExpMs(expires: string | number | Date | null | undefined): number | undefined {
  const t = expires instanceof Date ? expires.getTime() : typeof expires === 'number' ? expires : expires ? Date.parse(expires) : NaN;
  return Number.isFinite(t) ? t : undefined;
}

/** One short login window (1 day): the cap on what an unknown expiry may assume. */
const UNKNOWN_EXP_MS = 24 * 3600 * 1000;

/**
 * The owner stamp's `exp`. Every mount passes `session.loginEndsAt` (a required
 * prop; the server gives legacy tokens a sliding end too), so the known end
 * wins. The unknown branch is a defensive fallback only: it never pushes this
 * user's existing stamp later (it keeps that `exp`, capped at one short window
 * from now) and, with no stamp of this user, assumes one short window.
 */
async function stampExp(
  userId: string,
  expires: string | number | Date | null | undefined,
  loginKey: string | undefined,
  cache: { match(key: string): Promise<Response | undefined> },
): Promise<number> {
  const prev = await cache.match(SHARE_OWNER_PATH).catch(() => undefined);
  const stamp = prev ? ((await prev.json().catch(() => null)) as { userId?: unknown; exp?: unknown; login?: unknown } | null) : null;
  const prevExp = stamp && stamp.userId === userId && typeof stamp.exp === 'number' && Number.isFinite(stamp.exp) ? stamp.exp : undefined;
  const known = knownExpMs(expires);
  if (known !== undefined) {
    // The same login (same user, same login key): a stale page (a day-1
    // snapshot hydrating on day 2 with a legacy token's older sliding end)
    // never moves a later stamp earlier. A new login or another user overwrites.
    const sameLogin = prevExp !== undefined && loginKey !== undefined && stamp!.login === loginKey;
    return sameLogin ? Math.max(known, prevExp) : known;
  }
  if (prevExp !== undefined) return Math.min(prevExp, Date.now() + UNKNOWN_EXP_MS);
  return Date.now() + UNKNOWN_EXP_MS;
}

/**
 * Signed out (the server rendered the signed-out sign-in screen while online):
 * nobody's login stamp stays on this phone, so the worker serves no receiving
 * snapshot offline even if the session ended without our sign-out (lapsed, or
 * revoked server-side). Parked shares stay: each carries its own owner. Never throws.
 */
export async function dropShareOwner(api: CacheStorageLike | null = storage()): Promise<void> {
  try {
    if (!api || !(await api.keys()).includes(SHARE_CACHE)) return;
    await (await api.open(SHARE_CACHE)).delete(SHARE_OWNER_PATH);
  } catch {
    /* storage blocked */
  }
}

/**
 * Make the parked shares this user's. Run on every signed-in shell mount and
 * before the share page reads:
 * 1. each share stamped with another user is deleted (meta + files);
 * 2. each unstamped share (parked while signed out) is stamped `userId`;
 * 3. `/__share/owner` := {userId, exp, login} (`exp` = when the login really
 *    ends: `session.loginEndsAt`, not Auth.js's sliding `expires`; within the
 *    same login, never earlier than the stamp already there; unknown → this
 *    user's existing `exp`, never later), so the worker stamps new shares with
 *    this user until the session runs out.
 * Deletions come first: a failed stamp write never skips the purge. Returns
 * whether it deleted anything. Never throws.
 */
/** The login a mount runs under: its real end (`session.loginEndsAt`) and its key (`session.loginKey`). */
export interface LoginEnd {
  endsAt: number | null;
  key: string | null;
}

export async function claimSharesFor(
  userId: string,
  login?: LoginEnd | string | number | Date | null,
  api: CacheStorageLike | null = storage(),
): Promise<boolean> {
  const isLogin = !!login && typeof login === 'object' && !(login instanceof Date);
  const expires = isLogin ? (login as LoginEnd).endsAt : (login as string | number | Date | null | undefined);
  const loginKey = isLogin ? ((login as LoginEnd).key ?? undefined) : undefined;
  if (!api || !userId) return false;
  let purged = false;
  try {
    const cache = await api.open(SHARE_CACHE);
    const keys = (await cache.keys()).map(pathOf);
    for (const path of keys) {
      if (!/^\/__share\/[0-9a-f]{24}\/meta$/.test(path)) continue;
      const res = await cache.match(path);
      const meta = res ? ((await res.json().catch(() => null)) as Record<string, unknown> | null) : null;
      const owner = meta && typeof meta.owner === 'string' ? meta.owner : '';
      if (meta && owner === userId) continue;
      if (meta && owner === '') {
        await cache.put(path, new Response(JSON.stringify({ ...meta, owner: userId }), { headers: { 'content-type': 'application/json' } }));
        continue;
      }
      // Another user's share (or unreadable meta): the whole share goes.
      const prefix = path.slice(0, -'meta'.length);
      for (const k of keys) if (k.startsWith(prefix)) await cache.delete(k);
      purged = true;
    }
  } catch {
    /* storage blocked: nothing to read either */
  }
  try {
    const cache = await api.open(SHARE_CACHE);
    const stamp = JSON.stringify({ userId, exp: await stampExp(userId, expires, loginKey, cache), ...(loginKey ? { login: loginKey } : {}) });
    await cache.put(SHARE_OWNER_PATH, new Response(stamp, { headers: { 'content-type': 'application/json' } }));
  } catch {
    /* the next mount writes it */
  }
  return purged;
}
