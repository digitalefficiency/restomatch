// A long list on a phone starts with its first rows. They are all in the page: CSS keeps the later ones from a phone's
// screen, and from nothing else.
import '../../__tests__/reactGlobal';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FIRST_ROWS, NOT_ON_A_PHONE, ONLY_ON_A_PHONE, useFirstRows } from '../first-rows';

let search = '';
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(search) }));
beforeEach(() => {
  search = '';
});

function List({ count, inUse }: { count: number; inUse?: number }) {
  const first = useFirstRows(count);
  return createElement(
    'ul',
    { 'data-short': String(first.short) },
    Array.from({ length: count }, (_, i) => createElement('li', { key: i, ...first.row(i, i === inUse) }, `שורה ${i + 1}`)),
  );
}
const rows = (props: { count: number; inUse?: number }) => {
  const out = renderToStaticMarkup(createElement(List, props));
  const all = [...out.matchAll(/<li([^>]*)>([^<]*)<\/li>/g)];
  return {
    short: out.includes('data-short="true"'),
    all: all.map((m) => m[2]),
    later: all.filter((m) => m[1]!.includes(NOT_ON_A_PHONE)).map((m) => m[2]),
    opensAt: all.findIndex((m) => m[1]!.includes('data-first-more')),
  };
};

describe('the first rows of a long list', () => {
  it('every row is in the page; a phone shows the first ten', () => {
    const r = rows({ count: 56 });
    expect(r.short).toBe(true);
    expect(r.all).toHaveLength(56);
    expect(r.later).toHaveLength(56 - FIRST_ROWS);
    expect(r.later[0]).toBe('שורה 11');
    expect(r.opensAt).toBe(FIRST_ROWS);
  });

  it('a list of a few more stays whole: no button for two rows', () => {
    for (const count of [0, 1, 10, 12, 15]) {
      const r = rows({ count });
      expect([r.short, r.later.length], String(count)).toEqual([false, 0]);
    }
    expect(rows({ count: 16 }).later).toHaveLength(6);
  });

  it('the address keeps the answer, so Back finds the list open', () => {
    search = 'tab=catalog&more=1';
    expect(rows({ count: 56 })).toMatchObject({ short: false, later: [] });
    search = 'more=2';
    expect(rows({ count: 56 }).short).toBe(true);
  });

  it('a row somebody is writing in stays in sight', () => {
    const r = rows({ count: 56, inUse: 40 });
    expect(r.later).not.toContain('שורה 41');
    expect(r.later).toHaveLength(45);
  });

  it('only a screen under 768 px hides a row: a sheet of paper is as narrow, and it has them all', () => {
    expect(NOT_ON_A_PHONE).toBe('[@media_screen]:max-md:hidden');
    expect(ONLY_ON_A_PHONE.split(' ')).toEqual(['md:hidden', 'print:hidden']);
  });
});
