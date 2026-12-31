import React, { createElement, createRef, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Locale } from '@/lib/i18n/config';
import { formatIls } from '@/lib/money';
import type { ListHeadProps, ListLeadProps } from '../list-head';

// The JSX compiles to React.createElement (classic runtime in vitest): set React first, then import what draws.
(globalThis as unknown as { React?: typeof React }).React = React;
const { ListHead, ListLead } = await import('../list-head');
const { I18nProvider } = await import('@/lib/i18n/client');

/**
 * INV-02 · the head of the invoices list as it is drawn (SPEC §3.2, §3.3): the month with its two
 * arrows and what they do at both ends of the range, the search, and the sentence with its button.
 */

/* ── Drawing, and reading the markup (there is no DOM here) ───────────────────────────────────── */

const nothing = () => undefined;

const markupOf = (part: ReactElement, locale: Locale = 'he') =>
  renderToStaticMarkup(createElement(I18nProvider, { locale } as Parameters<typeof I18nProvider>[0], part));

const headProps = (over: Partial<ListHeadProps> = {}): ListHeadProps => ({
  monthOffset: -2,
  monthLabel: 'אוקטובר 2026',
  fellBack: false,
  pending: false,
  onMonth: nothing,
  search: { value: '', onChange: nothing, ref: createRef() },
  ...over,
});
const head = (over: Partial<ListHeadProps> = {}, locale?: Locale) => markupOf(createElement(ListHead, headProps(over)), locale);
const lead = (props: ListLeadProps, locale?: Locale) => markupOf(createElement(ListLead, props), locale);

/** The opening tag of the one element with this hook; none, or two, fails the test. */
function tagOf(html: string, testId: string): string {
  const [tag, ...more] = [...html.matchAll(/<\w[^<>]*>/g)].map(([t]) => t).filter((t) => t.includes(`data-testid="${testId}"`));
  if (!tag || more.length > 0) throw new Error(`${tag ? 1 + more.length : 'no'} elements with data-testid="${testId}"`);
  return tag;
}
const attr = (tag: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1] ?? null;
const textOf = (html: string) => html.replace(/<[^<>]*>/g, '');

interface Made {
  onClick?: (e: unknown) => void;
  onChange?: (e: unknown) => void;
  onKeyDown?: (e: unknown) => void;
  children?: ReactNode;
  [name: string]: unknown;
}

/** The props of the element with this hook: a static markup has no handlers. Walked inside a render, where hooks work. */
function made(part: ReactElement, testId: string): Made {
  const found: Made[] = [];
  const walk = (node: ReactNode): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isValidElement<Made>(node)) return;
    const { type, props } = node;
    if (typeof type === 'function') return walk((type as (props: Made) => ReactNode)(props));
    if (props['data-testid'] === testId) found.push(props);
    walk(props.children);
  };
  function Walk() {
    walk(part);
    return null;
  }
  markupOf(createElement(Walk));
  if (!found[0]) throw new Error(`no element with data-testid="${testId}"`);
  return found[0];
}

const click = (over: Record<string, unknown> = {}) => ({
  button: 0,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  preventDefault: vi.fn(),
  ...over,
});

/* ── The month ────────────────────────────────────────────────────────────────────────────────── */

const PREV = 'register-prev-month';
const NEXT = 'register-next-month';

describe('the month and its arrows', () => {
  it('has the page name as its only title, open to a focus from code', () => {
    const html = head();
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toMatch(/<h1 tabindex="-1"[^>]*>חשבוניות<\/h1>/);
  });

  it('leads one month back and one month on', () => {
    const html = head({ monthOffset: -2 });
    expect(attr(tagOf(html, PREV), 'href')).toBe('/dashboard/invoices?month=-3');
    expect(attr(tagOf(html, NEXT), 'href')).toBe('/dashboard/invoices?month=-1');
    expect(html).not.toContain('aria-disabled');
  });

  it.each([
    { end: 'this month', monthOffset: 0, still: NEXT, leads: PREV, to: -1 },
    { end: 'the oldest month', monthOffset: -24, still: PREV, leads: NEXT, to: -23 },
  ])('keeps both arrows at $end: one leads nowhere and is still a link', ({ monthOffset, still, leads, to }) => {
    const html = head({ monthOffset });
    const end = tagOf(html, still);
    expect(end).toMatch(/^<a /);
    expect(attr(end, 'aria-disabled')).toBe('true');
    expect(attr(end, 'href')).toBe(`/dashboard/invoices?month=${monthOffset}`);
    expect(attr(end, 'class')).not.toContain('hover:');
    expect(attr(tagOf(html, leads), 'aria-disabled')).toBeNull();
    expect(attr(tagOf(html, leads), 'href')).toBe(`/dashboard/invoices?month=${to}`);
  });

  it('reads previous month, name, next month', () => {
    const html = head();
    const at = [PREV, 'register-month', NEXT].map((id) => html.indexOf(tagOf(html, id)));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(html).toMatch(/data-testid="register-month"[^>]*>אוקטובר 2026</);
  });

  it.each<[Locale, string, string]>([
    ['he', 'החודש הקודם', 'החודש הבא'],
    ['en', 'Previous month', 'Next month'],
  ])('names the arrows in words (%s)', (locale, prev, next) => {
    const html = head({}, locale);
    expect(attr(tagOf(html, PREV), 'aria-label')).toBe(prev);
    expect(attr(tagOf(html, NEXT), 'aria-label')).toBe(next);
  });

  it('gives each arrow the name by which the focus finds it again, and the room of a finger', () => {
    const html = head();
    expect(attr(tagOf(html, PREV), 'data-fk')).toBe('month-prev');
    expect(attr(tagOf(html, NEXT), 'data-fk')).toBe('month-next');
    for (const id of [PREV, NEXT]) {
      expect(attr(tagOf(html, id), 'class')).toMatch(/max-lg:min-h-11 max-lg:min-w-11 .*pointer:coarse\)\]:min-h-11 .*pointer:coarse\)\]:min-w-11/);
    }
  });

  it('is busy only while another month is on its way', () => {
    expect(head({ pending: true })).toContain('aria-busy="true"');
    expect(head()).not.toContain('aria-busy');
  });
});

describe('a press on an arrow', () => {
  const press = (testId: string, monthOffset: number, e: ReturnType<typeof click>) => {
    const onMonth = vi.fn();
    made(createElement(ListHead, headProps({ monthOffset, onMonth })), testId).onClick?.(e);
    return onMonth;
  };

  it('is taken over by the screen, which goes to that month', () => {
    const e = click();
    expect(press(PREV, -2, e).mock.calls).toEqual([['/dashboard/invoices?month=-3']]);
    expect(e.preventDefault).toHaveBeenCalledOnce();
  });

  it.each([{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }])('is left to the browser with %o', (key) => {
    const e = click(key);
    expect(press(NEXT, -2, e)).not.toHaveBeenCalled();
    expect(e.preventDefault).not.toHaveBeenCalled();
  });

  it.each([
    { what: 'the next month from this one', testId: NEXT, monthOffset: 0, key: {} },
    { what: 'a month before the oldest', testId: PREV, monthOffset: -24, key: {} },
    { what: 'a new tab at the end of the range', testId: NEXT, monthOffset: 0, key: { ctrlKey: true } },
  ])('does nothing for $what', ({ testId, monthOffset, key }) => {
    const e = click(key);
    expect(press(testId, monthOffset, e)).not.toHaveBeenCalled();
    expect(e.preventDefault).toHaveBeenCalledOnce();
  });
});

describe('the way back to this month', () => {
  const BACK = 'register-prev-month-shown';

  it('is offered right after the month when the page fell back to the previous one', () => {
    const html = head({ monthOffset: -1, fellBack: true });
    const back = tagOf(html, BACK);
    expect(attr(back, 'href')).toBe('/dashboard/invoices?month=0');
    expect(attr(back, 'data-fk')).toBe('month-now');
    expect(html).toMatch(/data-testid="register-prev-month-shown"[^>]*>לחודש הנוכחי</);
    expect(html.indexOf(back)).toBeGreaterThan(html.indexOf(tagOf(html, NEXT)));
    expect(html.indexOf(back)).toBeLessThan(html.indexOf(tagOf(html, 'register-search')));
  });

  it('is not offered on a month that was asked for', () => {
    expect(head({ monthOffset: -1 })).not.toContain(BACK);
  });

  it('goes there like an arrow, and leaves a press with Ctrl to the browser', () => {
    const onMonth = vi.fn();
    const back = made(createElement(ListHead, headProps({ monthOffset: -1, fellBack: true, onMonth })), BACK);
    back.onClick?.(click({ ctrlKey: true }));
    expect(onMonth).not.toHaveBeenCalled();
    back.onClick?.(click());
    expect(onMonth.mock.calls).toEqual([['/dashboard/invoices?month=0']]);
  });
});

/* ── The search ───────────────────────────────────────────────────────────────────────────────── */

describe('the search', () => {
  const SEARCH = 'register-search';

  it('is not drawn when the month could not be read', () => {
    expect(head({ search: null })).not.toContain('<input');
  });

  it('is a search field with a name, a hint and what was typed', () => {
    const field = tagOf(head({ search: { value: 'T-1001', onChange: nothing, ref: createRef() } }), SEARCH);
    expect(field).toMatch(/^<input /);
    expect(attr(field, 'type')).toBe('search');
    expect(attr(field, 'value')).toBe('T-1001');
    expect(attr(field, 'placeholder')).toBe('ספק או מספר חשבונית');
    expect(attr(field, 'aria-label')).toBe('חיפוש ספק או מספר חשבונית');
  });

  const type = (value: string, key: string) => {
    const onChange = vi.fn();
    const e = { key, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    made(createElement(ListHead, headProps({ search: { value, onChange, ref: createRef() } })), SEARCH).onKeyDown?.(e);
    return { onChange, e };
  };

  it('hands over what is typed', () => {
    const onChange = vi.fn();
    const field = made(createElement(ListHead, headProps({ search: { value: '', onChange, ref: createRef() } })), SEARCH);
    field.onChange?.({ target: { value: 'ספק א' } });
    expect(onChange.mock.calls).toEqual([['ספק א']]);
  });

  it('is emptied by Escape, which goes no further', () => {
    const { onChange, e } = type('ספק א', 'Escape');
    expect(onChange.mock.calls).toEqual([['']]);
    expect(e.preventDefault).toHaveBeenCalledOnce();
    expect(e.stopPropagation).toHaveBeenCalledOnce();
  });

  it.each([
    { what: 'Escape in an empty field', value: '', key: 'Escape' },
    { what: 'any other key', value: 'ספק א', key: 'Enter' },
  ])('leaves $what to the screen', ({ value, key }) => {
    const { onChange, e } = type(value, key);
    expect(onChange).not.toHaveBeenCalled();
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(e.stopPropagation).not.toHaveBeenCalled();
  });
});

/* ── The sentence and its button ──────────────────────────────────────────────────────────────── */

describe('the opening sentence', () => {
  const text = `פער של ${formatIls(100, { maximumFractionDigits: 2, locale: 'he' })} לפני מע״מ מחכה לכם.`;
  const decide = { kind: 'decide', href: '/dashboard/approvals?invoice=a&sel=gap-1' } as const;
  const desk = { kind: 'desk', href: '/dashboard/approvals' } as const;

  it('is printed as it came, with the direction marks of its amount', () => {
    expect(textOf(lead({ text, action: null }))).toBe(text);
  });

  it('has the one filled button when there is a gap to decide', () => {
    const html = lead({ text, action: decide });
    expect(html).toMatch(/<a [^>]*href="\/dashboard\/approvals\?invoice=a&amp;sel=gap-1"[^>]*>להחלטה<\/a>/);
    expect(html).toContain('bg-primary-bold');
  });

  it('has a quiet button to the approvals desk when there is none', () => {
    const html = lead({ text, action: desk });
    expect(html).toMatch(/<a [^>]*href="\/dashboard\/approvals"[^>]*>למסך האישורים<\/a>/);
    expect(html).not.toContain('bg-primary-bold');
  });

  it('stands alone in a month with no open gap', () => {
    expect(lead({ text: 'אין פערים פתוחים בחודש הזה.', action: null })).not.toContain('<a ');
  });

  it('is found by its hook, once, with the button inside', () => {
    const html = lead({ text, action: decide });
    expect(html.startsWith(tagOf(html, 'register-lead'))).toBe(true);
  });
});
