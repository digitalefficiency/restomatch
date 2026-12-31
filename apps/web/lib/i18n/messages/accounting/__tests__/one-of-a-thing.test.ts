import { describe, expect, it } from 'vitest';
import { accounting } from '..';
import { createTranslator, lookup, type MessageTree } from '../../../translate';
import { chain } from '../../chain';
import { integrations } from '../../integrations';
import { recipes } from '../../recipes';
import { settings } from '../../settings';

/**
 * UNSLOP-07 · item 22 of docs/ux/unslop/AUDIT.he.md, for the screens of the package: one of a thing is
 * written in words ("חשבונית אחת", never "1 חשבוניות"), and a retired word does not come back.
 */
const plain = (s: string) => s.replace(/[\u2066-\u2069\u200e\u200f]/g, '');

const he = {
  accounting: createTranslator('he', accounting),
  chain: createTranslator('he', chain),
  integrations: createTranslator('he', integrations),
  recipes: createTranslator('he', recipes),
  settings: createTranslator('he', settings),
};
const en = {
  accounting: createTranslator('en', accounting),
  chain: createTranslator('en', chain),
  integrations: createTranslator('en', integrations),
  recipes: createTranslator('en', recipes),
  settings: createTranslator('en', settings),
};

describe('one of a thing is written in words (item 22)', () => {
  it.each([
    [he.accounting('summary.invoices', { count: 1 }), 'חשבונית אחת'],
    [he.accounting('summary.invoices', { count: 1234 }), '1,234 חשבוניות'],
    [he.accounting('downloaded', { count: 1 }), 'ירדה חשבונית אחת.'],
    [he.accounting('downloaded', { count: 12 }), 'הקובץ ירד — 12 חשבוניות.'],
    [he.accounting('preview.count', { count: 1 }), 'חשבונית אחת'],
    [he.accounting('preview.missingBusinessId', { count: 1 }), 'חשבונית אחת מספק בלי ח״פ'],
    [he.accounting('preview.missingBusinessId', { count: 3 }), '3 מספקים בלי ח״פ'],
    [he.integrations('accounting.unmapped', { count: 1 }), 'לא נכללה בקובץ חשבונית אחת של ספק בלי כרטיס ובלי ח״פ.'],
    [he.integrations('accounting.unmapped', { count: 3 }), 'לא נכללו בקובץ 3 חשבוניות של ספקים בלי כרטיס ובלי ח״פ.'],
    [he.recipes('impact.headline', { product: 'חמאה', change: '+4%', count: 1 }), 'חמאה +4% ← מנה אחת מושפעת'],
    [he.recipes('impact.headline', { product: 'חמאה', change: '+4%', count: 0 }), 'חמאה +4% ← 0 מנות מושפעות'],
    [he.recipes('import.commit', { count: 1 }), 'ייבוא מתכון אחד'],
    [he.recipes('import.lines', { count: 1 }), 'רכיב אחד'],
    [he.recipes('import.done', { count: 1 }), 'יובא מתכון אחד.'],
    [he.recipes('import.done', { count: 2 }), 'יובאו 2 מתכונים.'],
    [he.recipes('pos.unmatched', { count: 1 }), 'פריט אחד בקופה בלי מתכון (הקישור לפי שם המנה):'],
    [he.recipes('workbench.partial', { count: 1 }), 'חישוב חלקי: רכיב אחד בלי מחיר או בלי יחידה מתאימה'],
    [he.recipes('overviewCard.count', { count: 1 }), 'מנה אחת עלתה יותר לצלחת מתחילת החודש'],
    [he.recipes('overviewCard.count', { count: 7 }), '7 מנות עלו יותר לצלחת מתחילת החודש'],
    [he.settings('twoFactor.enabledBody', { count: 1 }), 'מופעל — שכבת הגנה נוספת בכל כניסה. קודי שחזור שנותרו: 1.'],
    [he.settings('plan.trialLeft', { days: 1 }), 'נשאר יום ניסיון אחד'],
    [he.settings('plan.trialLeft', { days: 14 }), 'נשארו 14 ימי ניסיון'],
    [he.chain('branches.planLine', { plan: 'מקצועי', count: 1, limit: 3 }), 'מסלול: מקצועי · 1 מתוך 3 סניפים'],
    [he.chain('branches.planLine', { plan: 'בסיסי', count: 1, limit: 1 }), 'מסלול: בסיסי · 1 מתוך סניף אחד'],
    [he.chain('branches.planLineUnlimited', { plan: 'רשת', count: 1 }), 'מסלול: רשת · סניף אחד'],
    [he.chain('branches.add.createdCopied', { suppliers: 1, products: 1 }), 'הועתקו ספק אחד ומוצר אחד.'],
    [he.chain('branches.add.createdCopied', { suppliers: 6, products: 1250 }), 'הועתקו 6 ספקים ו-1,250 מוצרים.'],
  ])('he · %s', (text, expected) => expect(plain(text)).toBe(expected));

  it.each([
    [en.accounting('summary.invoices', { count: 1 }), '1 invoice'],
    [en.accounting('downloaded', { count: 1 }), 'Downloaded — 1 invoice.'],
    [en.accounting('preview.count', { count: 1234 }), '1,234 invoices'],
    [en.accounting('preview.missingBusinessId', { count: 1 }), '1 from a supplier with no business ID'],
    [en.recipes('overviewCard.count', { count: 1 }), '1 dish costs more per plate since the start of the month'],
    [en.settings('twoFactor.enabledBody', { count: 1 }), 'On — an extra layer of protection at every sign-in. Recovery codes left: 1.'],
    [en.integrations('accounting.unmapped', { count: 1 }), 'Left out of the file: 1 invoice from a supplier with no card and no company ID.'],
    [en.recipes('impact.headline', { product: 'Butter', change: '+4%', count: 1 }), 'Butter +4% → 1 dish affected'],
    [en.recipes('import.commit', { count: 1 }), 'Import 1 recipe'],
    [en.recipes('import.lines', { count: 1 }), '1 ingredient'],
    [en.recipes('import.done', { count: 1 }), 'Imported 1 recipe.'],
    [en.recipes('pos.unmatched', { count: 1 }), '1 POS item with no recipe (linked by dish name):'],
    [en.recipes('workbench.partial', { count: 1 }), 'Partial: 1 ingredient has no price or no matching unit'],
    [en.settings('plan.trialLeft', { days: 1 }), '1 trial day left'],
    [en.chain('branches.planLine', { plan: 'Pro', count: 1, limit: 1 }), 'Plan: Pro · 1 of 1 branch'],
    [en.chain('branches.planLineUnlimited', { plan: 'Chain', count: 2 }), 'Plan: Chain · 2 branches'],
    [en.chain('branches.add.createdCopied', { suppliers: 1, products: 2 }), 'Copied 1 supplier and 2 products.'],
  ])('en · %s', (text, expected) => expect(plain(text)).toBe(expected));
});

describe('the words the report retired stay out of these screens (item 22)', () => {
  const RETIRED = /(^|[^א-ת])הכל(?![א-ת])|ממצא|הפרש|מחיר חציוני|הצלבה|פענוח/;
  const strings = (tree: MessageTree, prefix = ''): [string, string][] =>
    Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [[`${prefix}${k}`, v] as [string, string]] : strings(v, `${prefix}${k}.`)));

  it.each([accounting, chain, integrations, recipes, settings])('$name', (ns) => {
    expect(strings(ns.he as MessageTree).filter(([, text]) => RETIRED.test(text))).toEqual([]);
  });

  it('a page is called what the menu calls it', () => {
    expect(lookup(chain.he as MessageTree, 'dashboard.title')).toBe('סקירת רשת');
    expect(lookup(integrations.he as MessageTree, 'title')).toBe('חיבורים');
    expect(lookup(accounting.he as MessageTree, 'title')).toBe('ייצוא להנהלת חשבונות');
  });
});
