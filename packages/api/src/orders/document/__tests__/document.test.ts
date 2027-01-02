import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
  applyOrderDocumentExtensions,
  buildOrderDocument,
  isContractPrice,
  priceFootnote,
  decimalToScaled,
  ilsFromAgorot,
  lineTotalAgorot,
  renderOrderEmailText,
  renderOrderPdf,
  renderOrderWhatsappText,
  visualRtl,
  type BuildOrderDocumentInput,
} from '..';
import { isolated, visualLine } from '../bidi';
import { drawChunks } from '../pdf';
import { renderSupplierMessage } from '../../supplierMessage';
import { pdfLeftEdge, pdfPages } from '../../../__tests__/helpers/pdf-text';

const base: BuildOrderDocumentInput = {
  restaurantName: 'מסעדת הדגמה',
  supplierName: 'ירקות השרון',
  poId: '1a2b3c4d-0000-4000-8000-000000000000',
  placedAt: new Date('2026-10-24T22:30:00Z'), // 25.10 01:30 in Israel
  expectedDeliveryAt: new Date('2026-10-26T05:00:00Z'),
  timezone: 'Asia/Jerusalem',
  notes: null,
  showPrices: true,
  lines: [
    { rawDescription: 'עגבניות', supplierSku: 'TOM-01', qtyOrdered: '2.500', unit: 'ק״ג', unitPriceExpected: '7.3330' },
    { rawDescription: 'מלפפונים', supplierSku: null, qtyOrdered: '3.000', unit: 'ק״ג', unitPriceExpected: '4.2000' },
    { rawDescription: 'פטרוזיליה', supplierSku: null, qtyOrdered: '1.000', unit: 'צרור', unitPriceExpected: null },
  ],
};

describe('integer-agorot money', () => {
  it('decimalToScaled is exact and half-up', () => {
    expect(decimalToScaled('12.345', 2)).toBe(1235);
    expect(decimalToScaled('12.344', 2)).toBe(1234);
    expect(decimalToScaled('0.1', 4)).toBe(1000);
    expect(decimalToScaled('-1.005', 2)).toBe(-101);
    expect(decimalToScaled(null, 2)).toBeNull();
    expect(decimalToScaled('abc', 2)).toBeNull();
  });

  it('lineTotalAgorot rounds once, half-up, with no float drift', () => {
    expect(lineTotalAgorot('2.500', '7.3330')).toBe(1833); // 18.3325
    expect(lineTotalAgorot('3', '0.1')).toBe(30); // float: 0.30000000000000004
    expect(lineTotalAgorot('1.001', '0.0050')).toBe(1); // 0.005005 → 1 agora
    expect(lineTotalAgorot('0.333', '1.5000')).toBe(50); // 0.4995 → 0.50
    expect(lineTotalAgorot('3', '')).toBeNull();
  });

  it('the order total is the sum of priced line totals', () => {
    const doc = buildOrderDocument(base);
    expect(doc.lines.map((l) => l.lineTotalAgorot)).toEqual([1833, 1260, null]);
    expect(doc.totalAgorot).toBe(3093);
    expect(doc.hasUnpricedLines).toBe(true);
    expect(doc.orderRef).toBe('1A2B3C4D');
    expect(doc.orderDate).toBe('25.10.2026');
    expect(doc.deliveryDate).toBe('26.10.2026');
  });

  it('ilsFromAgorot prints two decimals with no bidi control marks', () => {
    expect(ilsFromAgorot(3093)).toBe('30.93 ₪');
    expect(ilsFromAgorot(123456)).toBe('1,234.56 ₪');
    expect(ilsFromAgorot(3093)).not.toMatch(/[‎‏؜]/);
  });
});

describe('text renderers', () => {
  it('an English product name does not part the quantity from its unit', () => {
    const line = { ...base.lines[0]!, rawDescription: 'Mozzarella di Bufala' };
    const doc = buildOrderDocument({ ...base, showPrices: false, lines: [line] });
    const plain = renderSupplierMessage({
      supplierName: base.supplierName,
      restaurant: { name: base.restaurantName },
      contact: { name: 'Dana', phone: '050-1234567' },
      expectedDeliveryAt: null,
      lines: [{ name: line.rawDescription, qtyOrdered: line.qtyOrdered, unit: line.unit }],
      tz: base.timezone,
    }).body;
    // The isolate also leaves the line's direction to its Hebrew words, in apps that take it from the first letter.
    const name = '\u2068Mozzarella di Bufala\u2069';
    expect(plain).toContain(`• ${name} — 2.5 ק״ג`);
    expect(plain).toContain('איש קשר: \u2068Dana\u2069 · 050-1234567');
    expect(renderOrderEmailText(doc)).toContain(`${name} — 2.5 ק״ג`);
    expect(renderOrderWhatsappText(doc)).toContain(`${name} 2.5 ק״ג`);
  });

  it('email text lists SKU, agreed price, line totals and the order total', () => {
    const text = renderOrderEmailText(buildOrderDocument(base));
    expect(text).toContain('• מק״ט TOM-01 · עגבניות — 2.5 ק״ג × 7.33 ₪ = 18.33 ₪');
    expect(text).toContain('• מלפפונים — 3 ק״ג × 4.20 ₪ = 12.60 ₪');
    expect(text).toContain('פטרוזיליה — 1 צרור (ללא מחיר)');
    expect(text).toContain('סה״כ הזמנה (לפני מע״מ): 30.93 ₪');
  });

  it('whatsapp text is compact and priced', () => {
    const text = renderOrderWhatsappText(buildOrderDocument(base));
    expect(text).toContain('*הזמנה 1A2B3C4D* — מסעדת הדגמה');
    expect(text).toContain('[TOM-01] עגבניות 2.5 ק״ג × 7.33 ₪ = 18.33 ₪');
    expect(text).toContain('*סה״כ: 30.93 ₪*');
  });

  it('showPrices=false drops every price and total but keeps SKU + quantity', () => {
    const doc = buildOrderDocument({ ...base, showPrices: false });
    for (const text of [renderOrderEmailText(doc), renderOrderWhatsappText(doc)]) {
      expect(text).toContain('TOM-01');
      expect(text).toContain('2.5 ק״ג');
      expect(text).not.toContain('₪');
      expect(text).not.toContain('סה״כ');
    }
  });

  it('extensions append lines to every rendering (S11 hook), async and with context', async () => {
    const seen: string[] = [];
    const doc = await applyOrderDocumentExtensions(
      buildOrderDocument(base),
      [
        async (d, ctx) => {
          seen.push(`${ctx.mode}:${ctx.poId}`);
          return [`אישור: https://x.test/c/${d.orderRef}`];
        },
        () => ['  '],
      ],
      { db: {} as never, restaurantId: 'r', poId: base.poId, userId: null, mode: 'send' },
    );
    expect(seen).toEqual([`send:${base.poId}`]);
    expect(doc.extraLines).toEqual(['אישור: https://x.test/c/1A2B3C4D']);
    expect(renderOrderEmailText(doc)).toContain('אישור: https://x.test/c/1A2B3C4D');
    expect(renderOrderWhatsappText(doc)).toContain('אישור: https://x.test/c/1A2B3C4D');
  });
});

describe('"agreed" only for contract prices', () => {
  it('without contract lines no price is called agreed', async () => {
    const doc = buildOrderDocument(base);
    const text = renderOrderEmailText(doc);
    expect(text).not.toMatch(/מוסכ|חוזה/);
    expect(text).toContain('המחירים הם מחירי ההזמנה.');
    expect(renderOrderWhatsappText(doc)).not.toMatch(/מוסכ|חוזה/);
    expect(priceFootnote(doc)).toEqual(['המחירים הם מחירי ההזמנה.']);
  });

  it('marks verified contract lines and words the footnote by how many there are', () => {
    const mixed = buildOrderDocument({ ...base, lines: base.lines.map((l, i) => ({ ...l, contractPrice: i === 0 })) });
    expect(mixed.lines.map((l) => l.contractPrice)).toEqual([true, false, false]);
    const text = renderOrderEmailText(mixed);
    expect(text).toContain('× 7.33 ₪ (מחיר חוזה) = 18.33 ₪');
    expect(text).toContain('• מלפפונים — 3 ק״ג × 4.20 ₪ = 12.60 ₪');
    expect(priceFootnote(mixed)).toEqual(['מחירים המסומנים "מחיר חוזה" הם המחירים המוסכמים בחוזה; שאר המחירים הם מחירי ההזמנה.']);
    expect(renderOrderWhatsappText(mixed)).toContain('7.33 ₪ (חוזה)');

    const allContract = buildOrderDocument({ ...base, lines: base.lines.slice(0, 2).map((l) => ({ ...l, contractPrice: true })) });
    expect(priceFootnote(allContract)).toEqual(['המחירים הם מחירי החוזה המוסכמים. חיוב בחשבונית מעבר להם ייבדק.']);
  });

  it('an unpriced line is never a contract line', () => {
    const doc = buildOrderDocument({ ...base, lines: [{ ...base.lines[2]!, contractPrice: true }] });
    expect(doc.lines[0]!.contractPrice).toBe(false);
    expect(priceFootnote(doc)).toEqual([]);
  });

  it('isContractPrice compares to the agora', () => {
    expect(isContractPrice('7.3300', 7.33)).toBe(true);
    expect(isContractPrice('7.3349', 7.33)).toBe(true);
    expect(isContractPrice('7.3400', 7.33)).toBe(false);
    expect(isContractPrice(null, 7.33)).toBe(false);
    expect(isContractPrice('7.33', undefined)).toBe(false);
  });
});

describe('PDF', () => {
  it('visualRtl keeps numbers/Latin runs and reverses Hebrew runs', () => {
    expect(visualRtl('שלום')).toBe('םולש');
    expect(visualRtl('סה״כ: 30.93 ₪')).toBe('₪ 30.93 :כ״הס');
    expect(visualRtl('30.93 ₪')).toBe('₪ 30.93'); // with no Hebrew letter beside it too
    expect(visualRtl('מק״ט TOM-01')).toBe('TOM-01 ט״קמ');
    expect(visualRtl('(דלת)')).toBe('(תלד)');
  });

  it('a name with quotes, brackets and numbers reads in its order', () => {
    expect(visualRtl('קמח "00" (25 ק״ג)')).toBe('(ג״ק 25) "00" חמק');
    expect(visualRtl('גבינה צפתית 5%')).toBe('5% תיתפצ הניבג');
    expect(visualRtl('קולה Coca-Cola (Zero) 330 מ״ל')).toBe('ל״מ Coca-Cola (Zero) 330 הלוק');
    expect(visualRtl('קולה (Zero) 330 מ״ל')).toBe('ל״מ 330 (Zero) הלוק');
    expect(visualRtl(`מאת: ${isolated('Coca-Cola Ltd. (Israel)')}`)).toBe('Coca-Cola Ltd. (Israel) :תאמ');
    expect(visualRtl(isolated('Coca-Cola Ltd.'))).toBe('Coca-Cola Ltd.');
    expect(visualLine(`1. ${isolated('קצביית הכרם (1998) בע״מ')} · 2.1%`, 'ltr')).toBe('1. מ״עב (1998) םרכה תייבצק · 2.1%');
  });

  it('drawChunks isolates each Hebrew glyph so the layout engine cannot re-reverse it', () => {
    expect(drawChunks('30.93 ₪ :כ״הס')).toEqual(['30.93 ₪ :', 'כ', '״', 'ה', 'ס']);
  });

  it('renders a valid PDF with and without prices', async () => {
    for (const showPrices of [true, false]) {
      const bytes = await renderOrderPdf(buildOrderDocument({ ...base, showPrices, notes: 'נא להגיע עד 10:00' }));
      expect(Buffer.from(bytes.subarray(0, 5)).toString()).toBe('%PDF-');
      expect(bytes.length).toBeGreaterThan(5_000);
    }
  });

  // The supplier works from this page: what does not fit in one line goes on in the next, and no number is cut.
  const draw = async (o: Partial<BuildOrderDocumentInput>) => {
    const bytes = await renderOrderPdf(buildOrderDocument({ ...base, ...o }));
    expect(await pdfLeftEdge(bytes)).toBeGreaterThanOrEqual(40);
    return (await pdfPages(bytes)).join('\n');
  };
  const whole = (text: string, words: string) => {
    for (const w of words.split(/\s+/)) expect(text, w).toContain(visualRtl(w));
    expect(text).not.toContain('…');
  };

  it('a long note, a long name and a long company name are whole', async () => {
    const notes = 'נא להגיע עד 10:00 בבוקר דרך הכניסה האחורית, לצלצל לטלפון 050-1234567 לפני ההגעה, ולהביא תעודת משלוח מקורית.\nתודה על השירות';
    const rawDescription = 'חזה עוף טרי ללא עור, ללא עצם, ארוז בוואקום במשקל משתנה';
    const supplierName = 'שטראוס גרופ בע״מ, מחלקת מוצרי חלב ומעדנים, מרכז ההפצה הארצי ראשון לציון';
    for (const showPrices of [true, false]) whole(await draw({ showPrices, notes, supplierName, lines: [{ ...base.lines[0]!, rawDescription }] }), `${notes} ${rawDescription} ${supplierName}`);
  });

  it('₪ stands left of its digits; a barcode, a big quantity and a big sum are whole', async () => {
    const text = await draw({ lines: [{ ...base.lines[0]!, supplierSku: '7290000123456', qtyOrdered: '12345.675', unitPriceExpected: '1234.5600', contractPrice: true }] });
    for (const n of ['7290000123456', '12345.675', '₪ 1,234.56', '₪ 15,241,476.53']) expect(text).toContain(n);
    expect(text).not.toMatch(/\d ₪|…/);
  });

  it('the confirmation link is whole, on one line', async () => {
    const url = `https://app.example.test/s/o/${'aB3-_x'.repeat(14)}-`;
    const text = await draw({ extraLines: [`לאישור ההזמנה, סימון חוסרים או הצעת מחיר: ${url}`] });
    expect(text.split('\n')).toContain(url);
  });

  it('long orders paginate', async () => {
    const lines = Array.from({ length: 80 }, (_, i) => ({ ...base.lines[0]!, rawDescription: `פריט ${i + 1}` }));
    const bytes = await renderOrderPdf(buildOrderDocument({ ...base, lines }));
    expect((await PDFDocument.load(bytes)).getPageCount()).toBeGreaterThan(1);
  });
});
