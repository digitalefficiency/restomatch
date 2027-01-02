import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HINT_MAX_AGE_SEC } from '@/app/login/hintCodec';
import { authCookieConfig } from '@/lib/authCookies';
import {
  CONSENT_FORCE_COOKIE,
  CONSENT_MAX_AGE_DAYS,
  consentRequired,
  COOKIE_INVENTORY,
  isAnalyticsConsented,
  shouldAskConsent,
  type CookieEntry,
} from '@/lib/cookieConsent';
import { LOCALE_COOKIE_MAX_AGE_SEC } from '@/lib/i18n/config';
import { RAIL_COOKIE_MAX_AGE } from '@/lib/nav/prefs';
import { PREF_COOKIE_MAX_AGE_SEC } from '@/lib/prefs/schema';
import { SIGNOUT_COOKIE_MAX_AGE_SEC } from '@/lib/signOutTombstone';

/**
 * UNSLOP-10 · the consent window shows only while there is something to ask, and
 * `COOKIE_INVENTORY` alone decides that. So these tests hold the list against the
 * code: every cookie the web app writes is in it, and nothing that measures
 * visitors gets in without a line on the list and a consent check.
 *
 * They read the code's text, so they have two limits. A tool that hides its name is
 * left to `e2e/UNSLOP-10.spec.ts`, which fails when a public page calls another host.
 * And whether a consent check really holds the tool back is for the reviewer to see.
 */
const MEASUREMENT: CookieEntry = { id: 'analytics', name: 'x_id', lifetime: 'year1', category: 'nonEssential' };
const PREFERENCES: readonly CookieEntry[] = COOKIE_INVENTORY.filter((c) => c.category === 'preference');

const WEB = fileURLToPath(new URL('../../../', import.meta.url));
const ROOT = join(WEB, '../..');
type Source = { file: string; text: string };

/** The code in these files and folders, tests left out. Paths from the root of the repository. */
function read(entries: string[]): Source[] {
  return entries
    .flatMap((path) =>
      statSync(path).isDirectory() ? readdirSync(path, { recursive: true, encoding: 'utf8' }).map((name) => join(path, name)) : [path],
    )
    .filter((path) => /\.([cm]?[jt]sx?|html)$/.test(path) && !/__tests__|\.test\./.test(path) && statSync(path).isFile())
    .map((path) => ({ file: relative(ROOT, path), text: readFileSync(path, 'utf8') }));
}

/** The whole web app but these, so a new file or folder is read without being named here. */
const NOT_SHIPPED = /^(\..*|node_modules|e2e.*|scripts|test|test-results)$/;
const SOURCES = read(readdirSync(WEB).filter((name) => !NOT_SHIPPED.test(name)).map((name) => join(WEB, name)));

/** The server's code. `observability` only defines the product's own usage tracker: what counts is who calls it. */
const SERVER = read(
  ['apps/worker', ...readdirSync(join(ROOT, 'packages')).map((name) => `packages/${name}`)]
    .filter((name) => name !== 'packages/observability')
    .map((name) => join(ROOT, name, 'src'))
    .filter((path) => existsSync(path)),
);

describe('when the consent window shows', () => {
  it('not today: every cookie is essential or a preference', () => {
    // The day measurement is added this turns to true, and the window is back by itself.
    expect(consentRequired()).toBe(false);
    expect(shouldAskConsent(null)).toBe(consentRequired());
    expect(shouldAskConsent('')).toBe(consentRequired());
  });

  it('preference cookies do not bring it back', () => {
    expect(PREFERENCES.map((c) => c.name)).toEqual(['rm_locale', 'rm_nav_rail', 'rm_density', 'rm_text']);
    expect(consentRequired(PREFERENCES)).toBe(false);
    expect(shouldAskConsent(PREFERENCES.map((c) => `${c.name}=1`).join('; '), PREFERENCES)).toBe(false);
  });

  it('one non-essential cookie brings it back by itself, until the visitor chooses', () => {
    const withMeasurement = [...COOKIE_INVENTORY, MEASUREMENT];
    expect(consentRequired(withMeasurement)).toBe(true);
    expect(shouldAskConsent(null, withMeasurement)).toBe(true);
    expect(shouldAskConsent('rm_locale=en; rm_cookie_consent=maybe', withMeasurement)).toBe(true);
    expect(shouldAskConsent('rm_locale=en; rm_cookie_consent=necessary', withMeasurement)).toBe(false);
    expect(shouldAskConsent('rm_cookie_consent=all', withMeasurement)).toBe(false);
  });

  it('the test cookie switches it on, only with the value 1', () => {
    expect(shouldAskConsent(`rm_locale=he; ${CONSENT_FORCE_COOKIE}=1`, PREFERENCES)).toBe(true);
    expect(shouldAskConsent(`${CONSENT_FORCE_COOKIE}=1; rm_cookie_consent=necessary`, PREFERENCES)).toBe(false);
    expect(shouldAskConsent(`${CONSENT_FORCE_COOKIE}=0`, PREFERENCES)).toBe(false);
    expect(shouldAskConsent(`x_${CONSENT_FORCE_COOKIE}=1`, PREFERENCES)).toBe(false);
  });

  it('the root layout asks this one decision and nothing else mounts the window', () => {
    const mounts = SOURCES.filter(({ text }) => text.includes('<CookieConsent'));
    expect(mounts.map(({ file }) => file)).toEqual(['apps/web/app/layout.tsx']);
    expect(mounts[0]!.text).toContain('const askConsent = shouldAskConsent((await cookies()).toString());');
    expect(mounts[0]!.text).toContain('{askConsent ? <CookieConsent /> : null}');
  });
});

describe('the list is true', () => {
  it('is held against the whole web app and the server code', () => {
    const files = [...SOURCES, ...SERVER].map(({ file }) => file);
    expect(files).toEqual(
      expect.arrayContaining([
        'apps/web/app/layout.tsx',
        'apps/web/instrumentation.ts',
        'apps/web/middleware.ts',
        'apps/web/public/pwa/offline.html',
        'apps/worker/src/index.ts',
        'packages/api/src/index.ts',
      ]),
    );
    expect(files.filter((file) => /node_modules|\.next\/|\/e2e\/|__tests__/.test(file))).toEqual([]);
  });

  it('names every cookie of the code, and nothing else', () => {
    const list: readonly CookieEntry[] = COOKIE_INVENTORY;
    const constants = [...SOURCES, ...SERVER]
      .flatMap(({ text }) => [...text.matchAll(/\b[A-Z_]*COOKIE\s*(?::[^=;]+)?=\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1]!))
      .filter((name) => name !== CONSENT_FORCE_COOKIE);
    const inCode = [...constants, ...Object.values(authCookieConfig(true)).map((c) => c.name)];
    expect(inCode.filter((name) => !list.some((c) => c.name === name))).toEqual([]);
    // A measurement tool writes its own cookies, so those have no constant in the code.
    const ours = list.filter((c) => c.category !== 'nonEssential').map((c) => c.name);
    expect(ours.filter((name) => !inCode.includes(name))).toEqual([]);
    expect(new Set(list.map((c) => c.name)).size).toBe(list.length);
  });

  it('says how long our own cookies stay, as the code sets it', () => {
    const DAY = 24 * 60 * 60;
    const says: Record<string, number> = { min15: 15 * 60, days30: 30 * DAY, days180: 180 * DAY, year1: 365 * DAY };
    const sets: Record<string, number> = {
      signOut: SIGNOUT_COOKIE_MAX_AGE_SEC,
      loginHint: HINT_MAX_AGE_SEC,
      consent: CONSENT_MAX_AGE_DAYS * DAY,
      locale: LOCALE_COOKIE_MAX_AGE_SEC,
      navRail: RAIL_COOKIE_MAX_AGE,
      density: PREF_COOKIE_MAX_AGE_SEC,
      textSize: PREF_COOKIE_MAX_AGE_SEC,
    };
    // Not here: the reset hint (a bare number in app/(auth)/actions.ts) and the three of Auth.js. The policy's
    // words for the session cookie are known to be off, and counsel's list says so.
    const said = COOKIE_INVENTORY.filter((c) => c.id in sets).map((c) => [c.id, says[c.lifetime]]);
    expect(Object.fromEntries(said)).toEqual(sets);
  });

  it('every write names its cookie by one of those constants, so none can skip the list', () => {
    // railCookie() and prefCookieAssignment() build the text from RAIL_COOKIE, DENSITY_COOKIE and TEXT_COOKIE.
    const named = /^(`\$\{[A-Z_]*COOKIE\}=|[A-Z_]*COOKIE\b|railCookie\(|prefCookieAssignment\()/;
    const writes = SOURCES.flatMap(({ file, text }) => {
      // The jar's name: `const jar = await cookies()`, or one of `const [t, jar] = await Promise.all([…, cookies()])`.
      const taken = text.includes('cookies()')
        ? [...text.matchAll(/(\w+)\s*=\s*await cookies\(\)|\[([^=;]+)\]\s*=\s*await Promise\.all\(/g)]
        : [];
      const jars = taken.flatMap((m) => (m[1] ?? m[2]!).match(/\w+/g) ?? []).map((jar) => `\\b${jar}`);
      const set = ['cookies\\(\\)\\)', '\\.cookies', 'cookieStore', ...jars].map((jar) => `${jar}\\.set\\(`);
      const write = new RegExp(`(?:document\\.cookie\\s*=(?!=)|['"]set-cookie['"]\\s*[,:]|${set.join('|')})\\s*`, 'gi');
      return [...text.matchAll(write)].map((m) => ({ file, value: text.slice(m.index + m[0].length).slice(0, 60) }));
    });
    expect(writes.length).toBeGreaterThanOrEqual(12);
    expect(writes.filter((w) => !named.test(w.value))).toEqual([]);
  });
});

describe('consent before anything non-essential runs', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['', false],
    ['rm_cookie_consent=necessary', false],
    [`${CONSENT_FORCE_COOKIE}=1`, false],
    ['rm_cookie_consent=all', true],
  ])('with the cookies "%s", measurement may run: %s', (cookie, allowed) => {
    vi.stubGlobal('document', { cookie });
    expect(isAnalyticsConsented()).toBe(allowed);
  });

  /** Packages, script hosts and calls that measure visitors, the product's own tracker among them. A new tool: add its name here too. */
  const MEASURES =
    /posthog|captureEvent\(|trackRestaurantEvent|@vercel\/(analytics|speed-insights)|next\/web-vitals|sendBeacon|googletagmanager|google-analytics|\bgtag\(|\bfbq\(|connect\.facebook\.net|hotjar|clarity\.ms|cloudflareinsights|mixpanel|@amplitude|amplitude\.com|cdn\.segment|plausible\.io|@umami|umami\.is|matomo|@fullstory|fullstory\.com|analytics\.tiktok|snap\.licdn/i;
  /** A script from outside, whatever its name. One that measures nobody (a payment form, say): let its file through here, with the reason. */
  const OUTSIDE_SCRIPT = /<script\b[^>]*\ssrc\s*=|next\/script|createElement\(\s*['"`]script|importScripts\(/i;

  /** What is missing before a file may measure: a line on the list, and a check of the visitor's choice in the code itself. */
  function missing(sources: Source[], inventory: readonly CookieEntry[]): string[] {
    return sources
      .filter(({ text }) => MEASURES.test(text) || OUTSIDE_SCRIPT.test(text))
      .flatMap(({ file, text }) => {
        const code = text.replace(/\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm, ''); // a comment about consent asks nobody
        return [
          ...(consentRequired(inventory) ? [] : [`${file}: add it to COOKIE_INVENTORY as nonEssential, so the window asks`]),
          ...(/\b(isAnalyticsConsented|readConsentFrom)\(/.test(code) ? [] : [`${file}: start it only after isAnalyticsConsented()`]),
        ];
      });
  }

  it('nothing measures visitors without a line on the list and a consent check', () => {
    expect(missing([...SOURCES, ...SERVER], COOKIE_INVENTORY)).toEqual([]);
    const { dependencies, devDependencies } = JSON.parse(readFileSync(join(WEB, 'package.json'), 'utf8'));
    const packages = Object.keys({ ...dependencies, ...devDependencies }).filter((name) => MEASURES.test(name));
    if (!consentRequired()) expect(packages).toEqual([]);
  });

  it.each([
    ['a package', "import posthog from 'posthog-js'; posthog.init('k');"],
    ["the product's own tracker", "await trackRestaurantEvent({ event: 'order_sent', userId, restaurantId });"],
    ['a script tag', '<script defer src="https://static.example.com/beacon.js" />'],
    ['a script made in code', "const s = document.createElement('script'); s.src = url;"],
  ])('the check above notices %s that is added carelessly', (_, text) => {
    const list = [...COOKIE_INVENTORY, MEASUREMENT];
    const bare = [{ file: 'a.tsx', text }];
    const promised = [{ file: 'a.tsx', text: `// only after isAnalyticsConsented()\n${text} /* readConsentFrom(cookies) */` }];
    const asked = [{ file: 'a.tsx', text: `if (isAnalyticsConsented()) { ${text} }` }];
    expect(missing(bare, PREFERENCES)).toHaveLength(2);
    expect(missing(bare, list)).toEqual(['a.tsx: start it only after isAnalyticsConsented()']);
    expect(missing(promised, list)).toEqual(['a.tsx: start it only after isAnalyticsConsented()']);
    expect(missing(asked, PREFERENCES)).toEqual(['a.tsx: add it to COOKIE_INVENTORY as nonEssential, so the window asks']);
    expect(missing(asked, list)).toEqual([]);
  });
});
