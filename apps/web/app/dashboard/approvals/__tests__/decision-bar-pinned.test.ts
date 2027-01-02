// UI-1 · adjustment 1: pinned to the foot of a window, the decision has one form on every screen that draws it: the
// desk below 1280 px, the landing of one invoice, and the invoice screen's dock. Its two buttons stand side by side and
// share the row, and while the bar is fixed it spans the window by its insets alone: a negative margin there hung the
// buttons 10 px over both edges of a tablet. The classes are read at each width; e2e/UI-1.spec.ts measures the boxes.
import '@/lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '@/lib/i18n/client';
import { DecisionBar } from '../decision-bar';
import { GapActions, type GapLayout } from '../gap-decision/views';
import type { DeskController, DeskMode, QueueItem, QueueSummary } from '../desk-types';

const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const render = (el: ReactElement) => renderToStaticMarkup(h(I18nProvider, { locale: 'he' }, el));

const SCREENS = { sm: 640, md: 768, lg: 1024, xl: 1280 } as const;
/** "max-xl:min-h-12" → its variants and its utility; a colon inside brackets does not cut. */
function cut(cls: string): { variants: string[]; utility: string } {
  const parts: string[] = [];
  let depth = 0;
  let at = 0;
  for (let i = 0; i < cls.length; i++) {
    if (cls[i] === '[') depth++;
    else if (cls[i] === ']') depth--;
    else if (cls[i] === ':' && depth === 0) {
      parts.push(cls.slice(at, i));
      at = i + 1;
    }
  }
  return { variants: parts, utility: cls.slice(at) };
}
/** The utilities in force at a window width, without the states (hover, density, pointer). */
function at(classes: string, width: number): string[] {
  return classes.split(/\s+/).flatMap((cls) => {
    const { variants, utility } = cut(cls);
    const on = variants.every((v) => {
      const max = /^max-(sm|md|lg|xl)$/.exec(v);
      if (max) return width < SCREENS[max[1] as keyof typeof SCREENS];
      return v in SCREENS ? width >= SCREENS[v as keyof typeof SCREENS] : false;
    });
    return on ? [utility] : [];
  });
}
const classOf = (html: string, testId: string) => {
  const tag = new RegExp(`<[^>]*data-testid="${testId}"[^>]*>`).exec(html)?.[0] ?? '';
  return (/class="([^"]*)"/.exec(tag)?.[1] ?? '').replace(/&amp;/g, '&').replace(/&#x27;/g, "'");
};

const GAP = {
  id: 'g-1',
  type: 'PRICE_HIGHER',
  severity: 'warn',
  requiredRole: 'manager',
  deltaAmount: '104.80',
  claimable: true,
  claimAgorot: 10480,
  claimed: false,
  pageQuestion: false,
  canAct: true,
  invoiceId: 'inv-1',
  since: new Date('2026-10-20T08:00:00.000Z'),
} as unknown as QueueItem;
const SUMMARY = { count: 1, toDecide: { count: 1, amountIls: 104.8 }, others: { count: 0, amountIls: 0, byRole: [] }, byRouting: [] } as unknown as QueueSummary;
const ctl = (mode: DeskMode) =>
  ({
    mode,
    rows: [],
    current: GAP,
    currentState: 'open',
    summary: SUMMARY,
    note: null,
    asking: null,
    undo: null,
    escalateFor: null,
    selection: { ids: new Set<string>(), rows: [] },
  }) as unknown as DeskController;
const bar = (mode: DeskMode, width: number, viewerRole: string) =>
  render(h(DecisionBar, { c: ctl(mode), mode, singleKeys: true, wide: mode === 'desk' && width >= 1280, viewerRole }));
const pairOf = (layout: GapLayout) =>
  render(h(GapActions, { d: { row: GAP, state: 'open', canAct: true, canEscalate: false, barKind: 'claimPay', blocked: null, note: null }, layout, singleKeys: false }));

/** Where the decision is pinned, and the widths at which it is. */
const PINNED: Array<[layout: GapLayout, widths: number[]]> = [
  ['desk', [360, 390, 820, 1024, 1279]],
  ['single', [360, 390, 820, 1024, 1440]],
  ['dock', [360, 390, 820]],
];

describe('the decision bar, pinned', () => {
  it('fixed (below 1024 px) it spans the window by its insets: no negative margin, no width of its own', () => {
    for (const mode of ['desk', 'single'] as const) {
      for (const width of [360, 390, 640, 820, 1023]) {
        for (const role of ['owner', 'manager']) {
          const on = at(classOf(bar(mode, width, role), 'decision-bar'), width);
          const where = `${mode} · ${width} · ${role}`;
          expect(on, where).toEqual(expect.arrayContaining(['fixed', 'inset-x-0']));
          expect(on.filter((c) => /^-m[xse]?-/.test(c) || /^w-(?!full$)/.test(c)), where).toEqual([]);
        }
      }
    }
  });

  it('the landing is as wide as its column where it is not fixed: no negative margin at any width', () => {
    for (const width of [1024, 1440]) {
      const on = at(classOf(bar('single', width, 'owner'), 'decision-bar'), width);
      expect(on).toContain('sticky');
      expect(on).not.toContain('fixed');
      expect(on.filter((c) => /^-m[xse]?-/.test(c))).toEqual([]);
    }
  });

  it('the two buttons stand side by side and share the row, 48 px high, in the desk, the landing and the dock alike', () => {
    for (const [layout, widths] of PINNED) {
      const html = pairOf(layout);
      for (const width of widths) {
        const where = `${layout} · ${width}`;
        const pair = at(classOf(html, 'decide-pair'), width);
        expect(pair, where).toEqual(expect.arrayContaining(['flex', 'flex-auto']));
        expect(pair, where).not.toContain('flex-col');
        for (const id of ['decide-approve', 'decide-reject']) {
          const button = at(classOf(html, id), width);
          expect(button, `${where} · ${id}`).toEqual(expect.arrayContaining(['min-h-12', 'flex-auto']));
          expect(button, `${where} · ${id}`).not.toContain('w-full');
        }
      }
    }
  });
});
