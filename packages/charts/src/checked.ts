import { sql } from '@restomatch/db';

/**
 * A checked invoice, over the `per` rows of a period (leak-hero.ts, leak-views.ts). An invoice with no
 * order gets a run as well, and its one finding is that no order was found: nothing was compared. It
 * waits (pending_count) and is not counted as checked, as in the report (leak-report.ts) and the
 * branches (chain.ts). One that waits and has a gap of its own (VAT, its sum, a copy) was checked for it.
 */
export const CHECKED_SQL = sql`matched AND (NOT pending_link OR raw_leak > 0)`;
