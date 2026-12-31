import Papa from 'papaparse';

/**
 * The separator of a CSV text, guessed from its filled lines only.
 *
 * papaparse (5.5.5 and up) picks the separator that cuts the first ten lines most evenly, and with
 * `skipEmptyLines: false` it counts a blank line as a row of one column. In a short file one blank
 * line, even the end of the last row, can then hand a comma file to the ";" or "|" that every
 * product name repeats. Readers that keep blank lines (for the line numbers they report) ask here
 * first and pass the answer to `Papa.parse`.
 */
export function guessCsvDelimiter(text: string): string {
  return Papa.parse(text, { preview: 1, skipEmptyLines: 'greedy' }).meta.delimiter;
}
