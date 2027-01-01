import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { displayName } from '../displayName';
import { entitlementCauseOf, featureLabel } from '../entitlement';
import { friendlyError, trpcErrorCode } from '../errors';
import { createSingleFlight } from '../singleFlight';
import { createTranslator } from '../../i18n/translate';
import { components } from '../../i18n/messages/components';

describe('displayName', () => {
  it('Hebrew always shows the Hebrew name', () => {
    expect(displayName('עגבניה', 'Tomato', 'he')).toEqual({ primary: 'עגבניה', secondary: null });
  });
  it('English shows name_en with the Hebrew original as secondary; falls back to Hebrew', () => {
    expect(displayName('עגבניה', 'Tomato', 'en')).toEqual({ primary: 'Tomato', secondary: 'עגבניה' });
    expect(displayName('עגבניה', '  ', 'en')).toEqual({ primary: 'עגבניה', secondary: null });
    expect(displayName('Coca-Cola', 'Coca-Cola', 'en')).toEqual({ primary: 'Coca-Cola', secondary: null });
  });
});

describe('entitlements', () => {
  it('reads the cause server-side and the message token client-side', () => {
    expect(entitlementCauseOf({ cause: { code: 'ENTITLEMENT_REQUIRED', feature: 'accounting_export' } })).toMatchObject({
      feature: 'accounting_export',
    });
    // TRPCClientError: no cause on the wire, only the message.
    expect(entitlementCauseOf(new Error('ENTITLEMENT_REQUIRED:whatsapp_alerts'))).toMatchObject({
      feature: 'whatsapp_alerts',
    });
    expect(entitlementCauseOf(new Error('nope'))).toBeNull();
  });
  it('labels features per locale', () => {
    expect(featureLabel('accounting_export', 'en')).toBe('Accounting export');
    expect(featureLabel('accounting_export')).toBe('ייצוא להנהלת חשבונות');
    expect(featureLabel('chain')).toBe('רשת סניפים');
    expect(featureLabel('chain', 'en')).toBe('A chain of branches');
  });
  it('a key with no name of its own reads "this feature", never the key', () => {
    expect(featureLabel('unknown_feature')).toBe('התכונה הזו');
    expect(featureLabel('unknown_feature', 'en')).toBe('This feature');
    expect(featureLabel('')).toBe('התכונה הזו');
  });

  /** Every key that can reach the card: a literal `feature="…"` on a screen, or the cause of a gate in the API. */
  const sources = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.name === '__tests__' || e.name === 'node_modules' || e.name.startsWith('.')
        ? []
        : e.isDirectory()
          ? sources(join(dir, e.name))
          : /\.tsx?$/.test(e.name)
            ? [readFileSync(join(dir, e.name), 'utf8')]
            : [],
    );
  const root = join(__dirname, '../../../../..');
  const keys = [
    ...new Set(
      [
        ...sources(join(root, 'apps/web/app')).flatMap((s) => [...s.matchAll(/<EntitlementUpsell\b[^>]*?\bfeature=["']([\w-]+)["']/g)]),
        ...sources(join(root, 'packages/api/src')).flatMap((s) => [
          ...s.matchAll(/requireFeature\('(\w+)'/g),
          ...s.matchAll(/ENTITLEMENT_REQUIRED', feature: '(\w+)'/g),
        ]),
      ].map((m) => m[1]!),
    ),
  ].sort();

  it('finds the keys in the code', () => {
    expect(keys).toEqual(expect.arrayContaining(['accounting_export', 'advanced_analytics', 'chain', 'whatsapp_alerts']));
  });
  it.each(['he', 'en', 'ar', 'ru', 'th', 'ti'] as const)('%s: every key has a name, and no raw key is left', (locale) => {
    for (const key of keys) {
      const label = featureLabel(key, locale);
      expect(label, key).not.toBe(key);
      expect(label, key).not.toBe(featureLabel('unknown_feature', locale));
      if (locale === 'he') expect(label, key).toMatch(/[א-ת]/);
    }
  });
});

describe('friendlyError', () => {
  const t = createTranslator('en', components);
  it('never surfaces the raw (Hebrew / zod) server message', () => {
    const err = Object.assign(new Error('[{"code":"too_small"}]'), { data: { code: 'BAD_REQUEST' } });
    expect(trpcErrorCode(err)).toBe('BAD_REQUEST');
    expect(friendlyError(err, t)).toBe('Some fields are invalid. Please check and try again.');
  });
  it('prefers per-screen overrides, then generic per code', () => {
    const conflict = Object.assign(new Error('כבר קיים'), { data: { code: 'CONFLICT' } });
    expect(friendlyError(conflict, t, { CONFLICT: 'Duplicate SKU' })).toBe('Duplicate SKU');
    expect(friendlyError(conflict, t)).toBe('Something went wrong. Please try again.');
    expect(friendlyError(new TypeError('Failed to fetch'), t)).toBe(
      'Can’t reach the server. Check your connection and try again.',
    );
  });
});

describe('createSingleFlight (double-submit guard)', () => {
  it('drops a second call while the first is in flight, then allows the next', async () => {
    const run = createSingleFlight();
    let calls = 0;
    let resolve!: () => void;
    const fn = () => {
      calls++;
      return new Promise<void>((r) => (resolve = r));
    };
    expect(run(fn)).toBe(true);
    expect(run(fn)).toBe(false); // the double-click's second click
    expect(calls).toBe(1);
    resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(run(fn)).toBe(true);
    expect(calls).toBe(2);
  });

  it('releases after a rejection (errors are shown from the mutation state)', async () => {
    const run = createSingleFlight();
    run(() => Promise.reject(new Error('CONFLICT')));
    await new Promise((r) => setTimeout(r, 0));
    let ran = false;
    run(async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });

  it('releases when the callback throws synchronously', () => {
    const run = createSingleFlight();
    run(() => {
      throw new Error('boom');
    });
    expect(run(async () => {})).toBe(true);
  });
});
