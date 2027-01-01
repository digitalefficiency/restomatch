// INV-01 · the gap card's one line of with whom, how long and why: word for word as INV-00's words give it
// for the person reading (SPEC §4.5; acceptance 5), and what happened, as the section draws it (SPEC §4.8).
import '../../../../../lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { stripTags } from '@/test/stripTags';
import type { GapRole, HistoryEvent, InvoiceHistory, QueueRow } from '@/lib/invoices/types';
import { gapLine, gapOfQueueRow } from '@/lib/invoices/words';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
  usePathname: () => '/dashboard/invoices/inv-1',
  useSearchParams: () => new URLSearchParams(),
}));

const { I18nProvider } = await import('@/lib/i18n/client');
const { GapCard } = await import('../gap-card');
const { HistorySection } = await import('../history');
const { createScreen } = await import('../screen-controller');

const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const text = (html: string) => stripTags(html).replace(/ /g, ' ');

const TZ = 'Asia/Jerusalem';
const NOW = new Date('2026-12-06T10:00:00Z');

/** An open queue row with the fields the card reads (the rest of the row is the desk's evidence). */
const row = (over: Record<string, unknown> = {}): QueueRow =>
  ({
    id: 'g1',
    invoiceId: 'i1',
    canAct: true,
    routing: 'owner',
    waitingOn: 'owner',
    type: 'PRICE_HIGHER',
    severity: 'block',
    createdAt: new Date('2026-11-30T08:00:00Z'),
    passedOn: null,
    reason: { ruleId: 'severity-block', kind: 'price_rise', blockPricePercent: 0.1, bandAgorot: null },
    productName: 'עגבניות שרי',
    lineDescription: null,
    orderedUnit: 'ק״ג',
    pageQuestion: false,
    ...over,
  }) as unknown as QueueRow;

const screen = createScreen({
  closeDialog: () => {},
  scrollDataTop: () => {},
  currentCard: () => null,
  focus: () => {},
  read: async () => null,
  draw: () => {},
  setFailed: () => {},
  setStepHeld: () => {},
  setDockHidden: () => {},
  announce: () => {},
});

const lineOnCard = (r: QueueRow, viewer: GapRole) => {
  const html = renderToStaticMarkup(
    h(
      I18nProvider,
      { locale: 'he' },
      h(GapCard, {
        card: { id: r.id, row: r, decision: null, finding: null, line: null },
        viewer,
        current: true,
        locale: 'he',
        now: NOW,
        timeZone: TZ,
        showMoney: true,
        features: [],
        screen,
      }),
    ),
  );
  const m = /<p data-testid="gap-line"[^>]*>([\s\S]*?)<\/p>/.exec(html);
  return m ? text(m[1]!) : null;
};

describe('the gap line on the card', () => {
  it.each(['owner', 'manager', 'bookkeeper'] as const)("is word for word INV-00's line for the %s reading it", (viewer) => {
    const r = row();
    expect(lineOnCard(r, viewer)).toBe(text(gapLine(gapOfQueueRow(r, viewer), NOW, 'he', TZ)));
  });

  it("says the gap is with the reader when it is theirs, and names the role when it is another's", () => {
    expect(lineOnCard(row(), 'owner')).toMatch(/^אצלכם /);
    expect(lineOnCard(row(), 'manager')).not.toMatch(/^אצלכם /);
    expect(lineOnCard(row({ waitingOn: 'manager', routing: 'manager' }), 'manager')).toMatch(/^אצלכם /);
  });

  it('counts the days to the moment it is given', () => {
    const r = row();
    const later = new Date('2026-12-08T10:00:00Z');
    const html = renderToStaticMarkup(
      h(
        I18nProvider,
        { locale: 'he' },
        h(GapCard, {
          card: { id: r.id, row: r, decision: null, finding: null, line: null },
          viewer: 'owner',
          current: false,
          locale: 'he',
          now: later,
          timeZone: TZ,
          showMoney: true,
          features: [],
          screen,
        }),
      ),
    );
    expect(text(html)).toContain(text(gapLine(gapOfQueueRow(r, 'owner'), later, 'he', TZ)));
  });
});

describe('what happened, as the section draws it', () => {
  const at = (iso: string) => new Date(iso);
  const events = [
    { kind: 'decided', at: at('2026-12-06T08:30:00Z'), gapId: 'g1', by: 'owner', byYou: true, decision: { gapId: 'g1', result: 'credit', role: 'owner', inPlaceOf: null, at: at('2026-12-06T08:30:00Z'), amountAgorot: 3870, basis: 'excl', reasonCode: null, reasonText: null } },
    { kind: 'routed', at: at('2026-12-05T08:00:00Z'), gapId: 'g1', by: 'system', byYou: false, role: 'owner', reason: { kind: 'billed_over_received' } },
    { kind: 'goods_received', at: at('2026-12-04T06:00:00Z'), gapId: null, by: 'receiver', byYou: false, counted: true },
    { kind: 'order_sent', at: at('2026-12-01T06:00:00Z'), gapId: null, by: null, byYou: false },
  ] as unknown as HistoryEvent[];
  const html = renderToStaticMarkup(
    h(I18nProvider, { locale: 'he' }, h(HistorySection, { history: { events, rematched: false } as unknown as InvoiceHistory, failed: false, locale: 'he', timeZone: TZ })),
  );
  const lis = [...html.matchAll(/<li[^>]*data-testid="invoice-history-item"[^>]*>([\s\S]*?)<\/li>/g)].map((m) => m[1]!);
  const items = lis.map(text);
  /** The role beside an act (its own small element), or null when none is drawn. */
  const roles = lis.map((li) => {
    const m = /<small[^>]*>([\s\S]*?)<\/small>/.exec(li);
    return m ? text(m[1]!) : null;
  });

  it('in the order the server sends, newest first', () => {
    expect(items).toHaveLength(4);
    expect(items[0]).toContain('06.12.2026');
    expect(items[1]).toContain('05.12.2026');
    expect(items[2]).toContain('04.12.2026');
    expect(items[3]).toContain('01.12.2026');
  });

  it('a role beside each act the product records one for, "it was you" as a flag, never a name', () => {
    expect(roles).toEqual([' · בעלים (אתם)', ' · המערכת', ' · קבלת סחורה', null]);
    expect(items.join(' ')).not.toContain('@');
  });
});
