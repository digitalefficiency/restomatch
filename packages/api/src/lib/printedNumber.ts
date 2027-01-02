import { confirmedCopySql } from '@restomatch/charts';
import { sql } from '@restomatch/db';

/**
 * The number printed on invoice `alias`. While another invoice of the supplier holds the same number it
 * is not stored on the later paper, only in its note (`duplicateOf`). Null: no number is known. A copy
 * that a person confirmed by its sums and day carries the OTHER paper's number in that note: not its own.
 */
export function printedNumberSql(alias: string) {
  const a = sql.raw(alias);
  const note = sql`${a}.ocr_payload -> 'raw' -> 'duplicateOf'`;
  return sql<string | null>`COALESCE(${a}.invoice_number, CASE WHEN ${confirmedCopySql(alias)} AND ${note} ->> 'byNumber' IS NULL
    THEN NULL ELSE ${note} ->> 'invoiceNumber' END)`;
}
