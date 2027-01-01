import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  and, applyAuditImmutableRls, applyAuthCredentialTables, applyCoreTenantRls, auditLog, createDb, creditNotes, ensureRlsAppRole, eq, invoices, restaurants, sql, supplierBankAccountChanges, supplierBankAccounts,
  suppliers, testDbUrl, type Database, type UserRole,
} from '@restomatch/db';
import { appRouter } from '../index';
import { accountChanges } from '../payRun/bank/changes';
import { addGap, addInvoice, seedDesk, type Desk } from './approvals-desk.fixtures';
import { resetDb, seedPlans } from './fixtures';

/**
 * AU-19 · from the payments to the bank, on the RLS-enforced app role like production: who reads and
 * who writes bank details, the stop after a change, the list, the file and marking it as paid.
 * Every account number here is made up.
 */
const URL = testDbUrl();
const ownerDb = createDb(URL);
let appDb: Database;
let A: Desk;
let B: Desk;

const KEY = `k1:${randomBytes(32).toString('hex')}`;
const FIRST = '246813579';
const SECOND = '975318642';
const as = (role: UserRole, t = A) => appRouter.createCaller({ db: appDb, adminDb: ownerDb, session: { userId: t.users[role], restaurantId: t.restaurantId, role } });
const key = () => `press-${randomUUID()}`;
const details = (o: object = {}, t = A) => ({ supplierId: t.supplierId, bankCode: '12', branchCode: '601', account: FIRST, holderName: 'ירקות השדה', ...o });
const set = (o: object = {}, role: UserRole = 'owner', t = A) => as(role, t).supplierBank.set(details(o, t));
const get = async (role: UserRole = 'owner', t = A) => as(role, t).supplierBank.get({ supplierId: t.supplierId });
const account = async (role: UserRole = 'owner', t = A) => {
  const r = await get(role, t);
  return r.enabled ? r.account : null;
};
const confirm = async (o: object = {}, role: UserRole = 'owner') => as(role).supplierBank.confirmChange({ supplierId: A.supplierId, accountId: (await account())!.accountId, checkedByPhone: true, ...o });
const clean = async (n: string, total = '1170.00', t = A) => (await addInvoice(ownerDb, t, n, { totalInclVat: total })).invoiceId;
/** Paid before: below ₪5,000 bookkeeping marks it itself. */
const paidBefore = (t = A) => addInvoice(ownerDb, t, `old-${randomUUID().slice(0, 6)}`, { totalInclVat: '90.00', status: 'paid' });
const list = async (ids: string[], role: UserRole = 'owner', t = A) => {
  const r = await as(role, t).bankTransfers.list({ invoiceIds: ids });
  if (!r.enabled) throw new Error('off');
  return r;
};
const day = (ahead = 1) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
const items = async (ids: string[], role: UserRole = 'owner') => (await list(ids, role)).rows.filter((r) => r.notInFile === null).flatMap((r) => r.invoices.map((i) => ({ invoiceId: i.invoiceId, expectedAgorot: i.payAgorot })));
const build = async (ids: string[], o: { role?: UserRole; again?: boolean; payOn?: string } = {}) =>
  as(o.role ?? 'owner').bankTransfers.buildFile({ items: await items(ids, o.role), payOn: o.payOn ?? day(), again: o.again });
const KINDS = ['first_payment', 'possible_duplicate', 'unusual_amount'] as const;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const markFile = (fileId: string, ids: string[], o: { role?: UserRole; id?: string } = {}) =>
  as(o.role ?? 'owner').bankTransfers.markPaid({ fileId, paidOn: today(), acknowledgedFlags: ids.map((invoiceId) => ({ invoiceId, kinds: [...KINDS] })), clientMutationId: o.id ?? key() });
const markDirect = (id: string) =>
  as('owner').payRun.markPaid({ items: [{ invoiceId: id, expectedStatus: 'matched' }], paidOn: today(), method: 'bank_transfer', acknowledgedFlags: [{ invoiceId: id, kinds: [...KINDS] }], clientMutationId: key() });
const status = async (id: string) => (await ownerDb.select({ s: invoices.status }).from(invoices).where(eq(invoices.id, id)))[0]!.s;
const audits = (action: string) => ownerDb.select().from(auditLog).where(eq(auditLog.action, action));
const refused = (p: Promise<unknown>) => p.then(() => 'done', (e: { code?: string; cause?: { appCode?: string; kind?: string } }) => e.cause?.appCode ?? e.cause?.kind ?? e.code);
const settings = (o: { features?: object; automations?: object; masav?: object } = {}) =>
  ownerDb.update(restaurants).set({ settings: { features: { payRun: true, recovery: true }, automations: { masavFile: true }, masav: { instituteCode: '12345678', senderCode: '54321' }, ...o } as never });
async function otherSupplier(name: string, t = A): Promise<Desk> {
  const [s] = await ownerDb.insert(suppliers).values({ restaurantId: t.restaurantId, name }).returning();
  return { ...t, supplierId: s!.id };
}

beforeAll(async () => {
  await applyCoreTenantRls(URL);
  await applyAuditImmutableRls(URL);
  await applyAuthCredentialTables(URL);
  appDb = createDb(await ensureRlsAppRole(URL));
});
beforeEach(async () => {
  process.env.BANK_ENC_KEY = KEY;
  process.env.MASAV_LAYOUT_PREVIEW = '1';
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedDesk(ownerDb, 'BA');
  B = await seedDesk(ownerDb, 'BB');
  await settings();
});
afterEach(() => {
  delete process.env.BANK_ENC_KEY;
  delete process.env.MASAV_LAYOUT_PREVIEW;
  delete process.env.VERCEL_ENV;
});
afterAll(() => resetDb(ownerDb));

describe('bank details', () => {
  it('the owner saves them; management and bookkeeping read the bank, the branch and the last digits', async () => {
    expect(await set()).toEqual({ changed: true, waits: false });
    for (const role of ['owner', 'manager', 'bookkeeper'] as const) {
      const r = await get(role);
      expect(r).toMatchObject({ enabled: true, canEdit: role === 'owner', account: { bankCode: '12', branchCode: '601', last4: '3579', holderName: 'ירקות השדה', waits: false, before: null } });
    }
    const [row] = await ownerDb.select().from(supplierBankAccounts);
    expect(row!.accountNumberEnc).toMatch(/^v1:k1:/);
  });

  it('nobody else writes or confirms; the receiver and the kitchen read nothing', async () => {
    await set();
    await set({ account: SECOND });
    for (const role of ['manager', 'bookkeeper', 'receiver', 'chef'] as const) {
      expect([role, await refused(set({ account: '1112223' }, role)), await refused(confirm({}, role))]).toEqual([role, 'FORBIDDEN', 'FORBIDDEN']);
    }
    for (const role of ['receiver', 'chef'] as const) {
      expect(await refused(get(role))).toBe('FORBIDDEN');
      expect(await refused(list([], role))).toBe('FORBIDDEN');
      expect(await refused(as(role).bankTransfers.codes())).toBe('FORBIDDEN');
      expect(await refused(as(role).bankTransfers.waiting())).toBe('FORBIDDEN');
    }
    expect(await account()).toMatchObject({ last4: '8642', waits: true });
  });

  it('another restaurant: its supplier is not found, for reading, writing and confirming', async () => {
    await set({}, 'owner', B);
    await set({ account: SECOND }, 'owner', B);
    const b = (await account('owner', B))!;
    const ours = as('owner').supplierBank;
    expect(await refused(ours.get({ supplierId: B.supplierId }))).toBe('NOT_FOUND');
    expect(await refused(ours.set(details({}, B)))).toBe('NOT_FOUND');
    expect(await refused(ours.confirmChange({ supplierId: B.supplierId, accountId: b.accountId, checkedByPhone: true }))).toBe('NOT_FOUND');
    await set();
    expect(await refused(ours.confirmChange({ supplierId: A.supplierId, accountId: b.accountId, checkedByPhone: true }))).toBe('bank.changedAgain');
    expect(await account('owner', B)).toMatchObject({ waits: true });
  });

  it('without a usable key nothing is saved, the owner reads why, and the pay run works', async () => {
    const id = await clean('1');
    for (const [value, state] of [[undefined, 'missing'], ['k1:short', 'malformed']] as const) {
      if (value === undefined) delete process.env.BANK_ENC_KEY;
      else process.env.BANK_ENC_KEY = value;
      expect(await refused(set())).toBe('bank.keyMissing');
      expect(await get()).toMatchObject({ enabled: true, key: state, account: null });
      expect(await get('bookkeeper')).toMatchObject({ key: 'ok' });
      expect((await list([id])).rows).toHaveLength(1);
      expect((await list([id])).file).toMatchObject({ keyOk: false, count: 0 });
    }
    expect(await ownerDb.select().from(supplierBankAccounts)).toEqual([]);
    await markDirect(id);
  });

  it('refuses what is not a number, and the number written in the name as well', async () => {
    for (const o of [{ account: '12ab56' }, { account: '12' }, { bankCode: 'x' }, { holderName: `ירקות ${FIRST}` }, { holderName: '2468-13579' }, { holderName: 'v1:k:abc' }]) expect([o, await refused(set(o))]).toEqual([o, 'bank.notValid']);
  });

  it('with the pay run off there are no bank details', async () => {
    await settings({ features: {} });
    expect(await get()).toEqual({ enabled: false });
    expect(await refused(set())).toBe('OPTION_OFF');
    expect(await as('owner').bankTransfers.list({ invoiceIds: [] })).toEqual({ enabled: false });
  });
});

describe('a change stops the payments of that supplier', () => {
  it('the first details are not a change; the same again, or another name, is not one either', async () => {
    const id = await clean('1');
    await set();
    expect(await set({ account: '246-813-579' })).toEqual({ changed: false, waits: false });
    expect(await set({ holderName: 'ירקות השדה בע״מ' })).toEqual({ changed: true, waits: false });
    expect(await ownerDb.select().from(supplierBankAccounts)).toHaveLength(1);
    await markDirect(id);
    expect(await status(id)).toBe('paid');
  });

  it('marking as paid is refused until the owner confirms, however it is called', async () => {
    const id = await clean('1');
    const other = await otherSupplier('דגים');
    const free = (await addInvoice(ownerDb, other, 'free')).invoiceId;
    await set();
    expect(await set({ account: SECOND })).toEqual({ changed: true, waits: true });
    await expect(markDirect(id)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'preflight_hold', cause: { kind: 'bank_changed', invoiceId: id } });
    expect(await status(id)).toBe('matched');
    expect((await as('bookkeeper').payRun.preflight({ invoiceIds: [id] })).invoices[0]!.flags[0]).toMatchObject({ kind: 'bank_changed', severity: 'hard', vars: { accountLast4: '8642' } });
    // Only that supplier's.
    await markDirect(free);
    await confirm();
    await markDirect(id);
    expect(await status(id)).toBe('paid');
  });

  it('time and another payment do not release it', async () => {
    const id = await clean('1');
    await set();
    await set({ account: SECOND });
    const a = (await account())!.accountId;
    // A year old, and the supplier was marked as paid yesterday.
    await ownerDb.execute(sql`ALTER TABLE supplier_bank_accounts DISABLE TRIGGER supplier_bank_accounts_immutable`);
    await ownerDb.update(supplierBankAccounts).set({ createdAt: new Date(Date.now() - 365 * 86_400_000) }).where(eq(supplierBankAccounts.id, a));
    await ownerDb.execute(sql`ALTER TABLE supplier_bank_accounts ENABLE TRIGGER supplier_bank_accounts_immutable`);
    await addInvoice(ownerDb, A, 'old', { status: 'paid' });
    await ownerDb.execute(sql`UPDATE invoices SET paid_at = now() - interval '1 day', paid_amount = total_incl_vat WHERE status = 'paid' AND restaurant_id = ${A.restaurantId}::uuid`);
    await expect(markDirect(id)).rejects.toMatchObject({ message: 'preflight_hold' });
  });

  it('a screen that is behind confirms nothing: the change was replaced by another', async () => {
    await set();
    await set({ account: SECOND });
    const seen = (await account())!.accountId;
    await set({ account: '55566677' });
    expect(await refused(confirm({ accountId: seen }))).toBe('bank.changedAgain');
    expect(await account()).toMatchObject({ waits: true, last4: '6677', before: { last4: '8642' } });
    await confirm();
    expect(await confirm()).toEqual({ confirmed: true });
    expect(await account()).toMatchObject({ waits: false });
    expect(await audits('supplier.bank_change_confirmed')).toHaveLength(1);
    // And a later change stops them again, even back to the first account.
    expect(await set()).toEqual({ changed: true, waits: true });
  });

  it('confirming needs the word that it was checked by phone', async () => {
    await set();
    await set({ account: SECOND });
    expect(await refused(confirm({ checkedByPhone: false }))).toBe('BAD_REQUEST');
  });

  it('the pre-flight reads only its own restaurant', async () => {
    await set({}, 'owner', B);
    await set({ account: SECOND }, 'owner', B);
    const r = await appDb.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.current_restaurant_id', ${A.restaurantId}, true)`);
      return accountChanges.read(tx as unknown as Database, A.restaurantId, [A.supplierId, B.supplierId]);
    });
    expect(r.changes).toEqual([]);
  });
});

describe('the list', () => {
  it('one row per supplier, with no bank, no key and no code', async () => {
    delete process.env.BANK_ENC_KEY;
    delete process.env.MASAV_LAYOUT_PREVIEW;
    await settings({ automations: {}, masav: undefined });
    const fish = await otherSupplier('דגים');
    const ids = [await clean('1', '100.10'), (await addInvoice(ownerDb, fish, '2', { totalInclVat: '50.05' })).invoiceId, await clean('3', '200.25')];
    const r = await list(ids);
    expect(r.rows.map((x) => [x.payAgorot, x.invoices.map((i) => i.number), x.bank])).toEqual([[30_035, ['DESK-1', 'DESK-3'], null], [5_005, ['DESK-2'], null]]);
    expect(r).toMatchObject({ totalAgorot: 35_040, leftOut: [], file: null, files: [] });
  });

  it('what is not paid now is not in it, each with its reason', async () => {
    await paidBefore();
    const paid = (await paidBefore()).invoiceId;
    const held = await addInvoice(ownerDb, A, 'held');
    await addGap(ownerDb, A, held.matchRunId, { deltaAmount: '40.00' });
    const credit = await clean('credit', '-20.00');
    const big = await clean('big', '5000.00');
    const ok = await clean('ok');
    const moved = { ...(await otherSupplier('דגים')) };
    await set({}, 'owner', moved);
    await set({ account: SECOND }, 'owner', moved);
    const waits = (await addInvoice(ownerDb, moved, 'waits')).invoiceId;
    const reasons = async (role: UserRole) => {
      const r = await list([paid, held.invoiceId, credit, big, ok, waits], role);
      return { in: r.rows.flatMap((x) => x.invoices.map((i) => i.invoiceId)), out: Object.fromEntries(r.leftOut.map((x) => [x.invoiceId, x.reason])) };
    };
    expect(await reasons('owner')).toEqual({ in: [big, ok], out: { [paid]: 'paid', [held.invoiceId]: 'held', [credit]: 'noAmount', [waits]: 'changeWaits' } });
    expect(await reasons('bookkeeper')).toEqual({ in: [ok], out: { [paid]: 'paid', [held.invoiceId]: 'held', [credit]: 'noAmount', [waits]: 'changeWaits', [big]: 'ownerOnly' } });
  });

  it('an invoice of another restaurant is not found, alone or among ours', async () => {
    const b = await clean('b', '10.00', B);
    const a = await clean('a');
    expect(await refused(list([b]))).toBe('NOT_FOUND');
    expect(await refused(list([a, b]))).toBe('NOT_FOUND');
    expect(await refused(as('owner').bankTransfers.buildFile({ items: [{ invoiceId: b, expectedAgorot: 1000 }], payOn: day() }))).toBe('NOT_FOUND');
  });
});

describe('the file', () => {
  const movement = (content: string) => Buffer.from(content, 'base64').toString('latin1').split('\r\n').filter((l) => l[0] === '1');

  it('pays each supplier the sum of the list, to the account that was saved, and keeps one audit row', async () => {
    await set();
    const ids = [await clean('1', '100.10'), await clean('2', '200.25')];
    const f = await build(ids);
    const lines = movement(f.contentBase64);
    expect(lines).toHaveLength(1);
    expect([lines[0]!.slice(17, 22), lines[0]!.slice(26, 35), Number(lines[0]!.slice(61, 74))]).toEqual(['12601', FIRST, 30_035]);
    expect(f).toMatchObject({ count: 1, totalAgorot: 30_035, reference: `${day().replaceAll('-', '')}-001` });
    const rows = await audits('payrun.bank_file_built');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entityId: f.fileId, after: { count: 1, totalAgorot: 30_035, payOn: day(), fingerprint: expect.stringMatching(/^k1:[0-9a-f]{64}$/) } });
    // Nothing is marked because a file was made.
    expect(await Promise.all(ids.map(status))).toEqual(['matched', 'matched']);
  });

  it('is not there without the option, the code, the key, or the confirmed layout, and never on the live site', async () => {
    await set();
    const id = await clean('1');
    const wanted = [{ invoiceId: id, expectedAgorot: 117_000 }];
    const press = () => refused(as('owner').bankTransfers.buildFile({ items: wanted, payOn: day() }));
    const codes = { instituteCode: '12345678', senderCode: '54321' };
    await settings({ masav: undefined });
    expect([await press(), (await list([id])).file?.hasCodes]).toEqual(['bankFile.noCode', false]);
    await settings({ automations: {} });
    expect([await press(), (await list([id])).file, await as('owner').bankTransfers.codes(), await refused(as('owner').bankTransfers.setCodes(codes))]).toEqual(['OPTION_OFF', null, null, 'OPTION_OFF']);
    await settings();
    process.env.VERCEL_ENV = 'production';
    expect([await press(), (await list([id])).file]).toEqual(['OPTION_OFF', null]);
    delete process.env.VERCEL_ENV;
    delete process.env.MASAV_LAYOUT_PREVIEW;
    expect([await press(), (await list([id])).file]).toEqual(['OPTION_OFF', null]);
    process.env.MASAV_LAYOUT_PREVIEW = '1';
    delete process.env.BANK_ENC_KEY;
    expect(await press()).toBe('bank.keyMissing');
    process.env.BANK_ENC_KEY = KEY;
    await settings({ features: {} });
    expect(await press()).toBe('PRECONDITION_FAILED');
  });

  it('holds only suppliers whose details can go in; the others say why', async () => {
    const none = await otherSupplier('בלי פרטים');
    const long = await otherSupplier('חשבון ארוך');
    const gone = await otherSupplier('מפתח ישן');
    await set();
    await set({ account: '1234567890123' }, 'owner', long);
    process.env.BANK_ENC_KEY = `old:${randomBytes(32).toString('hex')}`;
    await set({}, 'owner', gone);
    process.env.BANK_ENC_KEY = KEY;
    const ids = [await clean('1')];
    for (const s of [none, long, gone]) ids.push((await addInvoice(ownerDb, s, s.supplierId.slice(0, 4))).invoiceId);
    const r = await list(ids);
    expect(r.rows.map((x) => x.notInFile)).toEqual([null, 'detailsMissing', 'detailsDoNotFit', 'detailsUnreadable']);
    expect(r.file).toMatchObject({ count: 1, totalAgorot: 117_000 });
    // Asked for all the same: there is no file, and it names which.
    await expect(as('owner').bankTransfers.buildFile({ items: ids.map((invoiceId) => ({ invoiceId, expectedAgorot: 117_000 })), payOn: day() })).rejects.toMatchObject({ code: 'CONFLICT', cause: { appCode: 'bankFile.changed' } });
    expect(await audits('payrun.bank_file_built')).toEqual([]);
  });

  it('a screen that is behind makes no file: a sum, a mark, a change of account since', async () => {
    await set();
    const [a, b] = [await clean('1'), await clean('2')];
    const seen = await items([a, b]);
    const press = (i = seen) => as('owner').bankTransfers.buildFile({ items: i, payOn: day() });
    await expect(press([{ ...seen[0]!, expectedAgorot: 1 }, seen[1]!])).rejects.toMatchObject({ cause: { appCode: 'bankFile.changed', appParams: { numbers: 'DESK-1' } } });
    await markDirect(b);
    await expect(press()).rejects.toMatchObject({ cause: { appParams: { numbers: 'DESK-2' } } });
    await set({ account: SECOND });
    expect(await refused(press([seen[0]!]))).toBe('bankFile.changed');
    await confirm();
    expect(movement((await press([seen[0]!])).contentBase64)[0]!.slice(26, 35)).toBe(SECOND);
  });

  it('bookkeeping makes a file only of what it may mark itself', async () => {
    await paidBefore();
    await set();
    const [small, big] = [await clean('1'), await clean('2', '5000.00')];
    const press = (ids: Array<[string, number]>) => as('bookkeeper').bankTransfers.buildFile({ items: ids.map(([invoiceId, expectedAgorot]) => ({ invoiceId, expectedAgorot })), payOn: day() });
    expect(await refused(press([[small, 117_000], [big, 500_000]]))).toBe('bankFile.changed');
    expect((await press([[small, 117_000]])).count).toBe(1);
  });

  it('an invoice already in a file is not put in another one unless the person says so', async () => {
    await set();
    const ids = [await clean('1')];
    await build(ids);
    expect((await list(ids)).file!.again).toEqual(['DESK-1']);
    await expect(build(ids)).rejects.toMatchObject({ cause: { appCode: 'bankFile.already', appParams: { numbers: 'DESK-1' } } });
    expect((await build(ids, { again: true })).reference).toMatch(/-002$/);
    // Two presses at once: one file.
    const more = [await clean('2')];
    const both = await Promise.allSettled([build(more), build(more)]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('files of one day, made at the same moment, each have their own number', async () => {
    const one = [];
    for (let n = 0; n < 6; n++) {
      const s = await otherSupplier(`ספק ${n}`);
      await set({ account: `55566600${n}` }, 'owner', s);
      one.push(await items([(await addInvoice(ownerDb, s, `p${n}`)).invoiceId]));
    }
    const files = await Promise.all(one.map((i) => as('owner').bankTransfers.buildFile({ items: i, payOn: day() })));
    expect(files.map((f) => f.reference.slice(-3)).sort()).toEqual(['001', '002', '003', '004', '005', '006']);
  });

  it('a number copied from another supplier\'s row does not open', async () => {
    const fish = await otherSupplier('דגים');
    await set({}, 'owner', fish);
    const [row] = await ownerDb.select().from(supplierBankAccounts);
    const { id: _id, ...copy } = row!;
    await ownerDb.insert(supplierBankAccounts).values({ ...copy, supplierId: A.supplierId });
    expect(await refused(build([await clean('1')]))).toBe('bankFile.unreadable');
    expect(await audits('payrun.bank_file_built')).toEqual([]);
  });

  it('a day that is past, too far or not a day is refused', async () => {
    await set();
    const ids = [await clean('1')];
    for (const payOn of [day(-3), day(400), '2027-02-30']) expect(await refused(build(ids, { payOn }))).toBe('bankFile.badDate');
  });

  it('the codes are the owner\'s', async () => {
    for (const role of ['manager', 'bookkeeper', 'receiver', 'chef'] as const) expect(await refused(as(role).bankTransfers.setCodes({ instituteCode: '87654321', senderCode: '11111' }))).toBe('FORBIDDEN');
    expect(await refused(as('owner').bankTransfers.setCodes({ instituteCode: '8765', senderCode: '11111' }))).toBe('BAD_REQUEST');
    await as('owner').bankTransfers.setCodes({ instituteCode: '87654321', senderCode: '11111' });
    expect(await as('bookkeeper').bankTransfers.codes()).toEqual({ codes: { instituteCode: '87654321', senderCode: '11111' }, canEdit: false });
    const [r] = await ownerDb.select().from(restaurants).where(eq(restaurants.id, A.restaurantId));
    expect(r!.settings).toMatchObject({ features: { payRun: true }, automations: { masavFile: true } });
  });
});

describe('after the bank', () => {
  it('marks exactly the invoices of that file, with the day and its reference; the same press is one payment', async () => {
    await set();
    const [a, b, other] = [await clean('1'), await clean('2'), await clean('3')];
    const f = await build([a, b]);
    expect((await list([])).files).toMatchObject([{ fileId: f.fileId, unpaid: 2, canMark: true }]);
    expect([await as('bookkeeper').bankTransfers.waiting(), await as('owner', B).bankTransfers.waiting()]).toEqual([{ files: 1, invoiceIds: expect.arrayContaining([a, b]) }, { files: 0, invoiceIds: [] }]);
    const id = key();
    const done = await markFile(f.fileId, [a, b], { id });
    expect(done).toMatchObject({ totalAgorot: 234_000, paidOn: today() });
    expect(await markFile(f.fileId, [a, b], { id })).toEqual(done);
    expect(await Promise.all([a, b, other].map(status))).toEqual(['paid', 'paid', 'matched']);
    const [row] = await ownerDb.select().from(invoices).where(eq(invoices.id, a));
    expect(row).toMatchObject({ paymentMethod: 'bank_transfer', paymentRef: `מס״ב ${f.reference}` });
    expect((await list([])).files[0]).toMatchObject({ unpaid: 0, canMark: false });
    expect(await as('owner').bankTransfers.waiting()).toEqual({ files: 0, invoiceIds: [] });
    // Its undo is the pay run's own.
    await as('owner').payRun.unmarkPaid({ items: [a, b].map((invoiceId) => ({ invoiceId, expectedStatus: 'paid' })), undoOf: done.markId, clientMutationId: key() });
    expect(await status(a)).toBe('matched');
  });

  it('one that changed since: says which, and marks none', async () => {
    await set();
    const [a, b] = [await clean('1'), await clean('2')];
    const f = await build([a, b]);
    await ownerDb.update(invoices).set({ totalInclVat: '1171.00' }).where(eq(invoices.id, b));
    await expect(markFile(f.fileId, [a, b])).rejects.toMatchObject({ code: 'CONFLICT', cause: { appCode: 'bankFile.changed', appParams: { numbers: 'DESK-2' } } });
    expect(await status(a)).toBe('matched');
  });

  it('a change of account after the file stops the marking too', async () => {
    await set();
    const a = await clean('1');
    const f = await build([a]);
    await set({ account: SECOND });
    await expect(markFile(f.fileId, [a])).rejects.toMatchObject({ message: 'preflight_hold' });
    expect(await status(a)).toBe('matched');
  });

  it('a file of the owner\'s invoices is not marked by bookkeeping, and another restaurant\'s is not found', async () => {
    await paidBefore();
    await set();
    const big = await clean('1', '5000.00');
    const f = await build([big]);
    expect((await list([], 'bookkeeper')).files[0]).toMatchObject({ canMark: false });
    expect(await refused(markFile(f.fileId, [big], { role: 'bookkeeper' }))).toBe('payment.ownerApprovalRequired');
    for (const role of ['receiver', 'chef'] as const) expect(await refused(markFile(f.fileId, [big], { role }))).toBe('FORBIDDEN');
    expect(await refused(as('owner', B).bankTransfers.markPaid({ fileId: f.fileId, paidOn: today(), acknowledgedFlags: [], clientMutationId: key() }))).toBe('NOT_FOUND');
    expect((await list([], 'owner', B)).files).toEqual([]);
    expect(await status(big)).toBe('matched');
  });
});

const credit = (agorot: number) =>
  ownerDb.insert(creditNotes).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, amountAgorot: agorot, issuedOn: '2026-12-01', number: `CN-${agorot}` });
const paidAgorot = async (ids: string[]) => {
  const rows = await Promise.all(ids.map(async (id) => (await ownerDb.select({ p: invoices.paidAmount }).from(invoices).where(eq(invoices.id, id)))[0]!.p));
  return rows.reduce((s, p) => s + Math.round(Number(p) * 100), 0);
};
/** What the pay run's dialog shows for these invoices, and its press. */
const dialog = async (ids: string[], role: UserRole = 'owner') => {
  const plan = await as(role).payRun.deductions({ invoiceIds: ids });
  const seen = plan.flatMap((s) => s.deductions.map((d) => ({ key: d.claimId ? `gap:${d.claimId}` : `credit:${d.creditNoteId}`, invoiceId: d.invoiceId, amountAgorot: d.amountAgorot })));
  const press = () =>
    as(role).payRun.markPaid({
      items: plan.flatMap((s) => s.invoices).map((i) => ({ invoiceId: i.invoiceId, expectedStatus: 'matched' as const, expectedPayAgorot: i.payAgorot })),
      paidOn: today(), method: 'check', leaveOut: [], seen, acknowledgedFlags: ids.map((invoiceId) => ({ invoiceId, kinds: [...KINDS] })), clientMutationId: key(),
    });
  return { plan, pay: plan.reduce((n, s) => n + s.payAgorot, 0), press };
};
/** As if it was made `days` ago (the log itself cannot be edited by the site). */
const age = (fileId: string, days: number, payOn?: string) =>
  ownerDb.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    await tx.execute(sql`UPDATE audit_log SET at = at - make_interval(days => ${days}), after = after || ${JSON.stringify(payOn ? { payOn } : {})}::jsonb WHERE entity_id = ${fileId}::uuid`);
  });

describe('a file waits until it is marked or set aside', () => {
  it('whatever its age: it stays on the page, holds its credit, and its invoice is not in another file unasked', async () => {
    await set();
    const [a, b] = [await clean('1', '300.00'), await clean('2', '400.00')];
    await credit(10_000);
    const f = await build([a], { payOn: day(14) });
    await age(f.fileId, 31);
    expect(await as('owner').bankTransfers.waiting()).toEqual({ files: 1, invoiceIds: [a] });
    expect((await list([])).files).toMatchObject([{ fileId: f.fileId, unpaid: 1, canMark: true, setAside: false }]);
    expect((await list([b])).rows[0]).toMatchObject({ payAgorot: 40_000, creditInOtherFile: true });
    expect(await refused(build([a]))).toBe('bankFile.already');
    await markFile(f.fileId, [a]);
    expect(await as('owner').bankTransfers.waiting()).toEqual({ files: 0, invoiceIds: [] });
  });

  it('a hundred finished files do not push a waiting one out, and a finished one leaves after 30 days', async () => {
    await set();
    const [a, b, c] = [await clean('1', '300.00'), await clean('2', '400.00'), await clean('3', '500.00')];
    const wait = await build([a]);
    const done = await build([b]);
    await markFile(done.fileId, [b]);
    await age(wait.fileId, 2);
    await ownerDb.execute(sql`
      INSERT INTO audit_log (restaurant_id, user_id, action, entity_type, entity_id, after)
      SELECT restaurant_id, user_id, action, entity_type, gen_random_uuid(), after FROM audit_log, generate_series(1, 120) WHERE entity_id = ${done.fileId}::uuid`);
    const { files } = await list([]);
    expect([files.length, files.some((x) => x.fileId === wait.fileId)]).toEqual([101, true]);
    // The number of the day goes on counting, past a hundred.
    expect((await build([c])).reference).toMatch(/-123$/);
    for (const x of (await ownerDb.select({ id: auditLog.entityId }).from(auditLog).where(eq(auditLog.action, 'payrun.bank_file_built')))) await age(x.id!, 40, day(-40));
    expect((await list([])).files.every((x) => x.unpaid > 0)).toBe(true);
    expect((await list([])).files).toHaveLength(2);
  });

  it('its credit stays held when only another of its invoices is chosen', async () => {
    await set();
    const [a, b] = [await clean('1', '300.00'), await clean('2', '400.00')];
    await credit(10_000);
    const f = await build([a, b]);
    const took = (await list([a, b])).rows[0]!.deductions[0]!.invoiceId;
    expect((await dialog([took === a ? b : a])).plan[0]!.deductions).toEqual([]);
    expect((await dialog([a, b])).pay).toBe(f.totalAgorot);
  });
});

describe('marking in the pay run knows what a waiting file took', () => {
  it('the dialog does not offer its credit, says why, and the file can still be marked', async () => {
    await set();
    const [a, b] = [await clean('1', '300.00'), await clean('2', '400.00')];
    await credit(10_000);
    const f = await build([a]);
    const d = await dialog([b]);
    expect([d.pay, d.plan[0]!.options[0]]).toEqual([40_000, expect.objectContaining({ inFile: true, on: false, takenAgorot: 0 })]);
    await d.press();
    await markFile(f.fileId, [a]);
    expect([await paidAgorot([a]), await paidAgorot([b])]).toEqual([f.totalAgorot, 40_000]);
  });

  it('a dialog that was read before the file is refused, and nothing is marked', async () => {
    await set();
    const [a, b] = [await clean('1', '300.00'), await clean('2', '400.00')];
    await credit(10_000);
    const before = await dialog([b]);
    await build([a]);
    expect(await refused(before.press())).toBe('payment.changed');
    expect(await status(b)).toBe('matched');
  });

  it('the file and the dialog at the same moment never both take it', async () => {
    await set();
    for (let n = 0; n < 4; n++) {
      const [a, b] = [await clean(`a${n}`, '300.00'), await clean(`b${n}`, '400.00')];
      await ownerDb.insert(creditNotes).values({ restaurantId: A.restaurantId, supplierId: A.supplierId, amountAgorot: 5_000, issuedOn: '2026-12-01', number: `R-${n}` });
      const [d, i] = [await dialog([b]), await items([a])];
      const both = await Promise.allSettled([d.press(), as('owner').bankTransfers.buildFile({ items: i, payOn: day() })]);
      expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      await ownerDb.update(invoices).set({ status: 'paid' }).where(eq(invoices.restaurantId, A.restaurantId));
    }
  });

  it('a second file of the same invoice does not stop the first one\'s mark', async () => {
    await set();
    const [a, b] = [await clean('1', '300.00'), await clean('2', '400.00')];
    await credit(10_000);
    const one = await build([a]);
    await build([a, b], { again: true });
    await markFile(one.fileId, [a]);
    expect(await paidAgorot([a])).toBe(one.totalAgorot);
  });

  it('with the option off no file is read', async () => {
    await set();
    const [a, b] = [await clean('1', '300.00'), await clean('2', '400.00')];
    await credit(10_000);
    await build([a]);
    await settings({ automations: {} });
    expect((await dialog([b])).plan[0]!.options[0]).toMatchObject({ inFile: false, on: true });
    expect(await as('owner').bankTransfers.waiting()).toEqual({ files: 0, invoiceIds: [] });
  });
});

describe('a file that was not uploaded', () => {
  it('is set aside by a person: its credit is free, its invoices carry no warning, and it is not marked; the undo brings it back', async () => {
    await set();
    const [a, b] = [await clean('1', '300.00'), await clean('2', '400.00')];
    await credit(10_000);
    const f = await build([a]);
    const pay = as('owner').bankTransfers;
    const press = { fileId: f.fileId };
    await pay.setAside(press);
    await pay.setAside(press);
    expect(await audits('payrun.bank_file_set_aside')).toMatchObject([{ entityId: f.fileId, userId: A.users.owner, after: { reference: f.reference } }]);
    expect(await pay.waiting()).toEqual({ files: 0, invoiceIds: [] });
    expect((await list([a])).file!.again).toEqual([]);
    expect((await list([b])).rows[0]!.payAgorot).toBeLessThan(40_000);
    expect((await list([])).files).toMatchObject([{ setAside: true, canMark: false }]);
    expect(await refused(markFile(f.fileId, [a]))).toBe('bankFile.setAside');
    await pay.undoSetAside(press);
    expect(await pay.waiting()).toEqual({ files: 1, invoiceIds: [a] });
    await markFile(f.fileId, [a]);
    expect(await refused(pay.setAside(press))).toBe('bankFile.changed');
  });

  it('only by whoever may mark it, and only in its own restaurant', async () => {
    await set();
    const { fileId } = await build([await clean('1', '6000.00')]);
    for (const act of ['setAside', 'undoSetAside'] as const) {
      expect(await refused(as('bookkeeper').bankTransfers[act]({ fileId }))).toBe('payment.ownerApprovalRequired');
      expect(await refused(as('owner', B).bankTransfers[act]({ fileId }))).toBe('NOT_FOUND');
      for (const role of ['receiver', 'chef'] as const) expect(await refused(as(role).bankTransfers[act]({ fileId }))).toBe('FORBIDDEN');
    }
    expect((await as('owner').bankTransfers.waiting()).files).toBe(1);
  });
});

describe('a transfer by hand', () => {
  it('the list names what may be marked from it: its own invoices, with the same sums', async () => {
    await paidBefore();
    const [a, b] = [await clean('1', '300.00'), await clean('2', '6000.00')];
    await credit(10_000);
    const l = await list([a, b], 'bookkeeper');
    expect(l.mark).toEqual([{ invoiceId: a, invoiceNumber: 'DESK-1', invoiceStatus: 'matched', agorot: 30_000, creditOpen: false }]);
    expect((await dialog([a], 'bookkeeper')).pay).toBe(l.totalAgorot);
  });
});

describe('what comes off', () => {
  const movement = (content: string) => Buffer.from(content, 'base64').toString('latin1').split('\r\n').filter((l) => l[0] === '1').map((l) => Number(l.slice(61, 74)));

  it('the list, the file, the sums function and what is recorded agree to the agora', async () => {
    await set();
    const ids = [await clean('1', '1000.01'), await clean('2', '500.02')];
    await credit(100_333);
    const [row] = (await list(ids)).rows;
    const plan = await as('owner').payRun.deductions({ invoiceIds: ids });
    expect(row!.payAgorot).toBe(plan.reduce((s, p) => s + p.payAgorot, 0));
    expect(row!.payAgorot).toBe(row!.invoices.reduce((s, i) => s + i.totalAgorot, 0) - row!.deductions.reduce((s, d) => s + d.amountAgorot, 0));
    expect(row!.deductions.length).toBeGreaterThan(0);
    const f = await build(ids);
    expect([movement(f.contentBase64), f.totalAgorot]).toEqual([[row!.payAgorot], row!.payAgorot]);
    const done = await markFile(f.fileId, ids);
    expect([done.payAgorot, await paidAgorot(ids)]).toEqual([f.totalAgorot, f.totalAgorot]);
  });

  it('one credit does not come off in two files that both wait', async () => {
    await set();
    const [a, b] = [await clean('1', '300.00'), await clean('2', '400.00')];
    await credit(10_000);
    const one = await build([a]);
    const [second] = (await list([b])).rows;
    expect(second).toMatchObject({ deductions: [], payAgorot: 40_000, creditInOtherFile: true });
    const two = await build([b]);
    expect(one.totalAgorot).toBeLessThan(30_000);
    expect(two.totalAgorot).toBe(40_000);
    // Marked in the other order too: each is recorded as it was paid.
    await markFile(two.fileId, [b]);
    await markFile(one.fileId, [a]);
    expect([await paidAgorot([a]), await paidAgorot([b])]).toEqual([one.totalAgorot, 40_000]);
  });

  it('a file made again for the same invoice takes the same credit, not none', async () => {
    await set();
    const a = [await clean('1', '300.00')];
    await credit(10_000);
    const one = await build(a);
    expect((await build(a, { again: true })).totalAgorot).toBe(one.totalAgorot);
  });

  it('a credit that came after the file stays for the next payment; one that is gone stops the marking', async () => {
    await set();
    const a = [await clean('1', '300.00')];
    const f = await build(a);
    await credit(10_000);
    await markFile(f.fileId, a);
    expect(await paidAgorot(a)).toBe(30_000);
    const b = [await clean('2', '300.00')];
    const g = await build(b);
    expect(g.totalAgorot).toBeLessThan(30_000);
    await ownerDb.delete(creditNotes);
    await expect(markFile(g.fileId, b)).rejects.toMatchObject({ cause: { appCode: 'bankFile.changed', appParams: { numbers: 'DESK-2' } } });
    expect(await status(b[0]!)).toBe('matched');
  });

  it('a row taken out on the page: the file pays more, and the credit stays free', async () => {
    await set();
    const a = [await clean('1', '300.00')];
    await credit(10_000);
    const [p] = (await list(a)).plan;
    const leaveOut = [p!.options[0]!.key];
    const l = await as('owner').bankTransfers.list({ invoiceIds: a, leaveOut });
    if (!l.enabled) throw new Error('off');
    expect([l.rows[0]!.payAgorot, l.rows[0]!.creditInOtherFile, l.plan[0]!.options[0]!.on]).toEqual([30_000, false, false]);
    const file = { items: [{ invoiceId: a[0]!, expectedAgorot: 30_000 }], payOn: day() };
    // Without saying so, the sum is another one: no file.
    expect(await refused(as('owner').bankTransfers.buildFile(file))).toBe('bankFile.changed');
    const f = await as('owner').bankTransfers.buildFile({ ...file, leaveOut });
    expect([movement(f.contentBase64), f.totalAgorot]).toEqual([[30_000], 30_000]);
    await markFile(f.fileId, a);
    expect(await paidAgorot(a)).toBe(30_000);
    const next = [await clean('2', '300.00')];
    expect((await list(next)).plan[0]!.options[0]).toMatchObject({ key: leaveOut[0], on: true });
  });

  it('a credit of the file that came off elsewhere since: refused, and named', async () => {
    await set();
    const [a, b] = [await clean('1', '300.00'), await clean('2', '400.00')];
    await credit(10_000);
    const f = await build([a]);
    // While the option is off no file is read, and its credit may come off elsewhere.
    await settings({ automations: {} });
    await (await dialog([b])).press();
    await settings();
    await expect(markFile(f.fileId, [a])).rejects.toMatchObject({ cause: { appCode: 'bankFile.changed', appParams: { numbers: 'DESK-1' } } });
    expect(await status(a)).toBe('matched');
  });

  it('a supplier whose credit covers it all is not in the list, and says so', async () => {
    await set();
    const a = [await clean('1', '100.00')];
    await credit(50_000);
    const r = await list(a);
    expect([r.rows, r.leftOut.map((x) => x.reason)]).toEqual([[], ['nothingToPay']]);
  });
});

describe('a full number is nowhere but in the file', () => {
  it('no answer, audit row, log or error of any procedure here has it', async () => {
    const heard: unknown[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...args) => void heard.push(...args)));
    const numbers = [FIRST, SECOND, '246-813-579'];
    const said = (v: unknown): string => {
      const seen = new Set<unknown>();
      const walk = (x: unknown): string => {
        if (x === null || typeof x !== 'object') return String(x);
        if (seen.has(x)) return '';
        seen.add(x);
        return Object.getOwnPropertyNames(x).map((k) => `${k}=${walk((x as Record<string, unknown>)[k])}`).join('|');
      };
      return walk(v);
    };
    const ran = new Set<string>();
    const run = async (name: string, p: () => Promise<unknown>) => {
      ran.add(name);
      heard.push(await p().catch((e: unknown) => e));
    };
    try {
      const bank = as('owner').supplierBank;
      const pay = as('owner').bankTransfers;
      const id = await clean('1');
      await run('supplierBank.set', () => set());
      await run('supplierBank.set', () => set({ account: SECOND }));
      await run('supplierBank.set', () => set({ account: `${FIRST}x` }));
      await run('supplierBank.set', () => set({ account: FIRST, bankCode: 'לאומי' }));
      await run('supplierBank.set', () => set({ account: FIRST, holderName: `${FIRST}` }));
      await run('supplierBank.set', () => set({ account: FIRST, holderName: 'x\u0000' }));
      await run('supplierBank.set', () => set({ account: FIRST.repeat(9) }));
      await run('supplierBank.set', () => set({ account: FIRST }, 'manager'));
      await run('supplierBank.set', () => bank.set({ ...details(), supplierId: randomUUID() }));
      await run('supplierBank.set', () => bank.set({ ...details(), supplierId: FIRST }));
      process.env.BANK_ENC_KEY = `k1:${FIRST}`;
      await run('supplierBank.set', () => set({ account: '1231231' }));
      process.env.BANK_ENC_KEY = `k1:${randomBytes(32).toString('hex')}`;
      // The same key id with another key: the row does not open.
      await run('supplierBank.confirmChange', () => confirm());
      await run('bankTransfers.buildFile', () => build([id]));
      await run('bankTransfers.buildFile', () => pay.buildFile({ items: [{ invoiceId: id, expectedAgorot: 117_000 }], payOn: day() }));
      process.env.BANK_ENC_KEY = KEY;
      await run('supplierBank.get', () => get());
      await run('supplierBank.get', () => get('bookkeeper'));
      await run('bankTransfers.list', () => list([id]));
      await run('bankTransfers.buildFile', async () => {
        const { contentBase64, ...rest } = await build([id]);
        expect(Buffer.from(contentBase64, 'base64').toString('latin1')).toContain(SECOND);
        return rest;
      });
      const [file] = (await list([])).files;
      await run('bankTransfers.waiting', () => pay.waiting());
      await run('bankTransfers.codes', () => pay.codes());
      await run('bankTransfers.setCodes', () => pay.setCodes({ instituteCode: '87654321', senderCode: '11111' }));
      await run('bankTransfers.setAside', () => pay.setAside({ fileId: file!.fileId }));
      await run('bankTransfers.undoSetAside', () => pay.undoSetAside({ fileId: file!.fileId }));
      await run('bankTransfers.markPaid', () => markFile(file!.fileId, [id]));
      await run('bankTransfers.markPaid', () => markFile(randomUUID(), [id]));
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    // Every procedure of both routers was run.
    const mine = Object.keys((appRouter as unknown as { _def: { procedures: Record<string, unknown> } })._def.procedures).filter((p) => /^(supplierBank|bankTransfers)\./.test(p));
    expect([...ran].sort()).toEqual(mine.sort());
    const stored = [
      await ownerDb.select().from(auditLog),
      await ownerDb.select().from(supplierBankAccountChanges),
      await ownerDb.select().from(supplierBankAccounts),
      (await ownerDb.execute(sql`SELECT * FROM idempotency_keys`)) as unknown,
      await ownerDb.select().from(restaurants),
    ];
    const everything = said(heard) + said(stored);
    expect(everything.length).toBeGreaterThan(5_000);
    for (const n of numbers) expect(everything.includes(n), n).toBe(false);
    for (const n of [FIRST, SECOND]) expect(everything.includes(Buffer.from(n).toString('base64').replace(/=+$/, ''))).toBe(false);
    expect((await ownerDb.select().from(auditLog).where(and(eq(auditLog.restaurantId, A.restaurantId), eq(auditLog.action, 'supplier.bank_details_set')))).length).toBe(2);
  });
});
