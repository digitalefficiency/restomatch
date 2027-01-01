import { eq, restaurants, sql, type Database } from '@restomatch/db';
import { automationOption } from '../../automations/options';
import { rowsOf } from '../../lifecycle/capabilities';
import type { Taken } from '../../recovery/creditUse';
import { planPayments, type DeductionOption, type SupplierPaymentPlan } from '../supplierPayments';
import { masavOffered } from './masav';

/**
 * The bank files that were made, and what the waiting ones took. A file waits until every invoice in it
 * is paid or a person set it aside, whatever its age: the bank may still carry it out. Until then its
 * credits come off nowhere else, so the list, the next file, the pay run's dialog and the marking all
 * read them here. Nothing is read where the option is off.
 */
export const FILE_BUILT = 'payrun.bank_file_built';
export const FILE_SET_ASIDE = 'payrun.bank_file_set_aside';
export const FILE_SET_ASIDE_UNDONE = 'payrun.bank_file_set_aside_undone';
/** How long a finished file stays on the page, and how many of them. */
const FINISHED_DAYS = 30;
const FINISHED_MAX = 100;

export interface FileRecord {
  reference: string;
  payOn: string;
  fingerprint: string;
  count: number;
  totalAgorot: number;
  role: string;
  /** The invoice's own total, and what the file pays on it. */
  invoices: Array<{ id: string; number: string | null; totalAgorot: number; payAgorot: number }>;
  /** What came off in it, as `markPaid` names it. */
  cameOff: Array<{ key: string; invoiceId: string; amountAgorot: number }>;
}
export interface BankFile extends FileRecord {
  fileId: string;
  at: Date;
  setAside: boolean;
  /** Its invoices that are not paid. */
  open: ReadonlySet<string>;
  waits: boolean;
}

export const masavOn = (settings: unknown): boolean => masavOffered() && automationOption(settings, 'masavFile');
async function bankFilesOn(db: Database, restaurantId: string): Promise<boolean> {
  if (!masavOffered()) return false;
  const [r] = await db.select({ settings: restaurants.settings }).from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  return masavOn(r?.settings ?? {});
}

/** Every waiting file, and (`finished`) the latest finished ones; or one file by its id. */
export async function bankFiles(db: Database, restaurantId: string, by: { fileId: string } | { finished: boolean }): Promise<BankFile[]> {
  const only = 'fileId' in by ? sql`AND a.entity_id = ${by.fileId}::uuid` : sql``;
  const shown = 'fileId' in by ? sql`true` : by.finished ? sql`(n.waits OR (n.recent AND n.nth <= ${FINISHED_MAX}))` : sql`n.waits`;
  const res = await db.execute(sql`
    WITH f AS (
      SELECT a.entity_id, a.at, a.after, COALESCE(s.action = ${FILE_SET_ASIDE}, false) AS aside, s.at AS aside_at,
             (SELECT COALESCE(jsonb_agg(i.id), '[]'::jsonb) FROM jsonb_array_elements(a.after->'invoices') x
              JOIN invoices i ON i.id = (x->>'id')::uuid AND i.restaurant_id = ${restaurantId}::uuid AND i.status <> 'paid') AS open
      FROM audit_log a
      LEFT JOIN LATERAL (
        SELECT l.action, l.at FROM audit_log l
        WHERE l.restaurant_id = ${restaurantId}::uuid AND l.entity_type = 'bank_file' AND l.entity_id = a.entity_id AND l.action IN (${FILE_SET_ASIDE}, ${FILE_SET_ASIDE_UNDONE})
        ORDER BY l.at DESC LIMIT 1
      ) s ON true
      WHERE a.restaurant_id = ${restaurantId}::uuid AND a.entity_type = 'bank_file' AND a.action = ${FILE_BUILT} ${only}
    ), w AS (
      SELECT f.*, (NOT f.aside AND f.open <> '[]'::jsonb) AS waits,
             GREATEST(f.at, (f.after->>'payOn')::date::timestamptz, f.aside_at) > now() - make_interval(days => ${FINISHED_DAYS}) AS recent
      FROM f
    ), n AS (SELECT w.*, row_number() OVER (PARTITION BY w.waits, w.recent ORDER BY w.at DESC) AS nth FROM w)
    SELECT n.entity_id, n.at, n.after, n.aside, n.open, n.waits FROM n WHERE ${shown} ORDER BY n.at DESC
  `);
  return rowsOf(res).map((r) => ({
    ...(r.after as FileRecord),
    fileId: String(r.entity_id),
    at: new Date(r.at as string),
    setAside: r.aside === true,
    open: new Set(r.open as string[]),
    waits: r.waits === true,
  }));
}

/**
 * What waiting files took, for a payment of `ids`. A credit that came off one of these invoices is not
 * counted: this payment takes that invoice's place in the file.
 */
export function heldByFiles(files: readonly BankFile[], ids: readonly string[]): string[] {
  const mine = new Set(ids);
  return [...new Set(files.filter((f) => f.waits).flatMap((f) => f.cameOff.filter((c) => f.open.has(c.invoiceId) && !mine.has(c.invoiceId)).map((c) => c.key)))];
}

/** As `DeductionOption`; `inFile`: it already came off in a file that waits, so it cannot come off here. */
export type PaymentPlan = Omit<SupplierPaymentPlan, 'options'> & { options: Array<DeductionOption & { inFile: boolean }> };

/** `planPayments`, without what a waiting file took: what a person reads, and what the marking writes. */
export async function planBesideFiles(
  db: Database,
  restaurantId: string,
  input: { invoiceIds: readonly string[]; leaveOut?: readonly string[] },
  files?: readonly BankFile[],
): Promise<{ suppliers: PaymentPlan[]; taken: Taken[] }> {
  const waiting = files ?? ((await bankFilesOn(db, restaurantId)) ? await bankFiles(db, restaurantId, { finished: false }) : []);
  const held = heldByFiles(waiting, input.invoiceIds);
  const { suppliers, taken } = await planPayments(db, restaurantId, { invoiceIds: input.invoiceIds, leaveOut: [...(input.leaveOut ?? []), ...held] });
  return { suppliers: suppliers.map((s) => ({ ...s, options: s.options.map((o) => ({ ...o, inFile: held.includes(o.key) })) })), taken };
}

/**
 * One at a time: a file is made, marked or set aside, or a payment is marked beside it. Taken before the
 * invoice rows are locked, everywhere.
 */
export const lockBankFiles = (db: Database, restaurantId: string) => db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'bank-file:' + restaurantId}))`);
export async function lockBankFilesIfOn(db: Database, restaurantId: string): Promise<void> {
  if (await bankFilesOn(db, restaurantId)) await lockBankFiles(db, restaurantId);
}

/** For the pay run: how many files wait, and their invoices that are not paid. */
export async function filesWaiting(db: Database, restaurantId: string): Promise<{ files: number; invoiceIds: string[] }> {
  const files = (await bankFilesOn(db, restaurantId)) ? await bankFiles(db, restaurantId, { finished: false }) : [];
  return { files: files.length, invoiceIds: [...new Set(files.flatMap((f) => [...f.open]))] };
}
