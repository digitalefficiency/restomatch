import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatIls } from '@/lib/money';
import { leaks } from '@/lib/i18n/messages/leaks';
import { lineMathText as mathText } from '../claims/why';
import { letterLineText as lineText } from '../claims/letter-line';
import { letterView } from '../claims/letter-view';
import { lettersFromServer, type ServerLetterLine } from '../claims/letters';

/** The text as it is read: without the invisible marks that isolate a value. */
const read = (s: string | null) => s?.replace(/[\u2066-\u2069]/g, '');
const letterLineText = (...a: Parameters<typeof lineText>) => read(lineText(...a));
const lineMathText = (...a: Parameters<typeof mathText>) => read(mathText(...a));
const he = (v: number) => formatIls(v, { locale: 'he', maximumFractionDigits: 2 });
const en = (v: number) => formatIls(v, { locale: 'en', maximumFractionDigits: 2 });
const base = { poRef: null };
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
    const price = { ...base, type: 'PRICE_HIGHER', severity: 'warn', priceBasis: 'order' as const, expected: 139, actual: 149, deltaAmount: 100, amount: 100 };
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

describe('a price line says what the price was compared with', () => {
  const price = { type: 'PRICE_HIGHER', severity: 'warn', expected: 139, actual: 149, deltaAmount: 100, amount: 100 };
  const DAY = '2026-12-20T08:00:00.000Z';
  const text = (l: Partial<Parameters<typeof lineText>[0]>) => letterLineText({ ...price, ...l }, 'he');
  const end = ` = ${he(100)}`;

  it('the order, another agreed price, the usual price, or the one in our books: never an order or an agreement that is not there', () => {
    expect(text({ priceBasis: 'order' })).toBe(`בחשבונית 10 × ${he(149)} · בהזמנה ${he(139)}${end}`);
    expect(text({ priceBasis: 'agreed' })).toBe(`בחשבונית 10 × ${he(149)} · המחיר שסוכם ${he(139)}${end}`);
    expect(text({ priceBasis: 'usual' })).toBe(`בחשבונית 10 × ${he(149)} · המחיר הרגיל ב־90 הימים האחרונים ${he(139)}${end}`);
    expect(text({ priceBasis: 'ours' })).toBe(`בחשבונית 10 × ${he(149)} · המחיר שרשום אצלנו ${he(139)}${end}`);
    // Not known: the caller's neutral line.
    expect(text({ priceBasis: null })).toBeUndefined();
  });
  it('the order by the number the supplier knows, with its day when there is one; a day alone names nothing', () => {
    const ref = (l: { poRef?: string; orderDate?: string }) => text({ priceBasis: 'order', ...l })!.split(he(139))[1]!.replace(end, '');
    expect(ref({ poRef: '3F2A9B1C', orderDate: DAY })).toBe(' (הזמנה 3F2A9B1C, 20.12.2026)');
    expect(ref({ poRef: '600123' })).toBe(' (הזמנה 600123)');
    expect(ref({ orderDate: DAY })).toBe('');
    expect(ref({})).toBe('');
  });
  it('the reason above it says the same on the page; in the message the calculation itself stands under the line', () => {
    const view = (l: Partial<ServerLetterLine>) =>
      letterView(
        lettersFromServer(
          [
            {
              supplierId: 's1',
              supplierName: 'קצביית הכרם',
              supplierNameEn: null,
              beforePayment: [
                {
                  ...price,
                  claimId: 'c1',
                  discrepancyId: 'd1',
                  invoiceId: 'i1',
                  invoiceNumber: null,
                  invoiceDate: null,
                  productName: 'אנטריקוט',
                  productNameEn: null,
                  lineDescription: null,
                  lineDescriptionEn: null,
                  amountAgorot: 10000,
                  basis: 'excl',
                  priceBasis: null,
                  poRef: null,
                  orderDate: null,
                  ...l,
                },
              ],
              forCredit: [],
              claimIds: ['c1'],
            },
          ],
          [],
        ).letters[0]!,
        { restaurant: 'כפר הזיתים', signer: 'דנה', sender: {} as never, nowIso: DAY },
        'he',
      );
    for (const [line, reason] of [
      [{ priceBasis: 'order' }, 'בחשבונית מחיר גבוה מהמחיר שבהזמנה.'],
      [{ priceBasis: 'agreed' }, 'בחשבונית מחיר גבוה מהמחיר שסוכם.'],
      [{ priceBasis: 'usual' }, 'בחשבונית מחיר גבוה מהמחיר הרגיל.'],
      [{ priceBasis: 'ours' }, 'בחשבונית מחיר גבוה מהמחיר שרשום אצלנו.'],
      // Billed for what came: the invoice is not "more than arrived", more arrived than was ordered.
      [{ type: 'QTY_OVER', severity: 'block' }, 'בחשבונית כמות גדולה ממה שהתקבל בפועל.'],
      [{ type: 'QTY_OVER', severity: 'warn' }, 'התקבלה כמות גדולה מזו שהוזמנה.'],
      [{ type: 'QTY_OVER', severity: 'info' }, 'התקבלה כמות גדולה מזו שהוזמנה.'],
    ] as const) {
      const v = view({ ...line, invoiceNumber: 'HK-1' });
      const [line1] = v.sections[0]!.lines;
      expect(line1!.reason).toBe(reason);
      const words = (s: string) => read(s)!.replace(/\u200F/g, '');
      expect(words(v.message)).toContain(`\n• HK-1 · אנטריקוט\n${words(line1!.math!)}\n`);
      expect(words(line1!.math!)).toContain(` = ${words(he(100))}`);
    }
    // A number we did not read is ours to say; the day, when it is known, tells the supplier which paper.
    const dated = view({ invoiceDate: DAY });
    expect(dated.sections[0]!.lines[0]).toMatchObject({ invoiceNumber: 'חשבונית שמספרה לא נקלט אצלנו', invoiceDate: '20.12.2026' });
    expect(read(dated.message)).toContain('• חשבונית מ־20.12.2026 (המספר לא נקלט אצלנו) · אנטריקוט');
    const undated = view({});
    expect(undated.sections[0]!.lines[0]).toMatchObject({ invoiceNumber: 'חשבונית שמספרה לא נקלט אצלנו', invoiceDate: null });
    expect(read(undated.message)).toContain('• חשבונית שמספרה לא נקלט אצלנו · אנטריקוט');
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
