import { createElement, createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { classesOf, ils, inside, lostSpaces, markupOf, nothing, onPaper, one, only, parse, propsOf, tagged, textIn, withAttr, type El } from './markup';
import type { Locale } from '@/lib/i18n/config';
import { ListHead, ListLead, type ListHeadProps, type ListLeadProps } from '../list-head';
import { monthHref } from '../links';

/**
 * INV-02 · the head of the invoices list as it is drawn (SPEC §3.2, §3.3): the month with its two
 * arrows and what they do at both ends of the range, the search, and the sentence with its button.
 */

const headProps = (over: Partial<ListHeadProps> = {}): ListHeadProps => ({
  monthOffset: -2,
  monthLabel: 'אוקטובר 2026',
  fellBack: false,
  pending: false,
  hrefOf: (offset) => monthHref(offset),
  onMonth: nothing,
  search: { value: '', onChange: nothing, ref: createRef() },
  ...over,
});
const theHead = (over: Partial<ListHeadProps> = {}) => createElement(ListHead, headProps(over));
const head = (over: Partial<ListHeadProps> = {}, locale?: Locale) => parse(markupOf(theHead(over), locale));
type LeadProps = Pick<ListLeadProps, 'text' | 'action'> & Partial<ListLeadProps>;
const theLead = (props: LeadProps) => createElement(ListLead, { earlier: null, hrefOf: (offset) => monthHref(offset), onMonth: nothing, ...props });
const lead = (props: LeadProps, locale?: Locale) => parse(markupOf(theLead(props), locale));

const hooked = (el: El, testId: string) => only(el, 'data-testid', testId);
/** The hooks of these elements in the order in which they stand. */
const order = (el: El, testIds: readonly string[]) => withAttr(el, 'data-testid').map((e) => e.attrs['data-testid']).filter((id) => id && testIds.includes(id));

const click = (over: Record<string, unknown> = {}) => ({
  button: 0,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  preventDefault: vi.fn(),
  ...over,
});

it.each(['he', 'en'] as const)('no space is lost between two texts (%s)', (locale) => {
  expect(lostSpaces(theHead({ fellBack: true, monthOffset: -1 }), locale)).toEqual([]);
});

/* ── The month ────────────────────────────────────────────────────────────────────────────────── */

const PREV = 'register-prev-month';
const NEXT = 'register-next-month';
const MONTH = 'register-month';
const BACK = 'register-prev-month-shown';
const SEARCH = 'register-search';

describe('the month and its arrows', () => {
  it('has the page name as its only title, open to a focus from code', () => {
    const title = one(inside(head()).filter((e) => /^h\d$/.test(e.tag)));
    expect([title.tag, textIn(title), title.attrs.tabindex]).toEqual(['h1', 'חשבוניות', '-1']);
  });

  it('leads one month back and one month on', () => {
    const drawn = head({ monthOffset: -2 });
    expect([PREV, NEXT].map((id) => hooked(drawn, id).attrs.href)).toEqual(['/dashboard/invoices?month=-3', '/dashboard/invoices?month=-1']);
    expect(withAttr(drawn, 'aria-disabled')).toEqual([]);
  });

  it.each([
    { end: 'this month', monthOffset: 0, still: NEXT, leads: PREV, to: -1 },
    { end: 'the oldest month', monthOffset: -24, still: PREV, leads: NEXT, to: -23 },
  ])('keeps both arrows at $end: one leads nowhere and is still a link', ({ monthOffset, still, leads, to }) => {
    const drawn = head({ monthOffset });
    const end = hooked(drawn, still);
    expect([end.tag, end.attrs['aria-disabled'], end.attrs.href]).toEqual(['a', 'true', `/dashboard/invoices?month=${monthOffset}`]);
    expect(end.attrs.class).not.toContain('hover:');
    // And it looks so: the kit's own `text-subtle` is as dark as an arrow that leads somewhere.
    expect(end.attrs.class).toContain('text-line-strong');
    const other = hooked(drawn, leads);
    expect([other.attrs['aria-disabled'], other.attrs.href]).toEqual([undefined, `/dashboard/invoices?month=${to}`]);
  });

  it('reads previous month, name, next month', () => {
    const drawn = head();
    expect(order(drawn, [NEXT, MONTH, PREV])).toEqual([PREV, MONTH, NEXT]);
    expect(textIn(hooked(drawn, MONTH))).toBe('אוקטובר 2026');
  });

  it.each<[Locale, string, string]>([
    ['he', 'החודש הקודם', 'החודש הבא'],
    ['en', 'Previous month', 'Next month'],
  ])('names the arrows in words (%s)', (locale, prev, next) => {
    const drawn = head({}, locale);
    expect([PREV, NEXT].map((id) => hooked(drawn, id).attrs['aria-label'])).toEqual([prev, next]);
  });

  it('gives each arrow the name by which the focus finds it again, and the room of a finger', () => {
    const arrows = [PREV, NEXT].map((id) => hooked(head(), id));
    expect(arrows.map((arrow) => arrow.attrs['data-fk'])).toEqual(['month-prev', 'month-next']);
    for (const arrow of arrows) {
      expect(classesOf(arrow)).toEqual(expect.arrayContaining(['max-lg:min-h-11', 'max-lg:min-w-11']));
      expect(arrow.attrs.class).toMatch(/pointer:coarse\)\]:min-h-11 .*pointer:coarse\)\]:min-w-11/);
    }
  });

  it('is busy only while another month is on its way', () => {
    expect(withAttr(head({ pending: true }), 'aria-busy', 'true')).toHaveLength(1);
    expect(withAttr(head(), 'aria-busy')).toEqual([]);
  });
});

describe('a press on an arrow', () => {
  const press = (testId: string, monthOffset: number, e: ReturnType<typeof click>) => {
    const onMonth = vi.fn();
    propsOf(theHead({ monthOffset, onMonth }), 'data-testid', testId).onClick?.(e);
    return onMonth;
  };

  it('is taken over by the screen, which goes to that month', () => {
    const e = click();
    expect(press(PREV, -2, e).mock.calls).toEqual([[-3]]);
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
  it('is offered right after the month when the page fell back to the previous one', () => {
    const drawn = head({ monthOffset: -1, fellBack: true });
    const back = hooked(drawn, BACK);
    expect([textIn(back), back.attrs.href, back.attrs['data-fk']]).toEqual(['לחודש הנוכחי', '/dashboard/invoices?month=0', 'month-now']);
    expect(order(drawn, [SEARCH, BACK, NEXT])).toEqual([NEXT, BACK, SEARCH]);
  });

  it('is not offered on a month that was asked for', () => {
    expect(withAttr(head({ monthOffset: -1 }), 'data-testid', BACK)).toEqual([]);
  });

  it('goes there like an arrow, and leaves a press with Ctrl to the browser', () => {
    const onMonth = vi.fn();
    const back = propsOf(theHead({ monthOffset: -1, fellBack: true, onMonth }), 'data-testid', BACK);
    back.onClick?.(click({ ctrlKey: true }));
    expect(onMonth).not.toHaveBeenCalled();
    back.onClick?.(click());
    expect(onMonth.mock.calls).toEqual([[0]]);
  });
});

/* ── The search ───────────────────────────────────────────────────────────────────────────────── */

describe('the search', () => {
  it('is not drawn when the month could not be read', () => {
    expect(tagged(head({ search: null }), 'input')).toEqual([]);
  });

  it('is a search field with a name, a hint and what was typed', () => {
    const field = hooked(head({ search: { value: 'T-1001', onChange: nothing, ref: createRef() } }), SEARCH);
    expect(field.tag).toBe('input');
    expect(field.attrs).toMatchObject({
      type: 'search',
      value: 'T-1001',
      placeholder: 'ספק או מספר חשבונית',
      'aria-label': 'חיפוש ספק או מספר חשבונית',
    });
  });

  const field = (value: string, onChange: (value: string) => void) =>
    propsOf(theHead({ search: { value, onChange, ref: createRef() } }), 'data-testid', SEARCH);
  const type = (value: string, key: string) => {
    const onChange = vi.fn();
    const e = { key, preventDefault: vi.fn() };
    field(value, onChange).onKeyDown?.(e);
    return { onChange, e };
  };

  it('hands over what is typed', () => {
    const onChange = vi.fn();
    field('', onChange).onChange?.({ target: { value: 'ספק א' } });
    expect(onChange.mock.calls).toEqual([['ספק א']]);
  });

  it('is emptied by Escape, which is then used up', () => {
    const { onChange, e } = type('ספק א', 'Escape');
    expect(onChange.mock.calls).toEqual([['']]);
    expect(e.preventDefault).toHaveBeenCalledOnce();
  });

  it.each([
    { what: 'Escape in an empty field', value: '', key: 'Escape' },
    { what: 'any other key', value: 'ספק א', key: 'Enter' },
  ])('leaves $what to the screen', ({ value, key }) => {
    const { onChange, e } = type(value, key);
    expect(onChange).not.toHaveBeenCalled();
    expect(e.preventDefault).not.toHaveBeenCalled();
  });
});

/* ── The sentence and its button ──────────────────────────────────────────────────────────────── */

describe('the opening sentence', () => {
  const text = `פער של ${ils(100)} לפני מע״מ מחכה לכם.`;
  const decide = { kind: 'decide', href: '/dashboard/approvals?invoice=a&sel=gap-1' } as const;
  const desk = { kind: 'desk', href: '/dashboard/approvals' } as const;
  /** The words, the address and the ground of the one button. */
  const button = (props: LeadProps) => {
    const link = one(tagged(lead(props), 'a'));
    return { words: textIn(link), href: link.attrs.href, filled: classesOf(link).includes('bg-primary-bold') };
  };

  it('is printed as it came, with the direction marks of its amount, and its VAT basis on one line', () => {
    const sentence = (space: string) => `פער של \u200f100.00\u00a0\u200f₪ לפני${space}מע״מ מחכה לכם.`;
    expect(textIn(lead({ text: sentence(' '), action: null }))).toBe(sentence('\u00a0'));
  });

  it('has the one filled button when there is a gap to decide', () => {
    expect(button({ text, action: decide })).toEqual({ words: 'להחלטה', href: decide.href, filled: true });
  });

  it('has a quiet button to the approvals desk when there is none', () => {
    expect(button({ text, action: desk })).toEqual({ words: 'למסך האישורים', href: desk.href, filled: false });
  });

  it('stands alone in a month with no open gap', () => {
    expect(tagged(lead({ text: 'אין פערים פתוחים בחודש הזה.', action: null }), 'a')).toEqual([]);
  });

  it('is found by its hook, once, with the button inside', () => {
    expect(tagged(hooked(lead({ text, action: decide }), 'register-lead'), 'a')).toHaveLength(1);
  });
});

describe('the line that leads to an earlier month', () => {
  const EARLIER = 'register-earlier-month';
  const text = 'אין פערים פתוחים החודש.';
  const earlier = { text: 'מדצמבר מחכים לכם עוד 7 פערים.', monthOffset: -1 };

  it('stands under the sentence, before the button, and is the whole of a quiet link', () => {
    const drawn = lead({ text, action: { kind: 'desk', href: '/dashboard/approvals' }, earlier });
    const line = hooked(drawn, EARLIER);
    expect([line.tag, textIn(line), line.attrs.href, line.attrs['data-fk']]).toEqual(['a', earlier.text, '/dashboard/invoices?month=-1', 'month-earlier']);
    // The sentence is a paragraph of its own: what reads it does not read the line too.
    expect(textIn(one(tagged(drawn, 'p')))).toBe(text);
    expect(tagged(drawn, 'a').map(textIn)).toEqual([earlier.text, 'למסך האישורים']);
    expect(classesOf(line)).not.toContain('bg-primary-bold');
  });

  it('is a target of 44 px under a finger', () => {
    const line = hooked(lead({ text, action: null, earlier }), EARLIER);
    expect(classesOf(line)).toEqual(expect.arrayContaining(['max-lg:min-h-11', '[@media(pointer:coarse)]:min-h-11']));
  });

  it('is not there when nothing waits', () => {
    expect(withAttr(lead({ text, action: null }), 'data-testid', EARLIER)).toEqual([]);
  });

  it('goes there like an arrow, and leaves a press with Ctrl to the browser', () => {
    const onMonth = vi.fn();
    const line = propsOf(theLead({ text, action: null, earlier, onMonth }), 'data-testid', EARLIER);
    line.onClick?.(click({ ctrlKey: true }));
    expect(onMonth).not.toHaveBeenCalled();
    line.onClick?.(click());
    expect(onMonth.mock.calls).toEqual([[-1]]);
  });
});

/* ── On paper ─────────────────────────────────────────────────────────────────────────────────── */

describe('on paper', () => {
  /** What there would be to press or to fill in, by its hook or its words. */
  const controls = (el: El) =>
    inside(onPaper(el))
      .filter((e) => ['a', 'button', 'input'].includes(e.tag))
      .map((e) => e.attrs['data-testid'] ?? textIn(e));

  it('the head is the name of the page and of the month', () => {
    const drawn = head({ monthOffset: -1, monthLabel: 'נובמבר 2026', fellBack: true });
    expect(controls(drawn)).toEqual([]);
    expect(textIn(onPaper(drawn))).toBe('חשבוניותנובמבר 2026');
  });

  it('a search that is on stays: it says which rows these are', () => {
    expect(controls(head({ search: { value: 'T-1001', onChange: nothing, ref: createRef() } }))).toEqual([SEARCH]);
  });

  it('the sentence stands without its button, and without the way to another month', () => {
    const drawn = lead({
      text: 'פער אחד מחכה לכם.',
      action: { kind: 'decide', href: '/dashboard/approvals' },
      earlier: { text: 'מדצמבר מחכים לכם עוד 7 פערים.', monthOffset: -1 },
    });
    expect(controls(drawn)).toEqual([]);
    expect(textIn(onPaper(drawn))).toBe('פער אחד מחכה לכם.');
  });
});
