// One form for every field of the app, read from the source so that a later screen cannot go back:
//   1. a date is asked for by `DateField`, never by the browser's own date field, which writes the month first on an
//      English computer (12/01/2026 under a heading that says 01.12.2026);
//   2. a help text stands under its field, never between the label and the field: between them it pushes the field
//      down, off the line of the field beside it.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const web = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/**
 * The browser's own date fields that are left, with how many. The list only shrinks: a file that moved to `DateField`
 * is taken off it, and nothing is added.
 */
const NATIVE_DATE_FIELDS: Record<string, number> = {
  'app/dashboard/approvals/pay-run/selection.tsx': 1,
  'app/dashboard/recovery/credit-form.tsx': 1,
};

type Jsx = ts.JsxElement | ts.JsxSelfClosingElement | ts.JsxFragment;
const isJsx = (n: ts.Node): n is Jsx => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);
const tagOf = (n: ts.Node) =>
  ts.isJsxElement(n) ? n.openingElement.tagName.getText() : ts.isJsxSelfClosingElement(n) ? n.tagName.getText() : '';
const attributesOf = (n: ts.Node) =>
  ts.isJsxElement(n) ? n.openingElement.attributes : ts.isJsxSelfClosingElement(n) ? n.attributes : undefined;
function attributeText(n: ts.Node, name: string): string {
  const found = attributesOf(n)?.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText() === name);
  return found && ts.isJsxAttribute(found) ? (found.initializer?.getText() ?? 'true') : '';
}
function some(n: ts.Node, test: (m: ts.Node) => boolean): boolean {
  if (test(n)) return true;
  return ts.forEachChild(n, (m) => some(m, test) || undefined) ?? false;
}

/** A native field, one of the shared ones, or the `{children}` that a wrapper such as `Field` puts in their place. */
const FIELD = /^(input|select|textarea|\w*(Input|Select|Textarea|Picker|Field))$/;
const isField = (n: ts.Node) =>
  (isJsx(n) && FIELD.test(tagOf(n)) && !/checkbox|radio|hidden|file/.test(attributeText(n, 'type'))) ||
  (ts.isJsxExpression(n) && /^(children|control)$/.test(n.expression?.getText() ?? ''));
const holdsField = (n: ts.Node) => some(n, isField);
/** Words on the screen: text, a translated string, a value named as a help text. An icon or an empty line is none. */
const holdsWords = (n: ts.Node) =>
  some(
    n,
    (m) =>
      (ts.isJsxText(m) && m.text.trim() !== '') ||
      (ts.isJsxExpression(m) &&
        ts.isJsxElement(m.parent) &&
        !!m.expression &&
        /\bt\w*\(|hint|help|description/i.test(m.expression.getText())),
  );
const blank = (n: ts.Node) => (ts.isJsxText(n) && n.text.trim() === '') || (ts.isJsxExpression(n) && !n.expression);

/** What stands between a label and its field, as source, or nothing. */
export function betweenLabelAndField(source: string, file = 'x.tsx'): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const say = (n: ts.Node) => found.push(`${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}: ${n.getText().replace(/\s+/g, ' ').slice(0, 90)}`);
  const visit = (n: ts.Node) => {
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) {
      const kids = n.children.filter((c) => !blank(c));
      // <label>…</label> <p>help</p> <Input/>
      kids.forEach((label, i) => {
        if (tagOf(label) !== 'label' || holdsField(label)) return;
        const words: ts.Node[] = [];
        for (const next of kids.slice(i + 1)) {
          if (holdsField(next)) return words.forEach(say);
          if (tagOf(next) === 'label') return;
          if (holdsWords(next)) words.push(next);
        }
      });
      // <label> name <span>help</span> <Input/> </label>: the first words are the label, any other ones are help.
      if (tagOf(n) === 'label' && holdsField(n)) {
        const words = kids.slice(0, kids.findIndex(holdsField)).filter((k) => holdsWords(k));
        words.slice(1).forEach(say);
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

/** `type="date"`, also as one of two values of the attribute. A comment or a text that says it is none. */
export function nativeDateFields(source: string, file = 'x.tsx'): number {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let count = 0;
  const visit = (n: ts.Node) => {
    if (ts.isJsxAttribute(n) && n.name.getText() === 'type' && n.initializer && some(n.initializer, (m) => ts.isStringLiteralLike(m) && m.text === 'date')) count += 1;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return count;
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : sources(path);
    return name.endsWith('.tsx') ? [path] : [];
  });
}
const files = [...sources(join(web, 'app')), ...sources(join(web, 'lib'))].map((path) => ({
  name: relative(web, path),
  source: readFileSync(path, 'utf8'),
}));

describe('a date is asked for by DateField', () => {
  it('no browser date field outside the list, and the list only shrinks', () => {
    const found = Object.fromEntries(files.map((f) => [f.name, nativeDateFields(f.source, f.name)] as const).filter(([, n]) => n > 0));
    expect(found, 'use DateField (lib/components/form); a file that moved to it leaves the list').toEqual(NATIVE_DATE_FIELDS);
  });

  it('the check sees what it is meant to see', () => {
    expect(nativeDateFields('<Input id="a" type="date" />')).toBe(1);
    expect(nativeDateFields("<input type={touch ? 'date' : 'text'} />")).toBe(1);
    expect(nativeDateFields('/* type="date" */ <Input type="text" title={`type="date"`} />')).toBe(0);
  });
});

describe('a help text stands under its field', () => {
  it('nothing stands between a label and its field, in any file', () => {
    const found = files.flatMap((f) => betweenLabelAndField(f.source, f.name).map((line) => `${f.name}:${line}`));
    expect(found, 'put the help under the field (Field hint=…), and keep aria-describedby on the field').toEqual([]);
  });

  it('the check sees what it is meant to see', () => {
    const help = '<p>{t("hint")}</p>';
    expect(betweenLabelAndField(`<div><label htmlFor="x">{t("name")}</label>${help}<Input id="x" /></div>`)).toHaveLength(1);
    expect(betweenLabelAndField(`<div><label>{label}</label>{hint ? <p>{hint}</p> : null}{children}</div>`)).toHaveLength(1);
    expect(betweenLabelAndField(`<label>{t("name")}<span>{t("hint")}</span><Input id="x" /></label>`)).toHaveLength(1);
    expect(betweenLabelAndField(`<div><label htmlFor="x">{t("name")}</label><Input id="x" />${help}</div>`)).toEqual([]);
    expect(betweenLabelAndField(`<div><label htmlFor="x">{t("name")}</label><Search aria-hidden="true" /><Input id="x" /></div>`)).toEqual([]);
    expect(betweenLabelAndField(`<div><label htmlFor="a">{t("a")}</label><Input id="a" />${help}<label htmlFor="b">{t("b")}</label><Input id="b" /></div>`)).toEqual([]);
  });
});
