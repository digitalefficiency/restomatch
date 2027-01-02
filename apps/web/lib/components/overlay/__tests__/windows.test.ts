import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * docs/ux/RUBRIC.md C13. Every window holds the page behind it, and every window on the bottom edge of a phone rises and
 * leaves the same way. Both stand once, in `app/globals.css` under "Windows". This file reads the code and refuses a window
 * that the rules there do not know; `e2e/UI-8.spec.ts` opens the windows and tries to move the page behind them.
 */
const WEB = path.resolve(__dirname, '../../../..');

/** The code without its comments, which may name what the code must not do. */
const bare = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{(,])\/\/.*$/gm, '$1');

const FILES = new Map<string, string>();
const walk = (dir: string) => {
  for (const e of readdirSync(path.join(WEB, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) {
      if (e.name !== '__tests__' && e.name !== 'node_modules') walk(rel);
    } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) FILES.set(rel, bare(readFileSync(path.join(WEB, rel), 'utf8')));
  }
};
walk('app');
walk('lib');

/** The opening tag around `at`, up to the end of its attributes (a `>` inside braces or quotes is not the end). */
function tagAround(code: string, at: number): string {
  let start = at;
  while (!/^<[a-zA-Z][\w.]*[\s/>]/.test(code.slice(start, start + 40))) start--;
  let depth = 0;
  let quote = '';
  for (let i = start; i < code.length; i++) {
    const c = code[i]!;
    if (quote) quote = c === quote ? '' : quote;
    else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}') depth--;
    else if (c === '>' && depth === 0) return code.slice(start, i + 1);
  }
  throw new Error(`no end of the tag at ${at}`);
}
const tags = (code: string, what: RegExp) => [...code.matchAll(what)].map((m) => tagAround(code, m.index!));
const dialogs = [...FILES].flatMap(([file, code]) => tags(code, /<dialog(?=[\s>])/g).map((tag) => ({ file, code, tag })));
/** What covers the whole screen, and can be pressed. */
const grounds = [...FILES].flatMap(([file, code]) =>
  tags(code, /(?<!pointer-events-none )\bfixed inset-0\b(?![^"'`]*pointer-events-none)/g).map((tag) => ({ file, code, tag })),
);
/** The classes of a dialog, also when they stand in a constant of the file (`className={cn(DIALOG, …)}`). */
const classesOf = ({ code, tag }: { code: string; tag: string }) =>
  tag + [...tag.matchAll(/\b[A-Z][A-Z_]{2,}\b/g)].map(([name]) => new RegExp(`const ${name} =\\s*(['"\`])([\\s\\S]*?)\\1`).exec(code)?.[2] ?? '').join(' ');

const CSS = readFileSync(path.join(WEB, 'app/globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** The block after `head`, without the braces around it. */
function block(css: string, head: string): string {
  const at = css.indexOf(head);
  if (at < 0) return '';
  const open = css.indexOf('{', at + head.length - 1);
  for (let i = open, depth = 0; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(open + 1, i);
  }
  return '';
}
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

describe('every window holds the page behind it', () => {
  it('one rule does it, on the screen only: with a window open every page is still printed', () => {
    const rule = /html:has\(([^{]+)\)\s*\{([^}]*)\}/.exec(CSS);
    expect(rule, 'the rule in app/globals.css').not.toBeNull();
    const [, known = '', what = ''] = rule!;
    // A dialog opened with showModal(); a box that says it is modal; the menu while it lies over the page; a window without a role.
    for (const kind of ['dialog:modal', "[aria-modal='true']:not(dialog)", "[data-overlay='open']", '[data-window]']) expect(flat(known)).toContain(kind);
    expect(flat(what)).toMatch(/(^|; ?)overflow: hidden;/);
    // The room of the scroll bar stays free, or the page moves sideways at a desk. A page without one says so (ChromeMetrics).
    expect(flat(what)).toContain('scrollbar-gutter: var(--rm-gutter, stable);');
    expect(FILES.get('lib/components/overlay/ChromeMetrics.tsx')).toContain("'--rm-gutter'");
    const screens = [...CSS.matchAll(/@media screen \{/g)].map((m) => block(CSS.slice(m.index!), '@media screen {'));
    expect(screens.some((s) => s.includes('html:has('))).toBe(true);
    expect(CSS.match(/html:has\(/g)).toHaveLength(1);
  });

  it('no window holds the page by hand', () => {
    const byHand = /\.overflow[XY]?\s*=(?!=)|setProperty\(\s*['"]overflow|classList\.\w+\([^)]*overflow-hidden|\.scrollbarGutter\b|body\.style\.(position|top)\s*=(?!=)/;
    expect([...FILES].filter(([, code]) => byHand.test(code)).map(([file]) => file)).toEqual([]);
  });

  it('a dialog opens with showModal(), never beside the page that goes on under it', () => {
    expect(dialogs.length).toBeGreaterThan(12);
    for (const { file, code, tag } of dialogs) {
      expect(code, file).toContain('.showModal()');
      expect(tag, file).not.toMatch(/\n\s+open(?=[\s={>])|<dialog open/);
      expect(code, file).not.toMatch(/\.show\(\)/);
    }
  });

  it('a window that is no dialog says what it is, in a word the rule knows', () => {
    /** A box with the role of a dialog that leaves the page to the person on purpose. */
    const BESIDE = [
      'lib/components/form/DateField.tsx', // at a desk the calendar goes with its field while the page scrolls
      'app/s/[token]/answer-form.tsx', // a question in the flow of the page
    ];
    const roles = [...FILES].flatMap(([file, code]) =>
      tags(code, /\srole="(?:alert)?dialog"/g)
        .filter((tag) => !tag.startsWith('<dialog'))
        .map((tag) => ({ file, tag })),
    );
    expect(roles.filter((r) => !/\saria-modal="true"/.test(r.tag)).map((r) => r.file)).toEqual(BESIDE.filter((f) => FILES.has(f)).sort());

    /** What covers the whole screen and is no window over it. */
    const NO_WINDOW = ['lib/components/views/TvMode.tsx']; // the screen itself is drawn in it: nothing stands behind
    const known = (code: string, tag: string) => tag.startsWith('<dialog') || /\sdata-window=/.test(tag) || /\saria-modal="true"/.test(code);
    expect(grounds.length).toBeGreaterThan(4);
    expect(grounds.filter((g) => !known(g.code, g.tag)).map((g) => g.file)).toEqual(NO_WINDOW);
  });

  it('a window that is hidden from some width up closes there: open and unseen it would go on holding the page', () => {
    const FROM = { sm: 640, md: 768, lg: 1024, xl: 1280, '2xl': 1536 } as const;
    const hidden = [...dialogs, ...grounds].flatMap(({ file, code, tag }) =>
      [...tag.matchAll(/(?<![\w-])(sm|md|lg|xl|2xl):hidden(?![\w-])/g)].map(([, at]) => ({ file, closes: code.includes(`(min-width: ${FROM[at as keyof typeof FROM]}px)`) })),
    );
    expect(hidden.length).toBeGreaterThan(3);
    expect(hidden.filter((w) => !w.closes).map((w) => w.file)).toEqual([]);
  });

  it("the end of a window's own list is the end: a finger that goes on does not reach the page", () => {
    expect(flat(block(CSS, "dialog,\n[aria-modal='true'],\n[data-window] {"))).toBe('overscroll-behavior: contain;');
    const windows = [...new Set([...dialogs.map((d) => d.file), ...[...FILES].filter(([, c]) => /\saria-modal="true"|\sdata-window=/.test(c)).map(([f]) => f)])];
    for (const file of windows) {
      for (const [list] of FILES.get(file)!.matchAll(/["'`][^"'`\n]*\boverflow(?:-y)?-(?:auto|scroll)\b[^"'`\n]*["'`]/g)) {
        // A short list inside the window's own list hands the finger on to the window. The dialog itself has the rule above.
        const short = /\bmax-h-\d+\b/.test(list);
        const itself = /m-auto|\bbottom-0\b|max-h-\[calc\(100dvh-2rem\)\]/.test(list);
        if (!short && !itself) expect(list, file).toContain('overscroll-contain');
      }
    }
  });
});

describe('every window on the bottom edge of a phone rises and leaves the same way', () => {
  const docked = (d: (typeof dialogs)[number]) => /(?<![\w:-])(?:bottom-0|mt-auto)(?![\w-])/.test(classesOf(d)) && !/(?<![\w:-])!m-auto/.test(classesOf(d));

  it('a dialog on the bottom edge has the motion, and no other dialog has', () => {
    const names = (list: typeof dialogs) => list.map((d) => d.file).sort();
    expect(names(dialogs.filter(docked)).length).toBeGreaterThan(4);
    expect(names(dialogs.filter((d) => /\brm-rise\b/.test(classesOf(d))))).toEqual(names(dialogs.filter(docked)));
  });

  it('it leaves with what stood in it, takes no press meanwhile, and a press finds it in its place while it rises', () => {
    for (const d of dialogs.filter(docked)) {
      expect(d.code, d.file).toContain('useRise(');
      expect(d.tag, d.file).toMatch(/\{\.\.\.rise\.props\}/);
      expect(d.code, d.file).toMatch(/\{rise\.keep\(\w+ \? \(/);
    }
  });

  it('a window that its screen draws only while it is open is taken away when it has left, not before', () => {
    const inside = [...FILES].filter(([, code]) => /<Sheet\s+open(?=\s)/.test(code));
    expect(inside.length).toBeGreaterThan(2);
    for (const [file, code] of inside) {
      const name = [...code.slice(0, code.search(/<Sheet\s+open(?=\s)/)).matchAll(/function ([A-Z]\w+)\(/g)].at(-1)![1]!;
      const users = name === 'DateField' ? [[file, code] as const] : [...FILES].filter(([, c]) => c.includes(`<${name}`));
      const tag = name === 'DateField' ? '<Sheet' : `<${name}`;
      for (const [user, c] of users) {
        for (const m of c.matchAll(new RegExp(`${tag}(?=\\s)`, 'g'))) expect(c.slice(Math.max(0, m.index! - 90), m.index!), `${user}: ${tag}`).toMatch(/<UntilGone>\s*\{[^{}]*\?\s*\(?\s*$/);
      }
    }
  });

  it('the motion is made of tokens, moves only the window and its ground, and is not there for who asked for less', () => {
    const phone = '@media screen and (max-width: 1023.98px) and (prefers-reduced-motion: no-preference) {';
    const motion = flat(block(CSS, phone));
    expect(motion).toContain('dialog.rm-rise[open]');
    expect(motion).toContain('@starting-style');
    expect(motion).toContain('var(--dur-medium) var(--ease-enter)');
    expect(motion).toContain('var(--dur-short) var(--ease-exit)');
    expect(motion).not.toMatch(/\d+m?s\b|cubic-bezier|\b(top|bottom|height|margin|filter|scale)\b(?!: none)(?!\s+var\(--dur-long\))/);
    // A browser without `overlay` cannot keep a closed window above the page: there it is gone at once, as it always was.
    expect(flat(block(CSS, '@supports (overlay: auto) {'))).toContain('dialog.rm-rise:not([open])');
    // Above 640 px two of them stand in the middle of the screen, and nothing there moves.
    expect(CSS).toMatch(/@media \(min-width: 640px\) \{\s*dialog\.rm-rise\.rm-rise-sm/);
  });
});
