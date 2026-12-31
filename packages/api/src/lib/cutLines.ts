import { parseMoneyCell, type DecimalStyle } from './parseMoneyCell';

/** A CSV file as cells: line by line, what stands between its separators. */
export interface CsvCells {
  /** The header line's cells. One without a title is blank, or "_1", "_2" (papaparse's name for a second blank). */
  columns: string[];
  lines: string[][];
  /** Per line, its number in the file (the headers are line 1). */
  rowNumbers: number[];
  delimiter: string;
}

interface Line {
  cells: string[];
  /** The price cell, and the cell after it. */
  price: string;
  next: string;
  /** The cell after the price can be the rest of it: "261.50" after "3", "90" after "45". */
  rest: boolean;
  /**
   * It is that, or what a spreadsheet leaves of it ("50" for "050.00", "0" for "000.00"), or the price itself, which
   * a comma in the name moved one cell on.
   */
  suspect: boolean;
  /** How many cells it has more than the header line. */
  extra: number;
  /** How many it has past the last title, up to the last one with something in it. */
  past: number;
}

/** No price in a restaurant's list reaches it, and most barcodes and order codes do. */
const TOO_MUCH = 50_000;

/**
 * The lines that a comma without quotes may have cut in the wrong place. "…,3,261.50" for "3,261.50" reads as
 * ₪3, and nothing in the file says where the cut was, so such a line is held for the person: never guessed,
 * never joined back. Per line: what the file has from the price on, or null when nothing speaks of a cut.
 *
 * A cut line has a cell too many. So it is longer than the lines of its file usually are (`longerLines`), or, once
 * a spreadsheet has saved the file and made its lines equally long, it has something past the last title
 * (`pastTheTitles`). When its last cell was empty it may have neither, and a number after its price stands where
 * none belongs (`numbersOutOfPlace`).
 *
 * What reads like a good line stays as it is: "…,1,250" that is as long as the other lines, before a column of whole
 * numbers or one without a title. So does a file that a spreadsheet saved after most of its prices were cut there.
 */
export function findCutLines({ columns, lines, rowNumbers, delimiter }: CsvCells, priceHeader = ''): Array<string | null> {
  if (delimiter !== ',') return lines.map(() => null); // there a comma cuts nothing
  const at = columns.indexOf(priceHeader);
  const titles = columns.reduce((last, title, i) => (UNTITLED.test(title) ? last : i + 1), 0);
  const all = lines.map((cells) => readLine(cells, columns.length, titles, at));
  // A line without a price, such as the name of a category, doesn't say how long the lines with one are.
  const priced = all.filter((line) => filled(line.price));
  const fromExcel = writtenByExcel(lines, rowNumbers, columns.length);
  const cut = new Set(fromExcel ? [] : longerLines(all, priced.length ? priced : all, columns));
  const open = (): Line[] => priced.filter((line) => !cut.has(line));

  // "00" is the agorot of a round price and "000" ends its thousands: no code or pack size looks so.
  const zeros = open().filter((line) => line.rest && /^\D*0+(\D|$)/.test(line.next));
  const past = pastTheTitles(priced, columns, titles, at).filter((line) => !cut.has(line));
  for (const line of [...zeros, ...past]) cut.add(line);
  for (const line of numbersOutOfPlace(open(), columns, titles, at)) cut.add(line);
  // Where every line has a cell too many, it may be the comma that ends each of them. But not in a file that cuts
  // its prices: then every such line whose next cell can be the rest of its price is in doubt. So is one with the
  // right number of cells, when zeros stand in more than one line: that is no slip of the hand.
  const cutsPrices = zeros.length > 0 || open().length * 2 < priced.length || (past.length > 0 && CODES.test(columns[at + 1] ?? ''));
  for (const line of open())
    if (line.rest && (zeros.length > 1 || (cutsPrices && !fromExcel && line.extra > 0))) cut.add(line);

  return all.map((line) => {
    if (!cut.has(line)) return null;
    const shown = line.cells.slice(Math.max(at, 0), line.rest ? at + 2 : undefined);
    // Of the blank cells at the end one stays: the comma before it may be the one too many.
    while (shown.length > 1 && !filled(shown.at(-1)) && !filled(shown.at(-2))) shown.pop();
    return shown.join(delimiter).trim() || null; // nothing from the price on: no price to misread
  });
}

function readLine(cells: string[], headers: number, titles: number, at: number): Line {
  const [price = '', next = ''] = at < 0 ? [] : cells.slice(at, at + 2);
  // With the comma back, the two cells read as one price, and as a likely one. "1038" has no thousands to complete.
  const agorot = /^\D*\d{2}\D*$/.test(next);
  const thousands = /^\D*\d{3}(\.\d+)?\D*$/.test(next) && !/\d{4}/.test(price);
  const rest = filled(price) && (agorot || thousands) && isNumber(`${price},${next}`, 'comma');
  // A code of any length can stand where the price was: "100234" before "39.90".
  const whole = parseMoneyCell(price).kind === 'ok' && !/[.,]/.test(price);
  let end = cells.length;
  while (end > titles && !filled(cells[end - 1])) end--;
  return {
    cells,
    price,
    next,
    rest,
    suspect: rest || (whole && isNumber(next) && !next.includes(',')),
    extra: Math.max(cells.length - headers, 0),
    past: Math.max(end - titles, 0),
  };
}

/**
 * Excel writes a CSV 16 rows at a time (the headers are the first), each row with as many cells as the longest of
 * the 16. So a remark past the last header leaves blank cells past it in the other rows of its 16, and only there.
 * In such a file a longer line says nothing.
 */
function writtenByExcel(lines: string[][], rowNumbers: number[], headers: number): boolean {
  const blocks = new Map<number, string[][]>([[0, []]]);
  lines.forEach((cells, i) => {
    const block = Math.floor((rowNumbers[i]! - 1) / 16);
    blocks.set(block, [...(blocks.get(block) ?? []), cells]);
  });
  return [...blocks].every(([block, rows]) => {
    const width = block === 0 ? headers : rows[0]!.length;
    const hasRemark = rows.some((cells) => cells.slice(headers).some((cell) => cell !== '')); // a space is one
    return rows.every((cells) => cells.length === width) && (width <= headers || hasRemark);
  });
}

/**
 * Lines with more cells than the lines of this file usually have: as many as the headers, or one more where every
 * line ends with a comma. A header line that ends with a comma has already counted that one. Where most lines are
 * cut, a shorter one tells: then a longer one is held when it completes thousands ("250" after "1").
 */
function longerLines(all: Line[], priced: Line[], columns: string[]): Line[] {
  const usual = UNTITLED.test(columns.at(-1) ?? '') ? 0 : mostCommon(priced.map((line) => line.extra));
  const fewest = priced.reduce((least, line) => Math.min(least, line.extra), Infinity);
  return all.filter((line) => line.extra > usual || (line.extra > fewest && line.rest && /\d{3}/.test(line.next)));
}

/**
 * Lines with something past the last title, and a number after the price. Where the header line has a cell for that
 * something, it may be a column without a title. Then it speaks of a cut only in a line that reaches further than
 * the lines of its file usually do, or when the number is out of place: in a column for words, or in one for codes
 * whose own value stands one cell further on.
 */
function pastTheTitles(priced: Line[], columns: string[], titles: number, at: number): Line[] {
  const past = priced.filter((line) => line.past > 0);
  const others = priced.filter((line) => line.past === 0);
  const usual = mostCommon(priced.map((line) => line.past));
  const [title = '', lastTitle = ''] = [columns[at + 1], columns[titles - 1]];
  const moved = most(past, (line) => filled(line.cells[at + 2]) && !isNumber(line.cells[at + 2]!));
  const outOfPlace = WORDS.test(title) || (CODES.test(title) && moved);
  // A word beside a column of numbers is a remark, and nothing that a cut moved there.
  const numbers = !WORDS.test(lastTitle) && !CODES.test(lastTitle) && most(others, (line) => /^[^\p{L}]*\d/u.test(line.cells[titles - 1] ?? ''));
  const isRemark = (line: Line): boolean => numbers && /\p{L}/u.test(line.cells[titles + line.past - 1]!);
  return past.filter((line) => line.suspect && (line.past > usual ? !isRemark(line) : outOfPlace || line.past > columns.length - titles));
}

const UNTITLED = /^(_\d+)?$/;
/** Columns for words, by their titles: the unit, a name, remarks. "יחידות בארגז" and "אריזה" count, so they aren't here. */
const WORDS =
  /^((סוג )?יחידה|יחידת .+|יחידות מידה|יח['׳]? (מידה|מכירה)|יח["״]מ|תיאור.*|שם( .+)?|הער(ה|ות)|unit|uom|unit of (measure|sale)|((product|item) )?name|description|remarks?|notes?|comments?)$/i;
/** The unit in one list, and in another how many are in a pack. */
const UNIT_OR_COUNT = /^יח['׳]?$/;
/** Columns for a code, a date or a name from a list: a small number is rare there, though some codes are one. */
const CODES = /^(ברקוד|קוד.*|מטבע|קטגוריה|מחלקה|מותג|תאריך.*|עודכן.*|barcode|ean|.*code|currency|category|department|brand|date|updated)$/i;
/** Columns where a number with decimals is at home: a price, a weight. */
const DECIMALS =
  /מחיר|עלות|סכום|סה["״]?כ|מע["״]?מ|הנחה|נטו|ברוטו|משקל|נפח|^ל?(קרטון|ארגז)$|price|cost|total|amount|vat|discount|weight|volume|^(carton|case)$/i;

/**
 * Lines with a number after the price that doesn't belong there. A pack size, a code or a second price may well
 * stand after a price, so a number alone says nothing. `open`: the priced lines that nothing else gave away.
 */
function numbersOutOfPlace(open: Line[], columns: string[], titles: number, at: number): Set<Line> {
  const found = new Set<Line>();

  // A column for words in which few lines have a number, or most of the numbers could be no code: "6" can stand
  // alone, "90" and "250" are what a price leaves behind.
  const forWords = columns.map((title, c) => c > at && (WORDS.test(title) || UNIT_OR_COUNT.test(title)));
  const numbers = new Map<number, Line[]>();
  for (const line of open)
    line.cells.forEach((cell, c) => {
      if (forWords[c] && parseMoneyCell(cell).kind === 'ok') numbers.set(c, numbers.get(c) ?? []).get(c)!.push(line);
    });
  for (const [c, there] of numbers) {
    const noCode = WORDS.test(columns[c]!) && most(there, (line) => /\d\d/.test(line.cells[c]!));
    if (noCode || there.length * 2 <= open.length) for (const line of there) if (line.suspect) found.add(line);
  }

  // Decimals where they aren't at home, most of them the rest of the price before them. After the last title, that
  // says what all the numbers there are.
  if (at + 1 < columns.length && !DECIMALS.test(columns[at + 1]!)) {
    const there = open.filter((line) => line.suspect && isNumber(line.next));
    const decimals = there.filter((line) => line.next.includes('.'));
    if (most(decimals, (line) => line.rest)) for (const line of at + 1 < titles ? decimals : there) found.add(line);
  }
  return found;
}

function most(lines: Line[], test: (line: Line) => boolean): boolean {
  return lines.filter(test).length * 2 > lines.length;
}

function filled(cell: string | undefined): boolean {
  return !!cell?.trim();
}

function isNumber(cell: string, decimal?: DecimalStyle): boolean {
  const number = parseMoneyCell(cell, decimal);
  return number.kind === 'ok' && number.value < TOO_MUCH;
}

/** The most common of the numbers; of two that are equally common, the smaller. */
function mostCommon(numbers: number[]): number {
  const times = new Map<number, number>();
  for (const n of numbers) times.set(n, (times.get(n) ?? 0) + 1);
  return [...times.keys()].sort((a, b) => times.get(b)! - times.get(a)! || a - b)[0] ?? 0;
}
