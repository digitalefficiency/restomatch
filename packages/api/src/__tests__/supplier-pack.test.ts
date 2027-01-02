import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { SupplierPricePoint } from '@restomatch/charts';
import { knownTotal, median, monthsOf, packPeriod, priceItems, riseItems, thin } from '../supplierPack/facts';
import { packDocument, PACK_SECTIONS } from '../supplierPack/document';
import type { SupplierPack } from '../supplierPack/load';
import { renderPackPdf } from '../supplierPack/pdf';
import { priceReply } from '../supplierPack/reply';
import { visualRtl } from '../orders/document/bidi';
import { visualOrder } from '../reports/bidi';
import { pdfLeftEdge, pdfPages } from './helpers/pdf-text';

/** AU-22 · the pure half: the period, the facts, the shared copy and the reply. */
const point = (productId: string, day: string, price: number, qty: number | null = 10): SupplierPricePoint => ({ productId, name: productId, nameEn: null, category: null, unit: 'ק״ג', day, at: new Date(`${day}T09:00:00Z`), price, qty });
const H2 = { from: '2026-07-01', to: '2026-12-31' };
const rise = (points: SupplierPricePoint[], rules: Parameters<typeof riseItems>[1]['rules'] = []) => riseItems(points, { supplierId: 's', rules, tz: 'Asia/Jerusalem', ...H2 });
const chicken = [point('חזה', '2026-07-05', 30), point('חזה', '2026-08-05', 30), point('חזה', '2026-10-05', 36), point('חזה', '2026-11-05', 36), point('חזה', '2026-12-05', 36)];

describe('the period', () => {
  it('is whole calendar months, before the present one', () => {
    expect(packPeriod(6, '2026-11-07')).toEqual({ from: '2026-05-01', to: '2026-10-31' });
    expect(packPeriod(3, '2027-01-01')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(packPeriod(12, '2028-03-31')).toEqual({ from: '2027-03-01', to: '2028-02-29' });
    expect(monthsOf('2026-11-01', 3)).toEqual(['2026-11', '2026-12', '2027-01']);
  });
});

describe('paid prices', () => {
  it('first and last day of the period, biggest spend first, an unknown quantity last', () => {
    const items = priceItems([...chicken, point('מלח', '2026-07-01', 2, null), point('מלח', '2026-09-01', 1, null), point('שמן', '2026-07-01', 50, 1)]);
    expect(items.map((i) => i.name)).toEqual(['חזה', 'שמן', 'מלח']);
    expect(items[0]).toMatchObject({ first: 30, last: 36, change: 0.2, qty: 50, spendAgorot: 168_000, lastDay: '2026-12-05' });
    expect(items[1]).toMatchObject({ first: null, change: null, spark: [], last: 50 }); // one day: nothing to compare
    expect(items[2]).toMatchObject({ change: -0.5, qty: null, spendAgorot: null });
  });
  it('fifteen products, twelve points', () => {
    const many = Array.from({ length: 20 }, (_, i) => point(`p${i}`, '2026-07-01', i + 1));
    expect(priceItems(many)).toHaveLength(15);
    const t = thin(Array.from({ length: 40 }, (_, i) => i), 12);
    expect([t.length, t[0], t[11]]).toEqual([12, 0, 39]);
  });
});

describe('prices that rose', () => {
  it('the estimate is the rise times a month of purchases', () => {
    // 90 days to 31.12 hold three deliveries of 10: 6 × 30 ÷ 3.
    expect(rise(chicken)).toEqual([{ productId: 'חזה', name: 'חזה', nameEn: null, unit: 'ק״ג', from: 30, to: 36, change: 0.2, monthlyAgorot: 6000 }]);
  });
  it('a rise late in the period counts, from the price before it to the last one', () => {
    const weekly = (from: string, prices: number[]) => prices.map((price, i) => point('סלמון', new Date(Date.parse(`${from}T00:00:00Z`) + i * 7 * 86_400_000).toISOString().slice(0, 10), price));
    const late = weekly('2026-07-06', [...Array<number>(22).fill(80), 92, 92, 96]);
    expect(rise(late)).toMatchObject([{ from: 80, to: 96, change: 0.2 }]);
    // It came back down, and then rose again: the second rise is the one that stands.
    const twice = weekly('2026-07-06', [80, 80, 96, 96, 80, 80, 80, 80, 92, 92, 92]);
    expect(rise(twice)).toMatchObject([{ from: 80, to: 92 }]);
    expect(rise(weekly('2026-07-06', [80, 80, 96, 96, 96, 80, 80]))).toEqual([]);
  });
  it('unknown quantities give no estimate, never 0, and come last', () => {
    const noQty = chicken.map((p) => ({ ...p, productId: 'א', name: 'א', qty: null }));
    const res = rise([...noQty, ...chicken]);
    expect(res.map((r) => [r.name, r.monthlyAgorot])).toEqual([['חזה', 6000], ['א', null]]);
    expect(knownTotal(res.map((r) => r.monthlyAgorot))).toBe(6000);
    expect(knownTotal([null])).toBeNull();
  });
  it('a price that went back down is not a rise; the restaurant’s own threshold counts', () => {
    expect(rise([...chicken, point('חזה', '2026-12-20', 30)])).toEqual([]);
    expect(rise(chicken, [{ supplierId: 's', category: null, thresholdPct: 0.5, windowDays: 21, enabled: true }])).toEqual([]);
  });
  it('a median needs three credits', () => {
    expect([median([4, 9]), median([9, 4, 30]), median([1, 2, 4, 9])]).toEqual([null, 9, 3]);
  });
});

const pack = (o: Partial<SupplierPack> = {}): SupplierPack => ({
  supplier: { id: 's', name: 'שטראוס', nameEn: null },
  restaurant: 'כפר הזיתים',
  months: 6,
  ...H2,
  preparedOn: '2027-01-01',
  spend: { totalAgorot: 1_234_500, months: monthsOf(H2.from, 6).map((month) => ({ month, agorot: 205_750 })) },
  prices: priceItems(chicken),
  risen: { items: rise(chicken), totalAgorot: 64_000 },
  agreed: { items: [{ productId: 'חזה', name: 'חזה', nameEn: null, unit: 'ק״ג', agreed: 31.9, lastPaid: 36, lines: 2, overAgorot: 8200, endsOn: '2027-01-31' }], lines: 2, overAgorot: 8200 },
  record: { leakAgorot: 21_300, leakCount: 4, byType: [], sent: { count: 3, agorot: 15_000 }, credited: { count: 0, agorot: 0 }, medianDays: null, waiting: { count: 1, agorot: 5000 } },
  deliveries: { lines: 50, full: 46, share: 0.92 },
  ...o,
});
const words = (p: SupplierPack, sections?: Parameters<typeof packDocument>[1]) => JSON.stringify(packDocument(p, sections));

describe('the shared copy', () => {
  it('holds price history, agreed against billed and our record, unless more is chosen', () => {
    const text = words(pack());
    for (const s of ['מחירים שחויבו, אז ועכשיו', 'המחיר שסוכם מול המחיר שחויב', 'יכול להופיע גם בפערים בחשבוניות.', 'הרישום שלנו', '01.07.2026–31.12.2026', 'הוכן ב-01.01.2027']) expect(text).toContain(s);
    for (const s of ['מחירים שעלו', 'מה נקנה', 'אספקות מלאות', '12,345']) expect(text).not.toContain(s);
    expect(words(pack(), ['deliveries'])).toContain('92% משורות ההזמנה הגיעו מלאות (46 מתוך 50)');
  });
  it('the estimate and the gaps stand apart and are never added together', () => {
    const text = words(pack(), PACK_SECTIONS);
    expect(text).toContain('640.00');
    expect(text).toContain('213.00');
    expect(text).not.toContain('853');
    const risen = JSON.stringify(packDocument(pack(), ['risen']));
    expect(risen).toContain('(הערכה)');
    expect(risen).not.toContain('דליפה');
  });
  it('unknown is said in words, never as 0', () => {
    const none = pack({ spend: { totalAgorot: null, months: [] }, prices: [], record: { ...pack().record, leakAgorot: null }, deliveries: { lines: 0, full: 0, share: null } });
    const doc = packDocument(none, ['purchases', 'prices', 'record', 'deliveries']);
    expect(JSON.stringify(doc).match(/אין מספיק נתונים/g)).toHaveLength(5);
    expect(JSON.stringify(doc)).not.toMatch(/\b0(\.00)? ₪/);
  });
  it('the PDF shows those words, ₪ left of the digits, on numbered pages', async () => {
    const many = pack({ prices: Array.from({ length: 60 }, (_, i) => ({ ...priceItems(chicken)[0]!, productId: `p${i}`, name: `מוצר ${i}` })) });
    const pages = await pdfPages(await renderPackPdf(packDocument(many, PACK_SECTIONS)));
    expect(pages.length).toBeGreaterThan(1);
    pages.forEach((p, i) => expect(p).toContain(visualOrder(`הוכן על ידי RestoMatch עבור כפר הזיתים · עמוד ${i + 1} מתוך ${pages.length}`, 'rtl')));
    const text = pages.join('\n');
    expect(text).toContain(visualOrder('סיכום לפגישה: שטראוס', 'rtl'));
    expect(text).toContain('₪ 31.90');
    expect(text).not.toMatch(/\d ₪/);
    expect(text).not.toContain('?');
  });
  it('a long name is whole in the PDF, with the last day of its agreed price', async () => {
    const name = 'חזה עוף טרי ללא עור, ללא עצם, ארוז בוואקום במשקל משתנה';
    const supplier = 'שטראוס גרופ בע״מ, מחלקת מוצרי חלב ומעדנים, מרכז ההפצה הארצי';
    const agreed = { items: [{ productId: 'a', name, nameEn: null, unit: 'ק״ג', agreed: 31.9, lastPaid: 36, lines: 2, overAgorot: 8200, endsOn: '2027-01-31' }], lines: 2, overAgorot: 8200 };
    const bytes = await renderPackPdf(packDocument(pack({ supplier: { ...pack().supplier, name: supplier }, agreed, prices: [{ ...priceItems(chicken)[0]!, name }] }), PACK_SECTIONS));
    const text = (await pdfPages(bytes)).join('\n');
    for (const w of `${name} (עד 31.01.2027) ${supplier}`.split(' ')) expect(text, w).toContain(visualRtl(w));
    expect(text).not.toContain('…');
    expect(await pdfLeftEdge(bytes)).toBeGreaterThanOrEqual(44);
  });
});

describe('the reply to a price rise', () => {
  const input = {
    supplier: { name: 'שטראוס', nameEn: 'Strauss', contactWhatsapp: '050-1234567', contactEmail: 'sales@example.test' },
    product: { name: 'חזה עוף', nameEn: 'Chicken breast', unit: 'ק״ג' },
    from: 31.9, to: 35.4, agreed: { price: 31.9, validTo: '2026-12-31' }, restaurant: 'כפר הזיתים',
  };
  it('says what changed, what was agreed, and asks', () => {
    const d = priceReply({ ...input, locale: 'he' });
    expect(d.text).toBe('שלום שטראוס, המחיר של חזה עוף עלה מ-31.90 ₪ ל-35.40 ₪ לק״ג, לפני מע״מ. המחיר שסוכם בינינו הוא 31.90 ₪ לק״ג, עד 31.12.2026. נשמח להסבר על השינוי. תודה, כפר הזיתים');
    expect(d.waHref).toBe(`https://wa.me/972501234567?text=${encodeURIComponent(d.text)}`);
    expect(d.mailtoHref).toContain('mailto:sales@example.test?subject=');
  });
  it('in English, and without an agreed price or an address', () => {
    const d = priceReply({ ...input, product: { ...input.product, unit: 'kg' }, supplier: { ...input.supplier, contactEmail: null, contactWhatsapp: null }, agreed: null, locale: 'en' });
    expect(d.text).toBe('Hi Strauss, the price of Chicken breast rose from ₪31.90 to ₪35.40 per kg, before VAT. Could you tell us what changed? Thanks, כפר הזיתים');
    expect([d.waHref, d.mailtoHref]).toEqual([null, null]);
  });
  it('an agreed price that is not lower is not mentioned', () => {
    expect(priceReply({ ...input, agreed: { price: 36, validTo: null }, locale: 'he' }).text).not.toContain('סוכם');
  });
});

it('the pack has no money formatter and no leak rule of its own', () => {
  const dir = fileURLToPath(new URL('../supplierPack/', import.meta.url));
  for (const f of readdirSync(dir)) expect(readFileSync(`${dir}${f}`, 'utf8'), f).not.toMatch(/Intl\.NumberFormat|MISSING_ON_INVOICE/);
});
