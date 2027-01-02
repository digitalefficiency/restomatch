import { describe, expect, it } from 'vitest';
import { invoices } from '@/lib/i18n/messages/invoices';
import { lookup, type MessageTree } from '@/lib/i18n/translate';
import { ddmmyyyy, ddmmyyyyHHmm, drawnState, severityDot, stateKey, stateLook, type StateLook } from '../state';
import type { GapSeverity, InvoiceState } from '../types';

/**
 * INV-00 slice 4 · how an invoice's state is drawn (SPEC §2.3): a dot or an icon and a word,
 * colour only when money waits for a person; and the dates in dd.MM.yyyy on the restaurant's
 * calendar.
 */

/** The ten canonical states (#190 added `included`); the compile-time check below fails on an eleventh. */
const STATES = [
  'in_ocr',
  'awaiting_count',
  'awaiting_link',
  'clean',
  'flagged_open',
  'claim_open',
  'held_duplicate',
  'approved',
  'paid',
  'included',
] as const satisfies readonly InvoiceState[];
type MissingState = Exclude<InvoiceState, (typeof STATES)[number]>;
const statesComplete: MissingState extends never ? true : never = true;

const TZ = 'Asia/Jerusalem';

describe('the state’s look', () => {
  it('the list covers the contract’s ten states', () => {
    expect(statesComplete).toBe(true);
    expect(new Set(STATES).size).toBe(10);
  });

  const LOOK: Record<InvoiceState, StateLook> = {
    in_ocr: { tone: 'wait', pill: true, icon: 'clock' },
    awaiting_count: { tone: 'wait', pill: true, icon: 'clock' },
    awaiting_link: { tone: 'wait', pill: true, icon: 'clock' },
    clean: { tone: 'quiet', pill: false, icon: null },
    flagged_open: { tone: 'warn', pill: true, icon: null },
    claim_open: { tone: 'credit', pill: true, icon: 'credit' },
    held_duplicate: { tone: 'block', pill: true, icon: null },
    approved: { tone: 'quiet', pill: false, icon: null },
    paid: { tone: 'quiet', pill: false, icon: null },
    // G-09: a page counted at its carrier waits for nobody — calm, as main's register draws it.
    included: { tone: 'quiet', pill: false, icon: null },
  };
  for (const state of STATES) {
    it(`${state}`, () => {
      // Only "פער פתוח" reads the gaps' level; every other state draws the same whatever it is.
      for (const worst of ['warn', 'info', null] as const) expect(stateLook(state, worst)).toEqual(LOOK[state]);
      if (state !== 'flagged_open') expect(stateLook(state, 'block')).toEqual(LOOK[state]);
    });
  }

  it('"פער פתוח" is red when one of its gaps blocks payment, amber when all are warnings', () => {
    expect(stateLook('flagged_open', 'block')).toEqual({ tone: 'block', pill: true, icon: null });
    expect(stateLook('flagged_open', 'warn')).toEqual({ tone: 'warn', pill: true, icon: null });
  });

  it('pending is never a warning, a credit is never green, and the calm states are a quiet word', () => {
    for (const s of ['in_ocr', 'awaiting_count', 'awaiting_link'] as const) expect(stateLook(s, 'block').tone).toBe('wait');
    expect(stateLook('claim_open', 'block').tone).toBe('credit');
    for (const s of ['clean', 'approved', 'paid'] as const) expect(stateLook(s, null).pill).toBe(false);
  });

  it('a look is a fresh object (a screen may not change another’s)', () => {
    const a = stateLook('clean', null);
    a.tone = 'block';
    expect(stateLook('clean', null).tone).toBe('quiet');
  });

  it('every state has its frozen word in both languages', () => {
    for (const state of STATES) {
      expect(stateKey(state)).toBe(`state.${state}`);
      expect(lookup(invoices.he as MessageTree, stateKey(state)), state).toBeTruthy();
      expect(lookup(invoices.en as MessageTree, stateKey(state)), state).toBeTruthy();
    }
    expect(lookup(invoices.he as MessageTree, stateKey('held_duplicate'))).toBe('כפולה אפשרית');
  });
});

describe('the dot', () => {
  it.each([
    ['block', {}, 'block'],
    ['warn', {}, 'warn'],
    // An open gap at the level "מידע" still waits for a person: amber, there is no third colour.
    ['info', {}, 'warn'],
    [null, {}, null],
    ['block', { decided: true }, 'done'],
    [null, { decided: true }, 'done'],
    ['block', { waits: true }, null],
    ['warn', { waits: true }, null],
    ['block', { decided: true, waits: true }, 'done'],
  ] as const satisfies ReadonlyArray<readonly [GapSeverity | null, { decided?: boolean; waits?: boolean }, string | null]>)(
    '%s %o → %s',
    (worst, opts, dot) => {
      expect(severityDot(worst, opts)).toBe(dot);
    },
  );

  it('no options: the gap’s own colour', () => {
    expect(severityDot('block')).toBe('block');
    expect(severityDot(null)).toBeNull();
  });
});

describe('dates on the restaurant’s calendar', () => {
  it('dd.MM.yyyy in both languages; nothing for no date', () => {
    expect(ddmmyyyy(new Date('2026-10-15T04:50:00Z'), 'he', TZ)).toBe('15.10.2026');
    expect(ddmmyyyy(new Date('2026-10-15T04:50:00Z'), 'en', TZ)).toBe('15.10.2026');
    expect(ddmmyyyy('2026-10-15T04:50:00Z', 'en', TZ)).toBe('15.10.2026');
    for (const v of [null, undefined, ''] as const) {
      expect(ddmmyyyy(v, 'he', TZ)).toBe('');
      expect(ddmmyyyyHHmm(v, 'he', TZ)).toBe('');
    }
  });

  it('dd.MM.yyyy · HH:mm on the restaurant’s clock', () => {
    expect(ddmmyyyyHHmm(new Date('2026-10-15T04:50:00Z'), 'he', TZ)).toBe('15.10.2026 · 07:50');
    expect(ddmmyyyyHHmm(new Date('2026-10-25T11:32:00Z'), 'en', TZ)).toBe('25.10.2026 · 13:32');
    expect(ddmmyyyyHHmm('2026-10-21T08:50:00Z', 'en', TZ)).toBe('21.10.2026 · 11:50');
    expect(ddmmyyyyHHmm(new Date('2026-10-25T22:05:00Z'), 'he', TZ)).toBe('26.10.2026 · 00:05');
  });

  it('the zone passed in is the one used: an hour after midnight in Israel is the day before in UTC', () => {
    const at = new Date('2026-10-24T21:30:00Z');
    expect(ddmmyyyy(at, 'he', TZ)).toBe('25.10.2026');
    expect(ddmmyyyy(at, 'he', 'UTC')).toBe('24.10.2026');
    expect(ddmmyyyyHHmm(at, 'en', TZ)).toBe('25.10.2026 · 00:30');
    expect(ddmmyyyyHHmm(at, 'en', 'UTC')).toBe('24.10.2026 · 21:30');
  });

  it('across the end of summer time: 01:30 happens twice on 25.10.2026', () => {
    expect(ddmmyyyyHHmm(new Date('2026-10-24T22:30:00Z'), 'he', TZ)).toBe('25.10.2026 · 01:30'); // summer time, UTC+3
    expect(ddmmyyyyHHmm(new Date('2026-10-24T23:30:00Z'), 'he', TZ)).toBe('25.10.2026 · 01:30'); // winter time, UTC+2
    expect(ddmmyyyyHHmm(new Date('2026-10-25T21:59:00Z'), 'he', TZ)).toBe('25.10.2026 · 23:59');
  });
});

describe('drawnState: a paper ruled a copy is settled, not a question (AU-10)', () => {
  it('a confirmed copy is a quiet word; a possible duplicate keeps its red pill', () => {
    expect(drawnState('held_duplicate', null, true)).toEqual({ key: 'markedCopy', look: { tone: 'quiet', pill: false, icon: null } });
    expect(drawnState('held_duplicate', null, false)).toEqual({ key: 'state.held_duplicate', look: stateLook('held_duplicate', null) });
    expect(drawnState('paid', null, true).key).toBe('state.paid');
  });
});

describe("drawnState: a supplier's credit note waits for its recording, not for an order", () => {
  it('waiting is grey with a clock, recorded is a quiet word', () => {
    expect(drawnState('awaiting_link', null, false, 'waiting')).toEqual({ key: 'creditWaiting', look: { tone: 'wait', pill: true, icon: 'clock' } });
    expect(drawnState('included', null, false, 'recorded')).toEqual({ key: 'creditRecorded', look: { tone: 'quiet', pill: false, icon: null } });
    expect(drawnState('held_duplicate', null, false, 'waiting').key).toBe('state.held_duplicate');
    expect(drawnState('awaiting_link', null).key).toBe('state.awaiting_link');
  });
});
