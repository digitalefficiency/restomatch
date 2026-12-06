import { describe, expect, it } from 'vitest';
import { carrierChoice, type CarrierOption } from '../carrier';

const page: CarrierOption = { id: 'page', role: 'page', supplier: 'תנובה', number: null, total: 600 };
const headA: CarrierOption = { id: 'headA', role: 'head', supplier: 'תנובה', number: 'A-1', total: 400 };
const headB: CarrierOption = { id: 'headB', role: 'head', supplier: 'תנובה', number: 'A-2', total: 5_000 };

describe('G-09 · the "checked together" dialog\'s carrier (round 12 #10)', () => {
  it('defaults only to an OFFERED invoice — never a head the person did not pick, even with the biggest total', () => {
    const c = carrierChoice([page, headA, headB], 'headA', null);
    expect(c.offered.map((o) => o.id)).toEqual(['page', 'headA']);
    expect(c.payable).toBe('page'); // ₪600 > ₪400; headB (₪5,000) is not offered
  });

  it('switching heads moves the offer; a pick no longer offered falls back to the default', () => {
    expect(carrierChoice([page, headA, headB], 'headB', null).payable).toBe('headB');
    expect(carrierChoice([page, headA, headB], 'headB', 'headA').payable).toBe('headB');
    expect(carrierChoice([page, headA, headB], 'headA', 'headA').payable).toBe('headA');
  });

  it('the carrier a head is already included in is offered too', () => {
    const carrier: CarrierOption = { id: 'carrier', role: 'carrier', supplier: 'תנובה', number: 'A-1', total: 1_000 };
    expect(carrierChoice([page, headA, carrier], 'headA', null).payable).toBe('carrier');
  });
});

describe('G-09 · the dialog uses the SERVER\'s coverage (round 13 #10)', () => {
  it('a pick the server marks uncovered is "short" — whatever the client\'s ₪ comparison says', () => {
    const coverage = { headA: { page: false, headA: false } };
    expect(carrierChoice([page, headA, headB], 'headA', null, coverage)).toMatchObject({ payable: 'page', short: true });
    expect(carrierChoice([page, headA, headB], 'headA', null, { headA: { page: true } }).short).toBe(false);
    // unknown coverage is never "short" on the client (the answer re-checks on the server)
    expect(carrierChoice([page, headA, headB], 'headA', null).short).toBe(false);
  });
});

describe('G-09 · a payable the server would refuse for lines short of its total (rounds 17/18)', () => {
  it('round 18 F2: the page printing the biggest total refused → nothing is proposed in its place (blocked), never a smaller invoice swallowing it', () => {
    const linesShort = { headA: { page: true, headA: false } };
    const c = carrierChoice([page, headA, headB], 'headA', null, undefined, linesShort);
    expect(c).toMatchObject({ payable: null, blocked: 'group_lines_short' });
    expect(c.totalCarrier?.id).toBe('page'); // judged before the refused one drops out
    expect(c.offered.map((o) => o.id)).toEqual(['headA']);
    // a pick of the smaller one is not taken either
    expect(carrierChoice([page, headA, headB], 'headA', 'headA', undefined, linesShort)).toMatchObject({ payable: null, blocked: 'group_lines_short' });
  });

  it('a refused SMALLER invoice just drops out of the offer; the total page stays the default', () => {
    const linesShort = { headA: { page: false, headA: true } };
    const c = carrierChoice([page, headA, headB], 'headA', 'headA', undefined, linesShort);
    expect(c).toMatchObject({ payable: 'page', blocked: null });
    expect(c.offered.map((o) => o.id)).toEqual(['page']);
  });
});
