import { parseMoneyCell } from './parseMoneyCell';

/** A CSV file as cells: line by line, what stands between its separators. */
export interface CsvCells {
  /** The header line's cells. One without a title is blank, or "_1", "_2" (papaparse's name for a second blank). */
  columns: string[];
  lines: string[][];
  delimiter: string;
}

const filled = (cell: string | undefined): boolean => !!cell?.trim();

/**
 * The lines that a comma without quotes may have cut in the wrong place. "…,3,261.50" for "3,261.50" reads as
 * ₪3, and nothing in the file says where the cut was, so such a line is held for the person: never guessed,
 * never joined back. Per line: what the file has from the price on, or null when nothing speaks of a cut.
 *
 * A line is compared with the rest of its file, not only with the headers. It is held when it has
 *  1. a filled cell past the last header;
 *  2. more blank cells there than the file's lines usually have (none, or one when every line ends with a comma);
 *  3. a number after its price that is out of place there (`pricesRunningOver`). This finds a cut line with the
 *     right number of cells, because its empty ones at the end were dropped, and a file whose every line is cut.
 */
export function findCutLines(csv: CsvCells, price: number): Array<string | null> {
  const { columns, lines, delimiter } = csv;
  const spare = lines.map((cells) => cells.length - columns.length);
  const spills = lines.map((cells) => cells.slice(columns.length).some(filled));
  const linesWith = new Map<number, number>(); // blank cells past the last header → how many lines have that many
  spare.forEach((n, i) => {
    if (n >= 0 && !spills[i]) linesWith.set(n, (linesWith.get(n) ?? 0) + 1);
  });
  const [usual = 0] = [...linesWith.keys()].sort((a, b) => linesWith.get(b)! - linesWith.get(a)! || a - b);
  const cut = lines.map((_, i) => spills[i]! || spare[i]! > usual);
  if (delimiter === ',' && price >= 0 && price + 1 < columns.length) {
    for (const i of pricesRunningOver(csv, price, cut, spare, Math.min(...linesWith.keys()))) cut[i] = true;
  }
  return lines.map((cells, i) => {
    const rest = cells.slice(Math.max(price, 0));
    while (rest.length > 0 && !filled(rest.at(-1))) rest.pop();
    if (!cut[i] || rest.length === 0) return null; // nothing there: no price to misread
    return (price >= 0 && isRestOf(rest[0], rest[1]) ? rest.slice(0, 2) : rest).join(delimiter).trim();
  });
}

/** "261.50" after "3", "90" after "45": with the comma back they read as one price, and a likely one (under ₪50,000). */
function isRestOf(price = '', next = ''): boolean {
  if (/,/.test(price + next)) return false; // a comma inside a cell was in quotes: this line quotes its commas
  if (!filled(price) || !/^\D*\d{2,3}(\.\d+)?\D*$/.test(next)) return false;
  const whole = parseMoneyCell(`${price},${next}`, 'comma');
  return whole.kind === 'ok' && whole.value < 50_000;
}

/** A column that holds no bare numbers: the unit, or one without a title. Not "יחידות בארגז", which counts them. */
const NO_NUMBERS = /^(_\d+|יחיד(ה|ת מידה|ות מידה)|יח['׳]?( מידה)?|unit|uom|unit of measure)?$/i;

/**
 * Sign 3: the lines whose price goes on in the next cell, or stands there after a comma in the name. Prices with
 * VAT, pack sizes and codes stand after a price too, so the number must be out of place in this file. It is when
 *  a. most lines that fill the column have words, dates or barcodes there;
 *  b. the column holds no numbers by its title, and none of its numbers can stand alone (a "6" can);
 *  c. it has decimals, and every other number with decimals there is the rest of a price too;
 *  d. its line has a blank cell too many, and other lines have fewer;
 *  e. or all have one, every number there can be the rest of a price, and one can be nothing else ("05").
 */
function pricesRunningOver(
  { columns, lines }: CsvCells,
  price: number,
  cut: boolean[],
  spare: number[],
  fewestSpare: number,
): number[] {
  const suspects: Array<{ line: number; rest: boolean; decimals: boolean; alone: boolean }> = [];
  let words = 0;
  let numbers = 0;
  let otherDecimals = false;
  let cutsPrices = false;
  lines.forEach((cells, line) => {
    const [before = '', next = ''] = cells.slice(price, price + 2);
    if (!filled(next)) return;
    const rest = isRestOf(before, next);
    const decimals = next.includes('.');
    if (rest && (cut[line] || decimals || /^\s*0/.test(next))) cutsPrices = true;
    if (cut[line]) return;
    const value = parseMoneyCell(next);
    if (value.kind !== 'ok' || (!decimals && value.value >= 1e6)) {
      words++;
      return;
    }
    if (parseMoneyCell(before).kind !== 'ok') return; // no price before it: it says nothing about the column
    numbers++;
    if (decimals && !rest) otherDecimals = true;
    const moved = !/[.,]/.test(before) && !next.includes(',') && (decimals || value.value < 1000);
    if (rest || moved) suspects.push({ line, rest, decimals, alone: !/\d\d/.test(next) });
  });
  const noneAlone = numbers === suspects.filter((s) => !s.alone).length;
  const allRest = numbers === suspects.filter((s) => s.rest).length;
  return suspects
    .filter(
      (s) =>
        words >= numbers || // a
        (NO_NUMBERS.test(columns[price + 1]!) && noneAlone) || // b
        (s.rest && s.decimals && !otherDecimals) || // c
        (spare[s.line]! > fewestSpare && !s.alone) || // d
        (spare[s.line]! > 0 && allRest && cutsPrices), // e
    )
    .map((s) => s.line);
}
