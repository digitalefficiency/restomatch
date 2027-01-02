import { describe, expect, it } from 'vitest';
import { letterFacts } from '@restomatch/api';
import { formatDate } from '@/lib/i18n/format';
import { leaks } from '@/lib/i18n/messages/leaks';
import { createTranslator } from '@/lib/i18n/translate';
import { formatIls } from '@/lib/money';
import { formLines } from '@/app/s/c/[token]/lines';
import { mailHref, whatsappHref } from '../../recovery/handoff';
import { letterView, type LetterView } from '../claims/letter-view';
import { lettersFromServer, type ServerLetterLine } from '../claims/letters';

/**
 * Improvement 9 of 02.01.2027: the message says how each sum was reached, as the printed letter does, and the
 * page the supplier opens says it too. Three places, one calculation; and a link that opened before still opens.
 */

type Locale = 'he' | 'en';
const LOCALES: Locale[] = ['he', 'en'];
const ORDER_DAY = '2026-12-13T08:00:00.000Z';
const EN_DAY = formatDate(ORDER_DAY, 'en');
const URL_ = `https://app.restomatch.example/s/c/c2.${'A'.repeat(70)}.${'B'.repeat(43)}`;

const line = (over: Partial<ServerLetterLine>): ServerLetterLine => ({
  claimId: 'c1',
  discrepancyId: 'd1',
  invoiceId: 'i1',
  invoiceNumber: 'HK-24107',
  invoiceDate: '2026-12-14T08:00:00.000Z',
  type: 'PRICE_HIGHER',
  severity: 'warn',
  productName: 'אנטריקוט',
  productNameEn: 'Entrecote',
  lineDescription: null,
  lineDescriptionEn: null,
  amountAgorot: 5352,
  basis: 'excl',
  expected: 138.31,
  actual: 145,
  deltaAmount: 53.52,
  priceBasis: 'ours',
  poRef: null,
  orderDate: null,
  ...over,
});
const order = { poRef: '7756D55F', orderDate: ORDER_DAY };

/** Every kind of gap the letter knows, as the engine leaves it. */
const KINDS: Record<string, { line: ServerLetterLine; he: string; en: string; sum: boolean }> = {
  'a price against the order': {
    line: line({ priceBasis: 'order', ...order }),
    he: 'בחשבונית 8 × 145.00 ₪ · בהזמנה 138.31 ₪ (הזמנה 7756D55F, 13.12.2026) = 53.52 ₪',
    en: `Invoice 8 × ₪145.00 · order ₪138.31 (order 7756D55F, ${EN_DAY}) = ₪53.52`,
    sum: true,
  },
  'a price against the agreed one': {
    line: line({ priceBasis: 'agreed' }),
    he: 'בחשבונית 8 × 145.00 ₪ · המחיר שסוכם 138.31 ₪ = 53.52 ₪',
    en: 'Invoice 8 × ₪145.00 · agreed price ₪138.31 = ₪53.52',
    sum: true,
  },
  'a price against the usual one': {
    line: line({ priceBasis: 'usual' }),
    he: 'בחשבונית 8 × 145.00 ₪ · המחיר הרגיל ב־90 הימים האחרונים 138.31 ₪ = 53.52 ₪',
    en: 'Invoice 8 × ₪145.00 · usual price over the last 90 days ₪138.31 = ₪53.52',
    sum: true,
  },
  'a price against our records': {
    line: line({ priceBasis: 'ours' }),
    he: 'בחשבונית 8 × 145.00 ₪ · המחיר שרשום אצלנו 138.31 ₪ = 53.52 ₪',
    en: 'Invoice 8 × ₪145.00 · price in our records ₪138.31 = ₪53.52',
    sum: true,
  },
  'a price with no known basis': {
    line: line({ priceBasis: null, ...order }),
    he: 'בחשבונית 8 × 145.00 ₪ · מחיר צפוי 138.31 ₪',
    en: 'On the invoice 8 × ₪145.00 · expected price ₪138.31',
    sum: false,
  },
  'more billed than came': {
    line: line({ type: 'QTY_OVER', severity: 'block', productName: 'חזה עוף', expected: 17, actual: 19, deltaAmount: 77.8, amountAgorot: 7780, priceBasis: null, ...order }),
    he: 'בחשבונית 19 · התקבלו 17 · 2 × 38.90 ₪ (הזמנה 7756D55F, 13.12.2026) = 77.80 ₪',
    en: `Invoice 19 · received 17 · 2 × ₪38.90 (order 7756D55F, ${EN_DAY}) = ₪77.80`,
    sum: true,
  },
  'more came than was ordered': {
    line: line({ type: 'QTY_OVER', severity: 'warn', expected: 10, actual: 14, deltaAmount: 200, amountAgorot: 20000, priceBasis: null, poRef: '600123' }),
    he: 'בהזמנה 10 · התקבלו 14 · 4 × 50.00 ₪ (הזמנה 600123) = 200.00 ₪',
    en: 'Ordered 10 · received 14 · 4 × ₪50.00 (order 600123) = ₪200.00',
    sum: true,
  },
  'a request that was capped': {
    line: line({ type: 'QTY_OVER', severity: 'block', expected: 17, actual: 19, deltaAmount: 77.8, amountAgorot: 5000, priceBasis: null }),
    he: 'בחשבונית 19 · התקבלו 17 · 2 × 38.90 ₪',
    en: 'Invoice 19 · received 17 · 2 × ₪38.90',
    sum: false,
  },
  VAT: {
    line: line({ type: 'VAT_MISMATCH', productName: null, productNameEn: null, basis: 'vat', expected: 180, actual: 192.66, deltaAmount: 12.66, amountAgorot: 1266, priceBasis: null }),
    he: 'מע״מ בחשבונית 192.66 ₪ · מע״מ מחושב 180.00 ₪ = 12.66 ₪',
    en: 'VAT on the invoice ₪192.66 · calculated VAT ₪180.00 = ₪12.66',
    sum: true,
  },
  'a wrong total': {
    line: line({ type: 'TOTAL_MISMATCH', productName: null, productNameEn: null, expected: 1000, actual: 1100, deltaAmount: 100, amountAgorot: 10000, priceBasis: null }),
    he: 'סה״כ בחשבונית 1,100.00 ₪ · סכום השורות 1,000.00 ₪ = 100.00 ₪',
    en: 'Invoice total ₪1,100.00 · sum of lines ₪1,000.00 = ₪100.00',
    sum: true,
  },
  'goods without an order': {
    line: line({ type: 'UNORDERED_ITEM', severity: 'block', expected: null, actual: 3, deltaAmount: 45, amountAgorot: 4500, priceBasis: null }),
    he: 'בחשבונית 3 יח׳ שלא הוזמנו',
    en: 'Invoice 3 units not ordered',
    sum: false,
  },
};
/** A gap the letter has no calculation for. */
const bare = line({ type: 'DUPLICATE_INVOICE', expected: null, actual: null, deltaAmount: 500, amountAgorot: 50000, priceBasis: null });

const from = { restaurant: 'כפר הזיתים', signer: 'שני לוי', sender: {} as never, nowIso: '2027-01-02T10:00:00.000Z' };
interface How {
  locale?: Locale;
  replyUrl?: string | null;
  whatsapp?: string | null;
  email?: string | null;
  supplier?: string;
}
function view(lines: ServerLetterLine[], { locale = 'he', replyUrl = null, whatsapp = '972501234567', email = 'office@supplier.test', supplier = 'בשר הגליל' }: How = {}): LetterView {
  const [letter] = lettersFromServer(
    [
      {
        supplierId: 's1',
        supplierName: supplier,
        supplierNameEn: null,
        beforePayment: [],
        forCredit: lines.map((l, i) => ({ ...l, claimId: `c${i}`, discrepancyId: `d${i}` })),
        claimIds: lines.map((_, i) => `c${i}`),
        handoff: { letterId: 'l1', token: replyUrl ? 'c2.token' : null, replyUrl, fingerprint: 'f'.repeat(64), whatsapp, email },
      },
    ],
    [],
  ).letters;
  return letterView(letter!, from, locale);
}

/** As a person reads it: without the unseen marks, and with a plain space before the ₪. */
const read = (s: string | null | undefined) => (s ?? '').replace(/[\u200E\u200F\u2066-\u2069]/g, '').replace(/\u00A0/g, ' ');
const rowsOf = (text: string) => text.split('\n').map(read);
const ils = (agorot: number, locale: Locale) => read(formatIls(agorot / 100, { locale, maximumFractionDigits: 2 }));
const printed = (v: LetterView) => v.sections.flatMap((s) => s.lines);

describe('the letter, the message and the page say the same numbers', () => {
  for (const [kind, k] of Object.entries(KINDS)) {
    for (const locale of LOCALES) {
      it(`${kind} (${locale})`, () => {
        const v = view([k.line], { locale });
        const [l] = printed(v);
        expect(read(l!.math)).toBe(k[locale]);

        // The message: the letter's own row, right under the row that names the line.
        const at = rowsOf(v.message).indexOf(k[locale]);
        expect(at).toBeGreaterThan(1);
        const [head, math] = rowsOf(v.message).slice(at - 1, at + 1) as [string, string];
        expect(head.startsWith('• HK-24107')).toBe(true);
        // The line's sum once: where the calculation gives it, else beside the item.
        const sum = ils(k.line.amountAgorot, locale);
        expect([head.endsWith(sum), math.endsWith(` = ${sum}`)]).toEqual([!k.sum, k.sum]);
        // The calculation says the reason too. Only where the letter cannot name the price it compared with does the reason stay.
        expect(head.includes(l!.reason)).toBe(kind === 'a price with no known basis');
        if (!k.line.productName) expect(head).not.toMatch(/—|· ·/);

        // The page, from the facts the letter keeps when it goes out.
        const [shown] = formLines([{ ...page(k.line), facts: letterFacts(k.line) }], locale);
        expect(shown!.math).toBe(l!.math);
        expect(read(shown!.amount)).toBe(sum);
      });
    }
  }

  it('where the letter cannot name the price it compared with, the reason stays beside the numbers', () => {
    const rows = rowsOf(view([KINDS['a price with no known basis']!.line]).message);
    expect(rows.slice(2, 4)).toEqual(['• HK-24107 · אנטריקוט · בחשבונית מחיר גבוה מהמחיר שרשום אצלנו. 53.52 ₪', KINDS['a price with no known basis']!.he]);
  });

  it('a gap with no calculation keeps the row it had: the reason and the sum', () => {
    const v = view([bare]);
    expect(printed(v)[0]!.math).toBeNull();
    expect(rowsOf(v.message)).toContain('• HK-24107 · אנטריקוט · חשבונית כפולה: החשבונית הגיעה פעמיים. 500.00 ₪');
    expect(formLines([{ ...page(bare), facts: letterFacts(bare) }], 'he')[0]!.math).toBeNull();
  });

  it('the page of a letter that went out before shows what it showed: the reason and the sum', () => {
    const [shown] = formLines([{ ...page(line({})), facts: null }], 'he');
    expect(shown).toMatchObject({ math: null, reason: 'המחיר בחשבונית גבוה מהמחיר שרשום אצלנו' });
  });

  it('a line that was partly credited since is not told to be the whole sum', () => {
    const l = line({});
    const [shown] = formLines([{ ...page(l), amountAgorot: 2352, facts: letterFacts(l) }], 'he');
    expect(read(shown!.amount)).toBe('23.52 ₪');
    expect(read(shown!.math)).toBe('בחשבונית 8 × 145.00 ₪ · המחיר שרשום אצלנו 138.31 ₪');
  });
});

describe('a message a person reads', () => {
  const two = [KINDS['a price against our records']!.line, KINDS['more billed than came']!.line];
  it('word for word, in both languages', () => {
    expect(rowsOf(view(two).message)).toEqual([
      'שלום בשר הגליל,',
      'זו בקשת זיכוי מכפר הזיתים על 2 שורות, בסך 131.32 ₪:',
      '• HK-24107 · אנטריקוט',
      'בחשבונית 8 × 145.00 ₪ · המחיר שרשום אצלנו 138.31 ₪ = 53.52 ₪',
      '• HK-24107 · חזה עוף',
      'בחשבונית 19 · התקבלו 17 · 2 × 38.90 ₪ (הזמנה 7756D55F, 13.12.2026) = 77.80 ₪',
      'סה״כ בקשת הזיכוי: 131.32 ₪',
      'נבקש חשבונית זיכוי עד 09.01.2027.',
      'תודה, שני לוי · כפר הזיתים',
    ]);
    expect(rowsOf(view(two, { locale: 'en', replyUrl: URL_ }).message)).toEqual([
      'Hello בשר הגליל,',
      'Here is a credit request from כפר הזיתים for 2 lines, totalling ₪131.32:',
      '• HK-24107 · Entrecote',
      'Invoice 8 × ₪145.00 · price in our records ₪138.31 = ₪53.52',
      '• HK-24107 · Entrecote',
      `Invoice 19 · received 17 · 2 × ₪38.90 (order 7756D55F, ${EN_DAY}) = ₪77.80`,
      'Total of the credit request: ₪131.32',
      `Please issue a credit invoice by ${formatDate('2027-01-09T10:00:00.000Z', 'en')}.`,
      'You can answer us here:',
      URL_,
      'Thank you, שני לוי · כפר הזיתים',
    ]);
  });

  it('every ₪ stands on its own side, also in a row that opens with Latin letters', () => {
    const all = [...Object.values(KINDS).map((k) => k.line), bare];
    const names = ['אנטריקוט', 'Coca-Cola Zero', 'Coca-Cola Zero 1.5L', '12 ביצים L', '7UP'];
    for (const productName of names) {
      for (const invoiceNumber of ['HK-24107', '24107', 'INV', null]) {
        const v = view(all.map((l) => ({ ...l, productName: l.productName && productName, invoiceNumber })));
        for (const text of [v.message, v.texts.whatsapp]) {
          for (const row of text.split('\n')) {
            const open = row.replace(/\u2068[^\u2069]*\u2069/g, ' ');
            // A chat reads a row from the right when its first letter outside an isolate is Hebrew (UAX #9, P2) …
            expect(open, row).toMatch(/^[^\p{L}\u200E\u200F]*[\p{Script=Hebrew}\u200F]/u);
            // … and there a number keeps its ₪ on its left when no foreign letter comes before it unmarked (W7).
            expect(open.match(/₪/g)?.length ?? 0, row).toBe(open.match(/(?<=[\p{Script=Hebrew}\u200F][^\p{L}\u200E]*)\d[\d,.]*\u00A0\u200F?₪/gu)?.length ?? 0);
          }
        }
      }
    }
    for (const row of rowsOf(view(all, { locale: 'en' }).message)) expect(row).not.toMatch(/\d ?₪/);
  });
});

/** The message as it was until 02.01.2027: what a link had to carry, row by row. */
function before(v: LetterView, lines: ServerLetterLine[], locale: Locale, replyUrl: string | null): string {
  const t = createTranslator(locale, leaks);
  const rows = v.message.split('\n');
  const tail = replyUrl ? 5 : 3;
  return [
    ...rows.slice(0, 2),
    ...printed(v).map((l, i) => t('claims.text.line', { invoice: lines[i]!.invoiceNumber!, item: l.item, reason: l.reason, amount: l.amountText })),
    ...rows.slice(-tail),
  ].join('\n');
}
const lengths = (v: LetterView, text: string, phone: string | null, email: string | null) => ({
  whatsapp: whatsappHref(phone, text).length,
  email: mailHref(email, v.subject, text).length,
});

describe('a link that opened before still opens', () => {
  it('the rows this is measured against are the ones that went out', () => {
    expect([leaks.he.claims.text.line, leaks.en.claims.text.line]).toEqual(Array(2).fill('• {invoice} · {item} · {reason} {amount}'));
    expect([leaks.he.claims.text.link, leaks.en.claims.text.link]).toEqual(['אפשר לענות לנו כאן:', 'You can answer us here:']);
    expect([leaks.he.claims.text.total, leaks.en.claims.text.total]).toEqual(['סה״כ בקשת הזיכוי: {amount}', 'Total of the credit request: {amount}']);
  });

  const kinds = [...Object.values(KINDS).map((k) => k.line), bare];
  const sets: Record<string, (i: number) => ServerLetterLine> = {
    'every kind in turn': (i) => kinds[i % kinds.length]!,
    'prices only': () => KINDS['a price against the order']!.line,
    'Latin names': (i) => ({ ...kinds[i % kinds.length]!, productName: kinds[i % kinds.length]!.productName && 'Coca-Cola Zero', invoiceNumber: `INV-${i}` }),
    'short names and small sums': () => line({ invoiceNumber: '7', productName: 'בצל', amountAgorot: 1, expected: 1, actual: 1.01, deltaAmount: 0.01 }),
    'long names and large sums': (i) => ({
      ...kinds[i % kinds.length]!,
      invoiceNumber: `INV-2026-000${1000 + i}/A`,
      productName: 'פילה סלמון נורבגי טרי ללא עור וללא עצמות, ארוז בוואקום 2.5 ק״ג',
      amountAgorot: 123456789,
    }),
  };
  for (const [name, make] of Object.entries(sets)) {
    it(name, () => {
      for (const locale of LOCALES) {
        for (const replyUrl of [null, URL_]) {
          for (const [whatsapp, email] of [['972501234567', 'office@supplier.test'], [null, null]] as const) {
            for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 30, 40]) {
              const lines = Array.from({ length: n }, (_, i) => make(i));
              const v = view(lines, { locale, replyUrl, whatsapp, email });
              const was = lengths(v, before(v, lines, locale, replyUrl), whatsapp, email);
              // With no number on file a person may type one: up to 15 digits more, before and after.
              for (const typed of whatsapp ? [''] : ['', '9'.repeat(11), '9'.repeat(15)]) {
                const now = {
                  whatsapp: whatsappHref(whatsapp, v.texts.whatsapp).length + typed.length,
                  email: mailHref(email, v.subject, v.texts.email).length,
                };
                for (const channel of ['whatsapp', 'email'] as const) {
                  const had = was[channel] + (channel === 'whatsapp' ? typed.length : 0);
                  const say = `${locale} ${n} lines, ${channel}: ${had} → ${now[channel]}`;
                  // The two lengths at which a link is known to be refused …
                  for (const limit of [2048, 8190]) if (had <= limit) expect(now[channel], say).toBeLessThanOrEqual(limit);
                  // … and past them no link is longer than the one that went out.
                  if (had > 8190) expect(now[channel], say).toBeLessThanOrEqual(Math.max(had, 8190));
                }
              }
            }
          }
        }
      }
    });
  }
});

describe('nothing is left out in silence', () => {
  const lines = (n: number) => Array.from({ length: n }, () => KINDS['a price against the order']!.line);
  const where = { he: { link: 'כאן אפשר לראות את החישוב ולענות לנו:', none: 'את החישוב נשלח לבקשתכם.' }, en: { link: 'See the calculation and answer us here:', none: 'We will send the calculation on request.' } };

  it('the text to copy always has every calculation, whatever a link carries', () => {
    for (const n of [1, 7, 30]) {
      const v = view(lines(n), { replyUrl: URL_ });
      expect(rowsOf(v.message).filter((r) => r === read(printed(v)[0]!.math))).toHaveLength(n);
      expect(rowsOf(v.message)).not.toContain(where.he.link);
    }
  });

  it('a short letter goes out whole; a long one says where the calculation is, and keeps every line, reason and sum', () => {
    for (const locale of LOCALES) {
      for (const replyUrl of [null, URL_]) {
        const short = view(lines(2), { locale, replyUrl });
        expect(short.texts).toEqual({ whatsapp: short.message, email: short.message });
        const long = view(lines(locale === 'he' ? 30 : 60), { locale, replyUrl });
        for (const text of [long.texts.whatsapp, long.texts.email]) {
          const rows = rowsOf(text);
          expect(rows.filter((r) => r.startsWith('• '))).toHaveLength(long.lineCount);
          for (const l of printed(long)) expect(read(text)).toContain(read(`${l.reason} ${l.amountText}`));
          expect(rows).toContain(where[locale][replyUrl ? 'link' : 'none']);
          // The sum is in the first sentence, so it is not said again.
          expect(rows[1]).toContain(ils(long.total * 100, locale));
          expect(rows.filter((r) => r.includes(ils(long.total * 100, locale)))).toHaveLength(1);
          if (replyUrl) expect(rows[rows.indexOf(where[locale].link) + 1]).toBe(URL_);
          else expect(text).not.toMatch(/https?:|כאן|here/);
        }
      }
    }
  });

  it('a letter with no calculation at all points at none', () => {
    const v = view(Array.from({ length: 30 }, () => bare));
    for (const text of [v.message, v.texts.whatsapp, v.texts.email]) expect(read(text)).not.toMatch(/חישוב/);
  });
});

/** A line as the page gets it: what the letter asked, with no type code and nothing of ours. */
function page(l: ServerLetterLine) {
  return {
    claimId: l.claimId,
    invoiceNumber: l.invoiceNumber,
    invoiceDate: '2026-12-14',
    item: l.productName,
    itemEn: l.productNameEn,
    reason: 'price' as const,
    amountAgorot: l.amountAgorot,
    basis: l.basis,
    facts: null,
  };
}
