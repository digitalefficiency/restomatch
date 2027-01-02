// UI-13 · what the empty desk offers next, and when it offers nothing. That no count shows right after a decision, until
// the new one is in, is the browser's to say: e2e/UI-13.spec.ts.
import '@/lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { stripTags } from '@/test/stripTags';
import type { BranchFigures } from '../../chain/branch-figure';

// Loosely typed createElement: two @types/react majors are hoisted in the workspace (STATE.md).
const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;

const reads = vi.hoisted(() => ({
  claims: {} as Record<string, unknown>,
  branches: {} as Record<string, unknown>,
  asked: [] as Array<{ read: string; enabled: boolean }>,
}));
vi.mock('@/lib/trpc/client', () => ({
  trpc: {
    recovery: { summary: { useQuery: (_: unknown, o: { enabled: boolean }) => (reads.asked.push({ read: 'claims', enabled: o.enabled }), reads.claims) } },
    chain: {
      byBranch: {
        useQuery: (_: unknown, o: { enabled: boolean; initialData?: unknown }) => (reads.asked.push({ read: 'branches', enabled: o.enabled }), { data: o.initialData, ...reads.branches }),
      },
    },
  },
}));
vi.mock('../../chain/switch-button', () => ({
  SwitchBranchButton: ({ restaurantId, then, variant = 'secondary' }: { restaurantId: string; then: string; variant?: string }) =>
    createElement('button', { 'data-to': restaurantId, 'data-then': then, 'data-variant': variant }, 'עבדו כסניף הזה'),
}));

import { I18nProvider } from '@/lib/i18n/client';
import { NextStep, nextBranch, type NextStepData } from '../next-step';

const loaded = (count: number) => ({ data: { summary: { byStatus: { claimed: { count, agorot: count * 100 } } } }, isLoading: false, isError: false });
const LOADING = { data: undefined, isLoading: true, isError: false };
const FAILED = { data: undefined, isLoading: false, isError: true };

const branch = (id: string, toDecideCount: number, isActive = false) => ({
  status: 'ok' as const,
  restaurantId: id,
  name: `סניף ${id}`,
  isActive,
  approvals: { count: toDecideCount, blockers: 0, toDecideCount, toDecideIls: toDecideCount * 10 },
  payRun: null,
});
const chainOf = (...rows: unknown[]) => ({ rows, totals: { partial: false } }) as unknown as BranchFigures;

const USUAL = 'פערים חדשים יופיעו כאן.';
function draw(over: Partial<NextStepData> = {}, undoLive = false, locale: 'he' | 'en' = 'he') {
  const props = { send: true, toSend: null, branches: null, ...over, undoLive };
  return renderToStaticMarkup(
    h(I18nProvider, { locale }, h(NextStep, { ...props, empty: (step: React.ReactNode) => step ?? USUAL })),
  );
}
const text = (html: string) => stripTags(html.replace(/></g, '> <')).replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();

beforeEach(() => {
  reads.claims = loaded(0);
  reads.branches = {};
  reads.asked.length = 0;
});

describe('sending the requests', () => {
  it('says how many wait and leads to the stage they wait in; one request in the singular', () => {
    reads.claims = loaded(3);
    expect(text(draw())).toBe('3 בקשות זיכוי מחכות לשליחה. שלחו את הבקשות');
    expect(draw()).toContain('href="/dashboard/recovery?tab=send"');
    reads.claims = loaded(1);
    expect(text(draw())).toBe('בקשת זיכוי אחת מחכה לשליחה. שלחו את הבקשה');
    expect(text(draw({}, false, 'en'))).toBe('One credit request is waiting to be sent. Send the request');
  });

  it('filled, and only outlined while the last decision can be taken back', () => {
    reads.claims = loaded(3);
    expect(draw({}, false)).toContain('bg-primary-bold');
    expect(draw({}, true)).not.toContain('bg-primary-bold');
  });

  it('nothing to send, a failed read, or a person who may not send: the usual words', () => {
    expect(draw()).toBe(USUAL);
    reads.claims = FAILED;
    expect(draw()).toBe(USUAL);
    expect(draw({ toSend: 4 }), 'the read failed after the page came: its old number is not said again').toBe(USUAL);
    reads.claims = loaded(3);
    expect(draw({ send: false })).toBe(USUAL);
    expect(reads.asked.filter((a) => a.read === 'claims').at(-1)!.enabled, 'not even asked').toBe(false);
  });

  it('the page opened with nothing to decide: its own count, at once', () => {
    reads.claims = LOADING;
    expect(text(draw({ toSend: 4 }))).toContain('4 בקשות זיכוי');
    expect(draw({ toSend: 4 })).not.toContain('invisible');
  });

  it('while the count is read the place is held and says nothing', () => {
    reads.claims = LOADING;
    expect(draw()).toMatch(/data-testid="desk-next-step" aria-hidden="true" class="[^"]*\binvisible\b/);
  });
});

describe('the next branch', () => {
  it('the next one after this branch with gaps to decide, around the strip’s order', () => {
    expect(nextBranch(chainOf(branch('a', 2), branch('b', 0, true), branch('c', 0), branch('d', 5)))?.restaurantId).toBe('d');
    expect(nextBranch(chainOf(branch('a', 2), branch('b', 0, true), branch('c', 0)))?.restaurantId).toBe('a');
    expect(nextBranch(chainOf(branch('a', 0), branch('b', 4, true)))).toBeNull();
    expect(nextBranch(chainOf({ status: 'error', restaurantId: 'x', name: 'x', isActive: false }, branch('b', 0, true)))).toBeNull();
    expect(nextBranch(null)).toBeNull();
  });

  it('its name, its own figure in the strip’s words, and the way into it; never filled', () => {
    const html = draw({ send: false, branches: chainOf(branch('a', 0, true), branch('b', 6)) });
    expect(text(html)).toBe('סניף b 6 להחלטה · 60 ₪ עבדו כסניף הזה');
    expect(html).toContain('data-to="b" data-then="/dashboard/approvals" data-variant="secondary"');
  });

  it('both, the requests first', () => {
    reads.claims = loaded(2);
    expect(text(draw({ branches: chainOf(branch('a', 0, true), branch('b', 6)) }))).toBe('2 בקשות זיכוי מחכות לשליחה. שלחו את הבקשות סניף b 6 להחלטה · 60 ₪ עבדו כסניף הזה');
  });

  it('no branch waits, or the figures failed: nothing is offered; without a chain nothing is asked', () => {
    expect(draw({ branches: chainOf(branch('a', 0, true), branch('b', 0)) })).toBe(USUAL);
    reads.branches = { isError: true };
    expect(draw({ branches: chainOf(branch('a', 0, true), branch('b', 6)) })).toBe(USUAL);
    draw({ branches: null });
    expect(reads.asked.filter((a) => a.read === 'branches').at(-1)!.enabled).toBe(false);
  });
});
