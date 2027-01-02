// One look for a row of tabs (docs/ux/polish/4): every row on the dashboard is `Tabs` (links with an address of
// their own) or `PanelTabs` (tabs that switch a panel) from lib/components/form/Tabs.tsx, or `ViewTabs` over a table.
// A row drawn by hand brings back the three looks and five heights this check was written against.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB = resolve(__dirname, '..', '..', '..');

/** The rows themselves. */
const SHARED = ['lib/components/form/Tabs.tsx', 'lib/components/table/ViewTabs.tsx'];

/**
 * Still drawn by hand. This list may only get shorter: when a row moves to the shared component its line goes, and a
 * new line is never the way to make this test pass.
 */
const BY_HAND: Record<string, string> = {
  'app/dashboard/reports/monthly/page.tsx': 'waits for the change that lets a closed month stay as it was sent',
};

/** `role="tab"` that is not a row of tabs: a two-way switch inside a dialog, in the look of a segmented control. */
const NOT_A_ROW: Record<string, string> = {
  'app/dashboard/orders/supplier-document.tsx': 'Hebrew or English of one document, a segmented control',
};

function sources(dir: string): string[] {
  return readdirSync(join(WEB, dir), { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sources(path);
    return e.name.endsWith('.tsx') ? [relative(WEB, join(WEB, path)).split(sep).join('/')] : [];
  });
}
const FILES = ['app/dashboard', 'app/admin', 'lib'].flatMap(sources);
const read = (file: string) => readFileSync(join(WEB, file), 'utf8');

/** An item with a 2 px line under it that is clear until the item is the current one. */
function underlinedItem(src: string): boolean {
  for (const m of src.matchAll(/border-b-2/g)) {
    if (src.slice(Math.max(0, m.index - 300), m.index + 500).includes('border-transparent')) return true;
  }
  return false;
}
/** A row of links that scrolls sideways and marks the current one. */
const scrollingLinks = (src: string) => src.includes('overflow-x-auto') && /aria-current=\{[^}]*['"]page['"]/.test(src);
const tabRoles = (src: string) => /role=(\{\s*)?['"]tab(list)?['"]/.test(src);

describe('a row of tabs is the shared component', () => {
  it('reads the dashboard', () => {
    expect(FILES.length).toBeGreaterThan(300);
    expect(FILES).toEqual(expect.arrayContaining([...SHARED, ...Object.keys(BY_HAND), ...Object.keys(NOT_A_ROW)]));
  });

  it('no screen draws one by hand, and the list of what is left only gets shorter', () => {
    const drawn = FILES.filter((f) => !SHARED.includes(f) && !(f in NOT_A_ROW)).filter((f) => {
      const src = read(f);
      return underlinedItem(src) || scrollingLinks(src) || tabRoles(src);
    });
    expect(drawn.sort()).toEqual(Object.keys(BY_HAND).sort());
  });
});
