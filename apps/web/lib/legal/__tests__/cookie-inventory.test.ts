import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authCookieConfig } from '@/lib/authCookies';
import {
  CONSENT_FORCE_COOKIE,
  consentRequired,
  COOKIE_INVENTORY,
  isAnalyticsConsented,
  shouldAskConsent,
  type CookieEntry,
} from '@/lib/cookieConsent';

/**
 * UNSLOP-10 · the consent window shows only while there is something to ask, and
 * `COOKIE_INVENTORY` alone decides that. So these tests hold the list against the
 * code: every cookie the web app writes is in it, and nothing that measures
 * visitors gets in without its cookie on the list and its own consent check.
 */
const MEASUREMENT: CookieEntry = { id: 'analytics', name: 'x_id', lifetime: 'year1', category: 'nonEssential' };
const PREFERENCES: readonly CookieEntry[] = COOKIE_INVENTORY.filter((c) => c.category === 'preference');

const WEB = fileURLToPath(new URL('../../../', import.meta.url));
type Source = { file: string; text: string };
/** The web app's own source (tests left out), paths from apps/web. */
const SOURCES: Source[] = ['app', 'lib', 'auth.ts', 'auth.config.ts', 'middleware.ts', 'instrumentation.ts', 'instrumentation.node.ts', 'next.config.ts']
  .flatMap((entry) => {
    const path = join(WEB, entry);
    if (statSync(path).isFile()) return [path];
    return readdirSync(path, { recursive: true, encoding: 'utf8' }).map((name) => join(path, name));
  })
  .filter((path) => /\.tsx?$/.test(path) && !/__tests__|\.test\./.test(path))
  .map((path) => ({ file: relative(WEB, path), text: readFileSync(path, 'utf8') }));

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
    expect(mounts.map(({ file }) => file)).toEqual(['app/layout.tsx']);
    expect(mounts[0]!.text).toContain('const askConsent = shouldAskConsent((await cookies()).toString());');
    expect(mounts[0]!.text).toContain('{askConsent ? <CookieConsent /> : null}');
  });
});

describe('the list is true', () => {
  it('names every cookie of the code, and nothing else', () => {
    const list: readonly CookieEntry[] = COOKIE_INVENTORY;
    const constants = SOURCES.flatMap(({ text }) =>
      [...text.matchAll(/\b[A-Z_]*COOKIE\s*=\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!),
    ).filter((name) => name !== CONSENT_FORCE_COOKIE);
    const inCode = [...constants, ...Object.values(authCookieConfig(true)).map((c) => c.name)];
    expect(inCode.filter((name) => !list.some((c) => c.name === name))).toEqual([]);
    // A measurement tool writes its own cookies, so those have no constant in the code.
    const ours = list.filter((c) => c.category !== 'nonEssential').map((c) => c.name);
    expect(ours.filter((name) => !inCode.includes(name))).toEqual([]);
    expect(new Set(list.map((c) => c.name)).size).toBe(list.length);
  });

  it('every write names its cookie by one of those constants, so none can skip the list', () => {
    // railCookie() and prefCookieAssignment() build the text from RAIL_COOKIE, DENSITY_COOKIE and TEXT_COOKIE.
    const named = /^(`\$\{[A-Z_]*COOKIE\}=|[A-Z_]*COOKIE\b|railCookie\(|prefCookieAssignment\()/;
    const writes = SOURCES.flatMap(({ file, text }) => {
      const jars = [...text.matchAll(/(\w+)\s*=\s*await cookies\(\)/g)].map((m) => m[1]!);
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

  /** Packages, script hosts and calls that measure visitors. A new tool: add its name here too. */
  const MEASURES =
    /posthog|captureEvent\(|@vercel\/(analytics|speed-insights)|googletagmanager|google-analytics|\bgtag\(|\bfbq\(|connect\.facebook\.net|hotjar|clarity\.ms|mixpanel|amplitude|cdn\.segment|plausible\.io|umami|matomo|fullstory|analytics\.tiktok|snap\.licdn/i;

  /** What is missing before a file may measure: its cookie on the list, and a check of the visitor's choice. */
  function missing(sources: Source[], inventory: readonly CookieEntry[]): string[] {
    return sources
      .filter(({ text }) => MEASURES.test(text))
      .flatMap(({ file, text }) => [
        ...(consentRequired(inventory) ? [] : [`${file}: add its cookie to COOKIE_INVENTORY as nonEssential`]),
        ...(text.includes('isAnalyticsConsented()') ? [] : [`${file}: start it only after isAnalyticsConsented()`]),
      ]);
  }

  it('nothing measures visitors without its cookie on the list and a consent check', () => {
    expect(missing(SOURCES, COOKIE_INVENTORY)).toEqual([]);
    const { dependencies, devDependencies } = JSON.parse(readFileSync(join(WEB, 'package.json'), 'utf8'));
    const packages = Object.keys({ ...dependencies, ...devDependencies }).filter((name) => MEASURES.test(name));
    if (!consentRequired()) expect(packages).toEqual([]);
  });

  it('the check above notices measurement that is added carelessly', () => {
    const bare = { file: 'a.tsx', text: "import posthog from 'posthog-js'; posthog.init('k');" };
    const asked = { file: 'b.tsx', text: "if (isAnalyticsConsented()) posthog.init('k');" };
    const list = [...COOKIE_INVENTORY, MEASUREMENT];
    expect(missing([bare], PREFERENCES)).toHaveLength(2);
    expect(missing([bare], list)).toEqual(['a.tsx: start it only after isAnalyticsConsented()']);
    expect(missing([asked], PREFERENCES)).toEqual(['b.tsx: add its cookie to COOKIE_INVENTORY as nonEssential']);
    expect(missing([asked], list)).toEqual([]);
  });
});
