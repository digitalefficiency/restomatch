import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { computeLeakHero } from '@restomatch/charts';
import {
  applyAuditImmutableRls,
  applyCoreTenantRls,
  createDb,
  ensureRlsAppRole,
  eq,
  invoices,
  matchRuns,
  sql,
  testDbUrl,
  type Database,
} from '@restomatch/db';
import { appRouter } from '../index';
import { invoiceStatesForMonth } from '../invoices';
import { REGISTER_TABS, TAB_STATES, tabOfState } from '../routers/invoices';
import { resetDb, seedPlans, seedTenant, type Tenant } from './fixtures';
import { restaurantTodayAt } from './helpers/il-day';
// INV-00 slice 5 (the list's new fields): the cases at the end of this file.
import { HELD_FOR_RECEIPTS_KEY } from '@restomatch/charts';
import { restaurants, suppliers, type UserRole } from '@restomatch/db';
import type { AppContext } from '../context';
import { INVOICE_STATES, PLACE_IDS, type AgorotByBasis, type PlaceId } from '../invoices';
import { allocationRequiredFor } from '../routers/invoices';
import { allocationThreshold } from '../vat/vatAtRisk';
import { addGap, type Desk } from './approvals-desk.fixtures';
import { callerOn, seedTwo } from './invoice-area.fixtures';
import { restaurantDateKey } from './helpers/il-day';

/**
 * W2-02 register: tabs read G-05's canonical state (no derivation of our own),
 * partition every invoice into exactly one tab, and line up with the hero and
 * the pay-run buckets. "matched" = a match run exists — an OCR-written
 * `status='matched'` without a run is never in the matched tab.
 */
const TEST_DB_URL = testDbUrl();
const ownerDb = createDb(TEST_DB_URL);
let appDb: Database;
let A: Tenant;
let B: Tenant;
const callerOf = (t: Tenant, role: 'owner' | 'manager' | 'bookkeeper' | 'receiver' | 'chef' = 'owner') =>
  appRouter.createCaller({ db: appDb, session: { userId: t.ownerUserId, restaurantId: t.restaurantId, role } });

beforeAll(async () => {
  await applyCoreTenantRls(TEST_DB_URL);
  await applyAuditImmutableRls(TEST_DB_URL);
  appDb = createDb(await ensureRlsAppRole(TEST_DB_URL));
});
beforeEach(async () => {
  await resetDb(ownerDb);
  await seedPlans(ownerDb);
  A = await seedTenant(ownerDb, 'RA'); // matched invoice, one open ₪100 PRICE_HIGHER
  B = await seedTenant(ownerDb, 'RB');
  // The register reads the Israel-time month of "now"; the fixture's UTC-day date can
  // fall in the previous Israel month just after midnight on the 1st. Date both invoices now.
  // Noon on the restaurant's today (#295 il-day): never the runner's clock.
  for (const t of [A, B]) await ownerDb.update(invoices).set({ invoiceDate: restaurantTodayAt(12) }).where(eq(invoices.id, t.invoiceId));
});
afterAll(async () => {
  await resetDb(ownerDb);
});

describe('tab partition', () => {
  it('every one of the 9 states sits in exactly one state tab', () => {
    const all = Object.values(TAB_STATES).flat();
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual(
      ['approved', 'awaiting_count', 'awaiting_link', 'claim_open', 'clean', 'flagged_open', 'held_duplicate', 'in_ocr', 'paid'].sort(),
    );
    expect(tabOfState('flagged_open')).toBe('review');
    expect(tabOfState('awaiting_link')).toBe('awaiting');
  });
});

describe('invoices.list / counts', () => {
  it("lists only the caller's invoices; the open-gap invoice is in לבדיקה with its ₪ gap", async () => {
    const r = await callerOf(A).invoices.list({});
    expect(r.rows.map((x) => x.id)).toEqual([A.invoiceId]);
    expect(r.rows.some((x) => x.id === B.invoiceId)).toBe(false);
    expect(r.rows[0]!.state).toBe('flagged_open');
    expect(r.rows[0]!.tab).toBe('review');
    expect(r.rows[0]!.gapAgorot).toBe(10000);
    expect(r.counts.review).toBe(1);
    expect(r.counts.matched).toBe(0);
  });

  it('the five state tabs sum to the month total (a partition) and ממתינות לשיוך = the hero pendingLinkCount', async () => {
    // Make one invoice of A unmatched (awaiting link) next to the flagged one.
    await ownerDb.update(matchRuns).set({ invoiceId: null }).where(eq(matchRuns.id, A.matchRunId));
    const r = await callerOf(A).invoices.list({});
    const c = r.counts;
    expect(c.review + c.awaiting + c.matched + c.held + c.paid).toBe(r.rows.length);
    const hero = await computeLeakHero(ownerDb, A.restaurantId, { now: new Date() });
    expect(c.awaiting).toBe(hero.pendingLinkCount);
  });

  it('visible total = Σ visible rows', async () => {
    const r = await callerOf(A).invoices.list({ tab: 'review' });
    expect(r.totals.totalInclVatAgorot).toBe(r.rows.reduce((s, x) => s + x.totalInclVatAgorot, 0));
    expect(r.totals.gapAgorot).toBe(r.rows.reduce((s, x) => s + x.gapAgorot, 0));
  });

  it("an OCR-written status 'matched' with no match run is NOT in הותאמו", async () => {
    await ownerDb.update(matchRuns).set({ invoiceId: null }).where(eq(matchRuns.id, A.matchRunId));
    await ownerDb.update(invoices).set({ status: 'matched' }).where(eq(invoices.id, A.invoiceId));
    const r = await callerOf(A).invoices.list({});
    expect(r.rows[0]!.tab).toBe('awaiting');
    expect(r.counts.matched).toBe(0);
    expect(r.counts.awaiting).toBe(1);
  });

  it('counts equals list.counts; the bookkeeper may read, receiver and chef may not', async () => {
    const c = await callerOf(A, 'bookkeeper').invoices.counts({});
    expect(c).toEqual((await callerOf(A).invoices.list({})).counts);
    for (const role of ['receiver', 'chef'] as const) {
      await expect(callerOf(A, role).invoices.list({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(callerOf(A, role).invoices.counts({})).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
  });

  it('no allocation number → counted in ללא מספר הקצאה', async () => {
    await ownerDb.update(invoices).set({ allocationNumber: null }).where(eq(invoices.id, A.invoiceId));
    expect((await callerOf(A).invoices.counts({})).noAllocation).toBe(1);
    await ownerDb.update(invoices).set({ allocationNumber: '123456789' }).where(eq(invoices.id, A.invoiceId));
    expect((await callerOf(A).invoices.counts({})).noAllocation).toBe(0);
  });
});

const LAB = process.env.LAB_DATABASE_URL;
const NOW = new Date('2026-10-25T12:00:00+03:00');

describe.skipIf(!LAB)('lab parity (G-05 state = hero = pay-run buckets)', () => {
  it('tab counts on the lab month equal the hero and the pay-run buckets', async () => {
    const db = createDb(LAB!);
    const [o] = (await db.execute(sql`
      SELECT r.id FROM restaurants r WHERE r.name = 'כפר הזיתים' ORDER BY r.created_at LIMIT 1`)) as unknown as Array<{ id: string }>;
    const rid = o!.id;
    const hero = await computeLeakHero(db, rid, { now: NOW });
    expect(hero.leakIls).toBe(759.54); // unchanged: W2-02 moves no ₪
    const rows = await invoiceStatesForMonth(db, rid, { now: NOW });
    const tabs = Object.fromEntries(REGISTER_TABS.map((t) => [t, 0])) as Record<string, number>;
    for (const r of rows) tabs[tabOfState(r.state)]! += 1;
    expect(tabs.awaiting).toBe(hero.pendingLinkCount);
    expect(rows.length).toBe(hero.invoiceCount);
    expect({ review: tabs.review, awaiting: tabs.awaiting, matched: tabs.matched, held: tabs.held, paid: tabs.paid }).toEqual({
      review: 4,
      awaiting: 2,
      matched: 8,
      held: 0,
      paid: 23,
    });
  });
});

// ── INV-00 slice 5 · the list's new fields: places, open gaps, the pay run's allocation rule ──

/**
 * Every invoice of the month in exactly one place, for each finance role: the places' sums equal
 * the rows' to the agora, the month's open gaps are the desk's own (`approvals.queueSummary` over
 * the month's invoices), and `counts.allocationMissing` counts the rows the pay run holds for a
 * missing number. The file's `beforeEach` resets the database before every case, so this block
 * seeds its own two tenants (members of every role) after it, per case.
 */
describe('INV-00 · invoices.list places, open gaps and allocationMissing', () => {
  const ROLES = ['owner', 'manager', 'bookkeeper'] as const satisfies ReadonlyArray<UserRole>;
  type FinanceRole = (typeof ROLES)[number];
  let LA: Desk;
  let LB: Desk;
  const id: Record<string, string> = {};
  const gap: Record<string, string> = {};
  let termsSupplierId: string;
  let typedDue: Date;

  const deskCaller = (T: Desk, role: UserRole) =>
    appRouter.createCaller({
      db: appDb,
      adminDb: ownerDb,
      session: { userId: T.users[role], restaurantId: T.restaurantId, role },
    } satisfies AppContext);
  type InvoiceStatus = NonNullable<(typeof invoices.$inferInsert)['status']>;

  /** One invoice of LA dated today (₪ before VAT `excl`, VAT 18%), with a match run unless `run: false`. */
  async function addInvoice(
    name: string,
    o: {
      status?: InvoiceStatus;
      excl?: number;
      allocationNumber?: string | null;
      dueDate?: Date | null;
      supplierId?: string;
      ocrPayload?: Record<string, unknown> | null;
      run?: boolean;
    } = {},
  ): Promise<string | null> {
    const excl = o.excl ?? 300;
    const vat = Math.round(excl * 18) / 100;
    const [row] = await ownerDb
      .insert(invoices)
      .values({
        restaurantId: LA.restaurantId,
        supplierId: o.supplierId ?? LA.supplierId,
        invoiceNumber: `REG-${name}`,
        invoiceDate: restaurantTodayAt(12),
        dueDate: o.dueDate ?? null,
        totalExclVat: excl.toFixed(2),
        vatAmount: vat.toFixed(2),
        totalInclVat: (excl + vat).toFixed(2),
        allocationNumber: o.allocationNumber ?? null,
        status: o.status ?? 'matched',
        source: 'photo',
        ocrPayload: (o.ocrPayload ?? null) as never,
        createdBy: LA.ownerUserId,
      })
      .returning();
    id[name] = row!.id;
    if (o.run === false) return null;
    const [mr] = await ownerDb
      .insert(matchRuns)
      .values({ restaurantId: LA.restaurantId, invoiceId: row!.id, overallStatus: 'clean', totalDiscrepancyAmount: '0' })
      .returning();
    return mr!.id;
  }

  beforeEach(async () => {
    ({ A: LA, B: LB } = await seedTwo(ownerDb, 'RG'));
    const above = allocationThreshold(restaurantDateKey())! + 1000;
    const [s] = await ownerDb
      .insert(suppliers)
      .values({ restaurantId: LA.restaurantId, name: 'ספק שוטף RGA', paymentTerms: 'שוטף+30' })
      .returning();
    termsSupplierId = s!.id;
    typedDue = restaurantTodayAt(12, { dayOffset: 12 });

    // The seeded invoice: one open PRICE_HIGHER (warn, ₪100) of the manager's.
    id.seeded = LA.invoiceId;
    // A blocking gap at the owner and a warning of the manager's.
    let run = await addInvoice('twoRoles');
    gap.twoRolesBlock = await addGap(ownerDb, LA, run!, { type: 'QTY_OVER', severity: 'block', deltaAmount: '80.00', requiresRole: 'owner' });
    gap.twoRolesWarn = await addGap(ownerDb, LA, run!, { deltaAmount: '20.00' });
    // The manager passed a gap on to the owner.
    run = await addInvoice('escalated');
    gap.escalated = await addGap(ownerDb, LA, run!, { deltaAmount: '45.00' });
    await deskCaller(LA, 'manager').approvals.escalate({ discrepancyId: gap.escalated });
    // Its only open gap is a MISSING_ON_INVOICE (warn, the manager's): the state stays clean.
    run = await addInvoice('missingOnInvoice');
    await addGap(ownerDb, LA, run!, { type: 'MISSING_ON_INVOICE', deltaAmount: '25.00' });
    // An undecided duplicate (the bookkeeper's), and one the bookkeeper confirmed (the copy is held).
    run = await addInvoice('dupOpen', { excl: 500 });
    await addGap(ownerDb, LA, run!, { type: 'DUPLICATE_INVOICE', deltaAmount: '590.00', requiresRole: 'bookkeeper' });
    run = await addInvoice('dupHeld', { excl: 500 });
    gap.dupHeld = await addGap(ownerDb, LA, run!, { type: 'DUPLICATE_INVOICE', deltaAmount: '590.00', requiresRole: 'bookkeeper' });
    await deskCaller(LA, 'bookkeeper').approvals.approve({ discrepancyId: gap.dupHeld });
    // Paid, with an open gap still on it.
    run = await addInvoice('paidGap', { status: 'paid' });
    await addGap(ownerDb, LA, run!, { deltaAmount: '15.00' });
    // The waiting states: no run, being read, waiting for the count, waiting for its link with a gap.
    await addInvoice('noRun', { status: 'parsed', run: false });
    await addInvoice('ocr', { status: 'ocr_pending', run: false, excl: above });
    await addInvoice('count', { status: 'parsed', run: false, ocrPayload: { raw: { [HELD_FOR_RECEIPTS_KEY]: [LA.grId] } } });
    run = await addInvoice('linkGap');
    await addGap(ownerDb, LA, run!, { type: 'UNORDERED_ARRIVAL', deltaAmount: '354.00' });
    await addGap(ownerDb, LA, run!, { deltaAmount: '30.00' });
    // Missing an allocation number by the pay run's rule (none, and a malformed one).
    await addInvoice('alloc', { excl: above });
    await addInvoice('allocMalformed', { excl: above, allocationNumber: '12345' });
    // Nothing open: clean (no number, under the threshold), a credit to ask for, the ₪0 twin only.
    await addInvoice('ok');
    run = await addInvoice('claim');
    gap.claim = await addGap(ownerDb, LA, run!, { deltaAmount: '40.00' });
    await deskCaller(LA, 'manager').approvals.approve({ discrepancyId: gap.claim });
    run = await addInvoice('zeroTwin');
    await addGap(ownerDb, LA, run!, { type: 'QTY_SHORT', deltaAmount: '0' });
    // A typed due date, and the supplier's agreed terms with none typed.
    await addInvoice('typedDue', { dueDate: typedDue, allocationNumber: '123456789' });
    await addInvoice('terms', { supplierId: termsSupplierId });
    // A credit invoice (never missing a number), a consolidated one waiting for its delivery notes,
    // and a gap with no routed role (it counts as the manager's).
    await addInvoice('credit', { excl: -above });
    await addInvoice('consolidated', { status: 'parsed', run: false, ocrPayload: { raw: { kind: 'consolidated' } } });
    run = await addInvoice('unrouted');
    gap.unrouted = await addGap(ownerDb, LA, run!, { deltaAmount: '12.00', requiresRole: null });
    // Its only open gap is a ₪0 UNIT_MISMATCH (not the twin): no leak, still a gap of the desk's row set.
    run = await addInvoice('unitZero');
    await addGap(ownerDb, LA, run!, { type: 'UNIT_MISMATCH', deltaAmount: '0' });
    // G-09: a page "checked together" into a carrier: no match run of its own (the carrier's run
    // holds the document), above the threshold with no number.
    await addInvoice('carrier');
    await addInvoice('includedPage', { status: 'parsed', run: false, excl: above, ocrPayload: { raw: { paidWith: { invoiceId: id.carrier } } } });
    // The missing number was asked of the supplier for one of the two (the allocation chase's own write).
    await ownerDb.update(restaurants).set({ settings: { features: { vatAtRisk: true } } as never }).where(eq(restaurants.id, LA.restaurantId));
    await callerOn(appDb, LA, 'owner').vat.markRequested({
      supplierId: LA.supplierId,
      invoiceIds: [id.alloc!],
      channel: 'whatsapp',
      clientMutationId: 'register-alloc-request',
    });
  });

  const every = (place: PlaceId): Record<FinanceRole, PlaceId> => ({ owner: place, manager: place, bookkeeper: place });
  const PLACE: Record<string, Record<FinanceRole, PlaceId>> = {
    seeded: every('r-manager'),
    // The viewer's own routing first; otherwise the blocking gap leads.
    twoRoles: { owner: 'r-owner', manager: 'r-manager', bookkeeper: 'r-owner' },
    escalated: every('r-owner'),
    // Clean by the canonical state, yet an open gap of the desk's row set holds it: never `ok`.
    missingOnInvoice: every('r-manager'),
    dupOpen: every('r-bookkeeper'),
    dupHeld: every('dup'),
    paidGap: every('paid'),
    noRun: every('wait'),
    ocr: every('wait'),
    count: every('wait'),
    linkGap: every('wait'),
    alloc: every('alloc'),
    allocMalformed: every('alloc'),
    ok: every('ok'),
    claim: every('ok'),
    zeroTwin: every('ok'),
    typedDue: every('ok'),
    terms: every('ok'),
    credit: every('ok'),
    consolidated: every('wait'),
    unrouted: every('r-manager'),
    unitZero: every('r-manager'),
    carrier: every('ok'),
  };
  /** The rows with no place: a page included in another invoice carries no money of its own. */
  const UNPLACED = new Set(['includedPage']);
  const nameOf = (x: string) => Object.entries(id).find(([, v]) => v === x)?.[0] ?? x;
  const sumAgorot = (xs: ReadonlyArray<AgorotByBasis>): AgorotByBasis =>
    xs.reduce((s, a) => ({ excl: s.excl + a.excl, incl: s.incl + a.incl, vat: s.vat + a.vat }), { excl: 0, incl: 0, vat: 0 });

  it('owner, manager, bookkeeper: every place once, in order; they partition the month and their sums are the rows\' to the agora', async () => {
    for (const role of ROLES) {
      const r = await callerOn(appDb, LA, role).invoices.list({});
      expect(r.rows.map((x) => x.id).sort(), role).toEqual(Object.values(id).sort());
      expect(r.places.map((p) => p.id), role).toEqual([...PLACE_IDS]);
      // The places partition the rows that carry money: every row but an included page.
      const placed = r.rows.filter((x) => !UNPLACED.has(nameOf(x.id)));
      expect(placed.length, role).toBe(r.rows.length - UNPLACED.size);
      expect(r.places.reduce((n, p) => n + p.count, 0), role).toBe(placed.length);
      expect(r.places.reduce((n, p) => n + p.totalInclVatAgorot, 0), role).toBe(placed.reduce((n, x) => n + x.totalInclVatAgorot, 0));
      for (const x of placed) expect(PLACE_IDS as readonly string[], `${role} ${nameOf(x.id)}`).toContain(x.place);
      for (const x of r.rows) if (UNPLACED.has(nameOf(x.id))) expect([nameOf(x.id), x.place], role).toEqual([nameOf(x.id), null]);
      const SEV = { block: 0, warn: 1, info: 2 } as const;
      for (const p of r.places) {
        const inPlace = r.rows.filter((x) => x.place === p.id);
        const byState = Object.fromEntries(INVOICE_STATES.map((st) => [st, inPlace.filter((x) => x.state === st).length]));
        const sevs = inPlace.flatMap((x) => (x.holding ? [x.holding.worstSeverity] : [])).sort((a, b) => SEV[a] - SEV[b]);
        expect({ role, ...p }, p.id).toEqual({
          role,
          id: p.id,
          count: inPlace.length,
          openCount: inPlace.reduce((n, x) => n + (x.holding?.openCount ?? 0), 0),
          totalInclVatAgorot: inPlace.reduce((n, x) => n + x.totalInclVatAgorot, 0),
          openAgorot: sumAgorot(inPlace.flatMap((x) => (x.holding ? [x.holding.openAgorot] : []))),
          worstSeverity: sevs[0] ?? null,
          consolidatedCount: inPlace.filter((x) => x.consolidated).length,
          allocationRequestedCount: inPlace.filter((x) => x.allocationRequestedAt != null).length,
          byState,
        });
      }
      // The fixture fills each of those sums somewhere.
      const place = (pid: PlaceId) => r.places.find((p) => p.id === pid)!;
      expect(place('wait').consolidatedCount, role).toBe(1);
      expect(place('alloc').allocationRequestedCount, role).toBe(1);
      expect(place('r-bookkeeper').openAgorot, role).toEqual({ excl: 0, incl: 59_000, vat: 0 });
      expect(place('dup').byState.held_duplicate, role).toBe(1);
      // The open gaps: Σ of the places = Σ of the rows' holdings = the month's open gaps.
      const rowsOpen = r.rows.reduce((n, x) => n + (x.holding?.openCount ?? 0), 0);
      expect(r.places.reduce((n, p) => n + p.openCount, 0), role).toBe(rowsOpen);
      expect(r.open.count, role).toBe(rowsOpen);
      expect(sumAgorot(r.places.map((p) => p.openAgorot)), role).toEqual(r.open.openAgorot);
    }
  });

  it("the month's open gaps are approvals.queueSummary's over the month's invoices, for the same caller (count and agorot)", async () => {
    for (const role of ROLES) {
      const c = callerOn(appDb, LA, role);
      const r = await c.invoices.list({});
      const q = await c.approvals.queueSummary({ invoiceIds: r.rows.map((x) => x.id) });
      expect(r.open.byRouting, role).toEqual(q.byRouting);
      expect(r.open.count, role).toBe(q.byRouting.reduce((n, l) => n + l.count, 0));
      expect(r.open.openAgorot, role).toEqual(sumAgorot(q.byRouting.map((l) => l.openAgorot)));
      // The fixture has gaps at all three roles, and ₪ on more than one VAT basis.
      expect(r.open.byRouting.map((l) => l.role), role).toEqual(['owner', 'manager', 'bookkeeper']);
      expect(r.open.openAgorot.excl, role).toBeGreaterThan(0);
      expect(r.open.openAgorot.incl, role).toBeGreaterThan(0);
      // The gap with no routed role is counted in the manager's routing, and apart.
      expect(r.open.byRouting.map((l) => [l.role, l.unroutedCount]), role).toEqual([
        ['owner', 0],
        ['manager', 1],
        ['bookkeeper', 0],
      ]);
    }
  });

  it('each invoice sits in its place for each role: a MISSING_ON_INVOICE in r-manager (never ok), a held copy in dup, paid in paid, no run in wait', async () => {
    for (const role of ROLES) {
      const { rows } = await callerOn(appDb, LA, role).invoices.list({});
      const got = Object.fromEntries(rows.map((x) => [nameOf(x.id), x.place]));
      expect(got, role).toEqual({
        ...Object.fromEntries(Object.entries(PLACE).map(([k, v]) => [k, v[role]])),
        ...Object.fromEntries([...UNPLACED].map((k) => [k, null])),
      });
    }
    const { rows } = await callerOn(appDb, LA, 'owner').invoices.list({});
    const row = (name: string) => rows.find((x) => x.id === id[name])!;
    // The MISSING_ON_INVOICE invoice is clean by its state; its gap is what keeps it out of `ok`.
    expect(row('missingOnInvoice')).toMatchObject({ state: 'clean', holding: { role: 'manager', openCount: 1 } });
    // So is a ₪0 UNIT_MISMATCH: only the QTY_SHORT twin is never a gap.
    expect(row('unitZero')).toMatchObject({ state: 'clean', holding: { role: 'manager', openCount: 1 } });
    // The held copy has nothing left to decide; the undecided one is the bookkeeper's.
    expect(row('dupHeld')).toMatchObject({ state: 'held_duplicate', holding: null });
    expect(row('dupOpen')).toMatchObject({ state: 'held_duplicate', holding: { role: 'bookkeeper' } });
    // Paid wins over its open gap; waiting wins over a routed gap (the row still names who holds it).
    expect(row('paidGap')).toMatchObject({ state: 'paid', holding: { role: 'manager' } });
    expect(row('linkGap')).toMatchObject({ state: 'awaiting_link', holding: { role: 'manager' } });
    // The ₪0 twin is never a gap.
    expect(row('zeroTwin')).toMatchObject({ state: 'clean', holding: null });
    // The open ₪ of a row, by VAT basis: a duplicate's incl. VAT; nothing to claim on a
    // MISSING_ON_INVOICE, nor while an invoice waits for its link.
    expect(row('seeded').holding!.openAgorot).toEqual({ excl: 10_000, incl: 0, vat: 0 });
    expect(row('twoRoles').holding!.openAgorot).toEqual({ excl: 10_000, incl: 0, vat: 0 });
    expect(row('dupOpen').holding!.openAgorot).toEqual({ excl: 0, incl: 59_000, vat: 0 });
    expect(row('missingOnInvoice').holding!.openAgorot).toEqual({ excl: 0, incl: 0, vat: 0 });
    expect(row('linkGap').holding!.openAgorot).toEqual({ excl: 0, incl: 0, vat: 0 });
    // A gap with no routed role reads as the manager's, and is nobody's own (not even the manager's).
    for (const role of ROLES) {
      const u = (await callerOn(appDb, LA, role).invoices.list({})).rows.find((x) => x.id === id.unrouted)!;
      expect(u.holding, role).toMatchObject({
        role: 'manager',
        routed: false,
        mine: false,
        canAct: role !== 'bookkeeper',
        decideGapId: role !== 'bookkeeper' ? gap.unrouted : null,
      });
    }
  });

  it("counts.allocationMissing counts the rows the pay run holds for a missing number; noAllocation keeps counting every invoice with none", async () => {
    for (const role of ROLES) {
      const c = callerOn(appDb, LA, role);
      const r = await c.invoices.list({});
      const flagged = r.rows.filter((x) => x.allocationMissing).map((x) => nameOf(x.id)).sort();
      expect(flagged, role).toEqual(['alloc', 'allocMalformed']);
      expect(r.counts.allocationMissing, role).toBe(flagged.length);
      expect(await c.invoices.counts({}), role).toEqual(r.counts);
      expect(r.places.find((p) => p.id === 'alloc')!.count, role).toBe(2);
      // `noAllocation` is main's: every invoice with no number, out of OCR and not an included page,
      // malformed or not required alike.
      expect(r.counts.noAllocation, role).toBe(r.rows.filter((x) => !x.hasAllocation && x.state !== 'in_ocr' && x.state !== 'included').length);
    }
    const { rows, counts } = await callerOn(appDb, LA, 'owner').invoices.list({});
    const row = (name: string) => rows.find((x) => x.id === id[name])!;
    // A malformed number: has one (not in noAllocation), and is missing one by the pay run's rule.
    expect(row('allocMalformed')).toMatchObject({ hasAllocation: true, allocationNumber: '12345', allocationRequired: true, allocationMissing: true });
    // No number under the threshold: in noAllocation, not missing.
    expect(row('ok')).toMatchObject({ hasAllocation: false, allocationRequired: false, allocationMissing: false });
    // Being read, above the threshold: required by date and amount, never missing, never in noAllocation.
    expect(row('ocr')).toMatchObject({ hasAllocation: false, allocationRequired: true, allocationMissing: false, allocationRequestedAt: null });
    expect(counts.noAllocation).toBeGreaterThan(counts.allocationMissing);
  });

  it('every existing field keeps its value (the register row, the tabs, the counts, the totals); dueDate stays the typed date', async () => {
    const r = await callerOn(appDb, LA, 'owner').invoices.list({});
    const states = new Map((await invoiceStatesForMonth(ownerDb, LA.restaurantId)).map((s) => [s.invoiceId, s]));
    const stored = await ownerDb
      .select({
        id: invoices.id,
        invoiceNumber: invoices.invoiceNumber,
        invoiceDate: invoices.invoiceDate,
        dueDate: invoices.dueDate,
        supplierId: invoices.supplierId,
        totalExclVat: invoices.totalExclVat,
        allocationNumber: invoices.allocationNumber,
        ocrPayload: invoices.ocrPayload,
      })
      .from(invoices)
      .where(eq(invoices.restaurantId, LA.restaurantId));
    const names = new Map(
      (await ownerDb.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(eq(suppliers.restaurantId, LA.restaurantId))).map(
        (s) => [s.id, s.name],
      ),
    );
    expect(r.rows.map((x) => x.id).sort()).toEqual(stored.map((s) => s.id).sort());
    for (const s of stored) {
      const st = states.get(s.id)!;
      const n = s.allocationNumber?.trim() ? s.allocationNumber.trim() : null;
      const x = r.rows.find((row) => row.id === s.id)!;
      expect(
        {
          id: x.id,
          invoiceNumber: x.invoiceNumber,
          invoiceDate: x.invoiceDate,
          dueDate: x.dueDate,
          supplierId: x.supplierId,
          supplierName: x.supplierName,
          totalInclVatAgorot: x.totalInclVatAgorot,
          gapAgorot: x.gapAgorot,
          state: x.state,
          tab: x.tab,
          hasAllocation: x.hasAllocation,
          allocationNumber: x.allocationNumber,
          allocationRequired: x.allocationRequired,
          consolidated: x.consolidated,
        },
        nameOf(s.id),
      ).toEqual({
        id: s.id,
        invoiceNumber: s.invoiceNumber,
        invoiceDate: s.invoiceDate,
        dueDate: s.dueDate,
        supplierId: s.supplierId,
        supplierName: s.supplierId ? names.get(s.supplierId) ?? null : null,
        totalInclVatAgorot: Math.round(st.totalInclVat * 100),
        gapAgorot: Math.round(st.leakIls * 100),
        state: st.state,
        tab: tabOfState(st.state),
        hasAllocation: n !== null,
        allocationNumber: n,
        allocationRequired: allocationRequiredFor(s.invoiceDate, s.totalExclVat),
        consolidated: (s.ocrPayload as { raw?: { kind?: string } } | null)?.raw?.kind === 'consolidated',
      });
    }
    // The tabs, as before: in OCR is "awaiting" and waiting for the count is "held", though both sit in `wait`.
    const row = (name: string) => r.rows.find((x) => x.id === id[name])!;
    expect([row('ocr').tab, row('ocr').place]).toEqual(['awaiting', 'wait']);
    expect([row('count').tab, row('count').place]).toEqual(['held', 'wait']);
    const tabs = Object.fromEntries(REGISTER_TABS.map((t) => [t, 0])) as Record<(typeof REGISTER_TABS)[number], number>;
    // An "included" page has no money tab: it is counted at its carrier (main's countTabs).
    for (const x of r.rows) if (x.tab !== 'included') tabs[x.tab] += 1;
    // main's register rules (G-09): an included page is in no tab and never summed.
    expect(r.counts).toEqual({
      ...tabs,
      noAllocation: r.rows.filter((x) => !x.hasAllocation && x.state !== 'in_ocr' && x.state !== 'included').length,
      intake: 0,
      allocationMissing: 2,
    });
    expect(r.totals).toEqual({
      totalInclVatAgorot: r.rows.reduce((n, x) => n + (x.state === 'included' ? 0 : x.totalInclVatAgorot), 0),
      gapAgorot: r.rows.reduce((n, x) => n + (x.state === 'included' ? 0 : x.gapAgorot), 0),
    });
    // `dueDate` is only the date a person typed; the pay run's date is `payBy`.
    expect(row('typedDue').dueDate).toEqual(typedDue);
    expect(row('typedDue').payBy).toEqual({ date: restaurantDateKey({ dayOffset: 12 }), source: 'explicit', late: false });
    expect(row('terms').dueDate).toBeNull();
    expect(row('terms').payBy).toMatchObject({ source: 'agreed' });
    expect(row('seeded').payBy).toBeNull();
    // Nothing of LB's.
    expect(JSON.stringify(r)).not.toContain(LB.invoiceId);
  });

  it('a month with no invoice: every place, empty, in order; no open gap; nothing missing', async () => {
    for (const role of ROLES) {
      const r = await callerOn(appDb, LA, role).invoices.list({ monthOffset: -1 });
      expect(r.rows, role).toEqual([]);
      expect(r.places.map((p) => [p.id, p.count, p.openCount, p.totalInclVatAgorot, p.worstSeverity]), role).toEqual(
        PLACE_IDS.map((pid) => [pid, 0, 0, 0, null]),
      );
      expect(r.open, role).toEqual({ count: 0, openAgorot: { excl: 0, incl: 0, vat: 0 }, byRouting: [] });
      expect(r.counts.allocationMissing, role).toBe(0);
      expect(r.timeZone, role).toBe('Asia/Jerusalem');
    }
  });

  it('an included page (no match run): in the rows only with no tab; in no tab, count, total or place; holding and lastDecision null; never missing its number, even above the threshold', async () => {
    for (const role of ROLES) {
      const c = callerOn(appDb, LA, role);
      const all = await c.invoices.list({});
      const page = all.rows.find((x) => x.id === id.includedPage)!;
      expect(page, role).toMatchObject({
        state: 'included',
        tab: 'included',
        place: null,
        holding: null,
        lastDecision: null,
        allocationRequired: true,
        hasAllocation: false,
        allocationMissing: false,
        allocationRequestedAt: null,
        pageQuestionOpen: false,
      });
      for (const tab of REGISTER_TABS) expect((await c.invoices.list({ tab })).rows.map((x) => x.id), `${role} ${tab}`).not.toContain(id.includedPage);
      // Never summed, never counted: the totals, the places and the five state tabs leave it out.
      const money = all.rows.filter((x) => x.id !== id.includedPage);
      expect(all.totals, role).toEqual({
        totalInclVatAgorot: money.reduce((n, x) => n + x.totalInclVatAgorot, 0),
        gapAgorot: money.reduce((n, x) => n + x.gapAgorot, 0),
      });
      expect(all.places.reduce((n, p) => n + p.count, 0), role).toBe(money.length);
      expect(all.counts.review + all.counts.awaiting + all.counts.matched + all.counts.held + all.counts.paid, role).toBe(money.length);
      expect(all.counts.noAllocation, role).toBe(money.filter((x) => !x.hasAllocation && x.state !== 'in_ocr').length);
      // Its own detail: never missing a number; the carrier named, with its number.
      const d = await c.invoices.detail({ invoiceId: id.includedPage! });
      expect([d.allocation?.missing, d.allocation?.vatAtRiskAgorot, d.includedIn], role).toEqual([false, null, { invoiceId: id.carrier, number: 'REG-carrier' }]);
      expect(d.payment, role).toEqual({ status: 'held', reasons: ['included_in'], onlyOpenGap: false });
      // The carrier is an ordinary invoice of the month, in its place.
      expect(all.rows.find((x) => x.id === id.carrier)!.place, role).toBe('ok');
    }
  });

  it('a tab filters the rows, never the places, the open gaps or the counts', async () => {
    const c = callerOn(appDb, LA, 'manager');
    const all = await c.invoices.list({});
    for (const tab of ['review', 'awaiting', 'held', 'paid', 'noAllocation'] as const) {
      const r = await c.invoices.list({ tab });
      expect(r.places, tab).toEqual(all.places);
      expect(r.open, tab).toEqual(all.open);
      expect(r.counts, tab).toEqual(all.counts);
      expect(r.rows.map((x) => x.id), tab).toEqual(
        all.rows.filter((x) => (tab === 'noAllocation' ? !x.hasAllocation && x.state !== 'in_ocr' && x.state !== 'included' : x.tab === tab)).map((x) => x.id),
      );
      // Each visible row is the same row as in the whole month.
      for (const x of r.rows) expect(x, `${tab} ${nameOf(x.id)}`).toEqual(all.rows.find((y) => y.id === x.id));
    }
  });

  it('the rows name the same leading gap, decide target and last decision for each role', async () => {
    const byRole = async (role: FinanceRole) => {
      const { rows } = await callerOn(appDb, LA, role).invoices.list({});
      return (name: string) => rows.find((x) => x.id === id[name])!;
    };
    const m = await byRole('manager');
    // A manager on an invoice with a blocking gap at the owner and a warning of the manager's.
    expect(m('twoRoles').holding).toMatchObject({
      role: 'manager',
      mine: true,
      canAct: true,
      leadingGapId: gap.twoRolesWarn,
      decideGapId: gap.twoRolesWarn,
      severity: 'warn',
      worstSeverity: 'block',
      openCount: 2,
    });
    const b = await byRole('bookkeeper');
    expect(b('twoRoles').holding).toMatchObject({ role: 'owner', mine: false, canAct: false, leadingGapId: gap.twoRolesBlock, decideGapId: null });
    const o = await byRole('owner');
    expect(o('twoRoles').holding).toMatchObject({ role: 'owner', mine: true, canAct: true, leadingGapId: gap.twoRolesBlock, decideGapId: gap.twoRolesBlock });
    // The pass-on: the owner's own gap now, passed on by the manager.
    expect(o('escalated').holding).toMatchObject({ role: 'owner', mine: true, leadingGapId: gap.escalated, passedOn: { byRole: 'manager', carried: false } });
    expect(m('escalated').holding).toMatchObject({ role: 'owner', mine: false, canAct: false, decideGapId: null });
    // The last decision a person took, with "it was you" for the decider only.
    expect(m('claim').lastDecision).toMatchObject({ gapId: gap.claim, result: 'credit', role: 'manager', inPlaceOf: null, byYou: true });
    expect(o('claim').lastDecision).toMatchObject({ gapId: gap.claim, result: 'credit', role: 'manager', byYou: false });
    expect(b('dupHeld').lastDecision).toMatchObject({ gapId: gap.dupHeld, result: 'duplicate_held', role: 'bookkeeper', basis: 'incl', byYou: true });
    // Nothing a person decided: no last decision.
    expect(o('seeded').lastDecision).toBeNull();
    expect(o('zeroTwin').lastDecision).toBeNull();
  });
});
