import { describe, expect, it } from 'vitest';
import { deliveryNoteNumberIn, deliveryNoteNumbersIn } from '../match/receiptTruth';

describe('deliveryNoteNumbersIn: every note a line names', () => {
  it.each<[string, string[]]>([
    ['ת.מ. 9001', ['9001']],
    ['עגבניה ת״מ 009001', ['9001']],
    ['DN #9001', ['9001']],
    ['תעודה 9077', ['9077']],
    ['תעודה: 9077', ['9077']],
    ['תעודת משלוח מס׳ 9077', ['9077']],
    ["ת. משלוח מס' 9077", ['9077']],
    ['לפי תעודות 9001, 9002 ו-9003', ['9001', '9002', '9003']],
    ['ת.מ. 9001/9077', ['9001', '9077']],
    ['ת.מ. 9001/2', ['9001', '9002']],
    ['ת.מ. 9001, ת.מ. 9077', ['9001', '9077']],
    ['ת.מ. 9001 ועוד ת.מ. 9077', ['9001', '9077']],
    ['ת.מ. 9001-9003', ['9001', '9003']],
    ['ת.מ. A-77', ['A77']],
    // Quantities, prices and dates are not notes.
    ['ת.מ. 9001, 12 ק"ג', ['9001']],
    ['ת.מ. 9001 - 10 kg', ['9001']],
    ['ת.מ. 9001, 5.50', ['9001']],
    ['ת.מ. 9001, 05/10/2026', ['9001']],
    ['ת.מ. 9001 5.10.2026', ['9001']],
    ['ת.מ. 9001 - 05/10', ['9001']],
    ['ת.מ. 9001 05/10', ['9001']],
    ['ת.מ. 9001, 5.10', ['9001']],
    ['ת.מ. 9001 (05/10), 9002 (06/10)', ['9001', '9002']],
    ['משלוח 9077', ['9077']],
    ['תע׳ 9077', ['9077']],
    ["תע' 9077", ['9077']],
    ['Delivery No. 9077', ['9077']],
    ['D.N. 9077', ['9077']],
    ['דמי משלוח 150', []],
    ['משלוח 50 ₪', []],
    ['משלוח 1 יח׳', []],
    ['Delivery 3 kg', []],
    ['תמר מג׳הול 5 ק"ג', []],
    ['תעודת כשרות 123', []],
    ['חלב 3% 24 ליטר', []],
    ['', []],
  ])('%s', (text, numbers) => {
    expect(deliveryNoteNumbersIn(text).numbers).toEqual(numbers);
    // Never less than today's reader finds.
    const one = deliveryNoteNumberIn(text);
    if (one) expect(numbers).toContain(one);
  });

  it('a range, written in full or short', () => {
    expect(deliveryNoteNumbersIn('ת.מ. 8999-9003').ranges).toEqual([[8999, 9003]]);
    expect(deliveryNoteNumbersIn('תעודות 9001 עד 9005').ranges).toEqual([[9001, 9005]]);
    expect(deliveryNoteNumbersIn('ת.מ. 9001-3').ranges).toEqual([[9001, 9003]]);
    expect(deliveryNoteNumbersIn('ת.מ. 9001, 9003').ranges).toEqual([]);
    expect(deliveryNoteNumbersIn('ת.מ. 9001 - 05/10').ranges).toEqual([]);
  });

  it('a long line of digits is read in no time', () => {
    const t = performance.now();
    deliveryNoteNumbersIn(`ת.מ. ${'9001, '.repeat(5000)}x`);
    deliveryNoteNumbersIn(`ת.מ. ${'1'.repeat(20000)}`);
    for (const word of ['תעודה', 'ת.מ.', 'משלוח', 'delivery', 'D.N.']) deliveryNoteNumbersIn(`${word}${' '.repeat(3200)}x`);
    expect(deliveryNoteNumbersIn(`תעודה${' '.repeat(3200)}9077`).numbers).toEqual(['9077']);
    expect(performance.now() - t).toBeLessThan(200);
  });

  it('a text that is cut is not cut inside a number', () => {
    const { numbers } = deliveryNoteNumbersIn(`ת.מ. ${Array.from({ length: 90 }, (_, i) => 9001 + i).join(', ')}`);
    expect(numbers.length).toBeGreaterThan(40);
    expect(numbers.every((n) => /^9\d{3}$/.test(n))).toBe(true);
  });
});
