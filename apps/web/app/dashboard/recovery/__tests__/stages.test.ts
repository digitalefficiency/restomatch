import { describe, expect, it } from 'vitest';
import { overview } from '@/lib/i18n/messages/overview';
import { basisCaption } from '../basis';
import { STAGES, checkingCount, stageAgorot, stageOf, stageTotals, sumBasis, supplierStep, waitingDays, type RecoveryStatus } from '../logic';

const NOW = '2027-01-01T10:00:00Z';
const claim = (status: RecoveryStatus, over: Partial<Parameters<typeof supplierStep>[0][number]> = {}) => ({
  status,
  amountAgorot: 1000,
  outstandingAgorot: status === 'credited' || status === 'recovered' ? 0 : 1000,
  creditedAgorot: status === 'credited' || status === 'recovered' ? 1000 : 0,
  claimedAt: '2026-12-01T10:00:00Z',
  letterSentAt: status === 'claimed' ? null : '2026-12-31T10:00:00Z',
  discrepancyType: 'PRICE_HIGHER',
  ...over,
});

describe('DS3-09 · the four stages', () => {
  it('each open request stands in exactly one stage, a closed one in none', () => {
    expect(stageOf(claim('claimed'))).toBe('send');
    expect(stageOf(claim('letter_sent'))).toBe('wait');
    expect(stageOf(claim('disputed'))).toBe('wait');
    expect(stageOf(claim('acknowledged'))).toBe('approved');
    expect(stageOf(claim('credited'))).toBe('approved');
    expect(stageOf(claim('recovered'))).toBe('returned');
    expect(stageOf(claim('written_off'))).toBeNull();
  });

  it('the stages add up to the requests they hold, to the agora', () => {
    const rows = [claim('claimed', { outstandingAgorot: 101 }), claim('claimed', { outstandingAgorot: 202 }), claim('letter_sent', { outstandingAgorot: 303 }), claim('recovered', { creditedAgorot: 404 }), claim('written_off')];
    const totals = stageTotals(rows);
    expect(totals.send).toEqual({ count: 2, agorot: 303, basis: 'excl' });
    expect(totals.wait).toEqual({ count: 1, agorot: 303, basis: 'excl' });
    expect(totals.approved).toEqual({ count: 0, agorot: 0, basis: 'excl' });
    expect(totals.returned).toEqual({ count: 1, agorot: 404, basis: 'excl' });
    expect(STAGES.reduce((s, k) => s + totals[k].count, 0)).toBe(rows.filter((r) => stageOf(r)).length);
  });

  it('a line the supplier answered "נבדוק יחד" is counted apart from those still waiting for an answer', () => {
    const rows = [claim('letter_sent'), claim('letter_sent'), claim('disputed'), claim('acknowledged')];
    expect(stageTotals(rows).wait.count - checkingCount(rows)).toBe(2);
    expect(checkingCount(rows)).toBe(1);
  });

  it('only money that came back counts as returned: a credit note is "approved"', () => {
    expect(stageTotals([claim('credited')]).returned.agorot).toBe(0);
    expect(stageAgorot(claim('credited', { creditedAgorot: 600, outstandingAgorot: 400 }))).toBe(600);
  });
});

describe('DS3-09 · a supplier has one next action', () => {
  it('a letter first, then a reminder, then confirming the money, then the credit', () => {
    expect(supplierStep([claim('credited'), claim('claimed')], NOW)).toBe('letter');
    expect(supplierStep([claim('credited'), claim('letter_sent', { letterSentAt: '2026-12-20T10:00:00Z' })], NOW)).toBe('remind');
    expect(supplierStep([claim('credited'), claim('letter_sent')], NOW)).toBe('confirm');
    expect(supplierStep([claim('letter_sent')], NOW)).toBe('credit');
    expect(supplierStep([claim('recovered'), claim('written_off')], NOW)).toBeNull();
  });
});

describe('DS3-09 · days waiting', () => {
  it('from the letter when one went out, else from the decision; never below 0', () => {
    expect(waitingDays(claim('claimed'), NOW)).toBe(31);
    expect(waitingDays(claim('letter_sent'), NOW)).toBe(1);
    expect(waitingDays(claim('letter_sent', { letterSentAt: '2027-01-02T10:00:00Z' }), NOW)).toBe(0);
    expect(waitingDays(claim('recovered'), NOW)).toBeNull();
  });
});

describe('DS3-09 · a sum says "before VAT" only when every request in it is', () => {
  const price = claim('claimed');
  const duplicate = claim('claimed', { discrepancyType: 'DUPLICATE_INVOICE' });
  const vat = claim('letter_sent', { discrepancyType: 'VAT_MISMATCH' });

  it('one duplicate invoice among the requests makes its stage mixed, and no other stage', () => {
    const totals = stageTotals([price, duplicate, claim('letter_sent')]);
    expect(totals.send).toEqual({ count: 2, agorot: 2000, basis: 'mixed' });
    expect(totals.wait.basis).toBe('excl');
  });

  it('requests of one other basis say that basis', () => {
    const totals = stageTotals([duplicate, vat]);
    expect(totals.send.basis).toBe('incl');
    expect(totals.wait.basis).toBe('vat');
  });

  it('a request that adds ₪0 to the sum does not change its basis', () => {
    expect(sumBasis([price, { ...duplicate, outstandingAgorot: 0 }], (c) => c.outstandingAgorot)).toBe('excl');
    expect(sumBasis([], () => 0)).toBe('excl');
  });

  it("a mixed sum uses the home page's own words", () => {
    for (const locale of ['he', 'en'] as const) {
      expect(basisCaption('mixed', locale)).toBe(overview[locale].needs.basisMixed);
    }
    expect(basisCaption('excl', 'he')).toBe('לפני מע״מ');
    expect(basisCaption('incl', 'he')).toBe('כולל מע״מ');
  });
});
