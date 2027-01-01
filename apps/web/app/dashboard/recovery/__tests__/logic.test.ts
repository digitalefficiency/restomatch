import { describe, expect, it } from 'vitest';
import { CAPPED_AWAY_CASES, CLAIM_ANSWER_DAYS, isAwaitingChase, isCappedAwayApi, OVERDUE_BOUNDARY_CASES, OVERDUE_BOUNDARY_NOW } from '@restomatch/api';
import {
  ANSWER_DAYS,
  CONFIRMED_MOVES,
  batchMoves,
  bySupplier,
  confirmAgorot,
  countdownOf,
  followUps,
  isAwaitingChaseWeb,
  basisOf,
  isCappedAway,
  funnelOf,
  hamiltonShekels,
  menuMoves,
  nextStep,
  type RecoveryStatus,
} from '../logic';

describe('Hamilton rounding: printed parts add up to the printed whole', () => {
  it('rounds parts so Σ round(parts) = round(Σ parts)', () => {
    // 3 × ₪0.50 = ₪1.50 → ₪2, never 1 + 1 + 1 = 3 or 0 + 0 + 0.
    expect(hamiltonShekels([50, 50, 50])).toEqual([1, 1, 0]);
    // The chain-07 case: 551.40 + 401.60 = 953 (not 551 + 402 ≠ 952).
    const parts = hamiltonShekels([55140, 40160]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(953);
  });
  it('holds for random parts', () => {
    for (let k = 0; k < 200; k++) {
      const parts = Array.from({ length: 5 }, () => Math.floor(Math.random() * 500_000));
      const sum = hamiltonShekels(parts).reduce((a, b) => a + b, 0);
      expect(sum).toBe(Math.round(parts.reduce((a, b) => a + b, 0) / 100));
    }
  });
});

describe('the recovery funnel', () => {
  it('הוחלט לבקש = חזר + זוכה + פתוח + בבירור מול הספק + נסגר בלי זיכוי, in agorot and in whole shekels', () => {
    const f = funnelOf({
      claimedAgorot: 367210,
      creditedAgorot: 191400,
      recoveredAgorot: 80000,
      outstandingAgorot: 165810,
      disputedAgorot: 12000,
      writtenOffAgorot: 10000,
    });
    expect(f.totalAgorot).toBe(367210);
    expect(f.agorot).toEqual({ returned: 80000, credited: 111400, open: 153810, disputed: 12000, writtenOff: 10000 });
    expect(Object.values(f.shekels).reduce((a, b) => a + b, 0)).toBe(f.totalShekels);
    expect(f.totalShekels).toBe(3672);
    expect(f.stages).toEqual({ claimed: 3672, credited: f.shekels.returned + f.shekels.credited, returned: f.shekels.returned });
  });
});

/**
 * The server's `next[]` per status (packages/api lifecycle.ts). The table's own
 * cases moved to packages/api/src/__tests__/recovery-transition-batch.test.ts;
 * here it is only the input the screen receives.
 */
const NEXT: Record<RecoveryStatus, RecoveryStatus[]> = {
  claimed: ['letter_sent', 'acknowledged', 'disputed', 'written_off'],
  letter_sent: ['acknowledged', 'disputed', 'written_off'],
  acknowledged: ['disputed', 'written_off'],
  credited: ['recovered', 'disputed'],
  recovered: [],
  disputed: ['letter_sent', 'acknowledged', 'written_off'],
  written_off: ['claimed'],
};

describe('row actions: never a money move on select change (chain-01)', () => {
  it('one next step per status', () => {
    expect(nextStep('claimed')).toEqual({ kind: 'move', to: 'letter_sent' });
    expect(nextStep('letter_sent')).toEqual({ kind: 'credit' });
    expect(nextStep('credited')).toEqual({ kind: 'move', to: 'recovered' });
    expect(nextStep('written_off')).toEqual({ kind: 'move', to: 'claimed' });
    expect(nextStep('recovered')).toBeNull();
  });
  it('the ⋯ menu holds the other allowed moves, never the primary twice, never a disallowed one', () => {
    for (const s of Object.keys(NEXT) as RecoveryStatus[]) {
      const menu = menuMoves(s, NEXT[s]);
      for (const to of menu) expect(NEXT[s]).toContain(to);
      const p = nextStep(s);
      if (p?.kind === 'move') expect(menu).not.toContain(p.to);
    }
  });
  it('ending a claim (write-off, money back) always needs a confirm', () => {
    expect(CONFIRMED_MOVES).toEqual(['written_off', 'recovered']);
  });
  it('a batch offers only the moves valid for EVERY selected claim', () => {
    expect(batchMoves([NEXT.claimed, NEXT.letter_sent])).toEqual(['acknowledged', 'disputed', 'written_off']);
    expect(batchMoves([NEXT.claimed, NEXT.credited])).toEqual(['disputed']);
    expect(batchMoves([])).toEqual([]);
  });
});

describe('answer countdown from the letter + a week (owner 31.10)', () => {
  const now = '2026-10-25T10:00:00.000Z';
  it('one constant with the server: ANSWER_DAYS = @restomatch/api CLAIM_ANSWER_DAYS = 7', () => {
    expect(ANSWER_DAYS).toBe(7);
    expect(ANSWER_DAYS).toBe(CLAIM_ANSWER_DAYS);
  });
  it.each(OVERDUE_BOUNDARY_CASES)('the SAME boundary cases as the server overdue rule: $letterSentAt → $overdue ($why)', (c) => {
    const cd = countdownOf({ status: 'letter_sent', letterSentAt: c.letterSentAt, claimedAt: '2026-09-01T00:00:00Z' }, OVERDUE_BOUNDARY_NOW);
    expect(cd?.tone === 'danger').toBe(c.overdue);
    const f = followUps([{ status: 'letter_sent', letterSentAt: c.letterSentAt, claimedAt: '2026-09-01T00:00:00Z', outstandingAgorot: 100 }], OVERDUE_BOUNDARY_NOW);
    expect(f.waiting.count === 1).toBe(c.overdue);
  });
  it('neutral above 3 days, warn at 3 or fewer, danger when late (after 7 days)', () => {
    expect(countdownOf({ status: 'letter_sent', letterSentAt: '2026-10-24T10:00:00.000Z', claimedAt: '2026-09-01T00:00:00Z' }, now)).toMatchObject({
      tone: 'neutral',
      daysLeft: 6,
    });
    expect(countdownOf({ status: 'letter_sent', letterSentAt: '2026-10-21T10:00:00.000Z', claimedAt: '2026-09-01T00:00:00Z' }, now)).toMatchObject({
      tone: 'warn',
      daysLeft: 3,
    });
    expect(countdownOf({ status: 'letter_sent', letterSentAt: '2026-10-18T10:00:00.000Z', claimedAt: '2026-09-01T00:00:00Z' }, now)).toMatchObject({
      tone: 'warn',
      daysLeft: 0,
    });
    expect(countdownOf({ status: 'acknowledged', letterSentAt: '2026-10-16T10:00:00.000Z', claimedAt: '2026-09-01T00:00:00Z' }, now)).toMatchObject({
      tone: 'danger',
      daysLate: 2,
    });
  });
  it.each([
    // 1.1: the row the owner saw as "79 days past the date, no reply".
    ['2026-10-14T10:00:00.000Z', '2027-01-01T08:00:00.000Z', 79],
    ['2026-12-31T10:00:00.000Z', '2027-01-01T08:00:00.000Z', 1],
    ['2027-01-01T06:00:00.000Z', '2027-01-01T08:00:00.000Z', 0],
    ['2026-12-31T22:30:00.000Z', '2027-01-01T08:00:00.000Z', 0], // already 1.1 in Israel
    ['2027-01-29T10:00:00.000Z', '2027-01-31T10:00:00.000Z', 2],
  ])('a request not sent yet (%s → %s) waits %i days to be sent: never a date for an answer, never late', (claimedAt, at, days) => {
    expect(countdownOf({ status: 'claimed', letterSentAt: null, claimedAt }, at)).toEqual({ tone: 'neutral', daysToSend: days });
  });
  it('no countdown once the supplier is not the one we wait for', () => {
    for (const s of ['credited', 'recovered', 'disputed', 'written_off'] as const) {
      expect(countdownOf({ status: s, letterSentAt: null, claimedAt: '2026-01-01T00:00:00Z' }, now)).toBeNull();
    }
  });
});

describe('follow-up queues (the banner split)', () => {
  it('never-sent claims and late sent letters are separate queues', () => {
    const q = followUps(
      [
        { status: 'claimed', outstandingAgorot: 1000, letterSentAt: null, claimedAt: '2026-09-01T00:00:00Z' },
        { status: 'letter_sent', outstandingAgorot: 2000, letterSentAt: '2026-10-01T00:00:00Z', claimedAt: '2026-09-01T00:00:00Z', supplierName: 'A' },
        { status: 'letter_sent', outstandingAgorot: 4000, letterSentAt: '2026-10-24T00:00:00Z', claimedAt: '2026-09-01T00:00:00Z', supplierName: 'B' },
        { status: 'credited', outstandingAgorot: 8000, letterSentAt: '2026-09-01T00:00:00Z', claimedAt: '2026-09-01T00:00:00Z' },
      ],
      '2026-10-25T10:00:00.000Z',
    );
    expect(q.unsent).toEqual({ count: 1, agorot: 1000 });
    expect(q.waiting).toEqual({ count: 1, agorot: 2000 });
  });
  it('AU-03: "waiting" is per claim (the 08:30 digest rule) — a fresh letter never hides older waiting claims', () => {
    const q = followUps(
      [
        // Acknowledged = answered: not in the "no reply" queue (the digest's own section) …
        { status: 'acknowledged', outstandingAgorot: 1000, letterSentAt: '2026-09-01T00:00:00Z', claimedAt: '2026-09-01T00:00:00Z', supplierName: 'A' },
        // Supplier B: one old send waits even though a fresh one went out since.
        { status: 'letter_sent', outstandingAgorot: 2000, letterSentAt: '2026-10-01T00:00:00Z', claimedAt: '2026-09-01T00:00:00Z', supplierName: 'B' },
        { status: 'letter_sent', outstandingAgorot: 3000, letterSentAt: '2026-10-24T00:00:00Z', claimedAt: '2026-09-01T00:00:00Z', supplierName: 'B' },
        { status: 'letter_sent', outstandingAgorot: 400, letterSentAt: '2026-10-01T00:00:00Z', claimedAt: '2026-09-01T00:00:00Z', supplierName: 'C' },
        // A never-claimable type is not owed — never waiting.
        { status: 'letter_sent', outstandingAgorot: 700, letterSentAt: '2026-10-01T00:00:00Z', claimedAt: '2026-09-01T00:00:00Z', discrepancyType: 'MISSING_ON_INVOICE' },
      ],
      '2026-10-25T10:00:00.000Z',
    );
    expect(q.waiting).toEqual({ count: 2, agorot: 2400 });
    // … unless a caller opts in.
    expect(
      followUps(
        [{ status: 'acknowledged', outstandingAgorot: 1000, letterSentAt: '2026-09-01T00:00:00Z', claimedAt: '2026-09-01T00:00:00Z' }],
        '2026-10-25T10:00:00.000Z',
        { chaseAcknowledged: true },
      ).waiting.count,
    ).toBe(1);
  });
  it('waiting starts after a week (owner 31.10): 6 days → not yet, 8 days → waiting', () => {
    const now = '2026-10-25T10:00:00.000Z';
    const sent = (iso: string, supplierName: string) =>
      ({ status: 'letter_sent' as const, outstandingAgorot: 1000, letterSentAt: iso, claimedAt: '2026-09-01T00:00:00Z', supplierName });
    expect(followUps([sent('2026-10-19T10:00:00.000Z', 'A')], now).waiting.count).toBe(0);
    expect(followUps([sent('2026-10-17T10:00:00.000Z', 'B')], now).waiting.count).toBe(1);
  });
});

describe('closing confirms name the right ₪', () => {
  it('"the money came back" names Σ credited (a fully credited claim is not ₪0); a write-off names Σ still owed', () => {
    const claims = [
      { creditedAgorot: 13132, outstandingAgorot: 0 },
      { creditedAgorot: 5000, outstandingAgorot: 1000 },
    ];
    expect(confirmAgorot(claims, 'recovered')).toBe(18132);
    expect(confirmAgorot(claims, 'written_off')).toBe(1000);
  });

  it('G-14 Q3 round 7: a write-off of a claim with nothing back names the stored ₪ the desk will book (even when capped away to ₪0 owed)', () => {
    expect(confirmAgorot([{ creditedAgorot: 0, outstandingAgorot: 0, amountAgorot: 800 }], 'written_off')).toBe(800);
    expect(confirmAgorot([{ creditedAgorot: 200, outstandingAgorot: 0, amountAgorot: 800 }], 'written_off')).toBe(0);
  });
});

describe('phone cards grouped by supplier', () => {
  it('groups and orders by outstanding ₪', () => {
    const g = bySupplier([
      { supplierId: 'a', supplierName: 'A', outstandingAgorot: 100 },
      { supplierId: 'b', supplierName: 'B', outstandingAgorot: 500 },
      { supplierId: 'a', supplierName: 'A', outstandingAgorot: 300 },
    ]);
    expect(g.map((x) => [x.key, x.claims.length, x.outstandingAgorot])).toEqual([
      ['b', 1, 500],
      ['a', 2, 400],
    ]);
  });
});

describe('credit form VAT preview (display only; the server converts)', () => {
  it('matches the server examples: ₪118.00 incl. at 18% → ₪100.00; half-up', async () => {
    const { previewExclAgorot } = await import('../logic');
    expect(previewExclAgorot(11_800, 'incl', 1800)).toBe(10_000);
    expect(previewExclAgorot(11_800, 'excl', 1800)).toBe(11_800);
    expect(previewExclAgorot(3, 'incl', 10_000)).toBe(2);
    expect(previewExclAgorot(59, 'incl', 1800)).toBe(50);
  });
  it('"1,250" is ₪1,250.00 and "12,50" is ₪12.50', async () => {
    const { parseIlsInput } = await import('../parseIls');
    expect(parseIlsInput('1,250')).toBe(125_000);
    expect(parseIlsInput('12,50')).toBe(1_250);
  });
});

describe('desk ranking: owed ₪ × days overdue (W2-10)', () => {
  it('ranks by Σ owed × days overdue, then owed; ₪0-owed suppliers never lead', async () => {
    const { bySupplier } = await import('../logic');
    const g = bySupplier([
      { supplierId: 'big-fresh', supplierName: 'A', outstandingAgorot: 90_000, daysOverdue: 0 },
      { supplierId: 'small-late', supplierName: 'B', outstandingAgorot: 10_000, daysOverdue: 20 },
      { supplierId: 'credited', supplierName: 'C', outstandingAgorot: 0, daysOverdue: 40 },
      { supplierId: 'mid-late', supplierName: 'D', outstandingAgorot: 30_000, daysOverdue: 3 },
    ]);
    expect(g.map((x) => x.key)).toEqual(['small-late', 'mid-late', 'big-fresh', 'credited']);
    expect(g[0]!.urgency).toBe(200_000);
  });
});

describe('period filter (acceptance 11, interim until W2-09b)', () => {
  it('month / last month / 90 days in Israel days; a claim counts if claimed, credited or recovered inside', async () => {
    const { periodWindow, inPeriod } = await import('../logic');
    const now = '2026-11-07T21:00:00.000Z'; // 23:00 on 7.11 in Israel (UTC+2)
    const month = periodWindow('month', now)!;
    const last = periodWindow('last', now)!;
    expect(periodWindow('all', now)).toBeNull();
    const c = (claimedAt: string, creditedAt: string | null = null, recoveredAt: string | null = null) => ({ claimedAt, creditedAt, recoveredAt });
    expect(inPeriod(c('2026-11-01T08:00:00Z'), month)).toBe(true);
    expect(inPeriod(c('2026-10-31T22:30:00Z'), month)).toBe(true); // 00:30 on 1.11 in Israel
    expect(inPeriod(c('2026-10-31T21:30:00Z'), month)).toBe(false); // 23:30 on 31.10 in Israel
    expect(inPeriod(c('2026-10-31T08:00:00Z'), month)).toBe(false);
    expect(inPeriod(c('2026-10-31T08:00:00Z'), last)).toBe(true);
    expect(inPeriod(c('2026-09-20T08:00:00Z', null, '2026-11-02T08:00:00Z'), month)).toBe(true);
    expect(inPeriod(c('2026-09-20T08:00:00Z'), month)).toBe(false);
    const d90 = periodWindow('d90', now)!;
    expect(d90.to - d90.from).toBe(90);
  });
});

describe('AU-03 · isAwaitingChaseWeb ≡ @restomatch/api isAwaitingChase (one predicate)', () => {
  const OLD = '2026-10-10T08:00:00.000Z';
  const cases: Array<{ why: string; c: Parameters<typeof isAwaitingChaseWeb>[0]; opts?: { chaseAcknowledged?: boolean } }> = [
    ...OVERDUE_BOUNDARY_CASES.flatMap((k) => [
      { why: `letter: ${k.why}`, c: { status: 'letter_sent', outstandingAgorot: 100, letterSentAt: k.letterSentAt, claimedAt: '2026-09-01T00:00:00Z' } },
      { why: `no letter: ${k.why}`, c: { status: 'claimed', outstandingAgorot: 100, letterSentAt: null, claimedAt: k.letterSentAt } },
    ]),
    { why: 'acknowledged on', c: { status: 'acknowledged', outstandingAgorot: 100, letterSentAt: OLD, claimedAt: OLD } },
    { why: 'acknowledged off', c: { status: 'acknowledged', outstandingAgorot: 100, letterSentAt: OLD, claimedAt: OLD }, opts: { chaseAcknowledged: false } },
    { why: 'nothing outstanding', c: { status: 'letter_sent', outstandingAgorot: 0, letterSentAt: OLD, claimedAt: OLD } },
    { why: 'credited', c: { status: 'credited', outstandingAgorot: 100, letterSentAt: OLD, claimedAt: OLD } },
    { why: 'disputed', c: { status: 'disputed', outstandingAgorot: 100, letterSentAt: OLD, claimedAt: OLD } },
    { why: 'written_off', c: { status: 'written_off', outstandingAgorot: 100, letterSentAt: OLD, claimedAt: OLD } },
    { why: 'MISSING_ON_INVOICE', c: { status: 'letter_sent', outstandingAgorot: 100, letterSentAt: OLD, claimedAt: OLD, discrepancyType: 'MISSING_ON_INVOICE' } },
    { why: 'PRICE_LOWER', c: { status: 'acknowledged', outstandingAgorot: 100, letterSentAt: OLD, claimedAt: OLD, discrepancyType: 'PRICE_LOWER' } },
    { why: 'UNORDERED_ARRIVAL', c: { status: 'claimed', outstandingAgorot: 100, letterSentAt: null, claimedAt: OLD, discrepancyType: 'UNORDERED_ARRIVAL' } },
    { why: 'PRICE_HIGHER', c: { status: 'letter_sent', outstandingAgorot: 100, letterSentAt: OLD, claimedAt: OLD, discrepancyType: 'PRICE_HIGHER' } },
  ];
  for (const k of cases) {
    it(k.why, () => {
      expect(isAwaitingChaseWeb(k.c, OVERDUE_BOUNDARY_NOW, k.opts)).toBe(isAwaitingChase(k.c, OVERDUE_BOUNDARY_NOW, k.opts));
    });
  }
  it('train-C gate 11.11: a claimed request (no letter) is never awaiting a chase, at any age, on both sides', () => {
    for (const k of OVERDUE_BOUNDARY_CASES) {
      const c = { status: 'claimed', outstandingAgorot: 100, letterSentAt: null, claimedAt: k.letterSentAt };
      expect(isAwaitingChaseWeb(c, OVERDUE_BOUNDARY_NOW), k.why).toBe(false);
      expect(isAwaitingChase(c, OVERDUE_BOUNDARY_NOW), k.why).toBe(false);
    }
  });
  it('the boundary cases give the shared expected answer', () => {
    for (const k of OVERDUE_BOUNDARY_CASES) {
      expect(isAwaitingChaseWeb({ status: 'letter_sent', outstandingAgorot: 1, letterSentAt: k.letterSentAt, claimedAt: k.letterSentAt }, OVERDUE_BOUNDARY_NOW), k.why).toBe(k.overdue);
    }
  });
});

describe('isCappedAway — the web and api twins agree (G-14 Q3 round 7)', () => {
  it.each(CAPPED_AWAY_CASES)('$why → $cappedAway', ({ claim, cappedAway }) => {
    expect(isCappedAway(claim)).toBe(cappedAway);
    expect(isCappedAwayApi(claim)).toBe(cappedAway);
  });
});

describe('basisOf — what the tracker headlines when nothing is owed (round 8)', () => {
  it('a credited capped claim headlines its ₪2 basis, not its ₪8 stored amount; no capped share → stored', () => {
    expect(basisOf({ amountAgorot: 800, cappedAgorot: 200 })).toBe(200);
    expect(basisOf({ amountAgorot: 800 })).toBe(800);
  });
});
