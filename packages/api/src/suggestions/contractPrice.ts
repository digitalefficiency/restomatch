import { and, auditLog, eq, gte, inArray, or, isNull, products, restaurants, sql, supplierContractPrices, suppliers, type Database } from '@restomatch/db';
import { contractInForce, contractPriceInUnit, localDateKey, type ContractRow } from '../contracts/core';
import { rowsOf } from '../lifecycle/capabilities';
import { contractPriceKey, parseContractPriceKey } from './keys';

/**
 * AU-15 · the system learns from decisions: a price the restaurant accepted again
 * and again ("המחיר עודכן בהסכמה") is proposed as the contract price.
 *
 * The rule, in one place:
 *  - a price counts while its decision stands: one that was reopened does not,
 *    one that a second check of the invoice carried over does;
 *  - one price per invoice, per supplier, product and unit of the ORDER line (the
 *    engine stores the billed price in that unit);
 *  - the newest invoices that agree with each other, at least three, all within 2%
 *    of their median. An older price does not stand in the way; a newer one does;
 *  - nothing is proposed when a contract, in force or about to start, is already at
 *    that price or above it, or cannot be compared with it;
 *  - put aside = hidden for 90 days; accepted = only later decisions count.
 * It reads and never writes. The price itself is made by routers/contracts.ts.
 */
export const SUGGEST_AFTER_WAIVES = 3;
export const SUGGEST_WINDOW_DAYS = 120;
export const SUGGEST_SPREAD = 0.02;
export const DISMISS_DAYS = 90;
const DAY_MS = 86_400_000;
/** NUMERIC(12,4): a price is compared and rounded in ten-thousandths of a shekel. */
const SCALE = 10_000;
const units = (price: number) => Math.round(price * SCALE);

export interface AgreedPrice {
  discrepancyId: string;
  invoiceId: string;
  invoiceNumber: string | null;
  invoiceAt: Date;
  decidedAt: Date;
  supplierId: string;
  productId: string;
  unit: string;
  /** ₪ per `unit`, before VAT. */
  price: number;
}
export interface SuggestionEvent {
  key: string;
  action: 'suggestion.accepted' | 'suggestion.dismissed' | 'suggestion.restored';
  at: Date;
}
export interface ContractPriceSuggestion {
  key: string;
  kind: 'contract_price';
  supplierId: string;
  productId: string;
  unit: string;
  price: number;
  min: number;
  max: number;
  /** When the first of these prices was accepted. */
  since: Date;
  evidence: Array<Pick<AgreedPrice, 'discrepancyId' | 'invoiceId' | 'invoiceNumber' | 'invoiceAt' | 'price'>>;
}

const inUnit = (price: number, from: string, to: string) =>
  contractPriceInUnit({ id: '', supplierId: '', productId: '', unit: from, contractPrice: price, validFrom: '', validTo: null }, to);

function median(sorted: number[]): number {
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : Math.floor((sorted[mid - 1]! + sorted[mid]! + 1) / 2);
}

/** The newest prices that agree with each other (the longest such run), or null. */
function agreeing(newestFirst: AgreedPrice[]): { rows: AgreedPrice[]; median: number; min: number; max: number } | null {
  for (let n = newestFirst.length; n >= SUGGEST_AFTER_WAIVES; n -= 1) {
    const rows = newestFirst.slice(0, n);
    const sorted = rows.map((r) => units(r.price)).sort((a, b) => a - b);
    const [m, min, max] = [median(sorted), sorted[0]!, sorted[n - 1]!];
    if (Math.max(m - min, max - m) * 100 <= m * SUGGEST_SPREAD * 100) return { rows, median: m, min, max };
  }
  return null;
}

/** What people did with this proposal: an undo takes back the step before it. */
function standing(events: SuggestionEvent[], supplierId: string, productId: string, unit: string) {
  const steps: SuggestionEvent[] = [];
  for (const e of [...events].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const k = parseContractPriceKey(e.key);
    if (k?.supplierId !== supplierId || k.productId !== productId || inUnit(1, k.unit, unit) === null) continue;
    if (e.action === 'suggestion.restored') steps.pop();
    else steps.push(e);
  }
  const last = (action: SuggestionEvent['action']) => steps.filter((s) => s.action === action).at(-1)?.at ?? null;
  return { acceptedAt: last('suggestion.accepted'), dismissedAt: last('suggestion.dismissed') };
}

export function contractPriceSuggestionsFrom(input: {
  prices: AgreedPrice[];
  /** Contracts in force or starting later; `unit` already falls back to the product's own. */
  contracts: ContractRow[];
  events: SuggestionEvent[];
  now: Date;
  /** The restaurant's day, YYYY-MM-DD. */
  today: string;
}): ContractPriceSuggestion[] {
  const { now, today } = input;
  const since = now.getTime() - SUGGEST_WINDOW_DAYS * DAY_MS;
  const newestFirst = input.prices
    .filter((p) => p.price > 0 && p.decidedAt.getTime() >= since)
    .sort((a, b) => b.invoiceAt.getTime() - a.invoiceAt.getTime() || b.decidedAt.getTime() - a.decidedAt.getTime() || b.price - a.price);

  // The unit of a group is that of its newest price; the others are converted to it or stand alone.
  const groups: Array<{ supplierId: string; productId: string; unit: string; rows: AgreedPrice[] }> = [];
  for (const p of newestFirst) {
    const same = groups.filter((g) => g.supplierId === p.supplierId && g.productId === p.productId);
    const group = same.find((g) => inUnit(p.price, p.unit, g.unit) !== null);
    if (group) group.rows.push({ ...p, price: inUnit(p.price, p.unit, group.unit)! });
    else groups.push({ supplierId: p.supplierId, productId: p.productId, unit: p.unit, rows: [p] });
  }

  const out: ContractPriceSuggestion[] = [];
  for (const g of groups) {
    const { acceptedAt, dismissedAt } = standing(input.events, g.supplierId, g.productId, g.unit);
    if (dismissedAt && now.getTime() - dismissedAt.getTime() < DISMISS_DAYS * DAY_MS) continue;
    const perInvoice = new Map<string, AgreedPrice>();
    for (const r of g.rows) if ((!acceptedAt || r.decidedAt > acceptedAt) && !perInvoice.has(r.invoiceId)) perInvoice.set(r.invoiceId, r);
    const found = agreeing([...perInvoice.values()]);
    if (!found) continue;

    const own = input.contracts.filter((c) => c.supplierId === g.supplierId && c.productId === g.productId);
    const standingContracts = [contractInForce(own, today), ...own.filter((c) => c.validFrom > today)].filter((c): c is ContractRow => c !== null);
    const covered = standingContracts.some((c) => {
      const price = contractPriceInUnit(c, g.unit);
      return price === null || units(price) >= found.median;
    });
    if (covered) continue;

    out.push({
      key: contractPriceKey(g),
      kind: 'contract_price',
      supplierId: g.supplierId,
      productId: g.productId,
      unit: g.unit,
      price: found.median / SCALE,
      min: found.min / SCALE,
      max: found.max / SCALE,
      since: new Date(Math.min(...found.rows.map((r) => r.decidedAt.getTime()))),
      evidence: found.rows.map(({ discrepancyId, invoiceId, invoiceNumber, invoiceAt, price }) => ({ discrepancyId, invoiceId, invoiceNumber, invoiceAt, price })),
    });
  }
  return out;
}

/**
 * The prices that stand today with the reason `price_agreed`. The reason is only in
 * the audit row of the decision. A second check of an invoice deletes its rows and
 * writes new ones with the same person, words and time, so a row without an audit
 * row of its own takes the reason of the decision it came from: that person's, in
 * those words, in the same minute, on a row that is gone. If those disagree about
 * the reason, it does not count.
 */
async function loadAgreedPrices(db: Database, restaurantId: string, since: Date): Promise<AgreedPrice[]> {
  const rows = rowsOf(
    await db.execute(sql`
      with decided as (
        select d.id, d.po_line_id, d.product_id, d.actual_value, d.resolved_by, d.resolved_at, d.resolution_note,
               i.id as invoice_id, i.invoice_number, i.supplier_id, coalesce(i.invoice_date, i.created_at) as invoice_at
        from discrepancies d
        join match_runs r on r.id = d.match_run_id and r.restaurant_id = d.restaurant_id
        join invoices i on i.id = r.invoice_id and i.restaurant_id = d.restaurant_id
        where d.restaurant_id = ${restaurantId}::uuid and d.type = 'PRICE_HIGHER' and d.resolution_status = 'rejected'
          and d.product_id is not null and d.actual_value is not null and i.supplier_id is not null
          and d.resolved_at >= ${since.toISOString()}::timestamptz
          and r.id = (select r2.id from match_runs r2 where r2.invoice_id = i.id and r2.restaurant_id = ${restaurantId}::uuid order by r2.run_at desc, r2.id desc limit 1)
      ), said as (
        select a.entity_id, a.user_id, a.at, a.after->>'reason' as reason, a.after->>'reasonCode' as code,
               exists (select 1 from discrepancies x where x.id = a.entity_id and x.restaurant_id = a.restaurant_id) as kept
        from audit_log a
        where a.restaurant_id = ${restaurantId}::uuid and a.action = 'discrepancy.rejected'
          and a.at >= ${since.toISOString()}::timestamptz - interval '1 minute'
      )
      select d.id, d.invoice_id, d.invoice_number, d.supplier_id, d.product_id, d.actual_value, d.invoice_at, d.resolved_at, pl.unit
      from decided d
      join po_lines pl on pl.id = d.po_line_id
      join purchase_orders po on po.id = pl.po_id and po.restaurant_id = ${restaurantId}::uuid
      where coalesce(
        (select s.code = 'price_agreed' from said s where s.entity_id = d.id order by s.at desc limit 1),
        (select bool_and(s.code is not distinct from 'price_agreed') from said s
          where not s.kept and s.user_id = d.resolved_by and s.reason is not distinct from d.resolution_note
            and s.at <= d.resolved_at and d.resolved_at < s.at + interval '1 minute'),
        false)
      order by d.resolved_at desc
      limit 2000`),
  );
  return rows.map((r) => ({
    discrepancyId: String(r.id),
    invoiceId: String(r.invoice_id),
    invoiceNumber: (r.invoice_number as string | null) ?? null,
    invoiceAt: new Date(r.invoice_at as string),
    decidedAt: new Date(r.resolved_at as string),
    supplierId: String(r.supplier_id),
    productId: String(r.product_id),
    unit: String(r.unit),
    price: Number(r.actual_value),
  }));
}

export interface NamedContractPriceSuggestion extends ContractPriceSuggestion {
  supplierName: string;
  supplierNameEn: string | null;
  productName: string;
  productNameEn: string | null;
}

export async function loadContractPriceSuggestions(db: Database, restaurantId: string, now: Date = new Date()): Promise<NamedContractPriceSuggestion[]> {
  const prices = await loadAgreedPrices(db, restaurantId, new Date(now.getTime() - SUGGEST_WINDOW_DAYS * DAY_MS));
  if (new Set(prices.map((p) => p.invoiceId)).size < SUGGEST_AFTER_WAIVES) return [];
  const supplierIds = [...new Set(prices.map((p) => p.supplierId))];
  const productIds = [...new Set(prices.map((p) => p.productId))];

  const [restaurant] = await db.select({ timezone: restaurants.timezone }).from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  const today = localDateKey(now, restaurant?.timezone ?? 'Asia/Jerusalem');
  const contracts = await db
    .select({
      id: supplierContractPrices.id,
      supplierId: supplierContractPrices.supplierId,
      productId: supplierContractPrices.productId,
      unit: sql<string | null>`coalesce(${supplierContractPrices.unit}, ${products.defaultUnit})`,
      contractPrice: supplierContractPrices.contractPrice,
      validFrom: supplierContractPrices.validFrom,
      validTo: supplierContractPrices.validTo,
    })
    .from(supplierContractPrices)
    .innerJoin(products, eq(products.id, supplierContractPrices.productId))
    .where(
      and(
        eq(supplierContractPrices.restaurantId, restaurantId),
        inArray(supplierContractPrices.supplierId, supplierIds),
        inArray(supplierContractPrices.productId, productIds),
        or(isNull(supplierContractPrices.validTo), gte(supplierContractPrices.validTo, today)),
      ),
    );
  const events = await loadSuggestionEvents(db, restaurantId);
  const found = contractPriceSuggestionsFrom({ prices, contracts, events, now, today });
  if (found.length === 0) return [];

  const supplierRows = await db
    .select({ id: suppliers.id, name: suppliers.name, nameEn: suppliers.nameEn })
    .from(suppliers)
    .where(and(eq(suppliers.restaurantId, restaurantId), inArray(suppliers.id, supplierIds)));
  const productRows = await db
    .select({ id: products.id, name: products.canonicalName, nameEn: products.nameEn })
    .from(products)
    .where(and(eq(products.restaurantId, restaurantId), inArray(products.id, productIds)));
  const s = new Map(supplierRows.map((r) => [r.id, r]));
  const p = new Map(productRows.map((r) => [r.id, r]));
  return found.flatMap((f) => {
    const [supplier, product] = [s.get(f.supplierId), p.get(f.productId)];
    return supplier && product ? [{ ...f, supplierName: supplier.name, supplierNameEn: supplier.nameEn, productName: product.name, productNameEn: product.nameEn }] : [];
  });
}

const EVENTS = ['suggestion.accepted', 'suggestion.dismissed', 'suggestion.restored'] as const;

/** Oldest first. An acceptance older than the window cannot hide a newer price, so older rows are not read. */
export async function loadSuggestionEvents(db: Database, restaurantId: string): Promise<Array<SuggestionEvent & { userId: string | null; after: Record<string, unknown> }>> {
  const rows = await db
    .select({ action: auditLog.action, at: auditLog.at, userId: auditLog.userId, after: auditLog.after })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.restaurantId, restaurantId),
        inArray(auditLog.action, [...EVENTS]),
        gte(auditLog.at, sql`now() - make_interval(days => ${SUGGEST_WINDOW_DAYS + 1})`),
      ),
    )
    .orderBy(auditLog.at);
  return rows.map((r) => {
    const after = (r.after ?? {}) as Record<string, unknown>;
    return { key: String(after.key ?? ''), action: r.action as SuggestionEvent['action'], at: r.at, userId: r.userId, after };
  });
}
