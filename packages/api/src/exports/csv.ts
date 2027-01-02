/**
 * CSV generation utilities — minimal, RFC 4180 compliant.
 * No external dependency.
 */

export interface CsvField<T = Record<string, unknown>> {
  header: string;
  value: (row: T) => string | number | null | undefined | Date;
}

export function toCsv<T>(rows: T[], fields: CsvField<T>[]): string {
  const headerRow = fields.map((f) => escape(f.header)).join(',');
  const dataRows = rows.map((row) =>
    fields.map((f) => csvCell(formatValue(f.value(row)))).join(','),
  );
  return [headerRow, ...dataRows].join('\n');
}

/**
 * One cell of text. A spreadsheet runs a cell that starts with = + - @ as a formula, and names, numbers and notes come
 * from suppliers' papers, so such a cell gets a leading apostrophe (as in the accounting files). A plain number stays one.
 */
export function csvCell(value: string): string {
  return escape(/^[=+\-@\t\r]/.test(value) && !/^[+-]?\d+(\.\d+)?$/.test(value) ? `'${value}` : value);
}

function escape(value: string): string {
  if (value === '') return '';
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function formatValue(v: string | number | null | undefined | Date): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  return String(v);
}
