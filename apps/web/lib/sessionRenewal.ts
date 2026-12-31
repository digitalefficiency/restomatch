import { authCookieConfig } from './authCookies';

/**
 * Which answers set the session cookie again.
 *
 * Auth.js sets it on every answer, from the token the REQUEST carried. A query, a link prefetch or a picture that left
 * before a branch switch and is answered after it then puts the old branch back, and the switch is silently lost. (The
 * same at a sign-out: lib/signOutTombstone.) So only the answer to a page's own navigation renews the cookie: the browser
 * gives up on it when another navigation starts. The middleware asks here, and GET /api/auth/session never sets it.
 *
 * Nobody is signed out earlier by this. The cookie is set at sign-in for the longest session window, and the jwt
 * callback ends every session by the time of its sign-in (lib/sessionLifetime), not by the last answer.
 */
export function renewsSession(headers: Pick<Headers, 'get'>, pathname: string): boolean {
  if (pathname.startsWith('/api')) return false;
  const dest = headers.get('sec-fetch-dest');
  if (dest !== null) return dest === 'document';
  // A browser that does not say what it asks for: the client router's own fetches still name themselves.
  return headers.get('next-url') === null && headers.get('rsc') !== '1';
}

const SESSION_COOKIES = [true, false].map((secure) => authCookieConfig(secure).sessionToken.name);

/** True for a `Set-Cookie` line of the session cookie, whole or one of its chunks (`….0`, `….1`). */
export function setsSession(line: string): boolean {
  const name = line.slice(0, line.indexOf('=')).trim();
  return SESSION_COOKIES.some((session) => name === session || (name.startsWith(`${session}.`) && /^\d+$/.test(name.slice(session.length + 1))));
}

/** Takes the session cookie off an answer. Every other cookie it sets stays, in its order. */
export function dropSessionCookie(headers: Headers): void {
  const lines = headers.getSetCookie();
  if (!lines.some(setsSession)) return;
  headers.delete('set-cookie');
  for (const line of lines) if (!setsSession(line)) headers.append('set-cookie', line);
}
