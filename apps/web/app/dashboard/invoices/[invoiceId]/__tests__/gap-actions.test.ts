// INV-01 · gap-actions.tsx, the one component behind every place the screen acts on a gap
// (WORKPLAN S7, S8; acceptance 14: the role matrix by `canAct`, the five slots, the test ids).
import '../../../../../lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DecisionRecord, QueueRow } from '@/lib/invoices/types';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn() }),
  usePathname: () => '/dashboard/invoices/inv-1',
  useSearchParams: () => new URLSearchParams(),
}));

const { I18nProvider } = await import('@/lib/i18n/client');
const { GapActions, deskHrefOf } = await import('../gap-actions');
const { createScreen } = await import('../screen-controller');

const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;

const INVOICE = '7c1d7f0e-1a1b-4c1d-8e1f-000000000001';
const GAP = '7c1d7f0e-1a1b-4c1d-8e1f-0000000000aa';

/** A queue row with the fields gap-actions reads (the rest of the row is the desk's evidence). */
const row = (over: Partial<Pick<QueueRow, 'canAct' | 'routing' | 'waitingOn' | 'pageQuestion'>>): QueueRow =>
  ({ id: GAP, invoiceId: INVOICE, canAct: true, routing: 'owner', waitingOn: 'owner', ...over }) as unknown as QueueRow;

const decided = { gapId: GAP, result: 'credit', role: 'owner' } as unknown as DecisionRecord;

const toTop = vi.fn();
const screen = { ...createScreen({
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
}), toTop };

const render = (props: Record<string, unknown>, locale: 'he' | 'en' = 'he') =>
  renderToStaticMarkup(h(I18nProvider, { locale }, h(GapActions, { features: [], screen, ...props })));

describe('the desk address (S8)', () => {
  it('carries both parameters: the invoice and the gap', () => {
    expect(deskHrefOf({ id: GAP, invoiceId: INVOICE })).toBe(`/dashboard/approvals?invoice=${INVOICE}&sel=${GAP}`);
  });
});

describe('a role that may decide (canAct): "להחלטה" to the desk', () => {
  it('in the card: cockpit-decide, one per card, secondary unless it is the current card at a desk', () => {
    const html = render({ gap: row({ canAct: true }), decided: null, slot: 'card' });
    expect(html).toContain('data-testid="gap-actions"');
    expect(html).toContain('data-slot="card"');
    expect(html).toContain(`data-gap="${GAP}"`);
    expect(html).toContain('data-testid="cockpit-decide"');
    expect(html).toContain(`href="/dashboard/approvals?invoice=${INVOICE}&amp;sel=${GAP}"`);
    expect(html).toContain('>להחלטה<');
    expect(html).toContain('group-data-[current=true]/card:bg-primary-bold');
    expect(html).not.toContain('gap-readonly');
  });

  it('in the dock and at the dialog\'s foot: their own test ids, filled', () => {
    const dock = render({ gap: row({}), decided: null, slot: 'dock' });
    expect(dock).toContain('data-testid="cockpit-decide-dock"');
    expect(dock).toContain('bg-primary-bold');
    const dialog = render({ gap: row({}), decided: null, slot: 'dialog' });
    expect(dialog).toContain('data-testid="cockpit-decide-dialog"');
  });

  it('while a page of the invoice waits in the inbox, a quiet link to the page stands in place of "להחלטה" (S7)', () => {
    for (const slot of ['card', 'dock', 'dialog'] as const) {
      const html = render({ gap: row({ canAct: true, pageQuestion: true }), decided: null, slot });
      expect(html).toContain('data-testid="gap-page-question"');
      expect(html).toContain(`href="/dashboard/inbox/compare?invoice=${INVOICE}"`);
      expect(html).toContain('>להחלטה על העמוד<');
      // never a way to the desk on such a gap, and never filled (the note's button is the one filled)
      expect(html).not.toContain('cockpit-decide');
      expect(html).not.toContain('/dashboard/approvals');
      expect(html).not.toContain('bg-primary-bold');
    }
  });

  it('a role that may not decide keeps its sentence on such a gap (and has no dock)', () => {
    const card = render({ gap: row({ canAct: false, pageQuestion: true }), decided: null, slot: 'card' });
    expect(card).toContain('data-testid="gap-readonly"');
    expect(card).not.toContain('gap-page-question');
    expect(render({ gap: row({ canAct: false, pageQuestion: true }), decided: null, slot: 'dock' })).toBe('');
  });

  it('the link to the page in English is main\'s words', () => {
    const html = render({ gap: row({ canAct: true, pageQuestion: true }), decided: null, slot: 'card' }, 'en');
    expect(html).toContain('>Decide on the page<');
  });

  it('the owner on the manager\'s gap may decide too (the server says so with canAct)', () => {
    const html = render({ gap: row({ canAct: true, routing: 'manager', waitingOn: 'manager' }), decided: null, slot: 'card' });
    expect(html).toContain('data-testid="cockpit-decide"');
  });
});

describe('a role that may not decide: the sentence with the role\'s word', () => {
  it('the manager on the owner\'s gap reads the full sentence in the card', () => {
    const html = render({ gap: row({ canAct: false, routing: 'owner', waitingOn: 'owner' }), decided: null, slot: 'card' });
    expect(html).toContain('data-testid="gap-readonly"');
    expect(html).toContain('ההחלטה אצל הבעלים, ואין צורך בפעולה מצדכם.');
    expect(html).not.toContain('cockpit-decide');
  });

  it('the bookkeeper on the manager\'s gap reads "אצל הניהול"; the dialog\'s foot has the short form', () => {
    const card = render({ gap: row({ canAct: false, routing: 'manager', waitingOn: 'manager' }), decided: null, slot: 'card' });
    expect(card).toContain('ההחלטה אצל הניהול, ואין צורך בפעולה מצדכם.');
    const dialog = render({ gap: row({ canAct: false, routing: 'manager', waitingOn: 'manager' }), decided: null, slot: 'dialog' });
    expect(dialog).toContain('ההחלטה אצל הניהול.');
    expect(dialog).not.toContain('ואין צורך');
  });

  it('has no dock', () => {
    expect(render({ gap: row({ canAct: false }), decided: null, slot: 'dock' })).toBe('');
  });

  it('says it in English too', () => {
    const html = render({ gap: row({ canAct: false, routing: 'owner', waitingOn: 'owner' }), decided: null, slot: 'card' }, 'en');
    expect(html).toContain('The decision is with the owner, and nothing is needed from you.');
  });
});

describe('a decided gap, the bar and the message', () => {
  it('renders nothing in the card and at the dialog\'s foot (they draw the result themselves)', () => {
    expect(render({ gap: null, decided, slot: 'card' })).toBe('');
    expect(render({ gap: null, decided, slot: 'dialog' })).toBe('');
    expect(render({ gap: null, decided, slot: 'dock' })).toBe('');
  });

  it('the bar reads "לפרטי הפער" for every role in INV-01', () => {
    for (const canAct of [true, false]) {
      const html = render({ gap: row({ canAct }), decided: null, slot: 'bar' });
      expect(html).toContain('data-testid="gap-bar-button"');
      expect(html).toContain('>לפרטי הפער<');
      expect(html).not.toContain('להחלטה');
    }
    expect(render({ gap: null, decided, slot: 'bar' })).toContain('data-testid="gap-bar-button"');
  });

  it('the message slot is an empty element for INV-05 to fill', () => {
    expect(render({ gap: null, decided: null, slot: 'message' })).toBe('<div data-testid="gap-actions" data-slot="message"></div>');
  });
});
