/**
 * Cookie-consent state (E.3; UNSLOP-10): the ONE place that decides whether the
 * consent window shows, and the list the cookie policy's table is drawn from.
 *
 * The window asks before anything non-essential runs, so it shows only while
 * `COOKIE_INVENTORY` has a `nonEssential` cookie. Today it has none. Whoever adds
 * measurement adds its cookie there, and the window is back by itself for everyone
 * who has not chosen yet; whether an earlier choice still counts is a question to
 * counsel (docs/legal/SITE-PAGES-REVIEW.he.md). Preference cookies do not bring it
 * back (docs/ux/wave2/H-02.md §5, points 5 and 6).
 *
 * A single first-party cookie records the visitor's choice:
 *   'all'       — accepted analytics + necessary
 *   'necessary' — declined analytics; only strictly-necessary cookies
 */
export const CONSENT_COOKIE = 'rm_cookie_consent';
export const CONSENT_MAX_AGE_DAYS = 180;

/**
 * QA only: a browser that carries `rm_consent_force=1` gets the window although
 * there is nothing to ask, so the browser tests keep checking it. The site never
 * writes this cookie, and a visitor who sets it only sees the window.
 */
export const CONSENT_FORCE_COOKIE = 'rm_consent_force';

export type CookieCategory = 'essential' | 'preference' | 'nonEssential';

export interface CookieEntry {
  /** Its purpose on /cookies: `legal.cookies.s2.purpose.<id>`. */
  id: string;
  /** The name in production (Auth.js adds its prefixes on https). */
  name: string;
  /** The policy's words, `legal.cookies.s2.lifetime.<lifetime>`. The session cookie's are off: see counsel's list. */
  lifetime: string;
  category: CookieCategory;
}

/**
 * Every cookie the site and the app write. Sources: Auth.js (lib/authCookies.ts),
 * sign-out tombstone (lib/signOutTombstone.ts), sign-in and reset hints
 * (app/login/hintCodec.ts, app/(auth)/reset/resetHint.ts), language
 * (lib/i18n/config.ts), side menu (lib/nav/prefs.ts), density and text size
 * (lib/prefs/schema.ts). `lib/legal/__tests__/cookie-inventory.test.ts` holds the
 * list against the code.
 */
export const COOKIE_INVENTORY = [
  { id: 'session', name: '__Secure-authjs.session-token', lifetime: 'session', category: 'essential' },
  { id: 'callback', name: '__Secure-authjs.callback-url', lifetime: 'browser', category: 'essential' },
  { id: 'csrf', name: '__Host-authjs.csrf-token', lifetime: 'browser', category: 'essential' },
  { id: 'signOut', name: 'rm_so', lifetime: 'days30', category: 'essential' },
  { id: 'loginHint', name: 'rm_login_hint', lifetime: 'min15', category: 'essential' },
  { id: 'resetHint', name: 'rm_reset_hint', lifetime: 'min15', category: 'essential' },
  { id: 'consent', name: CONSENT_COOKIE, lifetime: 'days180', category: 'essential' },
  { id: 'locale', name: 'rm_locale', lifetime: 'year1', category: 'preference' },
  { id: 'navRail', name: 'rm_nav_rail', lifetime: 'year1', category: 'preference' },
  { id: 'density', name: 'rm_density', lifetime: 'year1', category: 'preference' },
  { id: 'textSize', name: 'rm_text', lifetime: 'year1', category: 'preference' },
] as const satisfies readonly CookieEntry[];

/** Whether the site sets anything that needs consent. */
export function consentRequired(inventory: readonly CookieEntry[] = COOKIE_INVENTORY): boolean {
  return inventory.some((c) => c.category === 'nonEssential');
}

/** The decision, made on the server (root layout): there is something to ask, and no choice yet. */
export function shouldAskConsent(
  cookieString: string | undefined | null,
  inventory: readonly CookieEntry[] = COOKIE_INVENTORY,
): boolean {
  const forced = (cookieString ?? '').split(';').some((c) => c.trim() === `${CONSENT_FORCE_COOKIE}=1`);
  return (forced || consentRequired(inventory)) && readConsentFrom(cookieString) === null;
}

export type ConsentChoice = 'all' | 'necessary';

/** Read the raw consent value from a cookie string (SSR-safe). */
export function readConsentFrom(cookieString: string | undefined | null): ConsentChoice | null {
  if (!cookieString) return null;
  const match = cookieString
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${CONSENT_COOKIE}=`));
  if (!match) return null;
  const value = decodeURIComponent(match.slice(CONSENT_COOKIE.length + 1));
  return value === 'all' || value === 'necessary' ? value : null;
}

/** Browser helper — current choice, or null if not yet decided. */
export function getConsentChoice(): ConsentChoice | null {
  if (typeof document === 'undefined') return null;
  return readConsentFrom(document.cookie);
}

/** Persist the choice as a first-party cookie. */
export function setConsentChoice(choice: ConsentChoice): void {
  if (typeof document === 'undefined') return;
  const maxAge = CONSENT_MAX_AGE_DAYS * 24 * 60 * 60;
  document.cookie = `${CONSENT_COOKIE}=${choice}; Path=/; Max-Age=${maxAge}; SameSite=Lax`;
}

/**
 * Whether non-essential analytics may run. Callers that send analytics MUST gate
 * on this — analytics must never fire before an explicit opt-in.
 */
export function isAnalyticsConsented(): boolean {
  return getConsentChoice() === 'all';
}

/**
 * Where the banner sits (a11y-12, mobile-field-19, auth-31). Inside the
 * signed-in app and on the auth and supplier-portal routes only strictly-
 * necessary cookies are set, so it is an inline strip at the top of the page —
 * never a card over the form, the bottom nav or a field CTA. Marketing pages
 * keep the floating card.
 */
const INLINE_PREFIXES = ['/dashboard', '/admin', '/login', '/reset', '/set-password', '/invite', '/onboarding', '/s'];

export function consentPlacement(pathname: string | null | undefined): 'inline' | 'floating' {
  const p = pathname ?? '/';
  return INLINE_PREFIXES.some((prefix) => p === prefix || p.startsWith(`${prefix}/`)) ? 'inline' : 'floating';
}
