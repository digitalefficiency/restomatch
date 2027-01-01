import NextAuth from 'next-auth';
import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import type { UserRole } from '@restomatch/db';
import { authConfig } from './auth.config';
import {
  isAppLocale,
  LOCALE_COOKIE,
  LOCALE_COOKIE_MAX_AGE_SEC,
  LOCALE_QUERY_PARAM,
  withLocaleCookie,
} from './lib/i18n/config';
import { isPublicPath } from './lib/publicPaths';
import { forbiddenRewrite } from './lib/net/access';
import { buildCsp, cspHeaderName, generateNonce, isCspReportOnly } from './lib/securityHeaders';
import { dropSessionCookie, renewsSession } from './lib/sessionRenewal';

const { auth } = NextAuth(authConfig);

/** 401 JSON for API auth failures (never an HTML login redirect) — D1.4. */
function unauthorizedJson(): NextResponse {
  return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
}

const gate = auth((req) => {
  // NOTE: /scans is intentionally NOT public — invoice documents are tenant
  // data. The page itself re-checks the session and tenant ownership; keeping
  // it out of the public list means unauthenticated requests redirect to login.
  // The list itself lives in lib/publicPaths.ts (single source of truth, unit
  // tested) — add marketing/legal/auth-recovery routes THERE.
  const path = req.nextUrl.pathname;
  // API surfaces authenticate per-request (not via the page login redirect):
  // /api/trpc enforces auth PER PROCEDURE (publicProcedure runs anonymously;
  // authedProcedure returns a JSON 401), so the middleware must NOT block it,
  // otherwise the public lead form (leads.create) gets a 307 → /login. (D1.4)
  const isApi = path.startsWith('/api');
  const isPublic = isPublicPath(path);

  // Treat a token with no user id as unauthenticated. The AUTHORITATIVE
  // per-request revocation gate is the NODE jwt callback in auth.ts: it re-reads
  // token_version on EVERY request (B.2) and, on a mismatch / elapsed remember-me
  // window, re-issues an EMPTY token. The edge can't do a DB read, so it does NOT
  // independently validate token_version here — it only HONOURS the emptied token
  // the node callback produces (req.auth truthy but no user id) as best-effort
  // defence-in-depth. Every protected surface (dashboard RSC, tRPC route, server
  // actions) calls node auth(), so the node callback is the real gate; this edge
  // check is a backstop, not a substitute for it.
  const sessionUser = req.auth?.user as
    | { id?: string; twoFactorPending?: boolean }
    | undefined;
  const isAuthed = Boolean(req.auth) && Boolean(sessionUser?.id);
  if (!isAuthed && !isPublic) {
    // API auth failures get JSON, never an HTML login redirect — so non-browser
    // clients see a real 401 and browsers don't render the login page inside a
    // fetch (D1.4). Page routes still redirect to /login.
    if (isApi) return unauthorizedJson();
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    url.searchParams.set('callbackUrl', req.nextUrl.pathname + req.nextUrl.search);
    return NextResponse.redirect(url);
  }

  // 2FA session gate (Epic C): once a user is 2FA-enrolled, the FIRST factor
  // (password OR magic-link) leaves the session pending until the TOTP step.
  // A pending session may only reach /login (incl. /login/2fa); everything else
  // bounces to the second-factor screen. Inert for users without 2FA enrolled.
  if (isAuthed && sessionUser?.twoFactorPending && !path.startsWith('/login')) {
    const url = req.nextUrl.clone();
    url.pathname = '/login/2fa';
    url.search = '';
    // Keep where the user was going (e.g. /invite/accept?token=…) — re-validated
    // by safeRelativePath on the 2FA page/action, so no open redirect.
    if (!isApi && path !== '/' && path !== '/dashboard') {
      url.searchParams.set('callbackUrl', req.nextUrl.pathname + req.nextUrl.search);
    }
    return NextResponse.redirect(url);
  }

  // Server-side role gate: a signed-in member hitting a dashboard route their
  // role can't see gets the in-shell forbidden page (W1-04, ia-nav-07) — a
  // REWRITE, not a redirect: the URL stays, so the page can name the screen,
  // the roles that can open it, and another branch where this user can. The nav
  // hides these links and the tRPC procedures enforce data access; this blocks
  // direct-URL access. (Role can be briefly stale within the JWT revalidation
  // window; acceptable.)
  const role = (req.auth?.user as { role?: UserRole | null } | undefined)?.role ?? null;
  const forbiddenTo =
    req.auth && role && !isApi ? forbiddenRewrite(path, req.nextUrl.search, role) : null;

  // Document responses carry a strict, nonce-based CSP (Report-Only by default —
  // set CSP_ENFORCE=1 to enforce; D1.2). API/JSON responses don't render scripts
  // so they skip it.
  if (isApi) return NextResponse.next();

  const nonce = generateNonce();
  const reportOnly = isCspReportOnly();
  const csp = buildCsp(nonce, { reportOnly });
  // Forward the nonce + CSP on the REQUEST under the enforcing header name so
  // Next.js stamps the nonce onto its own bootstrap scripts EVEN while we ship
  // Report-Only — that way the report stream isn't polluted by framework scripts
  // and only surfaces genuinely-unexpected sources before we promote to enforce.
  const requestHeaders = new Headers(req.headers);
  // `?lang=<locale>` persists the language choice (shareable English links; receiver locales are gated by getAppLocale). The
  // REQUEST cookie is rewritten too, so this very render is already in it.
  const langParam = req.nextUrl.searchParams.get(LOCALE_QUERY_PARAM);
  const langOverride = isAppLocale(langParam) ? langParam : null;
  if (langOverride) {
    requestHeaders.set('cookie', withLocaleCookie(req.headers.get('cookie'), langOverride));
  }
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('content-security-policy', csp);
  // A document gets a real 403. A client-router (RSC) fetch keeps 200: Next
  // turns a non-2xx flight response into a full reload, and the in-shell page
  // renders the same either way.
  // Next strips its own `RSC` header and `_rsc` query before middleware, so a
  // flight fetch is recognised as a script fetch (`Sec-Fetch-Dest: empty`) or
  // by the router's `Next-Url` header. Anything else (documents, curl) gets 403.
  const isFlight =
    req.headers.get('rsc') === '1' ||
    req.headers.has('next-url') ||
    req.headers.get('sec-fetch-dest') === 'empty';
  const res = forbiddenTo
    ? NextResponse.rewrite(new URL(forbiddenTo, req.nextUrl.origin), {
        status: isFlight ? 200 : 403,
        request: { headers: requestHeaders },
      })
    : NextResponse.next({ request: { headers: requestHeaders } });
  // The RESPONSE header is Report-Only (safe default) or enforcing once promoted.
  res.headers.set(cspHeaderName(reportOnly), csp);
  if (langOverride) {
    res.cookies.set(LOCALE_COOKIE, langOverride, {
      path: '/',
      maxAge: LOCALE_COOKIE_MAX_AGE_SEC,
      sameSite: 'lax',
      secure: req.nextUrl.protocol === 'https:',
    });
  }
  return res;
});

/**
 * The gate, and then the session cookie: Auth.js sets it on every answer, and here it stays only on the answer to a
 * page's own navigation. A late answer to a query would bring back the branch the person has just left.
 */
export default async function middleware(req: NextRequest, event: NextFetchEvent) {
  const res = await gate(req, event as unknown as Parameters<typeof gate>[1]);
  if (res && !renewsSession(req.headers, req.nextUrl.pathname)) dropSessionCookie(res.headers);
  return res;
}

// Next requires a static literal here (it is read at build time, not run).
// Excluded — middleware never runs, so no Auth.js Set-Cookie and no CSP on them:
// Auth.js's own routes, Next's static output, and the anonymous, read-only
// crawler surfaces (share cards under /og/, the generated OG image, the icon,
// robots.txt, sitemap.xml). A Set-Cookie on those stops public caches/CDNs from
// caching them. Tested against lib/__tests__/middlewareMatcher.test.ts.
export const config = {
  matcher: [
    '/((?!api/auth|_next/static|_next/image|favicon.ico|og/|opengraph-image|icon.svg|robots.txt|sitemap.xml).*)',
  ],
};
