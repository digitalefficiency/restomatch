import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { routes } from '@/lib/nav/routes/settings';
import { createTranslator } from '@/lib/i18n/translate';
import { settings } from '@/lib/i18n/messages/settings';
import {
  LEGACY_HASHES,
  SECTIONS,
  SETTINGS,
  activeSection,
  isOwnSection,
  sectionById,
  sectionFromParam,
  sectionsFor,
  settingHref,
  settingsFor,
} from '../sections';
import { settingsPaletteEntries } from '../palette';

describe('the settings map (two groups, a scope per section)', () => {
  it('groups "אני" then "המסעדה", each section with a scope', () => {
    expect(SECTIONS.map((s) => [s.id, s.group, s.scope])).toEqual([
      ['display', 'me', 'device'],
      ['notifications', 'me', 'user'],
      ['account', 'me', 'user'],
      ['security', 'me', 'user'],
      ['privacy', 'me', 'user'],
      ['restaurant', 'restaurant', 'restaurant'],
      ['letterhead', 'restaurant', 'restaurant'],
      ['rules', 'restaurant', 'restaurant'],
      ['automations', 'restaurant', 'restaurant'],
    ]);
  });

  it('receiver and chef see only "אני"; owner, manager and bookkeeper see both groups', () => {
    for (const role of ['receiver', 'chef'] as const) {
      expect(sectionsFor(role).every((s) => s.group === 'me')).toBe(true);
      expect(settingsFor(role).some((e) => e.section === 'rules')).toBe(false);
    }
    for (const role of ['owner', 'manager', 'bookkeeper'] as const) {
      expect(sectionsFor(role).map((s) => s.id)).toContain('rules');
    }
  });

  it('a setting that does nothing on this device is not offered (SPEC §10.5)', () => {
    const ids = (device: Parameters<typeof settingsFor>[1]) =>
      settingsFor('owner', device).map((e) => e.id);
    expect(ids({})).toEqual(expect.arrayContaining(['density', 'text', 'rail', 'keys']));
    // A phone: narrow and touch — no density (fixed), no side menu, no keyboard.
    const phone = ids({ coarse: true, narrow: true, phone: true });
    expect(phone).toContain('text');
    expect(phone).not.toContain('density');
    expect(phone).not.toContain('rail');
    expect(phone).not.toContain('keys');
    // A narrow desktop window with a mouse: only the side menu is absent.
    expect(ids({ narrow: true })).toEqual(expect.arrayContaining(['density', 'keys']));
    expect(ids({ narrow: true })).not.toContain('rail');
    // A wide touch screen (a tablet in landscape with a keyboard): density fixed, the rest stays.
    expect(ids({ coarse: true })).toEqual(expect.arrayContaining(['rail', 'keys']));
    expect(ids({ coarse: true })).not.toContain('density');
  });

  it('every setting links to its section with its anchor; ids are unique', () => {
    expect(new Set(SETTINGS.map((e) => e.id)).size).toBe(SETTINGS.length);
    expect(settingHref(SETTINGS.find((e) => e.id === 'qtyPercent')!)).toBe(
      '/dashboard/settings?s=rules#qtyPercent',
    );
    expect(settingHref(SETTINGS.find((e) => e.id === 'vat')!)).toBe(
      '/dashboard/settings?s=restaurant#profile',
    );
    expect(settingHref(SETTINGS.find((e) => e.id === 'density')!)).toBe(
      '/dashboard/settings#density',
    );
  });

  it('?s= picks the section; anything else is "תצוגה"; notifications and automations keep their route', () => {
    expect(sectionFromParam('rules')).toBe('rules');
    expect(sectionFromParam(['account', 'x'])).toBe('account');
    expect(sectionFromParam('automations')).toBe('display');
    expect(sectionFromParam('notifications')).toBe('display');
    expect(sectionFromParam('nope')).toBe('display');
    expect(sectionFromParam(undefined)).toBe('display');
    expect(activeSection('/dashboard/settings/automations', null)).toBe('automations');
    expect(activeSection('/dashboard/settings', 'letterhead')).toBe('letterhead');
    expect(activeSection('/dashboard/settings', null)).toBe('display');
    expect(activeSection('/dashboard/settings/notifications', null)).toBe('notifications');
    // A page under a section belongs to it.
    expect(activeSection('/dashboard/settings/notifications/digest-preview', null)).toBe('notifications');
    // A settings page with no row of its own marks none.
    expect(activeSection('/dashboard/settings/other', null)).toBeNull();
    expect(activeSection('/dashboard/settings/notifications-old', null)).toBeNull();
  });

  // UI-1 · adjustment 13: "התראות" had a page and no row, so nothing was marked while it was open.
  it('the list holds every page under settings: each marks its row, for every role that may open it', () => {
    const root = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
    const pages = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((f) => /(^|\/)page\.tsx$/.test(f))
      .map((f) => ['/dashboard/settings', relative(root, join(root, f, '..'))].filter(Boolean).join('/'))
      .sort();
    expect(pages).toEqual(expect.arrayContaining(['/dashboard/settings', '/dashboard/settings/automations', '/dashboard/settings/notifications']));
    /** Who may open a route; one without roles of its own takes its parent's. */
    const rolesOf = (key: string): readonly string[] => {
      const r = routes.find((x) => x.key === key)!;
      return r.roles ?? rolesOf(r.parent!);
    };
    for (const path of pages) {
      const id = activeSection(path, null);
      expect(id, `${path} has no row in the list of settings`).not.toBeNull();
      const route = routes.find((r) => r.path === path);
      expect(route, `${path} is not in the registry`).toBeDefined();
      for (const role of rolesOf(route!.key) as Array<Parameters<typeof sectionsFor>[0]>) {
        expect(sectionsFor(role).map((s) => s.id), `${path} for ${role}`).toContain(id);
      }
    }
    // And the other way: a row that is a page of its own leads to a page that is there, for the roles that may open it.
    for (const s of SECTIONS.filter((x) => !x.href.includes('?'))) {
      expect(pages, s.id).toContain(s.href);
      const route = routes.find((r) => r.path === s.href)!;
      expect([...s.roles].sort(), s.id).toEqual([...rolesOf(route.key)].sort());
    }
  });

  it('old one-page anchors still land on their section', () => {
    expect(LEGACY_HASHES.letterhead).toBe('/dashboard/settings?s=letterhead#letterhead');
  });

  it('every title and keyword key exists in both languages', () => {
    for (const locale of ['he', 'en'] as const) {
      const t = createTranslator(locale, settings) as unknown as (k: string) => string;
      for (const s of SECTIONS)
        expect(t(s.titleKey), `${locale} ${s.titleKey}`).not.toBe(s.titleKey);
      for (const s of SECTIONS)
        if (s.subtitleKey)
          expect(t(s.subtitleKey), `${locale} ${s.subtitleKey}`).not.toBe(s.subtitleKey);
      for (const e of SETTINGS) {
        expect(t(e.titleKey), `${locale} ${e.titleKey}`).not.toBe(e.titleKey);
        if (e.keywordsKey)
          expect(t(e.keywordsKey), `${locale} ${e.keywordsKey}`).not.toBe(e.keywordsKey);
      }
    }
  });
});

describe('the palette export (DS3-02)', () => {
  const t = createTranslator('he', settings) as unknown as (k: string) => string;

  it('PaletteScreen-shaped, role-filtered, translated', () => {
    const owner = settingsPaletteEntries(t, 'owner');
    const vat = owner.find((e) => e.key === 'settings.restaurant.vat')!;
    expect(vat).toMatchObject({
      href: '/dashboard/settings?s=restaurant#profile',
      section: 'פרטי המסעדה',
    });
    expect(vat.aliases).toContain('מע״מ');
    expect(owner.find((e) => e.key === 'settings.rules')).toMatchObject({
      label: 'כללי התאמה ואישור',
    });
    const receiver = settingsPaletteEntries(t, 'receiver');
    expect(receiver.some((e) => e.href.includes('s=rules'))).toBe(false);
    expect(receiver.some((e) => e.key === 'settings.display.density')).toBe(true);
  });

  it('a page of its own is one entry, and its search words find it', () => {
    for (const role of ['owner', 'receiver'] as const) {
      const all = settingsPaletteEntries(t, role);
      const found = all.filter((e) => e.label === 'התראות');
      expect(found, role).toHaveLength(1);
      expect(found[0]).toMatchObject({ key: 'settings.notifications', href: '/dashboard/settings/notifications', section: 'הגדרות' });
      expect(found[0]!.aliases, role).toContain('וואטסאפ');
      expect(new Set(all.map((e) => e.key)).size, role).toBe(all.length);
    }
    const automations = settingsPaletteEntries(t, 'manager').filter((e) => e.label === 'אוטומציות');
    expect(automations).toHaveLength(1);
    expect(automations[0]!.aliases).toContain('תזכורות');
    expect(settingsPaletteEntries(t, 'chef').some((e) => e.label === 'אוטומציות')).toBe(false);
  });

  it('the search field finds "התראות" for every role, and leads to its page', () => {
    for (const role of ['owner', 'manager', 'bookkeeper', 'receiver', 'chef'] as const) {
      const e = settingsFor(role).find((x) => x.section === 'notifications')!;
      expect(e, role).toBeDefined();
      expect(settingHref(e)).toBe('/dashboard/settings/notifications#notifications-list');
    }
  });

  // The search said "התראות התראות": the name of the section, beside the result that is the section.
  it('a result never says the same name twice: its section stands beside it only where it is another name', () => {
    expect(SETTINGS.filter(isOwnSection).map((e) => e.section)).toEqual(['notifications', 'automations']);
    for (const locale of ['he', 'en'] as const) {
      const say = createTranslator(locale, settings) as unknown as (k: string) => string;
      for (const e of SETTINGS.filter((x) => !isOwnSection(x))) {
        expect(say(e.titleKey), `${locale} ${e.id}`).not.toBe(say(sectionById(e.section).titleKey));
      }
    }
  });

  it('no setting that does nothing on this device', () => {
    const phone = settingsPaletteEntries(t, 'owner', { coarse: true, narrow: true, phone: true });
    for (const id of ['keys', 'rail', 'density'])
      expect(phone.some((e) => e.key === `settings.display.${id}`)).toBe(false);
    const narrowDesk = settingsPaletteEntries(t, 'owner', { narrow: true });
    expect(narrowDesk.some((e) => e.key === 'settings.display.keys')).toBe(true);
  });
});

describe('reading the address (compared, never written into the page)', () => {
  it('decodes the anchor, and a malformed escape reads as none', async () => {
    const { hashAnchor } = await import('../sections');
    expect(hashAnchor('#letterhead')).toBe('letterhead');
    expect(hashAnchor('#%E0%A4%A')).toBe('');
    expect(hashAnchor('')).toBe('');
  });

  it('an old anchor maps only through the table, never through a prototype member', async () => {
    const { legacyTarget } = await import('../sections');
    expect(legacyTarget('letterhead')).toBe('/dashboard/settings?s=letterhead#letterhead');
    for (const k of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'nope'])
      expect(legacyTarget(k)).toBeUndefined();
  });
});
