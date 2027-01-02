// One trail (docs/ux/polish/4). Nine desk screens showed two, one above the other, and six of those said different
// things. Now every place that shows where a page stands reads `trailFor`: the top bar at a desk, and on a phone the one
// link back that `Breadcrumbs` draws. What is seen in a browser is checked in e2e/tabs-and-trail.spec.ts.
import './reactGlobal';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEATURE_KEYS } from '@restomatch/api';
import type { UserRole } from '@restomatch/db';
import { I18nProvider } from '../../i18n/client';
import { NavProvider } from '../../nav/NavProvider';
import { ancestry, matchRoute, REGISTRY } from '../../nav/registry';
import { crumbsFor } from '../../nav/visibility';
import type { NavViewer } from '../../nav/types';

let pathname = '/dashboard';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));
const { Breadcrumbs } = await import('../Breadcrumbs');
const { trailFor } = await import('../../nav/trail');

const viewer = (role: UserRole, features: readonly string[] = FEATURE_KEYS): NavViewer => ({ role, features: [...features], showChain: false });

describe('trailFor: the steps of the registry with the words of the page', () => {
  it('without words it is the registry’s own trail', () => {
    for (const path of ['/dashboard/orders', '/dashboard/orders/abc', '/dashboard/catalog/import', '/dashboard/suppliers/ledger', '/dashboard/nowhere']) {
      expect(trailFor(path, viewer('owner')), path).toEqual(crumbsFor(path, viewer('owner')));
    }
  });

  it('a page about one supplier, product or dish says which', () => {
    expect(trailFor('/dashboard/suppliers/abc', viewer('owner'), { name: 'משק הגליל' })).toEqual([
      { key: 'suppliers', href: '/dashboard/suppliers' },
      { key: 'supplierDetail', name: 'משק הגליל' },
    ]);
    expect(trailFor('/dashboard/products/abc', viewer('manager'), { name: 'עגבניות שרי' })).toEqual([
      { key: 'catalog', href: '/dashboard/catalog' },
      { key: 'productDetail', name: 'עגבניות שרי' },
    ]);
    expect(trailFor('/dashboard/recipes/abc', viewer('chef'), { name: 'המבורגר הבית' }).at(-1)).toEqual({ key: 'recipeDetail', name: 'המבורגר הבית' });
  });

  it('a page under a supplier’s page keeps the supplier’s name, as the way up', () => {
    expect(trailFor('/dashboard/suppliers/abc/pack', viewer('owner'), { name: 'משק הגליל' })).toEqual([
      { key: 'suppliers', href: '/dashboard/suppliers' },
      { key: 'supplierDetail', href: '/dashboard/suppliers/abc', name: 'משק הגליל' },
      { key: 'supplierPack' },
    ]);
  });

  it('until the page says its name the general word waits for it, and a page with no name has nothing to wait for', () => {
    expect(trailFor('/dashboard/suppliers/abc', viewer('owner')).at(-1)).toEqual({ key: 'supplierDetail', late: true });
    // A name on a page that is not about one of many says nothing.
    expect(trailFor('/dashboard/orders', viewer('owner'), { name: 'משק הגליל' })).toEqual([{ key: 'orders' }]);
  });

  it('a view inside a page is one more step, and the page is the way up', () => {
    expect(trailFor('/dashboard/inbox', viewer('owner'), { view: 'הגדרות קליטה' })).toEqual([
      { key: 'inbox', href: '/dashboard/inbox' },
      { key: 'inbox.view', name: 'הגדרות קליטה' },
    ]);
  });

  it('the way up keeps the person’s month, and is never a way around the role gate', () => {
    const up = '/dashboard/close?month=2026-10';
    expect(trailFor('/dashboard/close/missing-docs', viewer('bookkeeper'), { up })[0]).toEqual({ key: 'close', href: up });
    expect(trailFor('/dashboard/close/missing-docs', viewer('receiver'), { up })[0]).toEqual({ key: 'close' });
  });
});

// Loosely typed createElement: two @types/react majors are hoisted in the workspace (STATE.md).
const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const draw = (path: string, v: NavViewer | null, props: Record<string, unknown> = {}) => {
  pathname = path;
  return renderToStaticMarkup(
    h(I18nProvider, { locale: 'he' }, h(NavProvider, { value: v ? { ...v, branch: null } : null }, h(Breadcrumbs, props))),
  );
};

describe('Breadcrumbs: one link back, to the parent', () => {
  afterEach(() => {
    pathname = '/dashboard';
  });

  it('is a link for a person who may open the parent, and its name alone for one who may not', () => {
    for (const role of ['owner', 'bookkeeper'] as const) {
      const html = draw('/dashboard/suppliers/ledger', viewer(role));
      expect(html, role).toMatch(/^<nav aria-label="מיקום"[^>]*><a [^>]*href="\/dashboard\/suppliers"/);
      expect(html, role).toContain('ספקים');
    }
    for (const [role, path, name] of [
      ['receiver', '/dashboard/suppliers/ledger', 'ספקים'],
      // G-08: the chef answers "זה אותו מוצר?" and may not open the catalog.
      ['chef', '/dashboard/catalog/mapping', 'קטלוג'],
    ] as const) {
      const html = draw(path, viewer(role));
      expect(html, role).toContain(name);
      expect(html, role).not.toContain('href');
    }
  });

  it('a parent whose flag is off is its name alone', () => {
    expect(draw('/dashboard/contracts/import', viewer('owner'))).toContain('href="/dashboard/contracts"');
    const html = draw('/dashboard/contracts/import', viewer('owner', []));
    expect(html).toContain('חוזים ומחירים');
    expect(html).not.toContain('href');
  });

  it('draws nothing where there is no parent, and nothing at a desk or on paper', () => {
    expect(draw('/dashboard/orders', viewer('owner'))).toBe('');
    expect(draw('/dashboard/orders/abc', null)).toBe('');
    expect(draw('/dashboard/orders/abc', viewer('owner'))).toMatch(/^<nav [^>]*class="[^"]*print:hidden[^"]*lg:hidden/);
  });

  it('shows the parent only, never the page’s own name a second time', () => {
    const html = draw('/dashboard/products/abc', viewer('owner'), { name: 'עגבניות שרי' });
    expect(html).toContain('קטלוג');
    expect(html).not.toContain('עגבניות שרי');
  });
});

describe('every page about one supplier, product or dish hands over its name', () => {
  const APP = resolve(__dirname, '..', '..', '..', 'app');
  /** `/dashboard/suppliers/[id]` → its `page.tsx`; a route group such as `(pack)` adds no segment. */
  const pages = new Map<string, string>();
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory() && !e.name.startsWith('_')) walk(path);
      else if (e.name === 'page.tsx') {
        pages.set(`/${relative(APP, dir).split(sep).filter((s) => !/^\(.*\)$/.test(s)).join('/')}`, path);
      }
    }
  };
  walk(join(APP, 'dashboard'));

  it('the supplier, the product, the dish', () => {
    expect(REGISTRY.filter((d) => d.named).map((d) => d.key).sort()).toEqual(['productDetail', 'recipeDetail', 'supplierDetail']);
  });

  it('the page, its layout or the view it draws tells the trail', () => {
    for (const def of REGISTRY.filter((d) => ancestry(d).some((a) => a.named))) {
      const page = pages.get(def.path)!;
      const src = readFileSync(page, 'utf8');
      // An old address that only sends on has nothing to say.
      if (/\bredirect\(/.test(src) && !/return \(?\s*</.test(src)) continue;
      const near = [page, join(dirname(page), 'layout.tsx'), ...readdirSync(dirname(page)).filter((f) => f.endsWith('.tsx')).map((f) => join(dirname(page), f))];
      const tells = near.filter(existsSync).some((f) => /<Breadcrumbs[^>]*\sname=|useTellTrail\(\{ name/.test(readFileSync(f, 'utf8')));
      expect(tells, `${def.key} (${relative(APP, page)})`).toBe(true);
    }
  });

  it('a page knows its own route, so its trail is never empty', () => {
    for (const [path] of pages) expect(matchRoute(path.replace(/\[[^\]]+\]/g, 'x')), path).toBeDefined();
  });
});
