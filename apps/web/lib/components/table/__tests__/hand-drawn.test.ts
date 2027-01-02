import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * A table of the dashboard is drawn by the shared parts: `DataTable` (sort, pages, selection) or `PlainTable` (rows to
 * read). They turn into cards on a phone, give a row's link 44 px under a finger and keep numbers on the right. A table
 * drawn on its own page does none of that by itself, and that is how 7 of 25 tables came to be wider than a phone.
 *
 * What is listed here was drawn by hand before the rule. Both lists ONLY SHRINK: when a table moves to the shared
 * parts, lower its number or delete its line. Never add a line, and never raise a number.
 */
const TABLES: Record<string, number> = {
  'approvals/documents.tsx': 1,
  'approvals/pay-run/payable.tsx': 1,
  'approvals/who-decides-card.tsx': 1,
  'catalog/browser.tsx': 1,
  'catalog/import/wizard.tsx': 1,
  'contracts/contracts-panel.tsx': 1,
  'contracts/import/wizard.tsx': 1,
  'contracts/over-contract.tsx': 1,
  'contracts/thresholds-panel.tsx': 1,
  'exports/first-rows.tsx': 1,
  'home/receipt-view.tsx': 1,
  'invoices/(register)/list-table.tsx': 1,
  'invoices/[invoiceId]/consolidated-panel.tsx': 2,
  'invoices/[invoiceId]/correction-client.tsx': 1,
  'invoices/[invoiceId]/lines.tsx': 1,
  'lab/desk/DeskLab.tsx': 1,
  'leaks/page.tsx': 1,
  'leaks/report/page.tsx': 3,
  'leaks/table.tsx': 1,
  'orders/[poId]/detail-client.tsx': 1,
  'orders/[poId]/three-way-card.tsx': 1,
  'orders/orders-table.tsx': 1,
  'products/[productId]/product-client.tsx': 2,
  'recovery/credits-desk.tsx': 1,
  'recovery/sheet/[supplierId]/page.tsx': 1,
  'recovery/what-happened.tsx': 1,
  'reports/monthly/page.tsx': 2,
  'suppliers/(pack)/[id]/pack/pack-view.tsx': 1,
};

/** Lists that stand in for a table on a phone, built by hand instead of from `RowCard`. */
const PHONE_LISTS: Record<string, number> = {
  'contracts/contracts-panel.tsx': 1,
  'exports/first-rows.tsx': 1,
  'invoices/[invoiceId]/consolidated-panel.tsx': 1,
  'recovery/credits-desk.tsx': 1,
  'recovery/what-happened.tsx': 1,
};

const ROOT = fileURLToPath(new URL('../../../../app/dashboard', import.meta.url));

function pages(dir = ROOT): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : pages(path);
    return e.name.endsWith('.tsx') ? [path] : [];
  });
}

function count(pattern: RegExp): Record<string, number> {
  const found: Record<string, number> = {};
  for (const path of pages()) {
    const n = (readFileSync(path, 'utf8').match(pattern) ?? []).length;
    if (n > 0) found[relative(ROOT, path)] = n;
  }
  return found;
}

/** One line for each file that has more than it may, or fewer than its line still says. */
function compare(found: Record<string, number>, listed: Record<string, number>, use: string): string[] {
  return [...new Set([...Object.keys(found), ...Object.keys(listed)])].sort().flatMap((file) => {
    const has = found[file] ?? 0;
    const may = listed[file] ?? 0;
    if (has > may) return [`${file}: ${has}, may have ${may} — use ${use}`];
    if (has < may) return [`${file}: ${has}, listed as ${may} — ${has === 0 ? 'delete its line' : `lower its line to ${has}`}`];
    return [];
  });
}

describe('tables of the dashboard come from the shared parts', () => {
  it('no new <table> outside lib/components/table', () => {
    expect(compare(count(/<table\b/g), TABLES, 'DataTable or PlainTable of lib/components/table')).toEqual([]);
  });

  it('no new phone list built by hand', () => {
    expect(compare(count(/<(?:ul|ol)\b[^>]*\b(?:sm|md|lg):hidden\b/g), PHONE_LISTS, 'RowCard of lib/components/table')).toEqual([]);
  });

  it('the rule reads what it is meant to read', () => {
    const one = '<ul className="space-y-2 md:hidden">';
    expect(one.match(/<(?:ul|ol)\b[^>]*\b(?:sm|md|lg):hidden\b/g)).toHaveLength(1);
    expect(compare({ 'a.tsx': 2 }, { 'a.tsx': 1 }, 'x')).toEqual(['a.tsx: 2, may have 1 — use x']);
    expect(compare({}, { 'a.tsx': 1 }, 'x')).toEqual(['a.tsx: 0, listed as 1 — delete its line']);
    expect(compare({ 'a.tsx': 1 }, { 'a.tsx': 2 }, 'x')).toEqual(['a.tsx: 1, listed as 2 — lower its line to 1']);
  });
});
