import './reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

/** Next's Link fetches its address ahead of a press; the mark tells it from a plain link. */
vi.mock('next/link', () => ({ default: (p: Record<string, unknown>) => createElement('a', { ...p, 'data-next-link': '' }) }));

const { LinkButton } = await import('../Button');
const html = (props: Record<string, unknown>) =>
  renderToStaticMarkup(createElement(LinkButton as unknown as (p: Record<string, unknown>) => ReactElement, props, 'פתחו שם'));

describe('LinkButton', () => {
  it('moves inside the app through Next by default', () => {
    expect(html({ href: '/dashboard/orders' })).toContain('data-next-link');
  });

  it('`hard`: a plain link with the same look, never fetched ahead (its GET changes something)', () => {
    const soft = html({ href: '/dashboard/orders', variant: 'primary', 'data-testid': 'x' });
    const hard = html({ href: '/dashboard/orders', variant: 'primary', 'data-testid': 'x', hard: true });
    expect(hard).not.toContain('data-next-link');
    expect(hard).toBe(soft.replace(' data-next-link=""', ''));
  });
});
