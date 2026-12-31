import ExcelJS from 'exceljs';
const { Workbook } = ExcelJS;
import { describe, expect, it } from 'vitest';
import {
  analyzeCatalogRows,
  autoDetectMapping,
  detectVatBasis,
  extractCatalogRows,
  parseCatalogFile,
  parseNumeric,
} from '../catalog/parse';
import {
  detectDecimalStyle,
  exVatPriceUnits,
  parseMoneyCell,
  parsePriceCell,
  priceUnitsToNumeric,
  toPriceUnits,
} from '../lib/parseMoneyCell';

/** Build a real .xlsx buffer from an array-of-arrays (used by the XLSX tests). */
async function xlsxBufferFromAoa(aoa: Array<Array<string | number>>): Promise<Buffer> {
  const wb = new Workbook();
  const ws = wb.addWorksheet('Sheet1');
  for (const row of aoa) ws.addRow(row);
  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

describe('parseNumeric', () => {
  it('strips the shekel sign and parses', () => {
    expect(parseNumeric('₪12.50')).toBe(12.5);
  });
  it('treats comma as thousands when a dot is present', () => {
    expect(parseNumeric('1,234.56')).toBe(1234.56);
  });
  it('treats a lone comma as a decimal separator (European)', () => {
    expect(parseNumeric('12,50')).toBe(12.5);
  });
  it('returns null for empty / non-numeric', () => {
    expect(parseNumeric('')).toBeNull();
    expect(parseNumeric('   ')).toBeNull();
    expect(parseNumeric('abc')).toBeNull();
    expect(parseNumeric(null)).toBeNull();
    expect(parseNumeric(undefined)).toBeNull();
  });
  it('parses a plain integer', () => {
    expect(parseNumeric('5')).toBe(5);
  });
});

describe('autoDetectMapping (Hebrew headers)', () => {
  it('maps common Hebrew price-list headers', () => {
    const mapping = autoDetectMapping(['מק"ט', 'תיאור', 'יחידה', 'מחיר', 'ברקוד']);
    expect(mapping).toMatchObject({
      sku: 'מק"ט',
      name: 'תיאור',
      unit: 'יחידה',
      price: 'מחיר',
      barcode: 'ברקוד',
    });
  });
  it('does not take an item-code column ("קוד פריט") as the product name', () => {
    expect(autoDetectMapping(['קוד פריט', 'שם מוצר', "יח' מידה", 'מחיר'])).toMatchObject({
      sku: 'קוד פריט',
      name: 'שם מוצר',
      price: 'מחיר',
    });
    expect(autoDetectMapping(['Item code', 'Item description', 'Price'])).toMatchObject({
      sku: 'Item code',
      name: 'Item description',
    });
  });
  it('does not assign the same header to two fields', () => {
    const mapping = autoDetectMapping(['שם המוצר', 'מחיר ליחידה']);
    const used = Object.values(mapping);
    expect(new Set(used).size).toBe(used.length);
  });
});

describe('parseCatalogFile + extractCatalogRows (CSV)', () => {
  const csv = ['מק"ט,תיאור,יחידה,מחיר', '1001,עגבניות,ק"ג,8.50', '1002,מלפפון,ק"ג,6.00'].join('\n');

  it('parses headers and rows', async () => {
    const table = await parseCatalogFile({ filename: 'prices.csv', text: csv });
    expect(table.headers).toEqual(expect.arrayContaining(['תיאור', 'מחיר']));
    expect(table.rows).toHaveLength(2);
  });

  it('projects rows onto catalog rows via the auto mapping', async () => {
    const table = await parseCatalogFile({ filename: 'prices.csv', text: csv });
    const rows = extractCatalogRows(table, autoDetectMapping(table.headers));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      supplierSku: '1001',
      supplierNameRaw: 'עגבניות',
      unit: 'ק"ג',
      listPrice: 8.5,
    });
  });

  it('skips rows without a product name', async () => {
    const csvWithBlank = ['מק"ט,תיאור,מחיר', '2001,,9.90', '2002,בצל,4.20'].join('\n');
    const table = await parseCatalogFile({ filename: 'p.csv', text: csvWithBlank });
    const rows = extractCatalogRows(table, autoDetectMapping(table.headers));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.supplierNameRaw).toBe('בצל');
  });

  // papaparse 5.5.5+ picks the separator that cuts the lines most evenly and counts a blank line as a
  // one-column row, so one such line would hand the file to the ";" (or "|") that every name repeats.
  it.each([
    ['only the line break that ends the file', [2, 3, 4], (h: string, [a, b, c]: string[]) => [h, a, b, c, '']],
    ['a blank line under the headers', [3, 4, 5], (h: string, [a, b, c]: string[]) => [h, '', a, b, c, '']],
    ['a blank line between products', [2, 4, 5], (h: string, [a, b, c]: string[]) => [h, a, '', b, c]],
    ['a product that stops after its price', [2, 3, 4], (h: string, [a, b, c]: string[]) => [h, a, b!.replace(/(,[^,]*){2}$/, ''), c]],
  ])('reads the same columns with %s', async (_, lineNumbers, layout) => {
    for (const mark of [';', '|']) {
      const products = ['5%', '9%', '28%'].map((fat, i) => `100${i},גבינה${mark} ${fat}${mark} 250 גרם,יח,1${i}.90,729000${i},12`);
      const text = layout('מק"ט,תיאור,יחידה,מחיר,ברקוד,אריזה', products).join('\r\n');
      const table = await parseCatalogFile({ filename: 'p.csv', text });
      expect(table.headers).toEqual(['מק"ט', 'תיאור', 'יחידה', 'מחיר', 'ברקוד', 'אריזה']);
      expect(table.rowNumbers).toEqual(lineNumbers);
      expect(extractCatalogRows(table, autoDetectMapping(table.headers)).map((r) => [r.supplierNameRaw, r.listPrice])).toEqual([
        [`גבינה${mark} 5%${mark} 250 גרם`, 10.9],
        [`גבינה${mark} 9%${mark} 250 גרם`, 11.9],
        [`גבינה${mark} 28%${mark} 250 גרם`, 12.9],
      ]);
    }
  });

  it('a note after one price leaves every price in its column', async () => {
    const text = 'תיאור | יחידות בארגז,מחיר\nמים מינרלים | 6,120\nקולה | 24,180\nחומוס | 12,150,מבצע';
    const table = await parseCatalogFile({ filename: 'p.csv', text });
    const { rows, held } = analyzeCatalogRows(table, autoDetectMapping(table.headers));
    expect(rows.map((r) => r.listPrice)).toEqual([120, 180]); // cut at the "|", water would cost 6,120
    expect(held.map((h) => h.rawPrice)).toEqual(['150,מבצע']); // a cell too many: the person checks that line
  });
});

describe('parseCatalogFile + extractCatalogRows (XLSX via exceljs)', () => {
  it('parses Hebrew headers and rows from a real .xlsx buffer', async () => {
    const buf = await xlsxBufferFromAoa([
      ['מק"ט', 'תיאור', 'יחידה', 'מחיר'],
      ['1001', 'עגבניות', 'ק"ג', '8.50'],
      ['1002', 'מלפפון', 'ק"ג', 6],
    ]);
    const table = await parseCatalogFile({ filename: 'prices.xlsx', base64: buf.toString('base64') });
    expect(table.headers).toEqual(expect.arrayContaining(['תיאור', 'מחיר']));
    expect(table.rows).toHaveLength(2);

    const rows = extractCatalogRows(table, autoDetectMapping(table.headers));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      supplierSku: '1001',
      supplierNameRaw: 'עגבניות',
      unit: 'ק"ג',
      listPrice: 8.5,
    });
    expect(rows[1]!.listPrice).toBe(6);
  });

  it('does not pollute Object.prototype from a hostile __proto__ header', async () => {
    const buf = await xlsxBufferFromAoa([
      ['__proto__', 'constructor', 'תיאור', 'מחיר'],
      ['polluted', 'evil', 'בצל', '4.20'],
    ]);
    const table = await parseCatalogFile({ filename: 'evil.xlsx', base64: buf.toString('base64') });
    // The parse must not have mutated the global prototype chain.
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype).not.toHaveProperty('polluted');
    // The legitimate row data is still readable.
    const rows = extractCatalogRows(table, autoDetectMapping(table.headers));
    expect(rows[0]!.supplierNameRaw).toBe('בצל');
  });

  it('rejects an oversized spreadsheet before parsing', async () => {
    // 10 MiB + 1 byte of arbitrary bytes — must be refused by the size guard,
    // not handed to the parser.
    const oversized = Buffer.alloc(10 * 1024 * 1024 + 1, 0x41);
    await expect(
      parseCatalogFile({ filename: 'huge.xlsx', base64: oversized.toString('base64') }),
    ).rejects.toThrow(/גדול מדי/);
  });
});

// ── W1-10 · price-list money safety (catalog-02 / -37) ─────────────────────────
describe('strict money cells (catalog-02: "1,250" was stored as ₪1.25)', () => {
  it.each([
    ['1,250', 1250],
    ['₪1,250', 1250],
    ['1,250,000', 1_250_000],
    ['12,90', 12.9],
    ['7,5', 7.5],
    ['1,250.00', 1250],
    ['₪ 2,400', 2400],
    ['2,400 ₪', 2400],
    ['12.5', 12.5],
    ['1250', 1250],
    ['0', 0],
    ['45 ש"ח', 45],
  ])('%s → %d', (raw, expected) => {
    expect(parseMoneyCell(raw)).toEqual({ kind: 'ok', value: expected });
    expect(parseNumeric(raw)).toBe(expected);
  });
  it.each(['-5', '(5)', '1e3', '1,23456', '1.250,5', 'abc', '₪', '12-', '1,25,0'])('rejects %s', (raw) => {
    expect(parseMoneyCell(raw).kind).toBe('invalid');
    expect(parseNumeric(raw)).toBeNull();
  });
  it('empty is empty, not invalid', () => {
    expect(parseMoneyCell('  ')).toEqual({ kind: 'empty' });
    expect(parseMoneyCell(null)).toEqual({ kind: 'empty' });
  });
  it('a comma-decimal file ("1.250,00" in its own cells) reads dots as thousands', () => {
    expect(detectDecimalStyle(['12', '1.250,00', '7,5'])).toBe('comma');
    expect(detectDecimalStyle(['1,250', '12,90'])).toBe('auto');
    expect(parseMoneyCell('1.250,50', 'comma')).toEqual({ kind: 'ok', value: 1250.5 });
    expect(parseMoneyCell('7,5', 'comma')).toEqual({ kind: 'ok', value: 7.5 });
    expect(parseMoneyCell('1.250', 'comma')).toEqual({ kind: 'ok', value: 1250 });
    expect(parseMoneyCell('-5', 'comma').kind).toBe('invalid');
  });
  it('the contract importer keeps its number-or-null API on the same parser', () => {
    expect(parsePriceCell('1,250')).toBe(1250);
    expect(parsePriceCell('12,5')).toBe(12.5);
    expect(parsePriceCell('-5')).toBeNull();
  });
});

describe('analyzeCatalogRows: held rows, VAT basis', () => {
  const table = {
    headers: ['מק"ט', 'תיאור', 'מחיר'],
    rows: [
      { 'מק"ט': 'A1', תיאור: 'שמן זית 18 ל׳', מחיר: '1,250' },
      { 'מק"ט': 'A2', תיאור: 'אורז יסמין', מחיר: '12,90' },
      { 'מק"ט': 'A3', תיאור: 'מלח', מחיר: '-5' },
      { 'מק"ט': 'A4', תיאור: 'סוכר', מחיר: 'לפי משקל' },
      { 'מק"ט': 'A5', תיאור: 'פלפל', מחיר: '' },
    ],
  };
  const mapping = { sku: 'מק"ט', name: 'תיאור', price: 'מחיר' };

  it('commits only readable prices and lists the rest as held ("מחיר לא ברור")', () => {
    const a = analyzeCatalogRows(table, mapping);
    expect(a.rows.map((r) => [r.supplierSku, r.listPrice])).toEqual([
      ['A1', 1250],
      ['A2', 12.9],
      ['A5', null],
    ]);
    expect(a.held).toEqual([
      // Spreadsheet line numbers: the header is line 1, so the 3rd data row is line 4.
      { rowNumber: 4, supplierNameRaw: 'מלח', supplierSku: 'A3', rawPrice: '-5', reason: 'UNCLEAR_PRICE' },
      { rowNumber: 5, supplierNameRaw: 'סוכר', supplierSku: 'A4', rawPrice: 'לפי משקל', reason: 'UNCLEAR_PRICE' },
    ]);
    // The worker's path uses the same rows: a held row can never be stored as a guess.
    expect(extractCatalogRows(table, mapping).map((r) => r.supplierSku)).toEqual(['A1', 'A2', 'A5']);
  });

  it('converts a VAT-inclusive list to ex-VAT with the restaurant rate (half-up, 4 dp)', () => {
    const a = analyzeCatalogRows(table, { ...mapping, vatBasis: 'inc', vatRate: '0.1800' });
    // 1250 / 1.18 = 1059.32203… → 1059.3220 ; 12.90 / 1.18 = 10.93220… → 10.9322
    expect(a.rows.map((r) => r.listPrice)).toEqual([1059.322, 10.9322, null]);
    expect(analyzeCatalogRows(table, { ...mapping, vatBasis: 'ex', vatRate: '0.18' }).rows[0]!.listPrice).toBe(1250);
  });

  it('half-up at the 4th decimal in integer price units', () => {
    expect(exVatPriceUnits(toPriceUnits(118), 0.18)).toBe(1_000_000);
    expect(priceUnitsToNumeric(exVatPriceUnits(toPriceUnits(1), 0.18))).toBe('0.8475'); // 0.847457…
    expect(priceUnitsToNumeric(123_456)).toBe('12.3456');
  });

  it('pre-sets the VAT basis from the PRICE column\'s header only', () => {
    expect(detectVatBasis('מחיר כולל מע"מ')).toBe('inc');
    expect(detectVatBasis('מחיר כולל מע״מ')).toBe('inc');
    expect(detectVatBasis('Price incl. VAT')).toBe('inc');
    expect(detectVatBasis('מחיר לא כולל מע"מ')).toBe('ex');
    expect(detectVatBasis('מחיר')).toBeNull();
    expect(detectVatBasis(undefined)).toBeNull();
  });

  it('reads a comma-decimal file per its own locale', () => {
    const t = {
      headers: ['תיאור', 'מחיר'],
      rows: [
        { תיאור: 'שמן', מחיר: '1.250,00' },
        { תיאור: 'מלח', מחיר: '7,5' },
      ],
    };
    const a = analyzeCatalogRows(t, { name: 'תיאור', price: 'מחיר' });
    expect(a.decimal).toBe('comma');
    expect(a.rows.map((r) => r.listPrice)).toEqual([1250, 7.5]);
  });
});

// ── W1-10 review fixes ─────────────────────────────────────────────────────────
describe('review: "0,125" is a decimal, never thousands (finding 3)', () => {
  it.each([
    ['0,125', 0.125],
    ['0,750', 0.75],
    ['₪0,125', 0.125],
    ['0,5', 0.5],
  ])('%s → %d', (raw, expected) => {
    expect(parseMoneyCell(raw)).toEqual({ kind: 'ok', value: expected });
  });
  it('real thousands still group: "1,250" → 1250, "10,125" → 10125', () => {
    expect(parseNumeric('1,250')).toBe(1250);
    expect(parseNumeric('10,125')).toBe(10125);
  });
  it('a comma-decimal file never reads "0.125" as thousands', () => {
    expect(parseMoneyCell('0.125', 'comma')).toEqual({ kind: 'ok', value: 0.125 });
  });
  it('a single comma before 3–4 digits that is not a thousands group is a decimal comma', () => {
    expect(parseMoneyCell('1,2345')).toEqual({ kind: 'ok', value: 1.2345 });
  });
});

describe('review: typed Excel numbers and real row numbers (findings 6, 12)', () => {
  it('a comma-decimal column keeps a typed number as is (no 1000× re-read)', async () => {
    const buf = await xlsxBufferFromAoa([
      ['תיאור', 'מחיר'],
      ['שמן', '1.250,00'],
      ['מלח', 1.125],
      [],
      ['סוכר', 'abc'],
    ]);
    const table = await parseCatalogFile({ filename: 'p.xlsx', base64: buf.toString('base64') });
    const a = analyzeCatalogRows(table, { name: 'תיאור', price: 'מחיר' });
    expect(a.decimal).toBe('comma');
    expect(a.rows.map((r) => [r.supplierNameRaw, r.listPrice, r.rowNumber])).toEqual([
      ['שמן', 1250, 2],
      ['מלח', 1.125, 3],
    ]);
    // The blank row 4 is skipped but row 5 keeps its number.
    expect(a.held.map((h) => h.rowNumber)).toEqual([5]);
  });
  it('a CSV keeps its line numbers across blank lines', async () => {
    const table = await parseCatalogFile({ filename: 'p.csv', text: 'תיאור,מחיר\nשמן,10\n\nמלח,-5\n' });
    expect(analyzeCatalogRows(table, { name: 'תיאור', price: 'מחיר' }).held[0]!.rowNumber).toBe(4);
  });
});

describe('a line that a comma without quotes cut in the wrong place ("3,261.50" read as ₪3)', () => {
  /** What the import does with a CSV: the prices it stores, and the lines it holds with what the person sees. */
  async function read(...lines: string[]) {
    const table = await parseCatalogFile({ filename: 'p.csv', text: lines.join('\n') });
    const mapping = autoDetectMapping(table.headers);
    const { rows, held } = analyzeCatalogRows(table, mapping);
    // The worker's path holds the same lines.
    expect(extractCatalogRows(table, mapping).map((r) => r.supplierNameRaw)).toEqual(rows.map((r) => r.supplierNameRaw));
    return { prices: rows.map((r) => r.listPrice), held: held.map((h) => [h.rowNumber, h.rawPrice, h.reason]) };
  }
  const UNIT_THEN_PRICE = 'מק"ט,תיאור,יחידה,מחיר';
  const PRICE_THEN_UNIT = 'מק"ט,תיאור,מחיר,יחידה';

  it('is held with the price as the file has it, and the rest of the file is read', async () => {
    expect(await read(UNIT_THEN_PRICE, '1000,עגבניות,קג,8.50', '1001,אנטריקוט טרי,קג,3,261.50')).toEqual({
      prices: [8.5],
      held: [[3, '3,261.50', 'BAD_ROW']],
    });
    expect(await read(PRICE_THEN_UNIT, '1000,עגבניות,8.50,קג', '1001,אנטריקוט טרי,3,261.50,קג')).toEqual({
      prices: [8.5],
      held: [[3, '3,261.50', 'BAD_ROW']],
    });
  });

  it('in quotes the same price is read, not held', async () => {
    expect(await read(UNIT_THEN_PRICE, '1001,אנטריקוט טרי,קג,"3,261.50"')).toEqual({ prices: [3261.5], held: [] });
  });

  it.each([
    ['a thousands comma without decimals', '1001,אנטריקוט,קג,1,250', '1,250'],
    ['a decimal comma', '1001,אנטריקוט,קג,45,90', '45,90'],
    ['dots for thousands and a decimal comma', '1001,אנטריקוט,קג,1.250,00', '1.250,00'],
    ['a currency sign', '1001,אנטריקוט,קג,₪3,261.50', '₪3,261.50'],
    ['a comma in the name', '1001,גבינה צהובה, פרוסה,קג,39.90', 'קג,39.90'],
    ['a comma in the name, with a number where the price stands', '1001,קוטג׳, 5,קג,5.90', 'קג,5.90'],
  ])('%s is the same fault', async (_, line, inFile) => {
    expect(await read(UNIT_THEN_PRICE, '1000,עגבניות,קג,8.50', line)).toEqual({ prices: [8.5], held: [[3, inFile, 'BAD_ROW']] });
  });

  it('a blank cell at the end does not clear a line: its unit is empty and its price is wrong', async () => {
    expect(await read(PRICE_THEN_UNIT, '1000,עגבניות,8.50,קג', '1001,אנטריקוט,3,261.50,', '1002,מלפפון,6.90,')).toEqual({
      prices: [8.5, 6.9],
      held: [[3, '3,261.50', 'BAD_ROW']],
    });
  });

  it('a file whose every line ends with a comma is read, except the cut line', async () => {
    for (const head of [PRICE_THEN_UNIT, `${PRICE_THEN_UNIT},`]) {
      const fine = ['1000,עגבניות,8.50,קג,', '1002,מלפפון,6.90,,', '1003,חסה,5,יח,'];
      expect(await read(head, ...fine)).toEqual({ prices: [8.5, 6.9, 5], held: [] });
      expect(await read(head, ...fine, '1001,אנטריקוט,3,261.50,קג,', '1004,פילה,4,100.00,,')).toEqual({
        prices: [8.5, 6.9, 5],
        held: [
          [5, '3,261.50', 'BAD_ROW'],
          [6, '4,100.00', 'BAD_ROW'],
        ],
      });
    }
  });

  it('one line without the comma that ends all the others does not hold the file', async () => {
    const lines = ['1000,עגבניות,8.50,קג,', '1001,מלפפון,6.90,קג,', '1002,חסה,5,יח,'];
    expect(await read(PRICE_THEN_UNIT, ...lines, '1003,בצל,4.20,קג')).toEqual({ prices: [8.5, 6.9, 5, 4.2], held: [] });
  });

  it.each([
    ['are most of the file', 'מק"ט,תיאור,מחיר,כמות', ['1001,אנטריקוט,1,250,', '1002,פילה,2,100,', '1003,סינטה,1,890,'], ['1004,מים,8.50,6', '1005,קולה,6.90,12']],
    ['are the whole file', PRICE_THEN_UNIT, ['1001,אנטריקוט,1,250,', '1002,פילה,2,100,'], []],
    ['are a whole file with decimal commas', 'תיאור,מחיר,הערות', ['קמח,45,90,', 'סוכר,6,05,', 'מלח,3,50,'], []],
  ])('cut lines are held also when they %s', async (_, head, cut, fine) => {
    const { prices, held } = await read(head, ...cut, ...fine);
    expect(prices).toEqual(fine.map((l) => Number(l.split(',')[2])));
    expect(held).toHaveLength(cut.length);
  });

  it.each(['3,261.50', '1,250', '45,90'])('%s is held also in a file of one line, with and without the empty unit at its end', async (price) => {
    for (const end of ['', ',', ',קג']) {
      expect(await read(PRICE_THEN_UNIT, `1001,אנטריקוט,${price}${end}`)).toEqual({ prices: [], held: [[2, price, 'BAD_ROW']] });
    }
  });

  it('a line shorter than the headers is read as before', async () => {
    const head = 'מק"ט,תיאור,מחיר,יחידה,ברקוד,אריזה';
    expect(await read(head, '1000,עגבניות,8.50', '1001,מלפפון,6.90,קג', '1002,חסה,5,יח,7290000000011,6', '1003,בצל')).toEqual({
      prices: [8.5, 6.9, 5, null],
      held: [],
    });
  });

  it.each([
    ['the number that completes the price stands where the others have a unit', '1001,אנטריקוט,3,261.50', '3,261.50'],
    ['the same without decimals', '1001,אנטריקוט,1,250', '1,250'],
    ['a decimal comma', '1001,אנטריקוט,45,90', '45,90'],
    ['a comma in the name moved the price one cell on', '1001,קוטג׳, 5,5.90', '5,5.90'],
  ])('with the right number of cells: %s', async (_, line, inFile) => {
    expect(await read(PRICE_THEN_UNIT, '1000,עגבניות,8.50,קג', '1002,חסה,5,יח', line)).toEqual({
      prices: [8.5, 5],
      held: [[4, inFile, 'BAD_ROW']],
    });
  });

  it('with the right number of cells, though a comma in another name moved a whole price into the unit', async () => {
    const lines = ['1000,עגבניות,8.50,קג', '1001,אנטריקוט,3,261.50', '1002,גבינה, פרוסה,39.90', '1003,פילה,4,100.00', '1004,סינטה,2,150.00'];
    expect(await read(PRICE_THEN_UNIT, ...lines)).toEqual({
      prices: [8.5],
      held: [
        [3, '3,261.50', 'BAD_ROW'],
        [4, 'פרוסה', 'UNCLEAR_PRICE'],
        [5, '4,100.00', 'BAD_ROW'],
        [6, '2,150.00', 'BAD_ROW'],
      ],
    });
  });

  it('with the right number of cells, where the others have a barcode, or a pack size', async () => {
    expect(await read('תיאור,מחיר,ברקוד', 'לחם,8,7290000000011', 'חלב,6,7290000000028', 'אנטריקוט,1,250')).toEqual({
      prices: [8, 6],
      held: [[4, '1,250', 'BAD_ROW']],
    });
    expect(await read('תיאור,מחיר,יחידות בארגז', 'מים,120,6', 'קולה,45,24', 'אנטריקוט,3,261.50')).toEqual({
      prices: [120, 45],
      held: [[4, '3,261.50', 'BAD_ROW']],
    });
  });

  it.each([
    ['a pack size after whole prices', 'תיאור,מחיר,יחידות בארגז', ['מים,120,6', 'קולה,180,24', 'סודה,90,12'], [120, 180, 90]],
    ['a pack size, with a comma after every line', 'תיאור,מחיר,יחידות בארגז', ['מים,120,6,', 'קולה,180,24,', 'סודה,90,12,'], [120, 180, 90]],
    ['a pack size in few lines, one in words', 'תיאור,מחיר,יחידות בארגז', ['מים,120,12', 'קולה,180', 'סודה,90,24', 'יין,45,בודד'], [120, 180, 90, 45]],
    ['the same price with VAT', 'תיאור,מחיר,מחיר כולל מע"מ', ['שמן,100,118.00', 'קמח,250,295.00', 'יין,90,106.20'], [100, 250, 90]],
    ['the price of a carton', 'תיאור,מחיר,מחיר לקרטון', ['מים,10,100.00', 'קולה,5,60.00', 'סודה,4,120.00'], [10, 5, 4]],
    ['a sale price in one line', 'תיאור,מחיר,מחיר מבצע', ['מים,120', 'קולה,180,144', 'סודה,90'], [120, 180, 90]],
    ['a unit that is a number after a price with decimals', PRICE_THEN_UNIT, ['1,ביצים,45.90,30', '2,חסה,5.50,יח', '3,בצל,4.20,קג'], [45.9, 5.5, 4.2]],
    ['a unit written as a code', PRICE_THEN_UNIT, ['1,ביצים,45,1', '2,חסה,5,2', '3,בצל,4,10'], [45, 5, 4]],
    ['a category code', 'תיאור,מחיר,קטגוריה', ['לחם,8,01', 'חלב,6,02', 'יין,90,11'], [8, 6, 90]],
    ['a barcode', 'תיאור,מחיר,ברקוד', ['לחם,8,7290000000011', 'חלב,6,7290000000028', 'עגבניות,9,4011'], [8, 6, 9]],
    ['a date', 'תיאור,מחיר,עודכן', ['לחם,8,31.12', 'חלב,6,1.12', 'יין,90,15.11'], [8, 6, 90]],
    ['a price in quotes beside a price in quotes', 'תיאור,מחיר,מחיר לקרטון', ['לחם,"8,90","89,00"', 'יין,16,"160,00"'], [8.9, 16]],
  ])('no false alarm: %s', async (_, head, lines, prices) => {
    expect(await read(head, ...lines)).toEqual({ prices, held: [] });
  });

  it('is named by its line in the file, blank lines counted', async () => {
    const { held } = await read(UNIT_THEN_PRICE, '', '1000,עגבניות,קג,8.50', '', '', '1001,אנטריקוט,קג,3,261.50');
    expect(held).toEqual([[6, '3,261.50', 'BAD_ROW']]);
  });

  it('has no say in how the other prices are read', async () => {
    // Its "1.250,00" would make the file comma-decimal, and salt at 1.125 would cost ₪1,125.
    expect(await read('תיאור,יחידה,מחיר', 'מלח,קג,1.125', 'סוכר,קג,"1.250,00",מבצע')).toEqual({
      prices: [1.125],
      held: [[3, '1.250,00,מבצע', 'BAD_ROW']],
    });
  });

  it('is held also when no name is left in it', async () => {
    const table = await parseCatalogFile({ filename: 'p.csv', text: `${UNIT_THEN_PRICE}\n1001,,אנטריקוט,קג,39.90` });
    expect(analyzeCatalogRows(table, autoDetectMapping(table.headers)).held).toEqual([
      { rowNumber: 2, supplierNameRaw: '1001', supplierSku: '1001', rawPrice: 'קג,39.90', reason: 'BAD_ROW' },
    ]);
  });

  it('a spreadsheet has no separators to cut at: the same cells are read as they are', async () => {
    const buf = await xlsxBufferFromAoa([
      ['מק"ט', 'תיאור', 'מחיר', 'יחידה'],
      ['1000', 'עגבניות', '8.50', 'קג'],
      ['1001', 'אנטריקוט', '3', '261.50'],
      ['1002', 'פילה', '3', '261.50', 'קג'],
    ]);
    const table = await parseCatalogFile({ filename: 'p.xlsx', base64: buf.toString('base64') });
    const { rows, held } = analyzeCatalogRows(table, autoDetectMapping(table.headers));
    expect(rows.map((r) => [r.listPrice, r.unit])).toEqual([[8.5, 'קג'], [3, '261.50'], [3, '261.50']]);
    expect(held).toEqual([]);
  });
});
