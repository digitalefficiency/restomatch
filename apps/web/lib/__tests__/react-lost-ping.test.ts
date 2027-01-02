import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

/**
 * React can drop the message "the data is here" when it comes in the middle of a render (pull request 36134 of React). The
 * page then never shows the answer: a tap on a tab, a filter or a month does nothing until the page is loaded again. Next
 * 15.5 brings a React without the correction, so `patches/next@15.5.31.patch` adds it. Next has it from 16.3.0: the patch and
 * this test go there. `next dev` does not show the fault; `scripts/check-soft-nav.mjs` counts the taps on a production build.
 */
describe('the React inside Next', () => {
  it('keeps a ping that comes while it renders', () => {
    const file = createRequire(import.meta.url).resolve('next/dist/compiled/react-dom/cjs/react-dom-client.production.js');
    const source = readFileSync(file, 'utf8').replace(/\s+/g, ' ');
    expect(source).toContain(
      '0 === (executionContext & 2) ? prepareFreshStack(root, 0) : (workInProgressRootPingedLanes |= pingedLanes)',
    );
  });
});
