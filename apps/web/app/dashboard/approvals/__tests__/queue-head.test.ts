// UI-13 · after the last decision no line of the queue's head still counts a decided gap: the invoices' line comes from
// the server and moves only with its next answer, so it stands only while a gap is open.
import '@/lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { stripTags } from '@/test/stripTags';
import { I18nProvider } from '@/lib/i18n/client';
import type { DeskController, QueueSummary } from '../desk-types';
import { QueueHead } from '../queue';

const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;

const INVOICES = { count: 2, totalInclVatAgorot: 404_980 };
const mine = (count: number) => ({ role: 'owner', mine: true, count, openAgorot: { excl: count * 10_000, incl: 0, vat: 0 } });
const of = (role: string, count: number) => ({ ...mine(count), role, mine: false });
function head(byRouting: unknown[], invoices: unknown = INVOICES) {
  const summary = { count: 0, blockers: 0, claimableIls: 0, byRouting, invoices } as unknown as QueueSummary;
  const html = renderToStaticMarkup(
    h(I18nProvider, { locale: 'he' }, h(QueueHead, { c: { summary } as unknown as DeskController, mode: 'desk' })),
  );
  return { html, text: stripTags(html.replace(/></g, '> <')).replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim() };
}

describe("the queue's head", () => {
  it('counts the invoices while a gap is open, with the viewer or with another role', () => {
    for (const rows of [[mine(2)], [mine(0), of('manager', 1)]]) {
      const { html, text } = head(rows);
      expect(html).toContain('data-testid="approvals-summary-invoices"');
      expect(text).toContain('2 חשבוניות עם פער פתוח');
    }
  });

  it('once the last gap is decided it says so and nothing else, also before the server counts again', () => {
    for (const rows of [[], [mine(0)], [mine(0), of('manager', 0)]]) {
      const { html, text } = head(rows);
      expect(html).not.toContain('approvals-summary-invoices');
      expect(text).toBe('אין פערים פתוחים.');
    }
  });
});
