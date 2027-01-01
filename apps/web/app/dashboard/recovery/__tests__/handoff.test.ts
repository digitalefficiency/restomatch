import { describe, expect, it } from 'vitest';
import { takeBackable, typedPhone, whatsappHref } from '../handoff';

const NOW = '2027-01-01T10:00:00.000Z';
const LATER = '2027-01-01T10:08:00.000Z';
const claim = (o: Partial<Parameters<typeof takeBackable>[0][number]> = {}) => ({
  id: 'c1',
  status: 'letter_sent',
  supplierId: 's1',
  letterId: 'l1',
  letterChannel: 'whatsapp' as const,
  takeBackUntil: LATER,
  ...o,
});

describe('the number a person types beside the letter', () => {
  it.each([
    ['050-123-4567', '972501234567'],
    ['03 123 4567', '97231234567'],
    ['+972 50 123 4567', '972501234567'],
    ['972501234567', '972501234567'],
    ['+44 20 7946 0958', '442079460958'],
    ['00442079460958', '442079460958'],
  ])('%s opens %s', (raw, want) => expect(typedPhone(raw)).toBe(want));
  it.each(['', 'לא יודעים', '12345', '050123', '05012345678901', '501234567', '0501234567x'])('%s opens nobody', (raw) =>
    expect(typedPhone(raw)).toBeNull(),
  );
  it('with no number the phone asks whom to send to', () => {
    expect(whatsappHref(null, 'א ב')).toBe('https://wa.me/?text=%D7%90%20%D7%91');
    expect(whatsappHref('972501234567', 'a&b')).toBe('https://wa.me/972501234567?text=a%26b');
  });
});

describe('the letters that can still go back', () => {
  const back = (claims: ReturnType<typeof claim>[]) => takeBackable(claims, (id) => `name ${id}`, NOW);
  it('one notice for a letter, with all its requests', () => {
    expect(back([claim(), claim({ id: 'c2' })])).toEqual([
      { letterId: 'l1', supplierId: 's1', supplier: 'name s1', channel: 'whatsapp', claimIds: ['c1', 'c2'], takeBackUntil: LATER },
    ]);
  });
  it('the newest first', () => {
    const two = back([claim(), claim({ id: 'c2', letterId: 'l2', supplierId: 's2', takeBackUntil: '2027-01-01T10:09:00.000Z' })]);
    expect(two.map((l) => l.letterId)).toEqual(['l2', 'l1']);
  });
  it('a letter goes back whole: one answered line, in any order, and there is no way back', () => {
    expect(back([claim(), claim({ id: 'c2', status: 'acknowledged', takeBackUntil: null })])).toEqual([]);
    expect(back([claim({ id: 'c2', status: 'acknowledged', takeBackUntil: null }), claim()])).toEqual([]);
  });
  it('not after its time, and not for a request that no letter carries', () => {
    expect(back([claim({ takeBackUntil: NOW })])).toEqual([]);
    expect(back([claim({ letterId: null })])).toEqual([]);
  });
});
