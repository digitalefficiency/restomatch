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
  /** How many cells it has past the last header; those that Excel leaves there don't count (`readLine`). */
  extra: number;
  /** The price cell, and the cell after it. */
  price: string;
  next: string;
  /** The cell after the price can be the rest of it: "261.50" after "3", "90" after "45". */
  rest: boolean;
  /** … and completes thousands, so it is hardly a pack size: "250" after "1", not "90" after "45" or "100" after "8012". */
  thousands: boolean;
}

/** No price in a restaurant's list reaches it, and most barcodes and order codes do. */
const TOO_MUCH = 50_000;

/**
 * The lines that a comma without quotes may have cut in the wrong place. "…,3,261.50" for "3,261.50" reads as
 * ₪3, and nothing in the file says where the cut was, so such a line is held for the person: never guessed,
 * never joined back. Per line: what the file has from the price on, or null when nothing speaks of a cut.
 *
 * Two things speak of one: the line is longer than the lines of its file usually are (`longerLines`), or a
 * number follows its price in a place where it doesn't belong (`numbersOutOfPlace`). The second finds a cut line
 * whose empty cells at the end were dropped, and a file whose every line is cut. One case reads like a good line
 * and stays as it is: "…,1,250" with the right number of cells, where the next column has whole numbers too.
 */
export function findCutLines({ columns, lines, rowNumbers, delimiter }: CsvCells, priceHeader = ''): Array<string | null> {
  if (delimiter !== ',') return lines.map(() => null); // there a comma cuts nothing
  const at = columns.indexOf(priceHeader);
  const fromExcel = writtenByExcel(lines, rowNumbers, columns.length);
  const all = lines.map((cells) => readLine(cells, columns.length, at, fromExcel));
  const cut = new Set(longerLines(all, columns));
  if (at >= 0) numbersOutOfPlace(all, columns, at, cut);
  return all.map((line) => {
    if (!cut.has(line)) return null;
    const shown = line.cells.slice(Math.max(at, 0), line.rest ? at + 2 : undefined);
    // Of the blank cells at the end one stays: the comma before it may be the one too many.
    while (shown.length > 1 && !filled(shown.at(-1)) && !filled(shown.at(-2))) shown.pop();
    return shown.join(delimiter).trim() || null; // nothing from the price on: no price to misread
  });
}

function readLine(cells: string[], headers: number, at: number, fromExcel: boolean): Line {
  const [price = '', next = ''] = at < 0 ? [] : cells.slice(at, at + 2);
  const rest = isRestOf(price, next);
  const thousands = rest && /\d{3}/.test(next) && !/\d{4}/.test(price);
  // Excel writes the quotes, so there a longer line has a remark beside the table or stands near one. Only a file
  // that was cut before Excel opened it and saved it again can still have "1,250" in two cells.
  const extra = fromExcel && !thousands ? 0 : Math.max(cells.length - headers, 0);
  return { cells, extra, price, next, rest, thousands };
}

/**
 * Excel writes a CSV 16 rows at a time (the headers are the first), each row with as many cells as the longest of
 * the 16. So a remark past the last header leaves blank cells past it in the other rows of its 16, and only there.
 */
function writtenByExcel(lines: string[][], rowNumbers: number[], headers: number): boolean {
  const blocks = new Map<number, string[][]>([[0, []]]);
  lines.forEach((cells, i) => {
    const block = Math.floor((rowNumbers[i]! - 1) / 16);
    blocks.set(block, [...(blocks.get(block) ?? []), cells]);
  });
  return [...blocks].every(([block, rows]) => {
    const width = block === 0 ? headers : rows[0]!.length;
    const remarks = rows.filter((cells) => cells.slice(headers).some((cell) => cell !== '')).length; // a space is one
    return rows.every((cells) => cells.length === width) && (width <= headers || (remarks > 0 && remarks < rows.length));
  });
}

/**
 * Lines with more cells past the last header than the lines of this file usually have: none, or one where every
 * line ends with a comma. A header line that ends with a comma has already counted that one.
 */
function longerLines(all: Line[], columns: string[]): Line[] {
  const usual = UNTITLED.test(columns.at(-1) ?? '') ? 0 : mostCommon(all.map((line) => line.extra));
  return all.filter((line) => line.extra > usual);
}

const UNTITLED = /^(_\d+)?$/;
/** Columns for words, by their titles: the unit, a name, remarks. "יחידות בארגז" and "אריזה" count, so they aren't here. */
const WORDS =
  /^((סוג )?יחידה|יחידת .+|יחידות מידה|יח['׳]?( מידה| מכירה)?|יח["״]מ|תיאור.*|שם( .+)?|הער(ה|ות)|unit|uom|unit of (measure|sale)|((product|item) )?name|description|remarks?|notes?|comments?)$/i;
/** Columns for prices, where a number with decimals is at home. */
const PRICES = /מחיר|עלות|סכום|סה["״]?כ|מע["״]?מ|הנחה|נטו|ברוטו|price|cost|total|amount|vat|discount/i;

/**
 * Adds to `cut` the lines with a number after the price that doesn't belong there. A pack size, a code or a second
 * price may well stand after a price, so a number alone says nothing.
 */
function numbersOutOfPlace(all: Line[], columns: string[], at: number, cut: Set<Line>): void {
  const hold = (lines: Line[]): void => lines.forEach((line) => cut.add(line));
  const open = all.filter((line) => !cut.has(line));
  // After the price stands its rest, or, where a comma in the name moved the cells, the price itself.
  const isWhole = (cell: string): boolean => isNumber(cell) && !/[.,]/.test(cell);
  const suspects = open.filter((line) => line.rest || (isWhole(line.price) && isNumber(line.next) && !line.next.includes(',')));

  // The line goes on past the last header.
  hold(suspects.filter((line) => line.extra > 0 && line.cells.slice(columns.length).some(filled)));

  // A column for words (or without a title) in which few lines have a number, or, in one for words, no line has a
  // number that could be a code: "6" can stand alone, "90" and "250" are what a price leaves behind.
  columns.forEach((title, c) => {
    const words = WORDS.test(title);
    if (c <= at || !(words || UNTITLED.test(title))) return;
    const hasNumber = (line: Line): boolean => parseMoneyCell(line.cells[c]).kind === 'ok';
    const numbers = open.filter(hasNumber);
    const few = numbers.length * 2 <= open.length;
    if (few || (words && numbers.every((line) => /\d\d/.test(line.cells[c]!)))) hold(suspects.filter(hasNumber));
  });

  // Decimals where no prices are, and every one of them can be the rest of the price before it.
  if (at + 1 < columns.length && !PRICES.test(columns[at + 1]!)) {
    const decimals = open.filter((line) => !cut.has(line) && isNumber(line.price) && isNumber(line.next) && line.next.includes('.'));
    if (decimals.every((line) => line.rest)) hold(decimals);
  }

  // A file known to cut its prices: then every line with a cell too many and such a number is in doubt. A cut line
  // tells, a longer one that completes thousands, and "00": the agorot of a round price, and no code or pack size.
  const fewest = all.reduce((least, line) => Math.min(least, line.extra), Infinity);
  const known = all.some((line) => line.rest && (cut.has(line) || /^\D*0+(\D|$)/.test(line.next) || (line.thousands && line.extra > fewest)));
  if (known) hold(all.filter((line) => line.rest && line.extra > 0));
}

function filled(cell: string | undefined): boolean {
  return !!cell?.trim();
}

function isNumber(cell: string, decimal?: DecimalStyle): boolean {
  const number = parseMoneyCell(cell, decimal);
  return number.kind === 'ok' && number.value < TOO_MUCH;
}

/** With the comma back, the two cells read as one price, and as a likely one. */
function isRestOf(price: string, next: string): boolean {
  return filled(price) && /^\D*\d{2,3}(\.\d+)?\D*$/.test(next) && isNumber(`${price},${next}`, 'comma');
}

/** The most common of the numbers; of two that are equally common, the smaller. */
function mostCommon(numbers: number[]): number {
  const times = new Map<number, number>();
  for (const n of numbers) times.set(n, (times.get(n) ?? 0) + 1);
  return [...times.keys()].sort((a, b) => times.get(b)! - times.get(a)! || a - b)[0] ?? 0;
}
