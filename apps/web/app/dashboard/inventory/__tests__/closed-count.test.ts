import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';

// The JSX compiles to React.createElement (classic runtime in vitest).
(globalThis as unknown as { React?: typeof React }).React = React;
// Neither is drawn here: the count in progress, and the sheet that corrects a line.
vi.mock('../count/count-screen', () => ({ PriceWhy: () => null }));
vi.mock('../[countId]/count-actions', () => ({ AmendSheet: () => null }));
const { ClosedCount } = await import('../[countId]/closed-count');

type Count = inferRouterOutputs<AppRouter>['inventory']['get'];

/** A line of a closed count; only what the table reads. */
const line = (name: string, over: object) => ({
  productId: name, name, nameEn: null, storageArea: 'kitchen', unit: 'ק״ג', qty: '2', status: 'ok', flags: [],
  unitCost: '10', valueAgorot: 2000, prevQty: null, prevUnit: null, prevValueAgorot: null, ...over,
});
const html = (lines: object[]) => renderToStaticMarkup(createElement(ClosedCount, { count: { id: 'c1', countDate: '2026-12-28', showMoney: true, lines } as unknown as Count }));

describe('a closed count', () => {
  it('a line nobody counted has a dash for its value, and nothing says that something failed', () => {
    const page = html([line('עגבניות', {}), line('בצל', { qty: null, status: 'notCounted', unitCost: null, valueAgorot: null })]);
    expect(page).toContain('לא נספר');
    expect(page).not.toMatch(/לא זמין|נסו שוב/);
  });

  it('a counted line with no price still says so', () => {
    expect(html([line('מלח', { status: 'noPrice', unitCost: null, valueAgorot: null })])).toContain('אין מחיר');
  });
});
