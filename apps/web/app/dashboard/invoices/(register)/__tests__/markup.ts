import React, { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { I18nProvider } from '@/lib/i18n/client';
import type { Locale } from '@/lib/i18n/config';
import { stripIsolates } from '@/lib/i18n/translate';
import { formatIls } from '@/lib/money';

/**
 * INV-02 · for the tests of what the screen draws. There is no DOM here: a part is drawn to its markup, which is read
 * back as elements, and its handlers are read from the elements it makes.
 *
 * Import this file before the parts: their JSX compiles to `React.createElement` (classic runtime in vitest).
 */
(globalThis as unknown as { React?: typeof React }).React = React;

export const nothing = () => undefined;

const speaking = (part: ReactElement, locale: Locale) =>
  createElement(I18nProvider, { locale } as Parameters<typeof I18nProvider>[0], part);
export const markupOf = (part: ReactElement, locale: Locale = 'he') => renderToStaticMarkup(speaking(part, locale));

/**
 * Where a text that is only a space stands beside another text. React puts a comment between the two in the page's HTML,
 * and Chromium then leaves the space out of a name it reads ("Paid23"): it belongs inside one of them.
 */
export const lostSpaces = (part: ReactElement, locale: Locale = 'he') =>
  renderToString(speaking(part, locale)).match(/.{0,60}(?:-->\s+<|>\s+<!--).{0,60}/g) ?? [];

/* ── The elements of a markup ─────────────────────────────────────────────────────────────────── */

export interface El {
  tag: string;
  attrs: Readonly<Record<string, string>>;
  children: Array<El | string>;
}

const ENTITIES: Readonly<Record<string, string>> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#x27;': "'" };
const decoded = (text: string) => text.replace(/&[#\w]+;/g, (name) => ENTITIES[name] ?? name);
const attributes = (text: string) =>
  Object.fromEntries([...text.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, name = '', value = '']) => [name, decoded(value)]));

/** React closes each element, and escapes "<" and ">" wherever they are not a tag's. */
export function parse(html: string): El {
  const root: El = { tag: '', attrs: {}, children: [] };
  const path = [root];
  for (const [, end, tag, attrs = '', text] of html.matchAll(/<(\/?)(\w+)([^<>]*)>|([^<>]+)/g)) {
    const el: El = { tag: tag ?? '', attrs: attributes(attrs), children: [] };
    if (!end) path.at(-1)?.children.push(text ? decoded(text) : el);
    if (end) path.pop();
    else if (tag) path.push(el);
  }
  return root;
}

export const inside = (el: El): El[] => el.children.flatMap((child) => (typeof child === 'string' ? [] : [child, ...inside(child)]));
export const tagged = (el: El, tag: string) => inside(el).filter((e) => e.tag === tag);
/** With this attribute, whatever it says or saying just this. */
export const withAttr = (el: El, name: string, value?: string) =>
  inside(el).filter((e) => name in e.attrs && (value === undefined || e.attrs[name] === value));
export const classesOf = (el: El) => (el.attrs.class ?? '').split(' ');
/** What of it is printed: without the elements that say `print:hidden`. */
export const onPaper = (el: El): El => ({
  ...el,
  children: el.children
    .filter((child) => typeof child === 'string' || !classesOf(child).includes('print:hidden'))
    .map((child) => (typeof child === 'string' ? child : onPaper(child))),
});

/** The one element that was looked for; none, or two, fails the test. */
export function one<Found>(found: readonly Found[], what = 'in place of one'): Found {
  const [it] = found;
  if (it === undefined || found.length > 1) throw new Error(`${found.length} elements ${what}`);
  return it;
}
export const only = (el: El, name: string, value: string) => one(withAttr(el, name, value), `with ${name}="${value}"`);

/** All of its text as it stands: nothing is added between two parts. */
export const textIn = (el: El): string => el.children.map((child) => (typeof child === 'string' ? child : textIn(child))).join('');

/** The amounts of a part in the colour of a status: money is ink, or grey on a calm row, and never red, amber, green or gold (SPEC §2.3). */
export const colouredMoney = (el: El): string[] =>
  inside(el)
    .filter((e) => classesOf(e).some((name) => /(?:^|:)text-(?:danger|warn|ok|success|gold|info)/.test(name)) && /₪|\d\.\d\d/.test(textIn(e)))
    .map((e) => tidy(textIn(e)));

/* ── Its pieces, as text ──────────────────────────────────────────────────────────────────────── */

/** Every element with this attribute (`role="group"`), from its tag to its end. */
export function pieces(html: string, attribute: string): string[] {
  return [...html.matchAll(/<(\w+)[^<>]*>/g)]
    .filter(([tag]) => tag.includes(` ${attribute}`))
    .map(({ 1: name, index }) => {
      let depth = 0;
      for (const tag of html.slice(index).matchAll(new RegExp(`<(/?)${name}\\b[^<>]*>`, 'g'))) {
        depth += tag[1] ? -1 : 1;
        if (depth === 0) return html.slice(index, index + tag.index + tag[0].length);
      }
      return html.slice(index);
    });
}
export const piece = (html: string, attribute: string) => one(pieces(html, attribute), `with ${attribute}`);
export const wordsIn = (html: string) =>
  [...html.matchAll(/>([^<>]+)</g)]
    .map(([, text = '']) => text.trim())
    .filter(Boolean)
    .join(' ');

/* ── Its words ────────────────────────────────────────────────────────────────────────────────── */

/** On one line: no direction marks, and a no-break space is a space. */
export const tidy = (text: string) => stripIsolates(text).replace(/\s+/g, ' ').trim();
/** "₪1,180.00" as `formatIls` writes it: the Hebrew text has direction marks. */
export const ils = (shekels: number, locale: Locale = 'he') => tidy(formatIls(shekels, { maximumFractionDigits: 2, locale }));

/* ── Its handlers, which a markup does not have ───────────────────────────────────────────────── */

export interface Made {
  type: unknown;
  props: {
    ref?: unknown;
    onClick?: (press?: unknown) => void;
    onMouseDown?: (press: unknown) => void;
    onChange?: (e: unknown) => void;
    onFocus?: () => void;
    onKeyDown?: (e: unknown) => void;
    children?: ReactNode;
    [name: string]: unknown;
  };
}

/** The elements a part makes. Walked inside a render, where hooks work. */
export function made(part: ReactElement): Made[] {
  const found: Made[] = [];
  const walk = (node: ReactNode): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isValidElement<Made['props']>(node)) return;
    const { type, props } = node;
    if (typeof type === 'function') return walk((type as (props: Made['props']) => ReactNode)(props));
    found.push({ type, props });
    walk(props.children);
  };
  function Walk() {
    walk(part);
    return null;
  }
  markupOf(createElement(Walk));
  return found;
}

/** The props of the one element with this hook. */
export const propsOf = (part: ReactElement, name: string, value: string) =>
  one(
    made(part).filter(({ props }) => props[name] === value),
    `with ${name}="${value}"`,
  ).props;

const plain = (node: ReactNode): string =>
  Array.isArray(node) ? node.map(plain).join('') : isValidElement<Made['props']>(node) ? plain(node.props.children) : typeof node === 'string' ? node : '';

/** The one control whose name, for the eye or for a screen reader, begins with these words. */
export const control = (part: ReactElement, words: string) =>
  one(
    made(part).filter(({ props }) => props.onClick && String(props['aria-label'] ?? plain(props.children)).startsWith(words)),
    `that can be pressed: "${words}"`,
  ).props;
