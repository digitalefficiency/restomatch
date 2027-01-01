import { DrizzleAdapter } from '@auth/drizzle-adapter';
import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import NextAuth, { type DefaultSession } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import Nodemailer from 'next-auth/providers/nodemailer';
import Passkey from 'next-auth/providers/passkey';
import { clientIpFromHeaders } from '@restomatch/api';
import {
  accounts,
  and,
  asc,
  authenticators,
  eq,
  memberships,
  sessions,
  users,
  verificationTokens,
  type UserRole,
} from '@restomatch/db';
import { authConfig } from './auth.config';
import { authCookieConfig, resolveUseSecureCookies } from './lib/authCookies';
import { pickActiveMembership, requestedRestaurantOf } from './lib/activeRestaurant';
import { authDb } from './lib/authDb';
import { isEmailConfigured, sendEmail } from './lib/email';
import { magicLinkEmail } from './lib/emailTemplates';
import { LOCALE_COOKIE, resolveLocale, type Locale } from './lib/i18n/config';
import { LoginRateLimited } from './lib/loginRateLimited';
import { authorizeCredentials, getSessionSecurityState } from './lib/passwords';
import { SIGNOUT_COOKIE, issuedBeforeSignOut, signOutCookieOptions } from './lib/signOutTombstone';
import { bypassesSecondFactor } from './lib/secondFactorGate';
import { consumeTwoFactorTicket } from './lib/totp';
import { liftLoginCodeLock, verifyLoginCode } from './app/login/_lib/loginCode';
import {
  assertPasskeysConfig,
  passkeyGetUserInfo,
  passkeySignInAllowed,
  passkeysEnabled,
  relyingParty,
} from './app/(auth)/_lib/passkeys';
import { clearLoginFailures, enforceLoginLimit, enforceMagicLinkLimit, refundLoginIp, trustedProxyHops } from './lib/rateLimit';
import {
  SESSION_TTL_LONG_SEC,
  isSessionExpired,
  sessionLoginEndsAt,
  sessionLoginKey,
} from './lib/sessionLifetime';

/**
 * The revocation check's read, once per page render: `auth()` runs several times while one page renders and
 * every run asked again. React's `cache` lives for ONE server render and is a plain call everywhere else
 * (route handlers, server actions), so every request still reads the database.
 */
const securityStateOfRequest = cache(getSessionSecurityState);

declare module 'next-auth' {
  interface Session extends DefaultSession {
    user: {
      id: string;
      restaurantId: string | null;
      role: UserRole | null;
      /** 2FA enrolled but the second factor not yet presented (Epic C gate). */
      twoFactorPending: boolean;
    } & DefaultSession['user'];
    /**
     * Epoch ms this login really ends (loginAt + its remember-me window), unlike
     * `expires`, which Auth.js always slides to now + 30d. A legacy token with
     * no loginAt slides one short window from now. W3-03b: the parked-share
     * owner stamp and the offline receiving board lapse with it.
     */
    loginEndsAt?: number;
    /** Which login this is (sign-in epoch ms, or 'legacy'): a stale page of the same login never moves the stamp earlier. */
    loginKey?: string;
  }
}

interface AppJwt {
  userId?: string;
  restaurantId?: string | null;
  role?: UserRole | null;
  /** Epoch ms of the last membership re-validation. */
  membershipCheckedAt?: number;
  /** Session-revocation epoch — compared to user_credentials.token_version. */
  ver?: number;
  /** "Remember me" chosen at sign-in (governs the session-lifetime window). */
  rememberMe?: boolean;
  /** Epoch ms of sign-in — anchors the absolute remember-me cap. */
  loginAt?: number;
  /** 2FA enrolled + second factor still pending (Epic C session gate). */
  twoFactorPending?: boolean;
  /**
   * The enrolment (user_credentials.totp_enabled_at, epoch ms) whose second
   * factor this session passed, stamped when a server-verified 2FA ticket is
   * consumed. Absent on a token that never did — see lib/secondFactorGate.
   */
  mfaFor?: number;
  [key: string]: unknown;
}

/** How long a cached membership/role is trusted before re-querying. */
const MEMBERSHIP_REVALIDATE_MS = 10 * 60 * 1000;

// Pin cookie Secure/HttpOnly/SameSite + name prefixes explicitly instead of
// relying on Auth.js URL auto-detection (D1.3). This REPRODUCES today's defaults
// exactly (no cookie-name change ⇒ no session invalidation) and gives Epic B a
// single place to vary lifetimes from.
const useSecureCookies = resolveUseSecureCookies();

/** This browser's last sign-out time (see lib/signOutTombstone), if any. */
async function readSignOutTombstone(): Promise<string | undefined> {
  try {
    return (await cookies()).get(SIGNOUT_COOKIE)?.value;
  } catch {
    return undefined; // no request scope (e.g. a script) — nothing to compare
  }
}

const adapter = DrizzleAdapter(authDb, {
  usersTable: users,
  accountsTable: accounts,
  sessionsTable: sessions,
  verificationTokensTable: verificationTokens,
  authenticatorsTable: authenticators,
});

/** The requester's UI language (rm_locale) — the magic-link email follows it. */
async function requestLocale(): Promise<Locale> {
  try {
    return resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  } catch {
    return 'he'; // outside a request scope (never in practice)
  }
}

async function sendMagicLink({
  identifier,
  url,
}: {
  identifier: string;
  url: string;
}): Promise<void> {
  // Throttle per destination mailbox (collapsing +tag / dot aliases): blocks
  // magic-link bombing / address probing. Fails open on a rate-limit store outage so login
  // stays available.
  const rl = await enforceMagicLinkLimit(identifier);
  if (!rl.allowed) {
    // Surfaces on /login as ?error=EmailSignin (translated there) — this text
    // is only the server-log message.
    throw new Error(`magic-link rate limit: retry in ${Math.ceil(rl.resetSec / 60)} min`);
  }

  // Dev / preview / no provider: print the link to stdout (and the e2e file
  // hook) so login still works without an email provider. The check-email page
  // tells devs to grep the server log for this banner.
  if (!isEmailConfigured()) {
    console.log('\n──────── MAGIC LINK ────────');
    console.log(`to: ${identifier}`);
    console.log(`url: ${url}`);
    console.log('────────────────────────────\n');
    if (process.env.MAGIC_LINK_FILE) {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(
        process.env.MAGIC_LINK_FILE,
        JSON.stringify({ identifier, url, at: Date.now() }),
        'utf8',
      );
    }
    return;
  }

  const { subject, html, text } = magicLinkEmail({ url, locale: await requestLocale() });
  await sendEmail({ to: identifier, subject, html, text });
}

// Passkeys: refuse to start if PASSKEYS_ENABLED=1 while blockers are open.
assertPasskeysConfig();

export const { handlers, signIn, signOut, auth, unstable_update } = NextAuth({
  ...authConfig,
  adapter,
  // 30d is the absolute ceiling (the "remember me" window + cookie Max-Age). The
  // ACTUAL per-login lifetime — short (~1d) when remember-me is off, long (~30d)
  // when on — is enforced in the jwt callback (Auth.js v5 has no native
  // per-login maxAge), so a non-remembered session still dies after a day.
  session: { strategy: 'jwt', maxAge: SESSION_TTL_LONG_SEC },
  // Cookie pinning (D1.3): reproduce Auth.js defaults EXACTLY (byte-identical
  // names) so live magic-link sessions are NOT invalidated. The cookies block
  // sets only flags/names (no Max-Age), so session.maxAge above still governs
  // the cookie lifetime ceiling.
  useSecureCookies,
  cookies: authCookieConfig(useSecureCookies),
  ...(passkeysEnabled() ? { experimental: { enableWebAuthn: true } } : {}),
  providers: [
    // Password (argon2id) — PRIMARY. Lives ONLY here (node runtime): argon2 must
    // never enter the edge bundle (auth.config.ts / middleware stay
    // provider-less). authorize() returns a UNIFORM null for every failure mode.
    Credentials({
      // `rememberMe` rides along so the jwt callback can size the session.
      credentials: { email: {}, password: {}, rememberMe: {} },
      authorize: async (creds) => {
        const email = typeof creds?.email === 'string' ? creds.email : '';
        const password = typeof creds?.password === 'string' ? creds.password : '';
        // Throttle HERE — not only in the /login page server action (B.5 / C.2).
        // Auth.js exposes the credentials flow at POST /api/auth/callback/
        // credentials, which middleware leaves public; a script can fetch a CSRF
        // token and POST straight to it, skipping the page action entirely. So
        // the email+IP login limit must run INSIDE authorize() to be
        // un-bypassable. Reads the client IP from the request headers. Fails OPEN
        // on a rate-limit store outage — the durable floor is the per-account DB lockout in
        // authorizeCredentials. A rate-limited attempt throws LoginRateLimited
        // (CredentialsSignin, code 'rate') so the page says "too many attempts"
        // rather than "wrong password"; it reveals no account/lock state (the
        // limiters key on any email string + IP). A wrong password and the DB
        // lockout stay the uniform null → CredentialsSignin.
        const ip = clientIpFromHeaders(await headers(), { trustedProxyHops: trustedProxyHops() });
        // One timestamp for the count and its refund: the same fixed window.
        const attemptAt = Date.now();
        const rl = await enforceLoginLimit(email, ip, attemptAt);
        if (!rl.allowed) throw new LoginRateLimited();
        const result = await authorizeCredentials({ email, password });
        if (!result) return null;
        // Correct password: only FAILED attempts count toward the per-account limit.
        await clearLoginFailures(email);
        // A password sign-in lifts an active code-sign-in day lock by a small
        // budget, keeping the history (W3-07b N2).
        await liftLoginCodeLock(result.email);
        // Give back this attempt's per-IP unit: only failures count per network
        // (owner decision 31.10; staff share one restaurant Wi-Fi).
        await refundLoginIp(ip, attemptAt);
        const rememberMe =
          creds?.rememberMe === true ||
          creds?.rememberMe === 'true' ||
          creds?.rememberMe === 'on';
        // Extra fields are carried into jwt() as `user` on first sign-in.
        return {
          id: result.id,
          email: result.email,
          name: result.name,
          rememberMe,
          twoFactorPending: result.twoFactorPending,
        } as unknown as { id: string };
      },
    }),
    // W3-07b slice b: sign in with a 6-digit e-mail code (app/login/_lib/loginCode).
    // The SAME per-email + per-IP login limiter as passwords runs here, inside
    // authorize(), so a script POSTing to /api/auth/callback/email-code cannot
    // skip it; the durable 5-try ceiling lives in verifyLoginCode. The 2FA gate
    // still applies: jwt() reads twoFactorEnabled for every sign-in.
    Credentials({
      id: 'email-code',
      name: 'email-code',
      credentials: { email: {}, code: {}, rememberMe: {} },
      authorize: async (creds) => {
        const email = typeof creds?.email === 'string' ? creds.email : '';
        const code = typeof creds?.code === 'string' ? creds.code : '';
        if (!email || !code) return null;
        const ip = clientIpFromHeaders(await headers(), { trustedProxyHops: trustedProxyHops() });
        const rl = await enforceLoginLimit(email, ip);
        if (!rl.allowed) throw new LoginRateLimited();
        const res = await verifyLoginCode(email, code);
        if (!res.ok) {
          // Locked: the SAME code as the limiter (review N1 — no lock-state
          // oracle; any address locks at the same attempt). A wrong or expired
          // code stays the uniform null.
          if (res.reason === 'locked') throw new LoginRateLimited();
          return null;
        }
        const [u] = await authDb
          .select({ id: users.id, email: users.email, name: users.name })
          .from(users)
          .where(eq(users.id, res.userId))
          .limit(1);
        if (!u) return null;
        await clearLoginFailures(email);
        const rememberMe =
          creds?.rememberMe === true || creds?.rememberMe === 'true' || creds?.rememberMe === 'on';
        return { id: u.id, email: u.email, name: u.name, rememberMe } as unknown as { id: string };
      },
    }),
    Nodemailer({
      from: process.env.EMAIL_FROM ?? 'auth@restomatch.local',
      server: {
        host: 'localhost',
        port: 1025,
        auth: { user: 'dev', pass: 'dev' },
      },
      sendVerificationRequest: sendMagicLink,
    }),
    // W3-07b slice b: passkeys for owner + bookkeeper, OFF unless PASSKEYS_ENABLED=1.
    ...(passkeysEnabled() ? [Passkey({ relayingParty: relyingParty()!, getUserInfo: passkeyGetUserInfo })] : []),
  ],
  events: {
    // Every signOut() — the dashboard / onboarding / 2FA-cancel buttons and "log
    // out everywhere" — leaves a tombstone so a re-planted cookie stays dead.
    async signOut() {
      try {
        (await cookies()).set(SIGNOUT_COOKIE, String(Date.now()), signOutCookieOptions(useSecureCookies));
      } catch {
        // Outside a server action / route handler there is no response to set it on.
      }
    },
  },
  callbacks: {
    // Passkeys (register AND sign-in) only for an owner / bookkeeper account.
    async signIn({ user, account }) {
      if (account?.provider === 'passkey') {
        return passkeySignInAllowed({
          userId: user?.id,
          credentialId: account.providerAccountId,
          liveSession: async () => {
            const s = await auth();
            return s?.user ? { id: s.user.id, twoFactorPending: s.user.twoFactorPending } : null;
          },
        });
      }
      return true;
    },
    async jwt({ token, user, account, trigger, session }) {
      const t = token as AppJwt;
      const now = Date.now();
      const signInId = user?.id;
      const isSignIn = Boolean(signInId);

      // Second-factor clearance (Epic C). The /login/2fa step verifies a TOTP /
      // recovery code SERVER-SIDE, mints a one-time DB ticket, and triggers this
      // update with the raw nonce. We re-validate the nonce against the stored
      // hash here (NOT a client-supplied boolean) — so a hand-crafted POST to
      // the session-update endpoint cannot clear the gate without a real factor.
      if (trigger === 'update' && t.userId) {
        const ticket = (session as { twoFactorTicket?: unknown } | undefined)?.twoFactorTicket;
        if (typeof ticket === 'string' && ticket) {
          if (await consumeTwoFactorTicket(t.userId, ticket)) {
            t.twoFactorPending = false;
            const enrolment = (await getSessionSecurityState(t.userId)).twoFactorEnabledAt;
            if (enrolment === null) delete t.mfaFor;
            else t.mfaFor = enrolment;
          }
        }
      }

      // A magic-link sign-in lifts an active code-sign-in day lock (W3-07b N2).
      if (signInId && account?.provider === 'nodemailer' && user?.email) await liftLoginCodeLock(user.email);

      if (signInId) {
        t.userId = signInId;
        t.loginAt = now;
        const u = user as { rememberMe?: boolean; twoFactorPending?: boolean };
        // Password logins carry an explicit remember-me boolean from the form.
        // Magic-link logins (the adapter user has no such field) default to the
        // LONG window so existing magic-link users are NOT regressed to a 1d
        // session — email possession is already a strong factor.
        const isCredentialsLogin = typeof u.rememberMe === 'boolean';
        t.rememberMe = isCredentialsLogin ? u.rememberMe === true : true;
        // Stamp the session-revocation epoch + 2FA gate at sign-in. For the
        // Credentials provider authorize() already told us twoFactorPending; for
        // magic-link we read it from the DB — so a magic-link FIRST factor STILL
        // leaves a 2FA-enrolled user pending the second factor (Epic C gate).
        const sec = await getSessionSecurityState(signInId);
        t.ver = sec.tokenVersion;
        t.twoFactorPending = (u.twoFactorPending ?? false) || sec.twoFactorEnabled;
        // A fresh sign-in has not passed a second factor yet (in this session).
        delete t.mfaFor;
      }
      if (!t.userId) return t;

      // "Remember me" lifetime (B.5): enforce the absolute window from loginAt
      // ourselves — a non-remembered session expires after ~1d, remembered ~30d.
      // Runs EVERY request (unconditionally), like the revocation check below.
      if (t.loginAt !== undefined && isSessionExpired(t.loginAt, t.rememberMe === true, now)) {
        return {} as AppJwt; // expired ⇒ unauthenticated on the next request
      }

      // Session revocation (B.2): re-read token_version on EVERY request for an
      // already-authenticated token (skipped only on the very first sign-in,
      // where t.ver was just stamped above). This is deliberately OUTSIDE the
      // membership-revalidation cache below: bumping token_version (reset /
      // change-password / "log out everywhere") must reject a stale/stolen cookie
      // on the very NEXT request — not only when the 10-minute membership window
      // happens to be stale. It is a single indexed PK lookup on user_credentials,
      // mirroring the unconditional loginAt-expiry check directly above. The node
      // jwt callback is the authoritative per-request revocation gate (middleware
      // only honours the emptied token it re-issues — see middleware.ts).
      if (!isSignIn) {
        const sec = await securityStateOfRequest(t.userId);
        if ((t.ver ?? 0) !== sec.tokenVersion) {
          return {} as AppJwt; // revoked ⇒ unauthenticated
        }
        // This browser signed out after this token was issued: a cookie
        // re-planted by a response that was in flight during sign-out must not
        // bring the session back (lib/signOutTombstone).
        if (issuedBeforeSignOut(t.loginAt, await readSignOutTombstone())) {
          return {} as AppJwt;
        }
        // A token issued before the account enrolled 2FA (or before its current
        // re-enrolment) was never pending and never passed THIS second factor:
        // revoke it (same path as a token_version
        // mismatch — edge middleware, tRPC 401 and RSC all handle the empty
        // token), so the cross-tenant admin console and every other surface
        // require a session that proved the second factor.
        if (
          bypassesSecondFactor({
            twoFactorEnabledAt: sec.twoFactorEnabledAt,
            twoFactorPending: t.twoFactorPending,
            mfaFor: t.mfaFor,
          })
        ) {
          return {} as AppJwt;
        }
      }

      // Re-validate membership/role periodically (and on first sight / explicit
      // update) so a revoked membership or demoted role stops granting access
      // within MEMBERSHIP_REVALIDATE_MS instead of for the whole JWT lifetime.
      // NOTE: this caches membership/role ONLY — the revocation check above is
      // intentionally NOT gated by this window.
      const stale =
        t.membershipCheckedAt === undefined ||
        now - t.membershipCheckedAt > MEMBERSHIP_REVALIDATE_MS ||
        // A user with no active restaurant is re-checked on EVERY request (one
        // indexed membership query) until they have one. This makes a freshly
        // onboarded owner / a just-accepted invitee visible on the very next
        // request instead of being bounced from /dashboard, /team and /settings
        // for up to MEMBERSHIP_REVALIDATE_MS. Users who already have a restaurant
        // keep the cached revalidation window.
        t.restaurantId == null;
      if (stale || trigger === 'update') {
        const userId = t.userId;
        // Identity-layer read on the privileged auth connection (it must see
        // the user's memberships across tenants to pick the active one).
        const rows = await authDb
          .select()
          .from(memberships)
          .where(eq(memberships.userId, userId))
          // Deterministic fallback: a user with several branches lands in their
          // OLDEST membership (the main branch), never in whichever row Postgres
          // happens to return first.
          .orderBy(asc(memberships.createdAt), asc(memberships.restaurantId));

        // A branch-switch update (unstable_update({ activeRestaurantId })) is
        // honoured ONLY if it is one of these DB memberships — the update body
        // is client-controllable. Otherwise keep the active restaurant if its
        // membership still exists (and pick up any role change); otherwise fall
        // back to any membership, else none.
        const requested = trigger === 'update' ? requestedRestaurantOf(session) : undefined;
        const chosen = pickActiveMembership(rows, t.restaurantId, requested);
        if (chosen) {
          t.restaurantId = chosen.restaurantId;
          t.role = chosen.role;
        } else {
          t.restaurantId = null;
          t.role = null;
        }
        t.membershipCheckedAt = now;
      }
      return t;
    },
    async session({ session, token }) {
      const t = token as AppJwt;
      if (t.userId && session.user) {
        session.user.id = t.userId;
        session.user.restaurantId = t.restaurantId ?? null;
        session.user.role = t.role ?? null;
        session.user.twoFactorPending = t.twoFactorPending === true;
        session.loginEndsAt = sessionLoginEndsAt(t.loginAt, t.rememberMe === true, Date.now());
        session.loginKey = sessionLoginKey(t.loginAt);
      }
      return session;
    },
  },
});

/**
 * Switch the user's active restaurant if they have multiple memberships.
 * Re-issues JWT with new restaurantId on next request via session refresh.
 */
export async function switchActiveRestaurant(
  userId: string,
  restaurantId: string,
): Promise<{ role: UserRole } | null> {
  const result = await authDb
    .select()
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.restaurantId, restaurantId)))
    .limit(1);
  if (!result[0]) return null;
  return { role: result[0].role };
}
