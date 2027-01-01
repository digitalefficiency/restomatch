import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A closed receipt opens on the receiving page's own route (`?receipt=<order>`). With a loading.tsx beside the
 * page, a production build leaves such a tap hanging: the answer arrives, the screen stays (Next 15.5, see
 * scripts/check-soft-nav.mjs). `next dev` does not show it, so no browser spec on a dev server can.
 */
describe('the receiving page (UNSLOP-08)', () => {
  it('has no route-level skeleton, so that every row opens its receipt', () => {
    const route = resolve(__dirname, '..');
    expect(existsSync(resolve(route, 'page.tsx'))).toBe(true);
    expect(existsSync(resolve(route, 'loading.tsx'))).toBe(false);
  });
});
