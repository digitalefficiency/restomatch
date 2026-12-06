import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * INV-04 slice 2 (WORKPLAN: `scope: 'all'` in page.tsx, [invoiceId]/page.tsx, and the reload, the next page and the
 * rereads of use-desk.ts): every `approvals.myQueue` read of the desk lists every open gap, the other roles' too. The
 * reads are hooks and server calls, so this reads them in the source, as desk-facts.test.ts does.
 */
const dir = join(__dirname, '..');
const READS: Record<string, number> = { 'page.tsx': 1, '[invoiceId]/page.tsx': 1, 'use-desk.ts': 3 };

describe('every myQueue read of the desk asks for scope \'all\'', () => {
  for (const [file, count] of Object.entries(READS)) {
    it(`${file}: ${count} read(s), each with scope 'all' and never inside the filters`, () => {
      const src = readFileSync(join(dir, file), 'utf8');
      const calls = [...src.matchAll(/myQueue(?:\.fetch)?\(\s*(\{[^}]*\})/g)].map((m) => m[1]!);
      expect(calls).toHaveLength(count);
      for (const input of calls) expect(input).toContain("scope: 'all'");
    });
  }

  it('never inside the filters: they key the remount and feed queueSummary, whose input would drop the key', () => {
    const src = readFileSync(join(dir, 'desk-types.ts'), 'utf8');
    const body = /export interface QueueFilters \{([^}]*)\}/.exec(src)?.[1] ?? '';
    expect(body).toContain('invoiceIds');
    expect(body).not.toContain('scope');
  });
});
