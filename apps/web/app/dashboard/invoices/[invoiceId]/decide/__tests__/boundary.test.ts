// INV-05 · what decide/ may touch (WORKPLAN S9 and the package's write boundary): the desk's decision through its one
// door, no request of its own beside the queue read, nothing of the desk run before one of its mounts is drawn; and the
// names it finds INV-01's page by.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = readdirSync(DIR)
  .filter((f) => /\.tsx?$/.test(f))
  .map((name) => ({ name, source: readFileSync(join(DIR, name), 'utf8') }));
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
/** What a file imports or hands on, static or lazy; `type` marks an import that leaves nothing in the bundle. */
const importsOf = (source: string) =>
  [...code(source).matchAll(/(?:import\s+(type\s+)?(?:[^'"()]*?from\s+)?|export\s+(?:type\s+)?[*{][^'"()]*?from\s+)['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => ({
    type: m[1] !== undefined,
    lazy: m[3] !== undefined,
    from: (m[2] ?? m[3])!,
  }));

describe('decide/', () => {
  it('has the files this test reads', () => {
    expect(files.map((f) => f.name).sort()).toEqual(
      ['decide-gap.tsx', 'flow.ts', 'index.ts', 'look.ts', 'next-gap.ts', 'place.ts', 'presses.ts', 'takes.ts'].sort(),
    );
    expect(files.flatMap((f) => importsOf(f.source)).length).toBeGreaterThan(20);
  });

  it('takes the desk\'s decision from its index alone, never a file of the desk', () => {
    for (const { name, source } of files) {
      for (const { from } of importsOf(source)) {
        if (from.includes('approvals') && !from.includes('i18n')) expect(from, name).toBe('@/app/dashboard/approvals/gap-decision');
      }
    }
  });

  it('sends no decision itself: its one request is the queue read for the next gap', () => {
    const asked = files.flatMap(({ source }) => [...code(source).matchAll(/\bapprovals\.(\w+)\.(\w+)/g)].map((m) => `${m[1]}.${m[2]}`));
    expect(asked).toEqual(['myQueue.query']);
    for (const { name, source } of files) expect(code(source), name).not.toMatch(/useMutation|\.mutate|fetch\(/);
  });

  it('runs nothing of the desk before one of its mounts is drawn (index.ts, takes.ts)', () => {
    const first = files.filter((f) => f.name === 'index.ts' || f.name === 'takes.ts');
    expect(first).toHaveLength(2);
    for (const { name, source } of first) {
      expect(importsOf(source).filter((i) => !i.type && !i.lazy).map((i) => i.from).sort(), name).toEqual(name === 'index.ts' ? ['./takes', 'react'] : []);
      expect(code(source).match(/\brequire\(/g) ?? [], name).toHaveLength(name === 'index.ts' ? 1 : 0);
    }
    // Inside the component: at the top of the file it would run with the screen, key on or off.
    expect(code(first.find((f) => f.name === 'index.ts')!.source)).toMatch(/export function DecideGap\([^)]*\) \{\s*const \w+ = require\('\.\/decide-gap'\)/);
  });

  // With one of these renamed, a decision would be sent and the screen would read nothing again, silently.
  it('finds its places on the page by names INV-01 gives them', () => {
    const NAMES: Record<string, string[]> = {
      'gap-card.tsx': ['data-gap-card={', 'data-current={', '<div data-gap-evidence', "'group/card ", 'data-testid="gap-decided"'],
      'cockpit.tsx': ['data-testid="gap-dock"'],
      'doc-dialog.tsx': ['data-testid="doc-dialog"', 'data-testid="doc-dialog-close"'],
      'frame.tsx': ['data-testid="invoice-data-pane"'],
      'header.tsx': ['data-testid="cockpit-title"'],
    };
    for (const [file, names] of Object.entries(NAMES)) {
      const source = code(readFileSync(join(DIR, '..', file), 'utf8'));
      for (const name of names) expect(source, `${file}: ${name}`).toContain(name);
    }
    // And there are no others: what place.ts and look.ts ask for is one of these, the export's or decide/'s own.
    const own = /^(gap-actions|claim-notes|waive-reasons|gap-result|next-gap|gap-elsewhere|decide-\w+|approvals-undo)$/;
    const asked = files
      .filter((f) => f.name === 'place.ts' || f.name === 'look.ts')
      .flatMap(({ source }) => [...code(source).matchAll(/data-testid="?([\w-]+)"?\]/g)].map((m) => m[1]!))
      .filter((id) => !own.test(id));
    expect([...new Set(asked)].sort()).toEqual(['cockpit-title', 'doc-dialog', 'doc-dialog-close', 'gap-decided', 'gap-dock', 'invoice-data-pane']);
  });

  it('is never lazy: a full load would throw away the invoice the server drew (index.ts)', () => {
    for (const { name, source } of files) {
      const lazy = [...code(source).replace(/typeof import\(/g, '').matchAll(/\bimport\(|next\/dynamic|\blazy\b/g)].map((m) => m[0]);
      expect(lazy, name).toEqual([]);
    }
  });
});
