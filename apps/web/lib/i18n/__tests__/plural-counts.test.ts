import { describe, expect, it } from 'vitest';
import { ALL_NAMESPACES } from '../messages';
import { ask } from '../messages/ask';
import { overview } from '../messages/overview';
import { receiving } from '../messages/receiving';
import { receivingDelivery } from '../messages/receiving/delivery';
import { createTranslator, interpolate, type MessageTree, type Namespace } from '../translate';

/**
 * One thing is "פריט אחד", never "1 פריטים" (UNSLOP-08 · item 22 of the report): the homes, the
 * receiving screens in the receivers' four languages too, and "שאלו את RestoMatch".
 */
const LOCALES = ['he', 'en', 'ar', 'ru', 'th', 'ti'] as const;

function leaves(tree: MessageTree, prefix = ''): Array<[string, string]> {
  return Object.entries(tree).flatMap(([k, v]) =>
    typeof v === 'string' ? [[`${prefix}${k}`, v] as [string, string]] : leaves(v, `${prefix}${k}.`),
  );
}

describe('a count its caller already formatted is still a count', () => {
  const items = '{count, plural, one {פריט אחד} other {# פריטים}}';

  it('"1" is one, and "1,234" keeps its thousands', () => {
    expect(interpolate(items, { count: '1' })).toBe('פריט אחד');
    expect(interpolate(items, { count: '12' })).toBe('12 פריטים');
    expect(interpolate(items, { count: '1,234' })).toBe('1,234 פריטים');
  });

  it('text that is not a number is still left as it stands', () => {
    expect(interpolate(items, { count: '—' })).toBe(items);
  });
});

describe('one reads as one', () => {
  it('the line the report names, on the bookkeeper’s home', () => {
    const he = createTranslator('he', overview);
    expect(he('needs.vat.sub', { count: '1', days: '150' })).toBe('חשבונית אחת · נותרו 150 ימים');
    expect(he('needs.vat.sub', { count: '3', days: '1' })).toBe('3 חשבוניות · נותר יום אחד');
    expect(createTranslator('en', overview)('needs.vat.sub', { count: '1', days: '1' })).toBe('1 invoice · 1 day left');
  });

  it('the receiving board, the closed receipt and the photos still on the phone', () => {
    const he = createTranslator('he', overview);
    expect(he('board.items', { count: '1' })).toBe('פריט אחד');
    expect(he('board.summary', { total: '1', received: '0', late: '1' })).toBe('היום: משלוח אחד · 0 התקבלו · 1 באיחור');
    expect(he('board.summary', { total: '7', received: '1', late: '2' })).toBe('היום: 7 משלוחים · 1 התקבל · 2 באיחור');
    expect(createTranslator('he', receivingDelivery)('delivery.confirmed.noExceptions', { lines: '1' })).toBe('שורה אחת · הכול כמו בהזמנה');
    expect(createTranslator('he', receivingDelivery)('logoutGuard.title', { count: 1 })).toBe('צילום חשבונית אחד עוד לא נשלח');
    expect(createTranslator('ar', overview)('board.items', { count: '1' })).toBe('صنف واحد');
    expect(createTranslator('ru', receivingDelivery)('logoutGuard.deleteItems', { count: 1 })).toBe('Удалить 1 элемент и выйти');
  });

  it('an answer about one gap, one supplier and two days', () => {
    const he = createTranslator('he', ask);
    expect(he('answers.waiting', { count: '1', amount: '₪45', days: '2' })).toBe('פער אחד מחכה להחלטה שלכם · ₪45 · הוותיק ביותר יומיים');
    expect(he('answers.owedIntro', { count: '1', total: '₪90', overdue: '₪0' })).toBe('ספק אחד חייב לכם ₪90 על בקשות זיכוי · מזה ₪0 באיחור');
    expect(he('answers.claimIntro', { count: 1, total: '₪12' })).toBe('אפשר לבקש זיכוי על ₪12 (לפני מע״מ) בפער אחד:');
  });
});

describe('every counted string of these screens renders whole, in every language', () => {
  const mine = [overview, ask, receiving, receivingDelivery] as unknown as Namespace[];

  it('the four namespaces are the registered ones', () => {
    const names = ALL_NAMESPACES.map((ns) => ns.name);
    for (const ns of mine) expect(names).toContain(ns.name);
  });

  for (const ns of mine) {
    it(ns.name, () => {
      let seen = 0;
      for (const locale of LOCALES) {
        const tree = (locale === 'he' ? ns.he : locale === 'en' ? ns.en : ns.extra?.[locale]) as MessageTree | undefined;
        if (!tree) continue;
        const t = createTranslator(locale, ns) as unknown as (key: string, vars: Record<string, string | number>) => string;
        for (const [key, text] of leaves(tree)) {
          if (!text.includes(', plural,')) continue;
          seen += 1;
          const names = [...text.matchAll(/\{\s*(\w+)\s*(?:,\s*plural|\})/g)].map((m) => m[1]!);
          for (const count of [0, 1, 2, 3, 5, 11, 21, 100, 1234, '1,234']) {
            const out = t(key, Object.fromEntries(names.map((n) => [n, count])));
            expect(out, `${ns.name}.${key} (${locale}) with ${count}`).not.toMatch(/[{}#]|plural/);
            expect(out.trim()).not.toBe('');
          }
        }
      }
      expect(seen).toBeGreaterThan(0);
    });
  }
});
