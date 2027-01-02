import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * One form of the empty state (docs/ux/polish/5). `kind` says why a screen is empty, and the shared component draws it
 * from that: its icon, its place at the start of the line and whether a next action belongs to it. A call without `kind`
 * is the old form in the middle of the card.
 */
const DASHBOARD = fileURLToPath(new URL('..', import.meta.url));

/** Still in the old form: a file of requests that wait for an approval. A number here only goes down. */
const WAITING: Record<string, number> = { 'approvals/pay-run/page.tsx': 2 };

/** In the middle by design: the evidence panel of the approvals desk (the reference's `.ev-empty`). */
const CENTRED = ['approvals/empty.tsx'];

interface Call {
  file: string;
  line: number;
  kind: string | null;
  align: string | null;
}

function callsIn(path: string): Call[] {
  const text = readFileSync(path, 'utf8');
  if (!text.includes('<EmptyState')) return [];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const calls: Call[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText(source) === 'EmptyState') {
      const given = (name: string) => {
        const found = node.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(source) === name);
        return found ? (found.initializer?.getText(source) ?? 'true') : null;
      };
      calls.push({
        file: relative(DASHBOARD, path).split(sep).join('/'),
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        kind: given('kind'),
        align: given('align'),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return calls;
}

const calls = readdirSync(DASHBOARD, { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.tsx') && !name.split(sep).includes('__tests__'))
  .flatMap((name) => callsIn(join(DASHBOARD, name)));

describe('the empty state has one form on every screen', () => {
  it('finds the calls', () => {
    expect(calls.length).toBeGreaterThan(40);
  });

  it('every call says why the screen is empty', () => {
    const old = new Map<string, number[]>();
    for (const c of calls) if (c.kind === null) old.set(c.file, [...(old.get(c.file) ?? []), c.line]);
    const over = [...old].filter(([file, lines]) => lines.length > (WAITING[file] ?? 0));
    expect(over.map(([file, lines]) => `${file}:${lines.join(',')}`)).toEqual([]);
  });

  it('none goes back to the middle', () => {
    const centred = calls.filter((c) => c.align?.includes('center') && !CENTRED.includes(c.file));
    expect(centred.map((c) => `${c.file}:${c.line}`)).toEqual([]);
  });
});
