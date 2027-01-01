import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatIls } from '@/lib/money';
import { leaks } from '@/lib/i18n/messages/leaks';
import { lineMathText as mathText } from '../claims/why';
import { letterLineText as lineText } from '../claims/letter-line';

/** The text as it is read: without the invisible marks that isolate a value. */
const read = (s: string | null) => s?.replace(/[\u2066-\u2069]/g, '');
const letterLineText = (...a: Parameters<typeof lineText>) => read(lineText(...a));
const lineMathText = (...a: Parameters<typeof mathText>) => read(mathText(...a));
const he = (v: number) => formatIls(v, { locale: 'he', maximumFractionDigits: 2 });
const en = (v: number) => formatIls(v, { locale: 'en', maximumFractionDigits: 2 });
const base = { invoiceDate: null, poRef: null };
const billed = { ...base, type: 'QTY_OVER', severity: 'block', expected: 7, actual: 9, deltaAmount: 119.8, amount: 119.8 };
const arrived = { ...base, type: 'QTY_OVER', severity: 'warn', expected: 10, actual: 14, deltaAmount: 200, amount: 200 };

describe('a letter line a supplier can check', () => {
  it('the × has the number of units before it, and the line gives the sum', () => {
    expect(letterLineText(billed, 'he')).toBe(`בחשבונית 9 · התקבלו 7 · 2 × ${he(59.9)} = ${he(119.8)}`);
    expect(letterLineText(billed, 'en')).toBe(`Invoice 9 · received 7 · 2 × ${en(59.9)} = ${en(119.8)}`);
    expect(letterLineText(arrived, 'he')).toBe(`בהזמנה 10 · התקבלו 14 · 4 × ${he(50)} = ${he(200)}`);
    expect(lineMathText(billed, 'he')).toBe(`בחשבונית 9 · התקבלו 7 · 2 × ${he(59.9)}`);
    expect(lineMathText(arrived, 'he')).toBe(`הוזמנו 10 · התקבלו 14 · 4 × ${he(50)}`);
    expect(lineMathText(arrived, 'en')).toBe(`Ordered 10 · received 14 · 4 × ${en(50)}`);
  });
  it('a difference of weights is not shown with a float tail', () => {
    const l = { ...billed, expected: 7.1, actual: 7.4, deltaAmount: 30, amount: 30 };
    expect(letterLineText(l, 'he')).toContain(`0.3 × ${he(100)} = ${he(30)}`);
  });
  it('no "=" where the numbers on the line do not give the sum', () => {
    // A capped request: 2 × 59.90 is 119.80, and 80.00 is asked.
    expect(letterLineText({ ...billed, amount: 80 }, 'he')).toBe(`בחשבונית 9 · התקבלו 7 · 2 × ${he(59.9)}`);
    // A price that had to be rounded: 3 × 33.33 is 99.99, not 100.
    expect(letterLineText({ ...billed, expected: 6, deltaAmount: 100, amount: 100 }, 'he')).not.toContain('=');
    const price = { ...base, type: 'PRICE_HIGHER', severity: 'warn', expected: 139, actual: 149, deltaAmount: 100, amount: 100 };
    expect(letterLineText(price, 'he')).toContain(`= ${he(100)}`);
    expect(letterLineText({ ...price, amount: 60 }, 'he')).not.toContain('=');
    // Units with no price beside them give no sum.
    expect(letterLineText({ ...base, type: 'UNORDERED_ITEM', expected: null, actual: 3, deltaAmount: 45, amount: 45 }, 'he')).not.toContain('=');
  });
  it('the VAT and the total lines keep "=" only when their two sides differ by the sum', () => {
    const vat = { ...base, type: 'VAT_MISMATCH', expected: 180, actual: 192.66, deltaAmount: 12.66, amount: 12.66 };
    expect(letterLineText(vat, 'he')).toContain(`= ${he(12.66)}`);
    expect(letterLineText({ ...vat, amount: 10 }, 'he')).not.toContain('=');
  });
});

describe('the words around the lines', () => {
  it('no space is put before text that opens with a full stop', () => {
    // DS3-09: one document draws the letter on its own page and beside the credits table.
    const page = readFileSync(join(__dirname, '../claims/letter-document.tsx'), 'utf8');
    for (const m of [leaks.he, leaks.en]) expect(m.claims.introReplyBy).toMatch(/^\. /);
    expect(page).toMatch(/letter\.totalText\}<\/bdi>\s*\{t\('claims\.introReplyBy'/);
  });
  it('letters hold every month, so an empty page does not speak of this one', () => {
    expect(leaks.he.claims.empty).toBe('אין כרגע שורות לבקשת זיכוי.');
    expect(leaks.en.claims.empty).not.toMatch(/month/);
  });
});
