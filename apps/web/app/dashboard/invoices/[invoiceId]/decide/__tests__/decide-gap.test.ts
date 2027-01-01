// INV-05 · the decision as the invoice screen draws it (WORKPLAN INV-05, acceptance 1, 4, 5, 6, 8, 10): the same row fed
// to the approvals desk and to this screen sends the same requests; who gets which controls; what a refusal, a page
// question and a decided gap leave; the words. Drawn through INV-01's own gap-actions.tsx, so the seam is in every case.
import '@/lib/components/__tests__/reactGlobal';
import { createElement, useState, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeskController, QueueItem } from '@/app/dashboard/approvals/desk-types';
import type { DecisionRecord, QueueRow } from '@/lib/invoices/types';
import type { GapSlot } from '../../gap-actions';
import type { Screen } from '../../screen-controller';
import { OTHER_INVOICE, decided, routedTo, row } from './rows';

interface Drawn {
  testid: string | undefined;
  chip: boolean;
  text: string;
  press: (e: { detail: number }) => void;
}
const h = vi.hoisted(() => ({
  sent: [] as Array<{ path: string; input: unknown }>,
  answer: (() => Promise.resolve({})) as (path: string) => Promise<unknown>,
  /** Every button drawn since the last `draw…`, with its own handler. */
  buttons: [] as Drawn[],
  /** Stores a static render reads as they are now (a server render reads the tab's store as empty). */
  live: new Set<unknown>(),
  role: 'owner' as string | null,
  search: '',
  pushed: [] as string[],
  Decide: null as unknown,
}));

vi.mock('react', async (importOriginal) => {
  const real = await importOriginal<typeof import('react')>();
  return {
    ...real,
    useSyncExternalStore: (subscribe: unknown, now: () => unknown, server?: () => unknown) =>
      h.live.has(subscribe) || !server ? now() : server(),
  };
});
vi.mock('@/lib/trpc/client', () => {
  const procedure = (path: string) => ({
    useMutation: () => ({
      mutateAsync: (input: unknown) => {
        h.sent.push({ path, input });
        return h.answer(path);
      },
    }),
    useQuery: () => ({ isLoading: false, isError: false, data: undefined, refetch: () => undefined }),
  });
  const read = { cancel: () => Promise.resolve(), fetch: () => new Promise(() => undefined), query: () => new Promise(() => undefined) };
  return {
    trpc: {
      useUtils: () => ({
        client: { approvals: { myQueue: read } },
        approvals: { myQueue: read, queueSummary: read, decided: read },
      }),
      approvals: Object.fromEntries(
        ['approve', 'reject', 'escalate', 'reopen', 'reopenMany', 'decideMany', 'history'].map((p) => [p, procedure(`approvals.${p}`)]),
      ),
    },
  };
});
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: (href: string) => h.pushed.push(href), replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/dashboard/invoices/inv-1',
  useParams: () => ({ invoiceId: '7c1d7f0e-1a1b-4c1d-8e1f-000000000001' }),
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock('@/lib/nav/NavProvider', () => ({ useNavViewer: () => (h.role === null ? null : { role: h.role }) }));
// index.ts takes the decision with a `require`, which the bundler answers and node cannot: here it is handed over.
vi.mock('../index', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../index')>()),
  DecideGap: (props: Record<string, unknown>) => (createElement as (t: unknown, p: unknown) => unknown)(h.Decide, props),
}));

// Every <button> a component draws, with its handler: JSX compiles to the global React.createElement here.
const g = globalThis as unknown as { React: { createElement: (...a: unknown[]) => unknown } };
const make = g.React.createElement;
const wordsOf = (node: unknown): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(wordsOf).join('');
  return wordsOf((node as { props?: { children?: unknown } } | null)?.props?.children ?? '');
};
g.React = {
  ...g.React,
  createElement: (type: unknown, props: unknown, ...children: unknown[]) => {
    const p = (props ?? {}) as Record<string, unknown>;
    if (type === 'button' && typeof p.onClick === 'function' && p.disabled !== true) {
      h.buttons.push({
        testid: p['data-testid'] as string | undefined,
        chip: 'data-reason-chip' in p,
        text: wordsOf(children),
        press: p.onClick as Drawn['press'],
      });
    }
    return make(type, props, ...children);
  },
};

const { I18nProvider } = await import('@/lib/i18n/client');
const { useDesk } = await import('@/app/dashboard/approvals/use-desk');
const { DecisionBar } = await import('@/app/dashboard/approvals/decision-bar');
const { EscalateSheet } = await import('@/app/dashboard/approvals/sheets');
const { NO_QUEUE_SUMMARY, gapDecisionStore } = await import('@/app/dashboard/approvals/gap-decision');
const { approvals } = await import('@/lib/i18n/messages/approvals');
const { createTranslator } = await import('@/lib/i18n/translate');
const { GapActions } = await import('../../gap-actions');
const { DecideGap } = await import('../decide-gap');
h.Decide = DecideGap;

type Locale = 'he' | 'en';
const el = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const draw = (node: ReactElement, locale: Locale = 'he') => {
  h.buttons = [];
  return renderToStaticMarkup(el(I18nProvider, { locale }, node));
};
const store = gapDecisionStore();
const press = (name: string, detail = 1) => {
  const found = h.buttons.filter((b) => b.testid === name || b.text === name);
  expect(found.length, `one "${name}" among ${h.buttons.map((b) => b.testid ?? b.text).join(', ')}`).toBe(1);
  found[0]!.press({ detail });
};
const settle = () => new Promise((r) => setTimeout(r, 0));

let screen: Screen;
const KEY = ['decideOnInvoice'];
/** The gaps drawn in this test, registered as a mounted view does (a static render runs no effects): the store lets go
 *  of a row no view shows. */
const views = new Map<string, () => void>();
/** One mount of the invoice screen, through INV-01's component. */
const place = (slot: GapSlot, gap: QueueRow | null, over: { decided?: DecisionRecord | null; features?: string[] } = {}, locale: Locale = 'he') => {
  if (gap && !views.has(gap.id)) views.set(gap.id, store.mount(gap.id, { current: {} }));
  return draw(el(GapActions, { gap, decided: over.decided ?? null, slot, features: over.features ?? KEY, screen }), locale);
};

/** A gap of its own for every decision, on an invoice of its own: a decided gap stays decided in the tab's store. */
let made = 0;
const own = (r: QueueRow): QueueRow => {
  made += 1;
  return { ...r, id: `gap-${made}`, invoiceId: `inv-${made}` };
};

beforeEach(() => {
  h.sent = [];
  h.answer = () => Promise.resolve({});
  h.role = 'owner';
  h.search = '';
  h.pushed = [];
  h.live = new Set([store.subscribe]);
  const quiet = () => undefined;
  screen = { closeDialog: quiet, toTop: quiet, refresh: () => Promise.resolve(), holdStep: quiet, hideDock: quiet, say: quiet };
});
afterEach(async () => {
  await settle();
  for (const leave of views.values()) leave();
  views.clear();
  const undo = store.getState().undo;
  if (undo) store.dispatch({ type: 'undo/expire', sentAt: undo.sentAt });
  await settle();
  store.lastDecisionAt = 0;
});

// ── acceptance 1 ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The approvals desk on one row: its own controller, its own bar and sheet, drawn after `first` acted on it. */
function Desk({ gap, first }: { gap: QueueItem; first?: (c: DeskController) => void }) {
  const c = useDesk({
    initial: [gap],
    initialSummary: NO_QUEUE_SUMMARY,
    initialDecided: null,
    filters: {},
    viewerRole: h.role,
    mode: 'desk',
    wide: true,
  });
  const [ready, setReady] = useState(!first);
  if (!ready) {
    first!(c);
    setReady(true);
  }
  return [
    el(DecisionBar, { key: 'bar', c, mode: 'desk', singleKeys: false, wide: true, viewerRole: h.role }),
    el(EscalateSheet, {
      key: 'sheet',
      open: c.escalateFor != null,
      t: createTranslator('he', approvals),
      busy: false,
      onClose: () => c.closeEscalate(),
      onSend: (note: string | undefined) => c.escalate(note),
    }),
  ];
}

const CAPPED = row({ deltaAmount: '150.00', claimAgorot: 11_800 });
const REVIEW = row({ type: 'QTY_SHORT', severity: 'info', claimable: false, claimAgorot: 0 });
const COPY = routedTo('bookkeeper', { type: 'DUPLICATE_INVOICE', severity: 'block', deltaAmount: '1180.00', claimAgorot: 118_000, claimBasis: 'incl' });
const CLAIMED = row({ claimed: true, claimable: false, claimAgorot: 0 });

const ROWS: Array<[string, string, QueueRow]> = [
  ["the owner's gap", 'owner', row()],
  ["the manager's gap, by the manager", 'manager', routedTo('manager')],
  ["the manager's gap, by the owner", 'owner', routedTo('manager')],
  ['a gap no rule sends to anyone, by the manager', 'manager', row({ requiredRole: null, waitingOn: 'unrouted', routing: 'manager' })],
  ['a gap passed on to the owner', 'owner', row({ resolutionStatus: 'escalated' })],
  ["a claim the invoice's total caps", 'owner', CAPPED],
  ['a ₪0 claim', 'owner', row({ claimAgorot: 0 })],
  ['a copy of an invoice, by the bookkeeper', 'bookkeeper', COPY],
  ['a gap with nothing to claim', 'owner', REVIEW],
  ['a gap whose claim is already in the request', 'owner', CLAIMED],
];

describe('the same row, the same request as on the approvals desk (acceptance 1)', () => {
  /** What the desk sends when its `button` is pressed. */
  const onDesk = async (gap: QueueRow, button: string, first?: (c: DeskController) => void) => {
    h.sent = [];
    draw(el(Desk, { gap, first }));
    press(button);
    await settle();
    return h.sent.splice(0);
  };

  describe.each(ROWS)('%s', (_name, role, given) => {
    beforeEach(() => {
      h.role = role;
    });
    const claim = given.type === 'QTY_SHORT' ? 'decide-review' : 'decide-approve';

    it.each(['card', 'dock', 'dialog'] as const)('its first button, pressed in the %s', async (slot) => {
      const gap = own(given);
      const desk = await onDesk(gap, claim);
      place(slot, gap);
      press(claim);
      await settle();
      expect(h.sent).toEqual(desk);
      expect(desk).toHaveLength(1);
      expect(desk[0]!.input).toMatchObject({ discrepancyId: gap.id });
    });

    if (claim === 'decide-approve') {
      it('every reason of "שלמו כפי שחויב"', async () => {
        draw(el(Desk, { gap: own(given), first: (c: DeskController) => c.openReasons('pointer', 'bar') }));
        const reasons = h.buttons.filter((b) => b.chip).map((b) => b.text);
        expect(reasons.length).toBeGreaterThan(1);
        for (const reason of reasons.slice(0, -1)) {
          const gap = own(given);
          const desk = await onDesk(gap, reason, (c) => c.openReasons('pointer', 'bar'));
          place('card', gap);
          press('decide-reject');
          place('card', gap); // the question stands in the card now
          expect(h.buttons.filter((b) => b.chip).map((b) => b.text)).toEqual(reasons);
          press(reason);
          await settle();
          expect(h.sent, reason).toEqual(desk);
          expect(desk).toHaveLength(1);
          store.lastDecisionAt = 0; // two decisions of one test, not a double press
        }
      });
    }
  });

  it('"אחר" with the words that were typed', async () => {
    const gap = own(row());
    // The desk's own field keeps its words in the component, so its pay() is called as its button calls it.
    let c!: DeskController;
    draw(el(Desk, { gap, first: (x: DeskController) => ((c = x), x.openReasons('pointer', 'bar')) }));
    c.pay('other', 'סוכם עם הספק', 'pointer');
    await settle();
    const desk = h.sent.splice(0);
    place('card', gap);
    press('decide-reject');
    place('card', gap);
    press('אחר');
    // The words are typed into the desk's own field, which hands them to the store.
    store.dispatch({ type: 'ask/draft', draft: { otherOpen: true, text: '  סוכם עם הספק ' } });
    const html = place('card', gap);
    expect(html).toContain('<textarea');
    press(createTranslator('he', approvals)('reasons.otherConfirm'));
    await settle();
    expect(h.sent).toEqual(desk);
    expect(desk).toEqual([{ path: 'approvals.reject', input: { discrepancyId: gap.id, reason: 'סוכם עם הספק', reasonCode: 'other' } }]);
  });

  it('the pass-on, from the desk\'s own sheet', async () => {
    h.role = 'manager';
    const gap = own(routedTo('manager'));
    const desk = await onDesk(gap, 'escalate-send', (c) => c.requestEscalate('bar'));
    place('card', gap);
    press('decide-escalate');
    expect(h.sent).toEqual([]); // never one press
    place('message', null);
    press('escalate-send');
    await settle();
    expect(h.sent).toEqual(desk);
    expect(desk).toEqual([{ path: 'approvals.escalate', input: { discrepancyId: gap.id, note: undefined } }]);
  });

  it('"בטלו"', async () => {
    const gap = own(row());
    let c!: DeskController;
    draw(el(Desk, { gap, first: (x: DeskController) => (c = x) }));
    press('decide-approve');
    await settle();
    h.sent = [];
    // The desk brings the gap back into its address, which this screen never does.
    const at = { search: '', pathname: '/dashboard/approvals', hash: '' };
    vi.stubGlobal('window', { location: at, history: { replaceState: () => undefined } });
    c.undoLast('pointer');
    await settle();
    vi.unstubAllGlobals();
    const desk = h.sent.splice(0);
    place('card', gap);
    press('decide-approve');
    await settle();
    h.sent = [];
    place('message', null);
    press('approvals-undo-button');
    await settle();
    expect(h.sent).toEqual(desk);
    expect(desk).toEqual([{ path: 'approvals.reopen', input: { discrepancyId: gap.id } }]);
  });

  it('the sum in the request is the one on the button, never the gap\'s own', async () => {
    const gap = own(CAPPED);
    const html = place('card', gap);
    expect(html).toMatch(/data-testid="decide-approve"[^>]*>.*?118\.00/);
    expect(html).not.toMatch(/data-testid="decide-approve"[^>]*>[^<]*150\.00/);
    press('decide-approve');
    await settle();
    expect(h.sent).toEqual([
      { path: 'approvals.approve', input: { discrepancyId: gap.id, expectedStatus: 'open', seenClaimAgorot: 11_800 } },
    ]);
    // The line under the buttons names it too, and the card says why the two differ, to a screen reader as well.
    expect(lines(html)[0]).toContain('118.00');
    expect(lines(html)[0]).not.toContain('150.00');
    expect(described(html)).toContain('data-testid="desk-claim-note"');
  });
});

// ── who gets what (acceptance 4, 6, 10) ──────────────────────────────────────────────────────────────────────────────

const has = (html: string, testid: string) => html.includes(`data-testid="${testid}"`);
/** What the claim's button is described by, as drawn. */
function described(html: string): string {
  const id = /data-testid="decide-approve"[^>]*aria-describedby="([^"]+)"|aria-describedby="([^"]+)"[^>]*data-testid="decide-approve"/.exec(html);
  const ref = id?.[1] ?? id?.[2];
  return ref ? html.slice(html.indexOf(`id="${ref}"`)).split('</div>')[0]! : '';
}
/** What stands between the tags. */
const textOf = (html: string) => html.split(/<[^>]*>/).join('');
/** The two lines under the pair, as text. */
const lines = (html: string) =>
  [...html.matchAll(/<li>(.*?)<\/li>/g)].map((m) => textOf(m[1]!).replaceAll('&quot;', '"').replaceAll('&#x27;', "'"));
const PAIR = ['decide-approve', 'decide-reject'];
const CONTROLS = ['decide-pair', ...PAIR, 'decide-review', 'decide-escalate', 'next-gap', 'waive-reasons'];
/** The pinned amount's button: to the decision (this package's), or to the details (INV-01's). */
const TO_DECIDE = /data-testid="gap-bar-button" aria-label="להחלטה על הפער"[^>]*>להחלטה</;
const TO_DETAILS = /data-testid="gap-bar-button" class="[^"]*">לפרטי הפער</;

describe('who decides what', () => {
  const MATRIX: Array<[viewer: string, gap: string, row: QueueRow, decides: boolean, passesOn: boolean, note: boolean]> = [
    ['owner', "the owner's", routedTo('owner'), true, false, false],
    ['owner', "the manager's", routedTo('manager'), true, false, true],
    ['owner', "the bookkeeper's", COPY, true, false, true],
    ['owner', "the manager's, where nobody is one,", routedTo('manager', { waitingOn: 'owner', routing: 'owner' }), true, false, false],
    ['owner', 'an unrouted one', row({ requiredRole: null, waitingOn: 'unrouted', routing: 'manager' }), true, false, true],
    ['manager', "the manager's", routedTo('manager'), true, true, false],
    ['manager', 'an unrouted one', row({ requiredRole: null, waitingOn: 'unrouted', routing: 'manager' }), true, true, false],
    ['manager', "the owner's", routedTo('owner', { canAct: false }), false, false, false],
    ['manager', "the bookkeeper's", { ...COPY, canAct: false }, false, false, false],
    ['bookkeeper', 'a copy', COPY, true, true, false],
    ['bookkeeper', "the manager's", routedTo('manager', { canAct: false }), false, false, false],
    ['bookkeeper', "the owner's", routedTo('owner', { canAct: false }), false, false, false],
    ['receiver', 'any', routedTo('manager', { canAct: false }), false, false, false],
    ['chef', 'any', routedTo('owner', { canAct: false }), false, false, false],
  ];

  it.each(MATRIX)('%s on %s gap', (viewer, _gap, gap, decides, passesOn, note) => {
    h.role = viewer;
    for (const slot of ['card', 'dock', 'dialog'] as const) {
      const html = place(slot, gap);
      const why = `${viewer} ${slot}`;
      for (const id of PAIR) expect(has(html, id), `${why} ${id}`).toBe(decides);
      expect(has(html, 'decide-escalate'), `${why} pass-on`).toBe(passesOn && slot === 'card');
      expect(has(html, 'gap-may-decide-too'), `${why} the owner's note`).toBe(note && slot === 'card');
      // The phone has no dock at all for a role that may not decide.
      expect(has(html, 'gap-readonly'), `${why} the sentence`).toBe(!decides && slot !== 'dock');
      // Never both: the decision and the way to the desk.
      expect(html).not.toContain('cockpit-decide');
      if (!decides && slot === 'dock') expect(html).toBe('');
      else expect(html).toContain(`data-slot="${slot}" data-gap="${gap.id}"`);
      expect(html.match(/data-testid="gap-actions"/g) ?? []).toHaveLength(html === '' ? 0 : 1);
    }
    const bar = place('bar', gap);
    expect(bar).toMatch(decides ? TO_DECIDE : TO_DETAILS);
    for (const id of CONTROLS) expect(has(bar, id)).toBe(false);
  });

  it('the owner\'s note says it in the approved words', () => {
    expect(place('card', routedTo('manager'))).toMatch(/data-testid="gap-may-decide-too"[^>]*>גם אתם רשאים להחליט</);
  });

  it('a gap with nothing to claim has no claim, and an invoice without an order is only paid as billed (acceptance 6, owner 01.01.2027)', () => {
    const review = place('card', REVIEW);
    expect(has(review, 'decide-review')).toBe(true);
    for (const id of PAIR) expect(has(review, id)).toBe(false);
    for (const slot of ['card', 'dock', 'dialog'] as const) {
      const link = place(slot, row({ type: 'UNORDERED_ARRIVAL', claimable: false, claimAgorot: 0 }));
      expect(link).not.toContain('cockpit-decide');
      expect(has(link, 'decide-reject')).toBe(true);
      for (const id of CONTROLS) if (id !== 'decide-reject' && id !== 'decide-pair') expect(has(link, id), id).toBe(false);
    }
  });

  it('a claim the supplier has answered already names no sum and has neither line: it adds nothing and stands either way', () => {
    const html = place('card', CLAIMED);
    expect(html).toMatch(/data-testid="decide-approve"[^>]*>(?:(?!<\/button>).)*אשרו · כבר בבקשת זיכוי/);
    expect(html).not.toContain('₪');
    expect(lines(html)).toEqual([]);
  });

  it('a VAT or a total that was billed below says so beside the claim, wherever the claim stands; one above says nothing', () => {
    const less = { VAT_MISMATCH: 'המע״מ בחשבונית נמוך מהשיעור.', TOTAL_MISMATCH: 'הסה״כ לפני מע״מ בחשבונית נמוך מסכום השורות.' } as const;
    for (const type of ['VAT_MISMATCH', 'TOTAL_MISMATCH'] as const) {
      const figures = { type, invoiceLineId: null, qtyBilled: null, unitPriceBilled: null, expectedValue: '180.0000' };
      for (const slot of ['card', 'dock', 'dialog'] as const) {
        const below = place(slot, row({ ...figures, actualValue: '95.5000' }));
        expect(described(below), `${type} ${slot}`).toContain(`>${less[type]}<`);
        for (const actualValue of ['1000.0000', '180.0000', null]) {
          expect(has(place(slot, row({ ...figures, actualValue })), 'claim-notes'), `${type} ${slot} ${actualValue}`).toBe(false);
        }
      }
      // Only beside a claim: not on a gap to review alone, nor for a role that may not decide.
      for (const over of [{ severity: 'info' as const, claimable: false, claimAgorot: 0 }, { canAct: false }]) {
        expect(has(place('card', row({ ...figures, actualValue: '95.5000', ...over })), 'claim-notes'), type).toBe(false);
      }
    }
    // A price below the agreed one is a kind of its own; its evidence shows both figures.
    expect(has(place('card', row({ actualValue: '500.0000' })), 'claim-notes')).toBe(false);
  });

  it('"סמנו כנבדק" says which kind of gap it closes where it stands away from its card', () => {
    for (const slot of ['card', 'dock', 'dialog'] as const) {
      expect(has(place(slot, REVIEW), 'gap-kind'), slot).toBe(slot !== 'card');
      expect(has(place(slot, row()), 'gap-kind'), slot).toBe(false);
    }
    expect(place('dock', REVIEW)).toMatch(/data-testid="gap-kind"[^>]*>חסר בכמות שהתקבלה</);
  });

  it('the owner reads what was written with a gap that was passed on, on its card', () => {
    const passed = row({ resolutionStatus: 'escalated', passedOn: { byRole: 'manager', at: new Date('2026-10-24T09:00:00.000Z'), waitedDays: 4, carried: false }, message: 'הספק מתעקש' });
    const noteOf = (over: Partial<NonNullable<QueueRow['passedOn']>> = {}) => {
      const note = place('card', { ...passed, passedOn: { ...passed.passedOn!, ...over } })
        .replace(/[\u2066-\u2069]/g, '')
        .match(/data-testid="gap-passed-on-note"[^>]*>(.*?)<\/div>/)?.[1];
      return note === undefined ? undefined : textOf(note.replaceAll('</p>', '|'));
    };
    // The card's own line says "כי הניהול העביר אחרי 4 ימים".
    expect(noteOf()).toBe('ההערה לבעלים: הספק מתעקש|');
    // It does not say who for a pass-on on the first day, or by the bookkeeper: then the note does.
    expect(noteOf({ waitedDays: 0 })).toBe('הועבר לבעלים · ניהול|ההערה לבעלים: הספק מתעקש|');
    expect(noteOf({ byRole: 'bookkeeper' })).toBe('הועבר לבעלים · הנהלת חשבונות|ההערה לבעלים: הספק מתעקש|');
    for (const slot of ['dock', 'dialog', 'bar'] as const) expect(has(place(slot, passed), 'gap-passed-on-note'), slot).toBe(false);
    expect(has(place('card', { ...passed, message: null }), 'gap-passed-on-note')).toBe(false);
    // No pass-on that is known (the desk's rule): the text may be the server's own, never drawn.
    for (const passedOn of [null, { ...passed.passedOn!, byRole: null }]) {
      expect(has(place('card', { ...passed, passedOn }), 'gap-passed-on-note')).toBe(false);
    }
    // Whoever passed it on reads INV-01's sentence, and once it is theirs again no note to somebody else.
    h.role = 'manager';
    expect(has(place('card', { ...passed, canAct: false }), 'gap-passed-on-note')).toBe(false);
    expect(has(place('card', { ...routedTo('manager'), passedOn: passed.passedOn, message: passed.message }), 'gap-passed-on-note')).toBe(false);
  });

  it('a page of the invoice that waits keeps INV-01\'s link in every place, and nothing of the decision', () => {
    for (const slot of ['card', 'dock', 'dialog', 'bar'] as const) {
      const gap = row({ pageQuestion: true });
      expect(place(slot, gap)).toBe(place(slot, gap, { features: [] }));
    }
  });

  it('with the key off every place is INV-01\'s, letter for letter (acceptance 10)', () => {
    for (const features of [[], ['orderQuestions']]) {
      for (const slot of ['card', 'dock', 'dialog', 'bar', 'message'] as const) {
        for (const props of [{ gap: slot === 'message' ? null : row(), decided: null }, { gap: null, decided: decided() }]) {
          const html = place(slot, props.gap, { decided: props.decided, features });
          for (const id of [...CONTROLS, 'gap-effects', 'gap-may-decide-too']) expect(has(html, id), `${slot} ${id}`).toBe(false);
        }
      }
      expect(place('card', row(), { features })).toContain('cockpit-decide');
      expect(place('bar', row(), { features })).toMatch(TO_DETAILS);
    }
  });

  it('a queue that could not be read leaves every place as INV-01 has it', () => {
    for (const slot of ['card', 'dock', 'dialog', 'bar'] as const) {
      expect(place(slot, null)).toBe(place(slot, null, { features: [] }));
    }
  });
});

// ── one state in every place ─────────────────────────────────────────────────────────────────────────────────────────

describe('one state in every place of the gap', () => {
  it('while it is on its way and after: no button in any place, and what it was decided as', async () => {
    let answer!: (v: unknown) => void;
    h.answer = () => new Promise((r) => (answer = r));
    const gap = own(row());
    place('dock', gap);
    const [again] = h.buttons;
    press('decide-approve');
    for (const slot of ['card', 'dock', 'dialog'] as const) {
      const html = place(slot, gap);
      for (const id of CONTROLS) expect(has(html, id), `${slot} ${id}`).toBe(false);
      expect(has(html, 'gap-result'), slot).toBe(true);
      expect(has(html, 'gap-effects'), slot).toBe(false);
    }
    expect(place('bar', gap)).toMatch(TO_DETAILS);
    // No message before the server took it.
    expect(has(place('message', null), 'approvals-undo')).toBe(false);
    answer({});
    await settle();
    expect(has(place('message', null), 'approvals-undo')).toBe(true);
    // A second press, on the button as it was drawn before: nothing more is sent.
    store.lastDecisionAt = 0;
    expect(again!.testid).toBe('decide-approve');
    again!.press({ detail: 1 });
    await settle();
    expect(h.sent).toHaveLength(1);
  });

  it('the reasons stand in the card alone, in place of the pair, the pass-on, the note and the two lines', () => {
    h.role = 'manager';
    const gap = own(routedTo('manager'));
    place('dock', gap);
    press('decide-reject');
    const card = place('card', gap);
    expect(has(card, 'waive-reasons')).toBe(true);
    for (const id of ['decide-pair', 'decide-escalate', 'gap-effects']) expect(has(card, id), id).toBe(false);
    for (const slot of ['dock', 'dialog'] as const) expect(has(place(slot, gap), 'waive-reasons'), slot).toBe(false);
    expect(place('bar', gap)).toMatch(TO_DECIDE);
    // "חזרה": the pair is back.
    place('card', gap);
    press('reasons-back');
    expect(has(place('card', gap), 'decide-pair')).toBe(true);
    expect(h.sent).toEqual([]);
  });

  /** The server's refusal, as the tRPC client throws it. */
  const conflict = (message: string, data: object = {}) => Object.assign(new Error(message), { data: { code: 'CONFLICT', ...data } });
  const refuse = async (gap: QueueRow, error: unknown) => {
    h.answer = () => Promise.reject(error);
    place('card', gap);
    press('decide-approve');
    await settle();
    return place('card', gap);
  };

  it('refused, the sum changed: the desk\'s words and the claim with the new sum (acceptance 8)', async () => {
    const gap = own(row());
    const facts = { discrepancyId: gap.id, seenAgorot: 10480, nowAgorot: 4000 };
    const html = await refuse(gap, conflict(`approvals.amountChanged:${JSON.stringify(facts)}`));
    expect(has(html, 'decide-pair')).toBe(true);
    expect(html).toMatch(/data-testid="decide-approve"[^>]*>.*?40\.00/);
    // Said once where the gap is read: on its card, and in the document's foot, which covers the card.
    for (const [slot, said] of [['card', true], ['dialog', true], ['dock', false]] as const) {
      const drawn = place(slot, gap);
      expect(drawn.includes('הסכום לבקשת הזיכוי השתנה'), slot).toBe(said);
      expect(drawn, slot).toMatch(/data-testid="decide-approve"[^>]*>.*?40\.00/);
    }
  });

  it('refused, a page of the invoice waits: its link is the one filled button, and nothing can be decided', async () => {
    const gap = own(row());
    const html = await refuse(gap, conflict('page question', { appCode: 'invoice.pageQuestionOpen' }));
    expect(has(html, 'dq-page-question')).toBe(true);
    for (const id of PAIR) expect(has(html, id), id).toBe(false);
    expect(html).not.toContain('lg:group-data-[current=true]/card:[&amp;_[data-testid=decide-approve]]:bg-primary-bold');
    expect(html).toContain('/dashboard/inbox/compare');
    // The other places of the gap: a way to the details in the bar, no decision anywhere.
    expect(place('bar', gap)).toMatch(TO_DETAILS);
    for (const id of PAIR) expect(has(place('dialog', gap), id), id).toBe(false);
    // Another gap of the same invoice keeps its pair (the server answers for each), with no second filled button.
    const beside = place('card', { ...own(row()), invoiceId: gap.invoiceId });
    expect(has(beside, 'decide-pair')).toBe(true);
    expect(beside).not.toContain(':bg-primary-bold');
  });

  it('the page was answered, and the gap that was refused for it is passed on by now: the claim beside it is filled again', async () => {
    h.role = 'manager';
    const gap = own(routedTo('manager'));
    const beside = { ...own(routedTo('manager')), invoiceId: gap.invoiceId };
    await refuse(gap, conflict('page question', { appCode: 'invoice.pageQuestionOpen' }));
    const FILLED = ':bg-primary-bold';
    expect(place('card', beside)).not.toContain(FILLED);
    h.answer = () => Promise.resolve({});
    store.lastDecisionAt = 0;
    place('card', gap);
    press('decide-escalate');
    place('message', null);
    press('escalate-send');
    await settle();
    store.dispatch({ type: 'undo/expire', sentAt: store.getState().undo!.sentAt });
    // The tab still has the refused row, marked as waiting for the page.
    expect(store.getState().items.find((r) => r.id === gap.id)?.pageQuestion).toBe(true);
    expect(place('card', beside)).toContain(FILLED);
  });

  it('refused, no answer: the note says so with "נסו שוב", which sends the same request', async () => {
    const html = await refuse(own(row()), new TypeError('Failed to fetch'));
    expect(html).toContain('role="alert"');
    expect(has(html, 'decide-pair')).toBe(true);
    const first = h.sent.splice(0);
    h.answer = () => Promise.resolve({});
    press(createTranslator('he', approvals)('card.retry'));
    await settle();
    expect(h.sent).toEqual(first);
  });

  it('someone else decided first: the desk\'s sentence, and no button', async () => {
    const gap = own(row());
    const facts = { discrepancyId: gap.id, status: 'rejected', role: 'manager', at: '2026-10-25T10:00:00.000Z', self: false };
    const html = await refuse(gap, conflict(`approvals.decided:${JSON.stringify(facts)}`));
    expect(html).toContain('כבר הוחלט');
    // Nor the desk's "הסתירו": here there is no list to hide it from.
    for (const id of [...CONTROLS, 'row-hide']) expect(has(html, id), id).toBe(false);
  });

  it('decided here, its undo over, and still open in what the screen last read: INV-01\'s way to the desk, and no empty result', async () => {
    const gap = own(row());
    place('card', gap);
    press('decide-approve');
    await settle();
    store.dispatch({ type: 'undo/expire', sentAt: store.getState().undo!.sentAt });
    for (const slot of ['dock', 'dialog'] as const) expect(place(slot, gap), slot).toBe(place(slot, gap, { features: [] }));
    // The card waits for the read it has asked for; only then does it do the same (e2e).
    const card = place('card', gap);
    for (const id of [...CONTROLS, 'gap-result', 'cockpit-decide']) expect(has(card, id), id).toBe(false);
  });
});

// ── the export's markup ──────────────────────────────────────────────────────────────────────────────────────────────

describe('what look.ts and presses.ts take for granted in the export\'s markup', () => {
  it('the two buttons stand directly in their pair', () => {
    const pair = place('dock', own(row())).match(/data-testid="decide-pair"[^>]*>(.*)<\/div>/)![1]!;
    expect(pair).toMatch(/^<button[^>]*data-testid="decide-approve"/);
    expect(pair).toMatch(/<\/button><button[^>]*data-testid="decide-reject"/);
  });

  it('the message says its words in a paragraph of its own', async () => {
    place('card', own(row()));
    press('decide-approve');
    await settle();
    expect(place('message', null)).toMatch(/data-testid="approvals-undo"(?:(?!<\/p>).)*<p[^>]*>[^<]*נוסף לבקשת הזיכוי/);
  });

  it('the pass-on sheet is a dialog inside the message\'s own place', () => {
    h.role = 'manager';
    place('card', own(routedTo('manager')));
    press('decide-escalate');
    expect(place('message', null)).toMatch(/^<div data-testid="gap-actions" data-slot="message".*<dialog(?:(?!<\/dialog>).)*data-testid="escalate-send"/);
    store.dispatch({ type: 'escalate/close' });
  });
});

// ── a decided gap ────────────────────────────────────────────────────────────────────────────────────────────────────

describe('a decided gap', () => {
  it('has no button of its own until the next gap is known, and never a control to decide again', () => {
    for (const role of ['owner', 'receiver']) {
      h.role = role;
      const html = place('card', null, { decided: decided() });
      for (const id of CONTROLS) expect(has(html, id), id).toBe(false);
    }
    for (const slot of ['dock', 'dialog', 'bar'] as const) {
      expect(place(slot, null, { decided: decided() }), slot).toBe(place(slot, null, { decided: decided(), features: [] }));
    }
  });
});

// ── the words ────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('the words, as they are read (the copy guard counts a placeholder as one word)', () => {
  const words = (s: string) => s.replace(/[‎‏⁦-⁩]/g, '').split(/[\s ·]+/).filter((w) => /[\p{L}\p{N}₪]/u.test(w));

  it.each(['he', 'en'] as const)('%s: two lines under the pair, one sentence and at most 12 words each, with the VAT basis', (locale) => {
    for (const over of [{}, { claimAgorot: 123_456_789, claimBasis: 'incl' as const }]) {
      const said = lines(place('card', row(over), {}, locale));
      expect(said).toHaveLength(2);
      for (const line of said) {
        expect(words(line).length, line).toBeLessThanOrEqual(12);
        expect(line.replace(/\d\.\d|incl\./g, '').match(/[.!?]/g), line).toHaveLength(1);
      }
      expect(said[0]).toContain(locale === 'he' ? 'מע״מ' : 'VAT');
    }
  });

  it('a ₪0 claim says nothing about a sum', () => {
    const html = place('card', row({ claimAgorot: 0 }));
    expect(lines(html)).toEqual(['תשלום כפי שחויב סוגר את הפער בלי בקשת זיכוי.']);
    expect(html).not.toMatch(/₪/);
  });

  it('a copy and a review say what they do on their own buttons', () => {
    h.role = 'bookkeeper';
    expect(has(place('card', COPY), 'gap-effects')).toBe(false);
    h.role = 'owner';
    expect(has(place('card', REVIEW), 'gap-effects')).toBe(false);
  });

  it('the invoice screen and the desk name the claim the same way', () => {
    const label = (html: string) => textOf(/data-testid="decide-approve".*?<\/button>/s.exec(html)![0].replace(/^[^>]*>/, ''));
    const gap = row({ invoiceId: OTHER_INVOICE });
    const desk = label(draw(el(Desk, { gap })));
    for (const slot of ['card', 'dock', 'dialog'] as const) expect(label(place(slot, gap)), slot).toBe(desk);
    expect(desk).toMatch(/^בקשת זיכוי · .*104\.80/);
  });
});
