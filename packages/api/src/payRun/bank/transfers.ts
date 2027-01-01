import { randomUUID } from 'node:crypto';
import { decryptField, fingerprint } from '@restomatch/crypto/field';
import { and, auditLog, desc, eq, restaurants, sql, type Database } from '@restomatch/db';
import { TRPCError } from '@trpc/server';
import { recordAudit } from '../../audit';
import { automationOption } from '../../automations/options';
import { appError } from '../../errors';
import { jerusalemDayKey } from '../../lib/dueDate';
import { withIdempotency } from '../../lib/idempotency';
import { rowsOf } from '../../lifecycle/capabilities';
import { payRunRowsOf } from '../../routers/payRun';
import { letterheadOf } from '../../routers/settings';
import { markPaid, ownerOnlyInvoices, type MarkPaidResult, type PayActor } from '../markPaid';
import { isBlocking, type AcknowledgedFlags } from '../preflight';
import { runPreflight } from '../preflightData';
import { keyOf, supplierPayments, type SupplierPayment, type SupplierPaymentPlan } from '../supplierPayments';
import { accountsOf, changeWaits, type SupplierAccount } from './changes';
import { ACCOUNT_WIDTH } from './details';
import { bankAad, bankKeys } from './key';
import { buildMasavFile, fitsMasav, masavOffered, masavReference } from './masav';

/**
 * What to transfer to each supplier for the invoices a person chose, the bank file of it, and marking
 * that file's invoices as paid after the bank. Nothing here sends money, and nothing is marked by itself.
 *
 *  - The sums are read again on the server every time. A file is made only of exactly what the person
 *    saw: one invoice that changed since, and there is no file.
 *  - What comes off (supplierPayments.ts) is worked out by the same function that marking uses. A credit
 *    that came off in a file that still waits is not taken again by another one.
 *  - The file is built in memory and given once. What stays is one audit row: a keyed fingerprint (a
 *    plain hash would let the account number be guessed), the count, the total and the invoices.
 */
export type LeftOutReason = 'paid' | 'held' | 'changeWaits' | 'ownerOnly' | 'noAmount' | 'noSupplier' | 'nothingToPay';
/** Why a supplier of the list is not in the file. */
export type NotInFileReason = 'detailsMissing' | 'detailsUnreadable' | 'detailsDoNotFit';

export interface LeftOutInvoice {
  invoiceId: string;
  number: string | null;
  supplierId: string | null;
  supplierName: string | null;
  supplierNameEn: string | null;
  reason: LeftOutReason;
}
export interface TransferRow extends SupplierPayment {
  supplierNameEn: string | null;
  bank: { bankCode: string; branchCode: string; last4: string; holderName: string | null } | null;
  /** A credit of this supplier already came off in a file that was not marked yet. */
  creditInOtherFile: boolean;
  /** Null: this row is in the file (when there is one). */
  notInFile: NotInFileReason | null;
}
export interface Transfers {
  rows: TransferRow[];
  leftOut: LeftOutInvoice[];
  totalAgorot: number;
  /** The suppliers with something that may come off now, for the rows a person takes out. */
  plan: SupplierPaymentPlan[];
}

const agorot = (ils: number) => Math.round(ils * 100);

interface OwnInvoice {
  id: string;
  status: string;
  number: string | null;
  supplierId: string | null;
  supplierName: string | null;
  supplierNameEn: string | null;
}
/** The chosen invoices of this restaurant; a foreign id is NOT_FOUND for all of them. */
async function ownInvoices(db: Database, restaurantId: string, ids: readonly string[]): Promise<OwnInvoice[]> {
  const res = await db.execute(sql`
    SELECT i.id, i.status::text AS status, i.invoice_number, i.supplier_id, s.name, s.name_en
    FROM invoices i LEFT JOIN suppliers s ON s.id = i.supplier_id AND s.restaurant_id = ${restaurantId}::uuid
    WHERE i.restaurant_id = ${restaurantId}::uuid AND i.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
  `);
  const str = (v: unknown) => (v == null ? null : String(v));
  const rows = rowsOf(res).map((r) => ({ id: String(r.id), status: String(r.status), number: str(r.invoice_number), supplierId: str(r.supplier_id), supplierName: str(r.name), supplierNameEn: str(r.name_en) }));
  if (rows.length !== new Set(ids).size) throw new TRPCError({ code: 'NOT_FOUND', message: 'payRun.invoiceNotFound' });
  return rows;
}

const kidOf = (enc: string) => enc.split(':')[1] ?? '';
function notInFileOf(a: SupplierAccount | undefined, readable: ReadonlySet<string> | null): NotInFileReason | null {
  if (!a) return 'detailsMissing';
  // The number is not opened for a list: its length is the length of its ciphertext (AES-GCM).
  const digits = Buffer.from(a.enc.split(':')[4] ?? '', 'base64url').length;
  if (digits > ACCOUNT_WIDTH || !fitsMasav({ bankCode: a.bankCode, branchCode: a.branchCode, account: '1' })) return 'detailsDoNotFit';
  return readable && !readable.has(kidOf(a.enc)) ? 'detailsUnreadable' : null;
}

interface Read extends Transfers {
  accounts: Map<string, SupplierAccount>;
}

async function read(a: PayActor, ids: readonly string[], opts: { now: Date; readable: ReadonlySet<string> | null; reserved: readonly string[]; leaveOut: readonly string[]; lock?: boolean }): Promise<Read> {
  const own = await ownInvoices(a.db, a.restaurantId, ids);
  const byId = new Map(own.map((i) => [i.id, i]));
  const rows = new Map((await payRunRowsOf(a.db, a.restaurantId, a.role, { invoiceIds: ids, now: opts.now })).map((r) => [r.inv.invoiceId, r]));
  const accounts = await accountsOf(a.db, a.restaurantId, [...new Set(own.flatMap((i) => i.supplierId ?? []))], { lock: opts.lock });
  const candidates = own.filter((i) => rows.get(i.id)?.holds.length === 0);
  const flags = candidates.length > 0 ? (await runPreflight(a.db, a.restaurantId, { invoiceIds: candidates.map((i) => i.id), now: opts.now })).flags : new Map();
  const owners = a.role === 'owner' || candidates.length === 0 ? new Set<string>() : await ownerOnlyInvoices(a.db, a.restaurantId, candidates.map((i) => i.id), { lock: false });

  const reasonOf = (i: OwnInvoice): LeftOutReason | null => {
    const r = rows.get(i.id);
    if (i.status === 'paid') return 'paid';
    if (!r || r.holds.length > 0) return 'held';
    const account = i.supplierId ? accounts.get(i.supplierId) : undefined;
    const blocking = (flags.get(i.id) ?? []).filter((x: { kind: Parameters<typeof isBlocking>[0] }) => isBlocking(x.kind));
    if (account && changeWaits(account)) return 'changeWaits';
    if (blocking.length > 0) return 'held';
    if (!i.supplierId) return 'noSupplier';
    if (r.noAmount) return 'noAmount';
    return owners.has(i.id) ? 'ownerOnly' : null;
  };
  const leftOut: LeftOutInvoice[] = [];
  const leave = (i: OwnInvoice, reason: LeftOutReason) => leftOut.push({ invoiceId: i.id, number: i.number, supplierId: i.supplierId, supplierName: i.supplierName, supplierNameEn: i.supplierNameEn, reason });
  const pay: OwnInvoice[] = [];
  for (const id of new Set(ids)) {
    const i = byId.get(id)!;
    const reason = reasonOf(i);
    if (reason) leave(i, reason);
    else pay.push(i);
  }
  // In the order the person chose them, whatever order the sums come in.
  const at = new Map(ids.map((id, i) => [id, i]));
  const payments = (await supplierPayments(a.db, a.restaurantId, { invoiceIds: pay.map((i) => i.id), leaveOut: [...opts.reserved, ...opts.leaveOut] }))
    .map((p) => ({ ...p, invoices: [...p.invoices].sort((x, y) => at.get(x.invoiceId)! - at.get(y.invoiceId)!) }))
    .sort((x, y) => at.get(x.invoices[0]!.invoiceId)! - at.get(y.invoices[0]!.invoiceId)!);
  // What another file already took is not offered again.
  const plan = payments.map((p) => ({ ...p, options: p.options.filter((o) => !opts.reserved.includes(o.key)) })).filter((p) => p.options.length > 0);
  const out: TransferRow[] = [];
  for (const p of payments) {
    if (p.payAgorot <= 0) {
      for (const i of p.invoices) leave(byId.get(i.invoiceId)!, 'nothingToPay');
      continue;
    }
    const account = accounts.get(p.supplierId);
    out.push({
      supplierId: p.supplierId,
      supplierName: p.supplierName,
      invoices: p.invoices,
      deductions: p.deductions,
      payAgorot: p.payAgorot,
      creditInOtherFile: p.options.some((o) => opts.reserved.includes(o.key)),
      supplierNameEn: byId.get(p.invoices[0]!.invoiceId)!.supplierNameEn,
      bank: account ? { bankCode: account.bankCode, branchCode: account.branchCode, last4: account.last4, holderName: account.holderName } : null,
      notInFile: notInFileOf(account, opts.readable),
    });
  }
  return { rows: out, leftOut, totalAgorot: out.reduce((s, r) => s + r.payAgorot, 0), plan, accounts };
}

// ─────────────────────────────────────────────────────────────────────────────
// The file
// ─────────────────────────────────────────────────────────────────────────────

export interface MasavCodes {
  instituteCode: string;
  senderCode: string;
}
async function settingsOf(db: Database, restaurantId: string) {
  const [r] = await db.select({ settings: restaurants.settings, name: restaurants.name }).from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  return { settings: r?.settings ?? {}, name: r?.name ?? '' };
}
export function masavCodesOf(settings: unknown): MasavCodes | null {
  const m = (settings as { masav?: Partial<MasavCodes> } | null)?.masav;
  return /^\d{8}$/.test(m?.instituteCode ?? '') && /^\d{5}$/.test(m?.senderCode ?? '') ? { instituteCode: m!.instituteCode!, senderCode: m!.senderCode! } : null;
}
/** Does this restaurant have the file: the layout is confirmed, and the owner turned the option on. */
export async function masavFor(db: Database, restaurantId: string): Promise<{ codes: MasavCodes | null; name: string } | null> {
  if (!masavOffered()) return null;
  const { settings, name } = await settingsOf(db, restaurantId);
  return automationOption(settings, 'masavFile') ? { codes: masavCodesOf(settings), name: letterheadOf(settings).legalName ?? name } : null;
}

const FILE = 'payrun.bank_file_built';
/** How long a file waits on the page for "סמנו כשולם". */
export const FILE_DAYS = 30;
interface FileRecord {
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
const cameOffOf = (plans: ReadonlyArray<Pick<SupplierPayment, 'deductions'>>): FileRecord['cameOff'] =>
  plans.flatMap((p) => p.deductions.map((d) => ({ key: keyOf(d), invoiceId: d.invoiceId, amountAgorot: d.amountAgorot })));

/**
 * Credits that came off in a file that still waits for its mark: two files must not both take one.
 * A file of some of these same invoices is not counted, since this one replaces it.
 */
function reservedBy(files: readonly FileRecord[], open: ReadonlySet<string>, ids: readonly string[]): string[] {
  const mine = new Set(ids);
  return [...new Set(files.filter((x) => x.invoices.some((i) => open.has(i.id)) && !x.invoices.some((i) => mine.has(i.id))).flatMap((x) => x.cameOff.map((c) => c.key)))];
}
async function filesOf(db: Database, restaurantId: string, by: { fileId?: string; payOn?: string } = {}): Promise<Array<FileRecord & { fileId: string; at: Date }>> {
  const rows = await db
    .select({ id: auditLog.entityId, at: auditLog.at, after: auditLog.after })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.restaurantId, restaurantId),
        eq(auditLog.action, FILE),
        by.fileId ? eq(auditLog.entityId, by.fileId) : undefined,
        by.payOn ? sql`${auditLog.after}->>'payOn' = ${by.payOn}` : by.fileId ? undefined : sql`${auditLog.at} > now() - make_interval(days => ${FILE_DAYS})`,
      ),
    )
    .orderBy(desc(auditLog.at))
    .limit(100);
  return rows.map((r) => ({ ...(r.after as unknown as FileRecord), fileId: String(r.id), at: r.at }));
}

export interface BankFileView {
  fileId: string;
  reference: string;
  builtOn: string;
  payOn: string;
  count: number;
  totalAgorot: number;
  invoiceIds: string[];
  /** Of its invoices, those not marked as paid yet. */
  unpaid: number;
  canMark: boolean;
}

/** How many files wait for "סמנו כשולם". No read at all where there is no file. */
export async function filesWaiting(db: Database, restaurantId: string): Promise<number> {
  if (!(await masavFor(db, restaurantId))) return 0;
  const files = await filesOf(db, restaurantId);
  const open = await openOf(db, restaurantId, files);
  return files.filter((x) => x.invoices.some((i) => open.has(i.id))).length;
}
async function openOf(db: Database, restaurantId: string, files: readonly FileRecord[]): Promise<Set<string>> {
  const ids = [...new Set(files.flatMap((x) => x.invoices.map((i) => i.id)))];
  if (ids.length === 0) return new Set();
  return new Set(rowsOf(await db.execute(sql`SELECT i.id FROM invoices i WHERE i.restaurant_id = ${restaurantId}::uuid AND i.status <> 'paid' AND i.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`)).map((r) => String(r.id)));
}

export async function listTransfers(a: PayActor, ids: readonly string[], leaveOut: readonly string[] = [], now = new Date()) {
  const masav = await masavFor(a.db, a.restaurantId);
  const files = masav ? await filesOf(a.db, a.restaurantId) : [];
  const open = await openOf(a.db, a.restaurantId, files);
  const owners = a.role === 'owner' || open.size === 0 ? new Set<string>() : await ownerOnlyInvoices(a.db, a.restaurantId, [...open], { lock: false });
  let keyOk = false;
  let readable: ReadonlySet<string> | null = null;
  if (masav) {
    try {
      readable = new Set(bankKeys().byKid.keys());
      keyOk = true;
    } catch {
      readable = new Set();
    }
  }
  const { accounts: _accounts, ...transfers } = ids.length > 0 ? await read(a, ids, { now, readable, reserved: reservedBy(files, open, ids), leaveOut }) : { rows: [], leftOut: [], totalAgorot: 0, plan: [], accounts: null };
  const inFile = transfers.rows.filter((r) => r.notInFile === null);
  return {
    ...transfers,
    today: jerusalemDayKey(now)!,
    /** Null while there is no file for this restaurant: the page then says nothing of one. */
    file: masav
      ? {
          hasCodes: masav.codes !== null,
          keyOk,
          count: inFile.length,
          totalAgorot: inFile.reduce((s, r) => s + r.payAgorot, 0),
          /** Chosen now, and already in a file that was not marked: said before another one is made. */
          again: transfers.rows.flatMap((r) => r.invoices).filter((i) => open.has(i.invoiceId)).map((i) => i.number ?? '—'),
        }
      : null,
    files: files.map(
      (x): BankFileView => ({
        fileId: x.fileId,
        reference: x.reference,
        builtOn: jerusalemDayKey(x.at)!,
        payOn: x.payOn,
        count: x.count,
        totalAgorot: x.totalAgorot,
        invoiceIds: x.invoices.map((i) => i.id),
        unpaid: x.invoices.filter((i) => open.has(i.id)).length,
        canMark: x.invoices.some((i) => open.has(i.id)) && !x.invoices.some((i) => owners.has(i.id)),
      }),
    ),
  };
}

export interface BuildInput {
  /** Exactly the invoices of the file the person saw, each with what is paid on it. */
  items: Array<{ invoiceId: string; expectedAgorot: number }>;
  payOn: string;
  /** What the person took out of this payment: it waits for the next one. */
  leaveOut: readonly string[];
  /** The person read that some of them are already in a file. */
  again: boolean;
}
/** Masav takes a file up to 150 days ahead (its page on credits, https://www.masav.co.il/solution/credits/). */
const AHEAD_DAYS = 150;

const numbersText = (l: ReadonlyArray<{ number: string | null }>) => {
  const shown = l.slice(0, 5).map((i) => i.number ?? '—').join(', ');
  return l.length > 5 ? `${shown} +${l.length - 5}` : shown;
};
const changed = (l: ReadonlyArray<{ number: string | null }>) => appError('CONFLICT', 'bankFile.changed', 'bankFile.changed', { numbers: numbersText(l) });

/** One writer of files and of their marks at a time: a file's number of the day, and "already in a file". */
const lockFiles = (a: PayActor) => a.db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'bank-file:' + a.restaurantId}))`);

export async function buildBankFile(a: PayActor, input: BuildInput, now = new Date()) {
  const masav = await masavFor(a.db, a.restaurantId);
  const ids = input.items.map((i) => i.invoiceId);
  // Ownership first: a foreign id learns nothing of the options.
  await ownInvoices(a.db, a.restaurantId, ids);
  if (!masav) throw appError('PRECONDITION_FAILED', 'OPTION_OFF', 'OPTION_OFF');
  if (!masav.codes) throw appError('PRECONDITION_FAILED', 'bankFile.noCode', 'bankFile.noCode');
  const keys = bankKeys();
  const today = jerusalemDayKey(now)!;
  const last = new Date(Date.parse(`${today}T00:00:00Z`) + AHEAD_DAYS * 86_400_000).toISOString().slice(0, 10);
  const day = new Date(`${input.payOn}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== input.payOn || input.payOn < today || input.payOn > last) throw appError('BAD_REQUEST', 'bankFile.badDate', 'bankFile.badDate');
  await lockFiles(a);

  const files = await filesOf(a.db, a.restaurantId);
  const reserved = reservedBy(files, await openOf(a.db, a.restaurantId, files), ids);
  const { rows, leftOut, accounts } = await read(a, ids, { now, readable: new Set(keys.byKid.keys()), reserved, leaveOut: input.leaveOut, lock: true });
  const seen = new Map(input.items.map((i) => [i.invoiceId, i.expectedAgorot]));
  const moved = [...leftOut, ...rows.flatMap((r) => r.invoices.filter((i) => r.notInFile !== null || seen.get(i.invoiceId) !== i.payAgorot))];
  if (moved.length > 0) throw changed(moved);
  const totals = new Map(rows.flatMap((r) => r.invoices.map((i) => [i.invoiceId, i])));
  if (!input.again) {
    const before = new Set(files.flatMap((x) => x.invoices.map((i) => i.id)));
    const twice = [...totals.values()].filter((i) => before.has(i.invoiceId));
    if (twice.length > 0) throw appError('CONFLICT', 'bankFile.already', 'bankFile.already', { numbers: numbersText(twice) });
  }

  const businessIds = new Map(
    rowsOf(await a.db.execute(sql`SELECT s.id, s.business_id FROM suppliers s WHERE s.restaurant_id = ${a.restaurantId}::uuid AND s.id IN (${sql.join(rows.map((r) => sql`${r.supplierId}::uuid`), sql`, `)})`)).map((r) => [String(r.id), r.business_id == null ? null : String(r.business_id)]),
  );
  const payments = rows.map((r) => {
    const account = accounts.get(r.supplierId)!;
    const details = { bankCode: account.bankCode, branchCode: account.branchCode, account: open(account.enc, bankAad(a.restaurantId, r.supplierId), keys, r.supplierName) };
    if (!fitsMasav(details)) throw appError('PRECONDITION_FAILED', 'bankFile.doesNotFit', 'bankFile.doesNotFit', { supplier: r.supplierName });
    return { ...details, name: account.holderName ?? r.supplierName, businessId: businessIds.get(r.supplierId) ?? null, agorot: r.payAgorot };
  });
  const serial = (await filesOf(a.db, a.restaurantId, { payOn: input.payOn })).length + 1;
  const reference = masavReference(input.payOn, serial);
  const file = buildMasavFile({ ...masav.codes, instituteName: masav.name, payOn: input.payOn, createdOn: today, serial, payments });
  const fileId = randomUUID();
  const record: FileRecord = {
    reference,
    payOn: input.payOn,
    fingerprint: fingerprint(file.bytes, 'bank-file', keys),
    count: file.count,
    totalAgorot: file.totalAgorot,
    role: a.role,
    invoices: [...totals.values()].map((i) => ({ id: i.invoiceId, number: i.number, totalAgorot: i.totalAgorot, payAgorot: i.payAgorot })),
    cameOff: cameOffOf(rows),
  };
  await recordAudit(a.db, { restaurantId: a.restaurantId, userId: a.userId, action: FILE, entityType: 'bank_file', entityId: fileId, after: record, at: now });
  return { fileId, reference, count: file.count, totalAgorot: file.totalAgorot, fileName: `masav-${reference}.txt`, contentBase64: Buffer.from(file.bytes).toString('base64') };
}

function open(enc: string, aad: string, keys: ReturnType<typeof bankKeys>, supplier: string): string {
  try {
    return decryptField(enc, aad, keys);
  } catch {
    throw appError('PRECONDITION_FAILED', 'bankFile.unreadable', 'bankFile.unreadable', { supplier });
  }
}

/** "סמנו כשולם" for exactly the invoices of one file, after the person signed at the bank. */
export function markBankFilePaid(a: PayActor, input: { fileId: string; paidOn: string; acknowledgedFlags: AcknowledgedFlags; clientMutationId: string }, now = new Date()): Promise<MarkPaidResult> {
  const { clientMutationId, ...request } = input;
  return withIdempotency({ db: a.db, session: a }, { key: clientMutationId, procedure: 'bankTransfers.markPaid', input: request }, async () => {
    const [file] = await filesOf(a.db, a.restaurantId, { fileId: input.fileId });
    if (!file) throw new TRPCError({ code: 'NOT_FOUND', message: 'bank file not found' });
    await lockFiles(a);
    const ids = file.invoices.map((i) => i.id);
    const rows = new Map((await payRunRowsOf(a.db, a.restaurantId, a.role, { invoiceIds: ids, now })).map((r) => [r.inv.invoiceId, r]));
    // What is recorded is what the file paid. A credit or a gap that came since stays for the next
    // payment; one of the file's own that is no longer there makes it another payment.
    const took = new Set(file.cameOff.map((c) => c.key));
    const plan = (leaveOut: string[]): Promise<SupplierPaymentPlan[]> => supplierPayments(a.db, a.restaurantId, { invoiceIds: ids, leaveOut });
    const leaveOut = (await plan([])).flatMap((p) => p.options.map((o) => o.key)).filter((k) => !took.has(k));
    const pays = new Map((await plan(leaveOut)).flatMap((p) => p.invoices.map((i) => [i.invoiceId, i.payAgorot])));
    const moved = file.invoices.filter((i) => {
      const r = rows.get(i.id);
      return !r || r.holds.length > 0 || agorot(r.inv.totalInclVat) !== i.totalAgorot || pays.get(i.id) !== i.payAgorot;
    });
    if (moved.length > 0) throw changed(moved);
    return markPaid(
      a,
      {
        items: file.invoices.map((i) => ({ invoiceId: i.id, expectedStatus: rows.get(i.id)!.status as never, expectedTotalAgorot: i.totalAgorot, expectedPayAgorot: i.payAgorot })),
        paidOn: input.paidOn,
        method: 'bank_transfer',
        reference: `מס״ב ${file.reference}`,
        acknowledgedFlags: input.acknowledgedFlags,
        leaveOut,
        seen: file.cameOff,
        clientMutationId: `file-${clientMutationId}`,
      },
      now,
    );
  });
}
