// G11 (DS2 VERDICT §5): ▲/▼ are drawn as icons, never typed. No UI face has
// U+25B2/U+25BC, so a typed mark was painted by a system font. UNSLOP-04 (item 11): one arrow,
// where an arrow and a triangle used to say the same thing twice.
import '../../__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../../../i18n/client';
import { readFileSync } from 'node:fs';
import { BreakdownChart } from '../BreakdownChart';
import { DeltaBadge } from '../DeltaBadge';

// Loosely typed createElement: two @types/react majors are hoisted in the workspace (STATE.md).
const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const render = (el: ReactElement) => renderToStaticMarkup(h(I18nProvider, { locale: 'he' }, el));

describe('DeltaBadge mark (G11)', () => {
  it.each([
    ['up', 1200, 1000],
    ['down', 800, 1000],
  ] as const)('%s: one SVG arrow, no triangle beside it, no ▲/▼ text', (dir, current, previous) => {
    const html = render(h(DeltaBadge, { current, previous, compare: 'prev' }));
    expect(html).not.toMatch(/[▲▼]/);
    expect(html).toContain(`data-delta-mark="${dir}"`);
    expect(html).toMatch(/<svg[^>]*data-delta-mark/);
    expect(html.match(/<svg/g)).toHaveLength(1);
  });

  it('flat: no mark at all', () => {
    const html = render(h(DeltaBadge, { current: 1000, previous: 1000, compare: 'prev' }));
    expect(html).not.toContain('data-delta-mark');
    expect(html).not.toMatch(/[▲▼]/);
  });

  it('the arrow points by the change itself, never mirrored by the reading direction', () => {
    const html = render(h(DeltaBadge, { current: 800, previous: 1000, compare: 'prev' }));
    expect(html).toContain('lucide-trending-down');
    expect(html).not.toMatch(/-scale-x-100|rotate-180/);
  });

  it('with the amount: shekels first, the percent in brackets; against a zero or a missing figure, no change', () => {
    // The words between the tags, read rather than stripped.
    const text = (el: ReactElement) => Array.from(render(el).matchAll(/>([^<]+)/g), (m) => m[1]).join('').replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\u00a0/g, ' ');
    expect(text(h(DeltaBadge, { current: 1200, previous: 1000, compare: 'prev', showAmount: true, bare: true }))).toMatch(/^עלייה של ‏?200 ₪\s?\(20%\)$/);
    expect(text(h(DeltaBadge, { current: 77, previous: 0, compare: 'prev', bare: true }))).toBe('—');
    expect(text(h(DeltaBadge, { current: 77, previous: null, compare: 'prev', bare: true }))).toBe('—');
    // Not known yet this month (no spend checked): not "ירידה של 100%".
    expect(text(h(DeltaBadge, { current: null, previous: 1200, compare: 'prev', bare: true }))).toBe('—');
  });

  it('a decrease is not money that came back: never green', () => {
    expect(render(h(DeltaBadge, { current: 800, previous: 1000, compare: 'prev' }))).not.toContain('text-gold');
    const chart = render(
      h(BreakdownChart, {
        rows: [{ key: 'a', label: 'א', value: 80, previous: 100 }, { key: 'b', label: 'ב', value: 120, previous: 100 }],
        chart: 'table', density: 'comfortable', compare: 'prev', caption: 'c', summary: 's', keyHeader: 'k', valueHeader: 'v', emptyText: 'e',
      }),
    );
    expect(chart).toContain('ירידה של');
    expect(chart).not.toContain('text-gold');
    for (const f of ['explorer.tsx', 'breakdown/page.tsx', 'report/page.tsx']) {
      const src = readFileSync(new URL(`../../../../app/dashboard/leaks/${f}`, import.meta.url), 'utf8');
      expect(src, f).not.toMatch(/'down' \? '[^']*text-gold/);
      expect(src, f).toContain('tooEarlyForPct(');
      expect(src, f).not.toContain('isThinBase(');
    }
  });
});
