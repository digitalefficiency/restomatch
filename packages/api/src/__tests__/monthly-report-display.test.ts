import fontkit from '@pdf-lib/fontkit';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { DISPLAY_TTF_BASE64 } from '../reports/fonts/reportDisplayFont';
import { reportCopy, type MonthlyReportData } from '../reports/monthly';
import { assertNoShekel, displayCovers, renderMonthlyReportPdf } from '../reports/pdf';
import { pdfLeftEdge, pdfPages } from './helpers/pdf-text';

/**
 * W3-08a2 · owner decision D11: Frank Ruhl Libre on the PDF cover (header band)
 * only, never for ₪. The display subset has no ₪ glyph; the renderer refuses a
 * ₪ string in the display face and falls back to the app face for a name the
 * subset cannot draw.
 */
const data = (restaurantName: string): MonthlyReportData => ({
  version: 1,
  month: '2026-10',
  restaurantName,
  leakAgorot: 75954,
  spendAgorot: 4226335,
  leakPct: 0.018,
  caughtAgorot: 29600,
  claimedAgorot: 46354,
  returnedAgorot: 126700,
  outstandingAgorot: 46400,
  invoiceCount: 37,
  invoicesWithLeak: 13,
  pendingLinkCount: 2,
  topSuppliers: [{ name: 'קצביית הכרם', nameEn: 'HaKerem Butchery', leakAgorot: 23132, leakPct: 0.021 }],
  topIssues: [{ type: 'PRICE_HIGHER', count: 7, amountAgorot: 40082 }],
  nextActions: [{ code: 'decideOpen', params: { count: 4, agorot: 29600 } }],
  generatedAt: '2026-11-01T05:45:00.000Z',
});

async function displayFont() {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  return doc.embedFont(Buffer.from(DISPLAY_TTF_BASE64, 'base64'), { subset: true });
}

describe('D11 display face (Frank Ruhl Libre subset)', () => {
  it('draws Hebrew, Latin and digits, and has no ₪ glyph by design', async () => {
    const f = await displayFont();
    expect(displayCovers(f, 'דוח החודש · אוקטובר 2026')).toBe(true);
    expect(displayCovers(f, 'Month report · October 2026')).toBe(true);
    expect(displayCovers(f, '‏כפר הזיתים‎')).toBe(true); // bidi marks are fine
    expect(displayCovers(f, '₪759.54')).toBe(false);
    expect(displayCovers(f, 'Café')).toBe(false); // é is outside the subset → fallback
  });

  it('refuses a money string in the display face', () => {
    expect(() => assertNoShekel('₪759.54')).toThrow(/D11/);
    expect(() => assertNoShekel('759.54 ILS')).toThrow(/D11/);
    expect(() => assertNoShekel('דוח החודש · אוקטובר 2026')).not.toThrow();
  });

  it('renders the PDF with the display cover in he and en, and falls back for an uncovered name', async () => {
    for (const [name, locale] of [
      ['כפר הזיתים', 'he'],
      ['Kfar HaZeitim', 'en'],
      ['Café Nöel', 'en'],
    ] as const) {
      const bytes = await renderMonthlyReportPdf(data(name), { locale });
      expect(bytes.length, `${name} ${locale}`).toBeGreaterThan(1000);
      const doc = await PDFDocument.load(bytes);
      expect(doc.getPageCount()).toBe(1);
    }
  });
});

describe('what the PDF says', () => {
  const draw = async (d: MonthlyReportData, locale: 'he' | 'en' = 'he') => {
    const bytes = await renderMonthlyReportPdf(d, { locale });
    expect(await pdfLeftEdge(bytes)).toBeGreaterThanOrEqual(48);
    return (await pdfPages(bytes)).join('\n');
  };
  const back = (s: string) => Array.from(s).reverse().join('');

  it('nothing the e-mail leaves out: no "caught before payment" before there is a payment record, no "last month", no tagline', async () => {
    const he = await draw(data('כפר הזיתים'));
    expect(he).toContain(back('חזר בפועל'));
    expect(he).not.toContain(back('נתפס'));
    expect(he).not.toContain(back('בחודש שעבר')); // the report of any month can be downloaded
    expect(he).not.toContain(back('מוקד הבקרה'));
    const en = await draw(data('Kfar HaZeitim'), 'en');
    expect(en).toContain('Actually returned');
    expect(en).not.toMatch(/Caught|last month|Command center/);
  });

  it('₪ left of the digits, the day it was made as dd.MM.yyyy', async () => {
    const he = await draw(data('כפר הזיתים'));
    expect(he).toMatch(/₪\s760/);
    expect(he).not.toMatch(/\d[ \u00a0]₪/);
    expect(he).toContain('01.11.2026');
  });

  it('a supplier is named whole, in its own direction, clear of its sum', async () => {
    const long = 'קצביית הכרם ובניו (1998) בע״מ, סניף חולון והמרכז, מחלקת בשר טרי, עופות, דגים ומוצרים קפואים למוסדות';
    const d = { ...data('כפר הזיתים'), topSuppliers: [{ name: 'Strauss', nameEn: null, leakAgorot: 100, leakPct: 0.01 }, { name: long, nameEn: null, leakAgorot: 100, leakPct: 0.01 }] } as unknown as MonthlyReportData;
    const he = await draw(d);
    expect(he).toContain('Strauss .1');
    const lines = he.split('\n').filter((l) => l.includes(back('הכרם')) || l.includes(back('למוסדות')));
    expect(lines).toHaveLength(2);
    // The same order inside an English line, where a number would otherwise split a Hebrew name.
    for (const text of [he, await draw(d, 'en')]) expect(text).toContain(`${back('בע״מ,')} (1998) ${back('קצביית הכרם ובניו')}`);
  });
});

describe('the next steps, for one and for several', () => {
  const f = { ils: (a: string | number) => `${Number(a) / 100} ₪`, pct: () => '' };
  const say = (locale: 'he' | 'en', count: number) => {
    const a = reportCopy(locale).action;
    const p = { count, agorot: 8000 };
    return [a.chaseOverdue(p, f), a.decideOpen(p, f), a.sendClaims(p, f), a.linkPending(p), a.finishCounts(p), a.answerQuestions(p)];
  };
  it('one of a thing', () => {
    expect(say('he', 1)).toEqual([
      'לתזכר בקשת זיכוי אחת באיחור (80 ₪)',
      'להחליט על פער פתוח אחד (80 ₪)',
      'לשלוח בקשת זיכוי על פער אחד (80 ₪)',
      'לשייך חשבונית ממתינה אחת להזמנה',
      'לסיים ספירת סחורה לחשבונית אחת שמחכה',
      'לענות על "זה אותו מוצר?" — חשבונית אחת מחכה לשאלה',
    ]);
    expect(say('en', 1)).toEqual([
      'Chase 1 overdue credit request (80 ₪)',
      'Decide on 1 open discrepancy (80 ₪)',
      'Send a credit request for 1 discrepancy (80 ₪)',
      'Link 1 pending invoice to its order',
      'Finish the delivery count for 1 waiting invoice',
      'Answer "Is this the same product?" — 1 invoice is waiting for a question',
    ]);
  });
  it('several, as before', () => {
    expect(say('he', 4)).toEqual([
      'לתזכר 4 בקשות זיכוי באיחור (80 ₪)',
      'להחליט על 4 פערים פתוחים (80 ₪)',
      'לשלוח בקשות זיכוי על 4 פערים (80 ₪)',
      'לשייך 4 חשבוניות ממתינות להזמנה',
      'לסיים ספירת סחורה ל־4 חשבוניות שמחכות',
      'לענות על "זה אותו מוצר?" — 4 חשבוניות מחכות לשאלה',
    ]);
    expect(say('en', 4)[2]).toBe('Send credit requests for 4 discrepancies (80 ₪)');
  });
});
