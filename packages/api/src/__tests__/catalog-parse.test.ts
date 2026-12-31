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
import { findCutLines } from '../lib/cutLines';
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
  /** 15 lines fill the first 16 rows with the headers; the five after them are cut, all in the same rows of 16. */
  const SORTED = Array.from({ length: 20 }, (_, i) => `${1000 + i},פריט ${i},${i < 15 ? `${5 + i}.50` : `${i - 14},250.00`},קג`);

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

  // The advice on the screen (`heldCut`). In the last three nothing was cut: quotes don't free such a line, and
  // "take the comma out" would turn "45,24" (a unit of 24) into ₪4,524.
  it.each([
    [UNIT_THEN_PRICE, '1001,אנטריקוט,קג,3,261.50', '1001,אנטריקוט,קג,3261.50', 3261.5],
    [UNIT_THEN_PRICE, '1001,אנטריקוט,קג,45,90', '1001,אנטריקוט,קג,45.90', 45.9],
    [UNIT_THEN_PRICE, '1001,אנטריקוט,קג,61.50,', '1001,אנטריקוט,קג,61.50', 61.5],
    [UNIT_THEN_PRICE, '1001,גבינה, פרוסה,קג,39.90', '1001,גבינה פרוסה,קג,39.90', 39.9],
    [PRICE_THEN_UNIT, '1001,קולה,45,24', '1001,קולה,45.00,24', 45],
    ['מק"ט,תיאור,מחיר,הערות', '1001,מים,18,2', '1001,מים,18.00,2', 18],
    ['מק"ט,תיאור,מחיר,קוד מחלקה', '1001,חסה,5,000', '1001,חסה,5.00,000', 5],
  ])('a held line is read once its price has agorot and no comma: %s ⏎ %s → %s', async (head, held, fixed, price) => {
    const [before, after] =
      head === UNIT_THEN_PRICE ? ['1000,עגבניות,קג,8.50', '1002,חסה,יח,6.90'] : ['1000,עגבניות,8.50,', '1002,חסה,6.90,'];
    expect((await read(head, before, held, after)).held).toHaveLength(1);
    expect(await read(head, before, fixed, after)).toEqual({ prices: [8.5, price, 6.9], held: [] });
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

  it('a line with one comma too many at its end is held, and shown with that comma', async () => {
    expect(await read(PRICE_THEN_UNIT, '1000,עגבניות,8.50,קג', '1002,מלפפון,6.90,קג,', '1003,חסה,5')).toEqual({
      prices: [8.5, 5],
      held: [[3, '6.90,קג,', 'BAD_ROW']],
    });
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
    ['are most of the file, beside a good line whose numbers could be one price', 'תיאור,מחיר,כמות באריזה', ['תנור,1,250,1', 'מקרר,4,900,1'], ['כוסות,25,100']],
    ['are the only long lines, and the others dropped their empty end', 'מק"ט,תיאור,מחיר,הערות', ['1001,אנטריקוט,1,250,'], ['1000,עגבניות,8.50', '1002,מלפפון,6.90']],
    ['keep the empty cells that the others dropped', 'מק"ט,תיאור,יחידה,מחיר,ברקוד,אריזה', ['1001,אנטריקוט,קג,3,261.50,,'], ['1000,עגבניות,קג,8.50']],
    ['are the whole file', PRICE_THEN_UNIT, ['1001,אנטריקוט,1,250,', '1002,פילה,2,100,'], []],
    ['are the whole file, before a column of remarks', 'תיאור,מחיר,הערות', ['תנור,12,500,', 'מקרר,4,900,', 'מיקסר,2,350,'], []],
    ['are a whole file with decimal commas', 'תיאור,מחיר,הערות', ['קמח,45,90,', 'סוכר,6,50,', 'מלח,3,90,'], []],
    ['are such a file with no unit or remarks, and one of them has a barcode', 'תיאור,מחיר,ברקוד', ['קמח,45,90,', 'סוכר,6,50,', 'מלח,3,90,7290000000011'], []],
    ['are such a file, and one price in it is round', 'תיאור,מחיר,ברקוד', ['קמח,45,90,', 'סוכר,6,00,', 'מלח,3,50,'], []],
    ['are the whole file, and its header line ends with a comma too', 'תיאור,מחיר,ברקוד,', ['תנור,12,500,,', 'מקרר,4,900,,'], []],
    ['are the whole file, with the barcode past the last header', 'תיאור,מחיר,ברקוד', ['קמח,45,90,7290000000011', 'סוכר,6,50,7290000000028'], []],
    ['are the whole file, before a discount that one of them does not have', 'תיאור,מחיר,הנחה', ['תנור,5,371,10', 'מקרר,8,670,', 'מדיח,4,961,5'], []],
    ['are the end of a list sorted by price', PRICE_THEN_UNIT, SORTED.slice(15), SORTED.slice(0, 15)],
  ])('cut lines are held also when they %s', async (_, head, cut, fine) => {
    const price = head.split(',').indexOf('מחיר');
    const { prices, held } = await read(head, ...fine, ...cut);
    expect(prices).toEqual(fine.map((l) => Number(l.split(',')[price])));
    expect(held).toEqual(cut.map((l, i) => [fine.length + 2 + i, l.split(',').slice(price, price + 2).join(','), 'BAD_ROW']));
  });

  it.each(['3,261.50', '1,250', '45,90'])('%s is held also in a file of one line, with and without the empty unit at its end', async (price) => {
    for (const end of ['', ',', ',קג']) {
      expect(await read(PRICE_THEN_UNIT, `1001,אנטריקוט,${price}${end}`)).toEqual({ prices: [], held: [[2, price, 'BAD_ROW']] });
    }
  });

  it('in a file that cuts its prices, a good line is read when the next cell cannot be the rest of its price', async () => {
    expect(await read('תיאור,יחידה,מחיר', 'אנטריקוט,קג,1,326.00,', 'חומוס,קג,139.90,', 'פילה,קג,5,363.95,')).toEqual({
      prices: [139.9],
      held: [
        [2, '1,326.00', 'BAD_ROW'],
        [4, '5,363.95', 'BAD_ROW'],
      ],
    });
    // 90,100 is no likely price.
    expect(await read('תיאור,מחיר,כמות באריזה', 'תנור,1,250,1,', 'מקרר,4,900,1,', 'מדיח,2,300,1,', 'כוסות,90,100,')).toEqual({
      prices: [90],
      held: [
        [2, '1,250', 'BAD_ROW'],
        [3, '4,900', 'BAD_ROW'],
        [4, '2,300', 'BAD_ROW'],
      ],
    });
  });

  it('zeros after the price belong to it: "4,000" is held also with the right number of cells', async () => {
    const good = ['כוסות,25,100', 'צלחות,18,50'];
    const held = [[4, '4,000', 'BAD_ROW']];
    expect(await read('תיאור,מחיר,כמות באריזה', ...good, 'מקרר,4,000')).toEqual({ prices: [25, 18], held });
    // Twice is no slip of the hand: now the pack size of the cups can be the agorot of their price.
    expect(await read('תיאור,מחיר,כמות באריזה', ...good, 'מקרר,4,000', 'תנור,3,000')).toEqual({
      prices: [],
      held: [[2, '25,100', 'BAD_ROW'], [3, '18,50', 'BAD_ROW'], ...held, [5, '3,000', 'BAD_ROW']],
    });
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

  it.each([
    ['in a column of remarks', 'מק"ט,תיאור,יחידה,מחיר,הערות', ['1000,עגבניות,קג,8.50', '1002,חסה,יח,5,חדש'], '1001,אנטריקוט,קג,1,250', '1,250'],
    ['in a unit that is not beside the price', 'מק"ט,תיאור,מחיר,אריזה,יחידה', ['1000,עגבניות,8.50,5,קג', '1002,חסה,5,12,יח'], '1001,אנטריקוט,1,250,6', '1,250'],
    ['with decimals, where the others have a pack size', 'מק"ט,תיאור,מחיר,יחידות בארגז', ['1000,מים,120,6', '1002,קולה,45,24'], '1001,אנטריקוט,3,261.50', '3,261.50'],
    ['with decimals, where the others have a barcode', 'מק"ט,תיאור,מחיר,ברקוד', ['1000,לחם,8,7290000000011'], '1001,אנטריקוט,3,261.50', '3,261.50'],
  ])('with the right number of cells, when the rest of the price stands %s', async (_, head, fine, cut, inFile) => {
    const price = head.split(',').indexOf('מחיר');
    expect(await read(head, ...fine, cut)).toEqual({
      prices: fine.map((l) => Number(l.split(',')[price])),
      held: [[fine.length + 2, inFile, 'BAD_ROW']],
    });
  });

  it.each(['יחידת מכירה', 'יח״מ', 'Unit'])('with the right number of cells, under a unit titled %s', async (unit) => {
    expect(await read(`מק"ט,תיאור,מחיר,${unit}`, '1001,אנטריקוט,1,250')).toEqual({ prices: [], held: [[2, '1,250', 'BAD_ROW']] });
  });

  it('with the right number of cells, under "יח\'", when the other lines have a unit there and not a count', async () => {
    expect(await read(`תיאור,מחיר,יח'`, 'עגבניות,8.50,קג', 'חסה,5,יח', 'אנטריקוט,1,250')).toEqual({ prices: [8.5, 5], held: [[4, '1,250', 'BAD_ROW']] });
  });

  // What no sign can tell from a good line; the pull request that added the rule says so.
  it('is read as before when the next column has whole numbers of its own', async () => {
    expect(await read('תיאור,מחיר,ברקוד', 'לחם,8,7290000000011', 'אנטריקוט,1,250')).toEqual({ prices: [8, 1], held: [] });
  });

  it.each([
    ['a pack size after whole prices', 'תיאור,מחיר,יחידות בארגז', ['מים,120,6', 'קולה,180,24', 'סודה,90,12'], [120, 180, 90]],
    ['a pack size, with a comma after every line', 'תיאור,מחיר,יחידות בארגז', ['מים,120,6,', 'קולה,180,24,', 'סודה,90,12,'], [120, 180, 90]],
    ['a pack size, and one line without the comma', 'תיאור,מחיר,יחידות בארגז', ['מים,120,12,', 'קולה,180,24,', 'סודה,90,12,', 'יין,45,6'], [120, 180, 90, 45]],
    ['a pack size in numbers or in words', 'תיאור,מחיר,אריזה', ['מים,12,שישייה', 'קולה,60,24', 'קמח,45,שק 25 ק"ג', 'יין,45,בודד', 'בירה,50'], [12, 60, 45, 45, 50]],
    ['a pack size in a column without a title', 'תיאור,מחיר,', ['מים,120,12', 'קולה,180,24', 'סודה,90,12'], [120, 180, 90]],
    ['a unit in a column without a title', 'תיאור,מחיר', ['עגבניות,8.50,קג', 'חסה,5,יח', 'בצל,4.20,קג'], [8.5, 5, 4.2]],
    ['the same price with VAT', 'תיאור,מחיר,מחיר כולל מע"מ', ['שמן,100,118.00', 'קמח,250,295.00', 'יין,90,106.20'], [100, 250, 90]],
    ['the price of a carton', 'תיאור,מחיר,מחיר לקרטון', ['מים,10,120.00', 'קולה,15,180.00', 'סודה,12,144.00'], [10, 15, 12]],
    ['a sale price in one line', 'תיאור,מחיר,מחיר מבצע', ['מים,120,-', 'קולה,180,144', 'סודה,90,-', 'יין,45'], [120, 180, 90, 45]],
    ['a unit that is a number after a price with decimals', PRICE_THEN_UNIT, ['1,ביצים,45.90,30', '2,חסה,5.50,יח', '3,בצל,4.20,קג'], [45.9, 5.5, 4.2]],
    ['a unit written as a code', PRICE_THEN_UNIT, ['1,ביצים,45,1', '2,חסה,5,2', '3,בצל,4,10'], [45, 5, 4]],
    ['a category code', 'תיאור,מחיר,קטגוריה', ['לחם,8,01', 'חלב,6,02', 'יין,90,11'], [8, 6, 90]],
    ['a category code, with a comma after every line', 'תיאור,מחיר,קוד מחלקה', ['לחם,8,01,', 'חלב,6,02,', 'יין,90,11,'], [8, 6, 90]],
    ['a code in letters or in digits', 'תיאור,מחיר,קוד', ['לחם,8,A12', 'חלב,6,B07', 'עגבניות,9,123'], [8, 6, 9]],
    ['a barcode, and a short one', 'תיאור,מחיר,ברקוד', ['לחם,8,7290000000011', 'חלב,6,7290000000028', 'עגבניות,9,4011', 'בצל,4,401'], [8, 6, 9, 4]],
    ['a weight with decimals', 'תיאור,מחיר,משקל', ['גבינה,25,0.5', 'חמאה,12,100.5'], [25, 12]],
    ['the price of a carton under another title', 'תיאור,מחיר,ארגז', ['יין,120,720.00', 'בירה,90,540.00'], [120, 90]],
    ['a cheaper one, in a file that quotes its commas', 'תיאור,מחיר,ארגז', ['מים,10,120.00', 'שמן,90,"1,080.00"'], [10, 90]],
    ['the same in a column without a title', 'תיאור,מחיר', ['מים,10,"1,120.00"', 'קולה,15,"1,680.00"'], [10, 15]],
    ['a remark, where the separator is not a comma', 'תיאור;מחיר', ['שמן;1.250,00;מבצע', 'מלח;2.100', 'סוכר;1.890'], [1250, 2100, 1890]],
    ['a date', 'תיאור,מחיר,עודכן', ['לחם,8,31.12', 'חלב,6,1.12', 'יין,90,15.11'], [8, 6, 90]],
    ['a price in quotes beside a price in quotes', 'תיאור,מחיר,מחיר לקרטון', ['לחם,"8,90","89,00"', 'יין,16,"160,00"'], [8.9, 16]],
    ['a count under "יח\'"', "תיאור,מחיר,יח'", ['קולה,45,24', 'סודה,36,12', 'בירה,60,20'], [45, 36, 60]],
    ['the same, before a column without a title', "תיאור,מחיר,יח',", ['קולה,45,24,6', 'סודה,36,12,4', 'בירה,60,20,8'], [45, 36, 60]],
    ['a weight in grams', 'תיאור,מחיר,משקל', ['גבינה,25,250.00', 'חמאה,12,200.00', 'לבנה,18,500.00'], [25, 12, 18]],
    ['the price of a carton with agorot', 'תיאור,מחיר,קרטון', ['מים,10,120.00', 'סודה,8,96.00', 'קולה,12,144.00'], [10, 8, 12]],
    ['a pack size in a column without a title, in a few lines', 'תיאור,מחיר,,ברקוד', ['כוסות,25,100,7290000000011', 'צלחות,18,,7290000000028', 'מפיות,12,,7290000000035'], [25, 18, 12]],
    ['no price in the whole file, with a comma after every line', 'מק"ט,תיאור', ['1000,עגבניות,', '1001,חסה,'], [null, null]],
    ['a price of four digits and a pack of 100, and one line without the comma', 'תיאור,מחיר,יחידות בארגז', ['כיסא,1038,100,', 'שולחן,850,12,', 'מדף,640,6'], [1038, 850, 640]],
    ['a pack size and a unit, before a column without a title', 'תיאור,מחיר,כמות באריזה,יחידה,', ['כוסות,25,100,שרוול,6', 'צלחות,18,50,חבילה,12'], [25, 18]],
    ['a code, before a column without a title', 'תיאור,מחיר,קוד מחלקה,', ['כוסות,25,100,6', 'צלחות,18,120,12', 'מפיות,12,100,24'], [25, 18, 12]],
  ])('no false alarm: %s', async (_, head, lines, prices) => {
    expect(await read(head, ...lines)).toEqual({ prices, held: [] });
  });

  it.each([
    ['the name of a category', 'כלים חד פעמיים'],
    ['a remark at the end', 'ט.ל.ח'],
    ['an item without a price', 'קשיות'],
  ])('no false alarm: a comma after every line but a short one, %s', async (_, short) => {
    const lines = ['כוסות נייר,25,100,', 'צלחות,18,50,', 'מפיות,12,250,'];
    for (const all of [[short, ...lines], [...lines, short]]) {
      const { prices, held } = await read('תיאור,מחיר,כמות באריזה', ...all);
      expect(prices.filter((price) => price !== null)).toEqual([25, 18, 12]);
      expect(held).toEqual([]);
    }
  });

  it('one cut line in a file whose every line ends with a comma is held alone', async () => {
    const lines = ['מים,12,24,', 'קולה,45,24,', 'בירה,60,20,', 'מכונת קרח,1,250,1,'];
    expect(await read('תיאור,מחיר,יחידות בארגז', ...lines)).toEqual({ prices: [12, 45, 60], held: [[5, '1,250', 'BAD_ROW']] });
  });

  it('and so is a line with a remark after its last comma', async () => {
    const lines = ['כוסות,25,100,שרוול,', 'צלחות,18,50,שרוול,', 'מפיות,12,250,חבילה,במבצע'];
    expect(await read('תיאור,מחיר,כמות באריזה,יחידה', ...lines)).toEqual({ prices: [25, 18], held: [[4, '12,250', 'BAD_ROW']] });
  });

  it('a comma in the name is told also before a long code', async () => {
    const lines = ['גבינה צהובה, 28%,100234,39.90', 'חלב, 3%,100235,6.50', 'קברנה, 750 מ"ל,100236,45', 'חמאה,100237,8.90'];
    expect(await read('תיאור,מק"ט,מחיר', ...lines)).toEqual({
      prices: [8.9],
      held: [
        [2, '100234,39.90', 'BAD_ROW'],
        [3, '100235,6.50', 'BAD_ROW'],
        [4, '100236,45', 'BAD_ROW'],
      ],
    });
  });

  // The lines are as LibreOffice wrote them: a cut line reaches one cell past the last title, and 261.00 became 261.
  describe('a spreadsheet that opened the cut file and saved it made all its lines equally long', () => {
    it.each([
      ['a barcode', 'ברקוד', '7290000000028', '7290000000011'],
      ['a category', 'קטגוריה', 'ציוד', 'ירקות'],
      ['a currency', 'מטבע', 'ש"ח', 'ש"ח'],
      ['a date', 'עודכן', '31/12/2026', '30/12/2026'],
      ['a pack size', 'כמות באריזה', '1', '12'],
    ])('the cut line is held when %s follows the price', async (_, title, own, other) => {
      const lines = [`1000,עגבניות,קג,8.5,${other},`, `1001,אנטריקוט טרי,קג,3,261,${own}`, `1002,מלפפון,קג,6.9,${other},`];
      expect(await read(`"מק""ט",תיאור,יחידה,מחיר,${title},`, ...lines)).toEqual({ prices: [8.5, 6.9], held: [[3, '3,261', 'BAD_ROW']] });
    });

    it.each([
      ['1,050.00', '1,50', '1,50'],
      ['2,000.00', '2,0', '2,0'],
      ['45,05', '45,5', '45,5'],
      ['3,261.50', '3,261.5', '3,261.5'],
    ])('and when the price is last: %s became %s', async (_, saved, shown) => {
      const lines = ['1000,עגבניות,קג,8.5,', `1001,תנור,קג,${saved}`, '1002,מלפפון,קג,6.9,'];
      expect(await read('"מק""ט",תיאור,יחידה,מחיר,', ...lines)).toEqual({ prices: [8.5, 6.9], held: [[3, shown, 'BAD_ROW']] });
    });

    it.each([
      ['the unit', 'יחידה', ['יח', 'יח', 'יח', 'יח']],
      ['a barcode', 'ברקוד', ['7290000000011', '7290000000028', '7290000000035', '7290000000042']],
      ['a category', 'קטגוריה', ['ציוד', 'ציוד', 'ציוד', 'כלים']],
    ])('and when most lines are cut, or all of them, before %s', async (_, title, own) => {
      // 4,000.00 and 8,000.00 became 4,0 and 8,0.
      const cut = [`תנור,12,500,${own[0]}`, `מקרר,4,0,${own[1]}`, `מדיח,8,0,${own[2]}`];
      const held = [
        [2, '12,500', 'BAD_ROW'],
        [3, `4,0,${own[1]}`, 'BAD_ROW'],
        [4, `8,0,${own[2]}`, 'BAD_ROW'],
      ];
      expect(await read(`תיאור,מחיר,${title},`, ...cut)).toEqual({ prices: [], held });
      expect(await read(`תיאור,מחיר,${title},`, ...cut, `מיקסר,850,${own[3]},`)).toEqual({ prices: [850], held });
    });

    it.each([
      ['words under a title that does not say so', 'מארז', ['עגבניות,8.5,ארגז,', 'תנור,3,261,בודד', 'מלפפון,6.9,שק,'], [[3, '3,261']]],
      ['codes, some with letters', 'קוד מחלקה', ['עגבניות,8.5,12,', 'תנור,3,261,B4', 'מלפפון,6.9,7,'], [[3, '3,261']]],
      ['remarks, and most of them begin with a number', 'כמות באריזה,הערות', ['מים,12,6,6 בקבוקים,', 'קולה,45,24,24 פחיות,', 'תנור,3,261,,כולל הובלה'], [[4, '3,261']]],
    ])('a word past the last title is no remark when the last column has %s', async (_, title, lines, held) => {
      expect((await read(`תיאור,מחיר,${title},`, ...lines)).held).toEqual(held.map((line) => [...line, 'BAD_ROW']));
    });

    it('and under a unit that most lines do not have: "900" is no code of a unit, so "0" is none either', async () => {
      const lines = ['תנור,12,500,', 'מקרר,4,900,', 'מדיח,8,0,', 'מיקסר,2,350,יח'];
      expect(await read('תיאור,מחיר,יחידה,', ...lines)).toEqual({
        prices: [],
        held: [
          [2, '12,500', 'BAD_ROW'],
          [3, '4,900', 'BAD_ROW'],
          [4, '8,0,', 'BAD_ROW'],
          [5, '2,350', 'BAD_ROW'],
        ],
      });
    });

    it('and when the price is last and all lines are cut, if one has agorot that say so', async () => {
      const lines = ['כיסא,9,40.9', 'שולחן,8,160.9', 'ארון,1,358.25', 'מדף,2,500'];
      expect(await read('תיאור,מחיר,', ...lines)).toEqual({ prices: [], held: lines.map((l, i) => [2 + i, l.slice(l.indexOf(',') + 1), 'BAD_ROW']) });
    });

    it('agorot in a column of pack sizes say nothing of the pack sizes', async () => {
      expect(await read('תיאור,מחיר,כמות באריזה,', 'תנור,3,261.5,1', 'מקרר,4,100.9,1', 'כוסות,25,100,')).toEqual({
        prices: [25],
        held: [
          [2, '3,261.5', 'BAD_ROW'],
          [3, '4,100.9', 'BAD_ROW'],
        ],
      });
    });

    it('beside a column without a title that all lines have filled', async () => {
      const lines = ['עגבניות,8.5,12,', 'חסה,5,6,', 'אנטריקוט,3,261,12', 'בצל,4,20,'];
      expect(await read('תיאור,מחיר,,', ...lines)).toEqual({ prices: [8.5, 5, 4], held: [[4, '3,261', 'BAD_ROW']] });
    });

    // What no sign can tell from a good line; the pull request that added the rule says so.
    it('is read as before when most lines are cut and the next column has whole numbers, or no title', async () => {
      expect(await read('תיאור,מחיר,כמות באריזה,', 'תנור,12,500,1', 'מקרר,4,900,1')).toEqual({ prices: [12, 4], held: [] });
      expect(await read('תיאור,מחיר,', 'תנור,12,500', 'מקרר,4,900')).toEqual({ prices: [12, 4], held: [] });
    });
  });

  describe('Excel writes a CSV 16 rows at a time, all of them as long as the longest', () => {
    /** 40 lines; the headers and the first 15 are Excel's first 16 rows. In the next 16 one line has a cell past the last header. */
    const fromExcel = (cell: string, line = (i: number) => `פריט ${i},${i % 3 ? `${5 + i}.90` : 1020 + i},${i % 2 ? 24 : 100}`) =>
      Array.from({ length: 40 }, (_, i) => line(i) + (i === 18 ? `,${cell}` : i >= 15 && i < 31 ? ',' : ''));

    it.each(['במבצע', ' '])('so a remark beside the table ("%s") makes 16 longer lines, and none is held', async (remark) => {
      const lines = fromExcel(remark);
      const { prices, held } = await read('תיאור,מחיר,יחידות בארגז', ...lines);
      expect(prices).toEqual(lines.map((l) => Number(l.split(',')[1])));
      expect(held).toEqual([]);
    });

    it('also when each price and pack size could be one price that was cut', async () => {
      const lines = fromExcel('במבצע', (i) => `כוסות ${i},${20 + i},${i % 2 ? 250 : 100}`);
      const { prices, held } = await read('תיאור,מחיר,כמות באריזה', ...lines);
      expect(prices).toEqual(lines.map((_, i) => 20 + i));
      expect(held).toEqual([]);
    });

    it('a number beside the table looks like a cell that a cut moved: its own line is held, and none of the 15 others', async () => {
      expect((await read('תיאור,מחיר,יחידות בארגז', ...fromExcel('12'))).held).toEqual([[20, '1038,100,12', 'BAD_ROW']]);
    });

    it('so does a word beside a column of codes', async () => {
      const lines = fromExcel('במבצע', (i) => `כוסות ${i},${20 + i},${i % 2 ? 250 : 100}`);
      expect((await read('תיאור,מחיר,קוד מחלקה', ...lines)).held).toEqual([[20, '38,100', 'BAD_ROW']]);
    });

    it.each(['1,50', '2,0', '3,261'])('a cut price that is last is held also below the first 16 rows: %s', async (cut) => {
      const lines = Array.from({ length: 40 }, (_, i) => (i === 17 ? `תנור,קג,${cut}` : `פריט ${i},קג,${5 + i}.9${i >= 15 && i < 31 ? ',' : ''}`));
      expect((await read('תיאור,יחידה,מחיר', ...lines)).held).toEqual([[19, cut, 'BAD_ROW']]);
    });

    it('but a file that was cut before Excel saved it again still holds its cut line', async () => {
      const lines = fromExcel('24', (i) => (i === 18 ? 'אנטריקוט,1,250' : `פריט ${i},${5 + i}.90,6`));
      expect((await read('תיאור,מחיר,יחידות בארגז', ...lines)).held).toEqual([[20, '1,250', 'BAD_ROW']]);
    });

    it('and a last column that is empty in 16 rows makes them shorter, which is no sign of a cut either', async () => {
      const end = (row: number) => (row <= 16 ? `,${row === 5 ? 'חדש' : ''}` : row <= 32 ? '' : `,,${row === 40 ? 'במבצע' : ''}`);
      const lines = Array.from({ length: 45 }, (_, i) => `פריט ${i},${1020 + i},100${end(i + 2)}`);
      const { prices, held } = await read('תיאור,מחיר,יחידות בארגז,הערות', ...lines);
      expect(prices).toEqual(lines.map((_, i) => 1020 + i).filter((price) => price !== 1058));
      // Its remark stands one cell past the remarks, as a cut would have moved it.
      expect(held).toEqual([[40, '1058,100,,במבצע', 'BAD_ROW']]);
    });

    it.each(['5,39.90,12', '5,39.90,'])('and a longer line that is alone in its 16 rows (%s) is held as in any other file', async (end) => {
      const lines = Array.from({ length: 15 }, (_, i) => `פריט ${i},${5 + i}.90,6`);
      expect((await read('תיאור,מחיר,יחידות בארגז', ...lines, `גבינה, ${end}`)).held).toEqual([[17, end, 'BAD_ROW']]);
    });
  });

  it('one line with thousands of cells does not make a large file slow', () => {
    // 0.2 seconds; looking at 50,000 lines for each of its cells took more than a minute.
    const lines = Array.from({ length: 50_000 }, (_, i) => (i === 7 ? ['מים', '3', '261.50', ...Array<string>(3000).fill('x')] : ['מים', '12', '24']));
    const cut = findCutLines({ columns: ['תיאור', 'מחיר', 'כמות באריזה'], lines, rowNumbers: lines.map((_, i) => i + 2), delimiter: ',' }, 'מחיר');
    expect(cut.flatMap((inFile, i) => (inFile ? [[i + 2, inFile]] : []))).toEqual([[9, '3,261.50']]);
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
    const table = await parseCatalogFile({ filename: 'p.csv', text: `${UNIT_THEN_PRICE}\n1000,עגבניות,קג,8.50\n1001,,אנטריקוט,קג,39.90` });
    expect(analyzeCatalogRows(table, autoDetectMapping(table.headers)).held).toEqual([
      { rowNumber: 3, supplierNameRaw: '1001', supplierSku: '1001', rawPrice: 'קג,39.90', reason: 'BAD_ROW' },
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
