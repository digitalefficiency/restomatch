import Papa from 'papaparse';

/**
 * The separator of a CSV text, by the rule papaparse had before 5.5.5: the candidates are tried in this
 * order, and a later one wins only if it cuts the first ten lines at least as evenly and into more columns.
 *
 * Since 5.5.5 the most even one wins. A comma file with one short, long or blank line then goes to the ";"
 * or "|" that every product name repeats, and its prices are read from the wrong place. So every reader of
 * a CSV file asks here and passes the answer to `Papa.parse`.
 */
export function guessCsvDelimiter(text: string, { skipBlankLines = false } = {}): string {
  let best = { delimiter: ',', columns: 1.99, unevenness: Infinity }; // under two columns on average: not a separator
  for (const delimiter of [',', '\t', '|', ';', Papa.RECORD_SEP, Papa.UNIT_SEP]) {
    const lines = Papa.parse<string[]>(text, { delimiter, preview: 10 }).data;
    const widths = (skipBlankLines ? lines.filter((cells) => cells.join('').trim() !== '') : lines).map((cells) => cells.length);
    const columns = widths.reduce((sum, n) => sum + n, 0) / widths.length;
    const unevenness = widths.reduce((sum, n, i) => (i === 0 ? 0 : sum + Math.abs(n - widths[i - 1]!)), 0);
    if (columns > best.columns && unevenness <= best.unevenness) best = { delimiter, columns, unevenness };
  }
  return best.delimiter;
}
