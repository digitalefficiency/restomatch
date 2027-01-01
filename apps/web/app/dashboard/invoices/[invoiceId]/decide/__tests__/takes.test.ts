// INV-05 · which mounts of gap-actions.tsx the decision takes (WORKPLAN S7; acceptance 4, 6 and 10).
import '@/lib/components/__tests__/reactGlobal';
import { describe, expect, it, vi } from 'vitest';
import { discrepancyType } from '@restomatch/db';
import { gapDecisionStore, gapViewOf } from '@/app/dashboard/approvals/gap-decision';
import type { GapSlot } from '../../gap-actions';
import { DECIDE_ON_INVOICE, decidesHere, takesGap } from '../takes';
import { decided, routedTo, row } from './rows';

vi.mock('@/lib/trpc/client', () => ({ trpc: {} }));

const ON = ['orderQuestions', DECIDE_ON_INVOICE];
const SLOTS: GapSlot[] = ['card', 'dock', 'dialog', 'bar', 'message'];
const GAP_SLOTS = SLOTS.filter((s) => s !== 'message');

describe('the switch-off key', () => {
  it('without it nothing is taken: not a gap, not a decided gap, not the message', () => {
    for (const features of [[], ['orderQuestions'], ['decideOnInvoiceX']]) {
      for (const slot of SLOTS) {
        expect(takesGap({ gap: row(), decided: null, slot, features }), slot).toBe(false);
        expect(takesGap({ gap: null, decided: decided(), slot, features }), slot).toBe(false);
        expect(takesGap({ gap: null, decided: null, slot, features }), slot).toBe(false);
      }
    }
  });
});

describe('a gap the viewer may decide', () => {
  it('is taken in the card, the dock, the dialog and the bar, for each role it is routed to', () => {
    for (const role of ['owner', 'manager', 'bookkeeper'] as const) {
      for (const slot of GAP_SLOTS) expect(takesGap({ gap: routedTo(role), decided: null, slot, features: ON }), `${role} ${slot}`).toBe(true);
    }
  });

  it('is INV-01\'s when the server says the viewer may not act on it (the sentence "ההחלטה אצל …")', () => {
    for (const slot of GAP_SLOTS) expect(takesGap({ gap: row({ canAct: false }), decided: null, slot, features: ON }), slot).toBe(false);
  });

  it('is INV-01\'s while a page of the invoice waits in the inbox (the link to the page, S7)', () => {
    for (const slot of GAP_SLOTS) expect(takesGap({ gap: row({ pageQuestion: true }), decided: null, slot, features: ON }), slot).toBe(false);
  });

  it('is INV-01\'s when its kind has no decision: an arrival with no order is linked to one on the desk', () => {
    const arrival = row({ type: 'UNORDERED_ARRIVAL', claimable: false, claimAgorot: 0 });
    expect(decidesHere(arrival)).toBe(false);
    for (const slot of GAP_SLOTS) expect(takesGap({ gap: arrival, decided: null, slot, features: ON }), slot).toBe(false);
  });

  it('the kinds are the desk\'s own: of every type the server writes, only the desk\'s "link" has no decision', () => {
    const types = discrepancyType.enumValues;
    expect(types.length).toBeGreaterThanOrEqual(12);
    for (const type of types) {
      for (const [claimable, claimed] of [[true, false], [false, false], [false, true]] as const) {
        const gap = row({ type, claimable, claimed });
        const kind = gapViewOf(gapDecisionStore().getServerState(), gap, 'owner').barKind;
        expect(decidesHere(gap), `${type} ${kind}`).toBe(kind !== 'link');
      }
    }
  });

  it('a duplicate, a review-only gap and a gap that already holds a claim are decided here too', () => {
    expect(decidesHere(routedTo('bookkeeper', { type: 'DUPLICATE_INVOICE' }))).toBe(true);
    expect(decidesHere(row({ type: 'PRICE_LOWER', claimable: false, claimAgorot: 0 }))).toBe(true);
    expect(decidesHere(row({ claimed: true, claimable: false, claimAgorot: 0 }))).toBe(true);
  });
});

describe('a decided gap, and a screen with no answer from the queue', () => {
  it('only the card of a decided gap is taken (the button to the next gap); its bar and dialog stay INV-01\'s', () => {
    expect(takesGap({ gap: null, decided: decided(), slot: 'card', features: ON })).toBe(true);
    for (const slot of ['dock', 'dialog', 'bar'] as const) {
      expect(takesGap({ gap: null, decided: decided(), slot, features: ON }), slot).toBe(false);
    }
  });

  it('neither a row nor a decision (the queue could not be read): INV-01\'s, in every slot of a gap', () => {
    for (const slot of GAP_SLOTS) expect(takesGap({ gap: null, decided: null, slot, features: ON }), slot).toBe(false);
  });

  it('the place of the message is taken for every role: a message of this tab may be live', () => {
    expect(takesGap({ gap: null, decided: null, slot: 'message', features: ON })).toBe(true);
  });
});
