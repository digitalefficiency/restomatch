import { describe, expect, it } from 'vitest';
import { recovery } from '..';
import { createTranslator, type MessageTree } from '../../../translate';
import { accounting } from '../../accounting';
import { admin } from '../../admin';
import { auth } from '../../auth';
import { catalog } from '../../catalog';
import { common } from '../../common';
import { components } from '../../components';
import { consolidated } from '../../consolidated';
import { dockPrice } from '../../dockPrice';
import { explain } from '../../explain';
import { ingest } from '../../ingest';
import { inventory } from '../../inventory';
import { leakCheck } from '../../leakCheck';
import { leakProof } from '../../leakProof';
import { leaks } from '../../leaks';
import { nav } from '../../nav';
import { onboarding } from '../../onboarding';
import { orders } from '../../orders';
import { receiving } from '../../receiving';
import { scans } from '../../scans';
import { vat } from '../../vat';

/**
 * UNSLOP-09 · item 22 of docs/ux/unslop/AUDIT.he.md, for the screens of the package and the single lines it
 * changed elsewhere: one of a thing is written in words, the text speaks to a team, and a retired word or an
 * old role name does not come back. The sister test, UNSLOP-07's, is in `messages/accounting/__tests__`.
 */
const plain = (s: string) => s.replace(/[\u2066-\u2069\u200e\u200f]/g, '');

const translators = (locale: 'he' | 'en') => ({
  accounting: createTranslator(locale, accounting),
  admin: createTranslator(locale, admin),
  auth: createTranslator(locale, auth),
  catalog: createTranslator(locale, catalog),
  dockPrice: createTranslator(locale, dockPrice),
  ingest: createTranslator(locale, ingest),
  inventory: createTranslator(locale, inventory),
  leakCheck: createTranslator(locale, leakCheck),
  leakProof: createTranslator(locale, leakProof),
  leaks: createTranslator(locale, leaks),
  nav: createTranslator(locale, nav),
  orders: createTranslator(locale, orders),
  receiving: createTranslator(locale, receiving),
  recovery: createTranslator(locale, recovery),
  scans: createTranslator(locale, scans),
  vat: createTranslator(locale, vat),
});
const he = translators('he');
const en = translators('en');

/** The screens hand over a count they already formatted ("1", "1,234"), so the test does too. */
describe('one of a thing is written in words', () => {
  it.each([
    // the report's own example: the month close
    [he.accounting('close.count', { count: '1' }), 'פריט אחד'],
    [he.accounting('close.count', { count: '1,234' }), '1,234 פריטים'],
    [he.nav('badge.items', { count: '1' }), 'פריט אחד'],
    [he.nav('badge.items', { count: '1,234' }), '1,234 פריטים'],
    [he.orders('wizard.items', { count: '1' }), 'פריט אחד'],
    [he.orders('wizard.items', { count: '12' }), '12 פריטים'],
    [he.receiving('inbox.items', { count: '1' }), 'פריט אחד'],
    [he.receiving('inbox.items', { count: '12' }), '12 פריטים'],
    // recovery
    [he.recovery('tracker.outstandingHint', { claimed: '120 ₪', count: '1' }), 'כסף שעוד אמור לחזור אליכם מספקים · מתוך 120 ₪ שביקשתם בבקשה אחת'],
    [he.recovery('tracker.outstandingHint', { claimed: '120 ₪', count: '4' }), 'כסף שעוד אמור לחזור אליכם מספקים · מתוך 120 ₪ שביקשתם ב-4 בקשות'],
    // a request that was decided and not sent: never "you asked", never "no reply"
    [he.recovery('tracker.outstandingHintUnsent', { claimed: '120 ₪', count: '1' }), 'כסף שעוד אמור לחזור אליכם מספקים · מתוך 120 ₪ שהוחלט לבקש בבקשה אחת'],
    [he.recovery('tracker.outstandingHintUnsent', { claimed: '120 ₪', count: '55' }), 'כסף שעוד אמור לחזור אליכם מספקים · מתוך 120 ₪ שהוחלט לבקש ב-55 בקשות'],
    [he.recovery('tracker.notSentYet', { amount: '80 ₪' }), 'מזה 80 ₪ עוד לא נשלחו לספקים.'],
    [he.recovery('countdown.toSend', { days: '0' }), 'הוחלט היום'],
    [he.recovery('countdown.toSend', { days: '1' }), 'מחכה לשליחה יום אחד'],
    [he.recovery('countdown.toSend', { days: '2' }), 'מחכה לשליחה יומיים'],
    [he.recovery('countdown.toSend', { days: '79' }), 'מחכה לשליחה 79 ימים'],
    [he.recovery('followUp.sendTo', { count: '1' }), 'שלחו לספק אחד'],
    [he.recovery('followUp.sendTo', { count: '3' }), 'שלחו ל-3 ספקים'],
    [he.recovery('countdown.left', { days: '1', date: '30.12.2026' }), 'נותר יום אחד · עד 30.12.2026'],
    [he.recovery('countdown.left', { days: '4', date: '30.12.2026' }), 'נותרו 4 ימים · עד 30.12.2026'],
    [he.recovery('countdown.late', { days: '1' }), 'יום אחד אחרי המועד, אין תשובה'],
    [he.recovery('confirm.recoveredBody', { count: '1' }), 'זה הצעד האחרון: בקשה אחת תיסגר כקוזזה או הוחזרה.'],
    [he.recovery('next.sendClaims', { count: '1', amount: '80 ₪' }), 'לשלוח מכתב בקשת זיכוי על פער אחד (80 ₪)'],
    [he.recovery('next.linkPending', { count: '1' }), 'לשייך חשבונית ממתינה אחת להזמנה'],
    // the stock count
    [he.inventory('home.draftNote', { date: '30.12.2026', counted: '1', lines: '40' }), 'יש ספירה פתוחה מ-30.12.2026: נספר פריט אחד מתוך 40.'],
    [he.inventory('home.draftNote', { date: '30.12.2026', counted: '0', lines: '40' }), 'יש ספירה פתוחה מ-30.12.2026: נספרו 0 פריטים מתוך 40.'],
    [he.inventory('home.items', { counted: '1' }), 'פריט אחד'],
    [he.inventory('count.queued', { count: '1' }), '↑ 1 ממתין · נשמר במכשיר'],
    [he.inventory('count.discardTitle', { date: '30.12.2026', count: '1' }), 'למחוק ספירה 30.12.2026 עם כמות אחת?'],
    // the credit letters and the report of the leak
    [he.leaks('claims.summary', { suppliers: '1', lines: '1', amount: '80 ₪' }), 'ספק אחד · שורה אחת · 80 ₪ לבקשת זיכוי'],
    [he.leaks('claims.summary', { suppliers: '3', lines: '12', amount: '80 ₪' }), '3 ספקים · 12 שורות · 80 ₪ לבקשת זיכוי'],
    [he.leaks('claims.sentBadge', { date: '30.12.2026', days: '1' }), 'נשלח 30.12.2026 · נותר יום אחד'],
    [he.leaks('claims.undecided.body', { count: '1' }), 'פער אחד מחכה להחלטה — עוד לא במכתב.'],
    [he.leakProof('number', { amount: '80 ₪', withLeak: '1', matched: '1', total: '1' }), '80 ₪ = פערים בחשבונית אחת מתוך חשבונית אחת שנבדקה (חשבונית אחת החודש)'],
    [he.leakCheck('result.analysed', { n: '1' }), 'חשבונית אחת נבדקה'],
    // orders, incoming invoices, VAT, the rest
    [he.orders('list.count', { count: '1' }), 'הזמנה אחת'],
    [he.orders('draft.hasDraft', { count: '1' }), 'טיוטה · פריט אחד'],
    [he.ingest('inbox.bulkDone', { count: '1' }), 'מסמך אחד נשלח לקריאה'],
    [he.ingest('inbox.bulkDone', { count: '12' }), '12 מסמכים נשלחו לקריאה'],
    [he.vat('card.more', { count: '1' }), 'ועוד חשבונית אחת'],
    [he.vat('card.daysLeft', { days: '1' }), 'נותר בערך יום אחד לניכוי'],
    [he.vat('card.daysLeft', { days: '150' }), 'נותרו כ-150 ימים לניכוי'],
    [he.dockPrice('title', { days: '90', count: '1' }), 'החציון של מה ששילמתם לספק על הפריט ב-90 הימים האחרונים (חשבונית אחת)'],
    [he.auth('serverErrors.invoiceUnlinkedLines', { count: '1' }), 'יש בחשבונית שורה אחת שעוד לא קושרה למוצר. ענו קודם על "זה אותו מוצר?" במיפוי, ואז הריצו התאמה מחדש.'],
    [he.ingest('orderCapture.mapped', { mapped: '1', count: '8' }), 'פריט אחד מתוך 8 הותאם לקטלוג'],
    [he.ingest('orderCapture.mapped', { mapped: '5', count: '8' }), '5 פריטים מתוך 8 הותאמו לקטלוג'],
    [he.leakCheck('form.dropped', { max: '20', n: 1 }), 'אפשר עד 20 קבצים, ולכן קובץ אחד לא נוסף.'],
    [he.accounting('summary.undated', { count: '1' }), 'אחת בלי תאריך לא תיכלל'],
    [he.scans('pages', { count: 1 }), 'עמוד אחד'],
    [he.admin('list.count', { count: 1 }), 'מסעדה אחת במערכת'],
  ])('he · %s', (text, expected) => expect(plain(text)).toBe(expected));

  it.each([
    [en.accounting('close.count', { count: '1' }), '1 item'],
    [en.nav('badge.items', { count: '1' }), '1 item'],
    [en.orders('wizard.items', { count: '1' }), '1 item'],
    [en.orders('wizard.items', { count: '12' }), '12 items'],
    [en.receiving('inbox.items', { count: '1' }), '1 item'],
    [en.recovery('tracker.outstandingHint', { claimed: '₪120', count: '1' }), 'Money still due back to you from suppliers · of ₪120 requested in 1 request'],
    [en.recovery('countdown.toSend', { days: '0' }), 'Decided today'],
    [en.recovery('countdown.toSend', { days: '1' }), 'Waiting 1 day to be sent'],
    [en.recovery('countdown.toSend', { days: '2' }), 'Waiting 2 days to be sent'],
    [en.recovery('countdown.left', { days: '1', date: '30/12/2026' }), '1 day left · by 30/12/2026'],
    [en.recovery('next.sendClaims', { count: '1', amount: '₪80' }), 'Send a claim letter for 1 discrepancy (₪80)'],
    [en.recovery('next.linkPending', { count: '1' }), 'Link 1 pending invoice to its order'],
    [en.inventory('home.draftNote', { date: '30/12/2026', counted: '1', lines: '40' }), 'A count from 30/12/2026 is open: 1 item of 40 counted.'],
    [en.leaks('claims.summary', { suppliers: '1', lines: '1', amount: '₪80' }), '1 supplier · 1 line · ₪80 to request'],
    [en.leaks('states.clean', { count: '1' }), 'No leak · 1 invoice checked ✓'],
    [en.leakCheck('result.analysed', { n: '1' }), '1 invoice checked'],
    [en.orders('list.count', { count: '1' }), '1 order'],
    [en.ingest('inbox.bulkDone', { count: '1' }), '1 document sent for reading'],
    [en.vat('card.more', { count: '1' }), 'and 1 more invoice'],
    [en.dockPrice('title', { days: '90', count: '1' }), 'Median of what you paid this supplier for the item over the last 90 days (1 invoice)'],
    [en.leakCheck('form.dropped', { max: '20', n: 1 }), 'Up to 20 files, so 1 file was not added.'],
    [en.ingest('orderCapture.mapped', { mapped: '1', count: '8' }), '1 item of 8 matched to the catalog'],
    [en.accounting('summary.undated', { count: '1' }), '1 without a date will be left out'],
    [en.scans('pages', { count: 1 }), '1 page'],
    [en.admin('leads.count', { count: 1 }), '1 enquiry from the marketing site'],
  ])('en · %s', (text, expected) => expect(plain(text)).toBe(expected));

  it('the bell shows "99+", which is no number: its words fit every count', () => {
    expect(plain(he.nav('bell.unseen', { count: '99+' }))).toBe('חדשים: 99+');
    expect(plain(he.nav('bell.unseen', { count: '1' }))).toBe('חדשים: 1');
    expect(plain(en.nav('bell.unseen', { count: '99+' }))).toBe('99+ new');
  });
});

const MINE = [admin, auth, common, components, consolidated, dockPrice, explain, inventory, nav, onboarding, recovery, scans, vat];

const strings = (tree: MessageTree, prefix = ''): [string, string][] =>
  Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [[`${prefix}${k}`, v] as [string, string]] : strings(v, `${prefix}${k}.`)));

/** The Hebrew lines of a namespace that match, by key, without the keys that are allowed to. */
const hits = (ns: (typeof MINE)[number], re: RegExp, allowed: readonly string[] = []) =>
  strings(ns.he as MessageTree).filter(([key, text]) => re.test(text) && !allowed.includes(`${ns.name}:${key}`));

describe('the words of the package’s screens', () => {
  it.each(MINE)('$name: a bare count stands before a plural only where it is never one', (ns) => {
    const NEVER_ONE = [
      'admin:automation.weeks', // 4, 8 or 12
      'dockPrice:title', // the last 90 days
      'nav:badge.items', // badgeAria() gives 1 and 99+ their own words
      'recovery:reminder.whyText', // a week and more
      'vat:card.count', // countOne
      'vat:case.stageRequested', // stageRequestedOne
      'vat:case.stageOverdue', // more than 7 days
    ];
    expect(hits(ns, /\{(?:count|counted|days|lines|suppliers|weeks|n)\} [א-ת]+(?:ים|ות)(?![א-ת])/, NEVER_ONE)).toEqual([]);
  });

  it.each(MINE)('$name: no retired word', (ns) => {
    expect(hits(ns, /(^|[^א-ת])הכל(?![א-ת])|ממצא|הפרש|מחיר חציוני|הצלבה|מוצלב|פענוח|מפענח|אינטגרציות/)).toEqual([]);
  });

  it.each(MINE)('$name: roles by the names of the glossary', (ns) => {
    // "רואה/ת חשבון" outside the restaurant is a person, not a role in it.
    expect(hits(ns, /מנהל\/ת|מנהל או|למנהל(?![א-ת])|חשב\/ת|מקבל(?:\/ת|י|ת)? ה?סחורה|(^|[^א-ת])ה?שף(?![א-ת])/)).toEqual([]);
  });

  it.each(MINE)('$name: the text speaks to a team', (ns) => {
    // "מחכה לך" keeps the title of the owner's home until the owner answers (WORKPLAN, "What stays").
    const TITLES = ['nav:bell.label', 'nav:bell.title'];
    expect(hits(ns, /(^|[^א-ת])(?:שלך|לך|אליך|אצלך|עליך|ביקשת|בחרת|שילמת|תקבל|אישרת|מחובר\/ת)(?![א-ת])/, TITLES)).toEqual([]);
  });
});
