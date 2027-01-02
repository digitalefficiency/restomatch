import { readFileSync, readdirSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * A part that comes late keeps the room of its final size (docs/ux/polish/5): the page brings its first answers along
 * (`lib/trpc/pageSeed`), and what is asked later stands in a `LatePart`, or has a `Skeleton` in the shape of the
 * content. A spinner in the place of content is the old form: one line that turns into a table and pushes the page down.
 * `e2e/UI-05.spec.ts` measures it on the screens themselves.
 */
const DASHBOARD = fileURLToPath(new URL('..', import.meta.url));

/** Says that an action runs, beside what was pressed. Nothing takes its place afterwards. */
const AN_ACTION_RUNS: Record<string, number> = {
  'branch-switcher.tsx': 3,
  'catalog/import/wizard.tsx': 1,
  'catalog/mapping/mapper.tsx': 1,
};

/** The page that shows the component itself. */
const THE_COMPONENT: Record<string, number> = { 'lab/tokens/showcase.tsx': 1 };

/** Still in the old form in part. A number here only goes down. */
const WAITING: Record<string, number> = { 'orders/new/wizard.tsx': 5 };

describe('what comes late keeps its room', () => {
  it('no spinner stands where content will be', () => {
    const allowed: Record<string, number> = { ...AN_ACTION_RUNS, ...THE_COMPONENT, ...WAITING };
    const over = readdirSync(DASHBOARD, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.tsx') && !name.split(sep).includes('__tests__'))
      .map((name) => ({ file: name.split(sep).join('/'), count: readFileSync(join(DASHBOARD, name), 'utf8').split('<Spinner').length - 1 }))
      .filter(({ file, count }) => count > (allowed[file] ?? 0));
    expect(over).toEqual([]);
  });
});
