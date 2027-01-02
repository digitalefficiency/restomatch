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

/**
 * Still in the old form: the screens of the payments request (#447), which waits for an approval. The last three come
 * with it and are named here, so that it does not matter which of the two is merged first. A number here only goes down.
 */
const WAITING: Record<string, number> = {
  'approvals/pay-run/page.tsx': 2,
  'approvals/pay-run/past/past-invoices.tsx': 1,
  'approvals/pay-run/transfers/page.tsx': 1,
  'approvals/pay-run/transfers/transfers.tsx': 1,
};

/** In the middle by design: the evidence panel of the approvals desk (the reference's `.ev-empty`). */
const CENTRED = ['approvals/empty.tsx'];

/** Here the empty state holds the only filled button of the screen. Everywhere else the head of the page has one. */
const ONLY_FILLED = ['contracts/queue-panel.tsx', 'inventory/count/count-screen.tsx', 'lab/tokens/showcase.tsx', 'orders/new/wizard.tsx'];

/** Still a bigger action: a file of requests that wait for an approval. */
const BIGGER = ['recovery/page.tsx'];

interface Action {
  size: string | null;
  variant: string | null;
}

interface Call {
  file: string;
  line: number;
  kind: string | null;
  align: string | null;
  actions: Action[];
}

type Tag = ts.JsxSelfClosingElement | ts.JsxOpeningElement;
const isTag = (node: ts.Node): node is Tag => ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node);
const attribute = (tag: Tag, name: string) =>
  tag.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === name);
/** What is written behind the `=`, with its quotes or braces; `true` for a bare name, `null` when it is not given. */
const given = (tag: Tag, name: string) => {
  const found = attribute(tag, name);
  return found ? (found.initializer?.getText() ?? 'true') : null;
};

function actionsIn(tag: Tag): Action[] {
  const found: Action[] = [];
  const visit = (node: ts.Node) => {
    if (isTag(node) && /^(Link)?Button$/.test(node.tagName.getText())) found.push({ size: given(node, 'size'), variant: given(node, 'variant') });
    ts.forEachChild(node, visit);
  };
  const action = attribute(tag, 'action');
  if (action) visit(action);
  return found;
}

function callsIn(path: string): Call[] {
  const text = readFileSync(path, 'utf8');
  if (!text.includes('<EmptyState')) return [];
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const calls: Call[] = [];
  const visit = (node: ts.Node) => {
    if (isTag(node) && node.tagName.getText() === 'EmptyState') {
      calls.push({
        file: relative(DASHBOARD, path).split(sep).join('/'),
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        kind: given(node, 'kind'),
        align: given(node, 'align'),
        actions: actionsIn(node),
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

  it('its action is small, and filled only where the screen has no other filled button', () => {
    expect(calls.flatMap((c) => c.actions).length).toBeGreaterThan(20);
    const big = calls.filter((c) => c.actions.some((a) => a.size !== '"sm"') && !BIGGER.includes(c.file));
    expect(big.map((c) => `${c.file}:${c.line}`)).toEqual([]);
    const quiet = ['"secondary"', '"danger"'];
    const filled = calls.filter((c) => c.actions.some((a) => !quiet.includes(a.variant ?? '')) && !ONLY_FILLED.includes(c.file));
    expect(filled.map((c) => `${c.file}:${c.line}`)).toEqual([]);
  });
});
