import { and, eq, invoices, priceAlertThresholds, products, restaurants, sql, supplierContractPrices, suppliers, type Database } from '@restomatch/db';
import { computeLeakGrouped, computeLeakTrend, computeSupplierDeliveries, computeSupplierPrices, type ViewSpec } from '@restomatch/charts';
import { contractInForce, contractPriceInUnit, localDateKey } from '../contracts/core';
import { lockedPriceSql } from '../contracts/load';
import { findOverContractLines, type OverContractLine } from '../contracts/overContract';
import { isNeverClaimable } from '../lib/claims';
import { featureEnabled } from '../lib/features';
import { countedLineSql } from '../match/receiptTruth';
import type { ThresholdRule } from '../priceAlerts/detect';
import { qtyToleranceOf } from '../receiving/asOrdered';
import { calendarDaysBetween } from '../recovery/overdue';
import { listClaims } from '../recovery/service';
import { addDays, ENDS_SOON_DAYS, knownTotal, median, monthsOf, packPeriod, priceItems, riseItems, type PackMonths, type PackPrice, type PackRise } from './facts';

/**
 * AU-22 · everything the page and the PDF show about one supplier, from data that already
 * exists. The leak is `owner.leakGrouped`'s own read for this supplier, so it equals
 * /dashboard/leaks for the same dates; what counts as leak is decided there and only there.
 * No note, decision, staff name or other supplier is read into the result.
 */
export interface PackAgreed {
  productId: string;
  name: string;
  nameEn: string | null;
  unit: string | null;
  agreed: number;
  /** The last price paid in the period, in the same unit; null = not bought, or not comparable. */
  lastPaid: number | null;
  /** Invoice lines billed above the agreed price, and by how much. */
  lines: number;
  overAgorot: number;
  /** The last day of the agreed price, when it is near and nothing follows it. */
  endsOn: string | null;
}

export interface SupplierPack {
  supplier: { id: string; name: string; nameEn: string | null };
  restaurant: string;
  months: PackMonths;
  from: string;
  to: string;
  preparedOn: string;
  spend: {
    totalAgorot: number | null;
    /** `agorot` is null for a month before the restaurant's first invoice here: not known, which is not 0. */
    months: Array<{ month: string; agorot: number | null }>;
  };
  prices: PackPrice[];
  risen: { items: PackRise[]; totalAgorot: number | null };
  /** Null when the restaurant does not use contract prices. */
  agreed: { items: PackAgreed[]; lines: number; overAgorot: number } | null;
  record: {
    /** Null = no invoice in the period. */
    leakAgorot: number | null;
    leakCount: number;
    byType: Array<{ type: string; agorot: number; count: number }>;
    sent: { count: number; agorot: number };
    credited: { count: number; agorot: number };
    medianDays: number | null;
    /** As of today. */
    waiting: { count: number; agorot: number };
  };
  deliveries: { lines: number; full: number; share: number | null };
}

const agorot = (ils: number): number => Math.round(ils * 100);
/** `findOverContractLines` reads a bounded number of lines at a time; asked in parts, none is left out. */
const INVOICES_PER_READ = 200;

/** The restaurant's side of a pack: its day, its clock, its switches. */
export async function packContext(db: Database, restaurantId: string, months: PackMonths, now: Date) {
  const [r] = await db.select({ name: restaurants.name, settings: restaurants.settings, tz: restaurants.timezone }).from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  const tz = r?.tz ?? 'Asia/Jerusalem';
  const today = localDateKey(now, tz);
  return { name: r?.name ?? '', settings: r?.settings, tz, today, ...packPeriod(months, today) };
}
type PackContext = Awaited<ReturnType<typeof packContext>>;

async function thresholds(db: Database, restaurantId: string): Promise<ThresholdRule[]> {
  const t = priceAlertThresholds;
  const rows = await db
    .select({ supplierId: t.supplierId, category: t.category, thresholdPct: t.thresholdPct, windowDays: t.windowDays, enabled: t.enabled })
    .from(t)
    .where(eq(t.restaurantId, restaurantId));
  return rows.map((r) => ({ ...r, thresholdPct: Number(r.thresholdPct) }));
}

export async function loadRises(db: Database, restaurantId: string, supplierId: string, c: PackContext) {
  const [points, rules] = await Promise.all([computeSupplierPrices(db, restaurantId, { supplierId, from: c.from, to: c.to }), thresholds(db, restaurantId)]);
  return { points, risen: riseItems(points, { supplierId, rules, from: c.from, to: c.to, tz: c.tz }) };
}

/**
 * The prices agreed with the supplier, each with a unit; `productId` narrows to one product. The page's
 * PDF and the reply to a price rise are read by the supplier, so a price the restaurant locked by itself is out.
 */
export async function loadContracts(db: Database, restaurantId: string, supplierId: string, productId?: string) {
  const c = supplierContractPrices;
  const rows = await db
    .select({ id: c.id, supplierId: c.supplierId, productId: c.productId, unit: c.unit, defaultUnit: products.defaultUnit, contractPrice: c.contractPrice, validFrom: c.validFrom, validTo: c.validTo, name: products.canonicalName, nameEn: products.nameEn })
    .from(c)
    .innerJoin(products, eq(products.id, c.productId))
    .where(and(eq(c.restaurantId, restaurantId), eq(c.supplierId, supplierId), sql`not ${lockedPriceSql}`, productId ? eq(c.productId, productId) : undefined));
  return rows.map((r) => ({ ...r, unit: r.unit ?? r.defaultUnit }));
}

/** The agreed price of one product today, in the product's own unit when it converts to it. */
export function agreedToday(rows: Awaited<ReturnType<typeof loadContracts>>, today: string) {
  const inForce = contractInForce(rows, today);
  if (!inForce) return null;
  const converted = inForce.defaultUnit ? contractPriceInUnit(inForce, inForce.defaultUnit) : null;
  const followed = rows.some((r) => r.validFrom > today && inForce.validTo !== null && r.validFrom <= addDays(inForce.validTo, 1));
  return {
    price: converted ?? Number(inForce.contractPrice),
    unit: converted === null ? inForce.unit : inForce.defaultUnit,
    comparable: converted !== null,
    validTo: inForce.validTo,
    endsOn: inForce.validTo !== null && inForce.validTo <= addDays(today, ENDS_SOON_DAYS) && !followed ? inForce.validTo : null,
    name: inForce.name,
    nameEn: inForce.nameEn,
  };
}

async function loadAgreed(db: Database, restaurantId: string, supplierId: string, invoiceIds: string[], prices: Map<string, number>, c: PackContext): Promise<SupplierPack['agreed']> {
  if (!featureEnabled(c.settings, 'contracts')) return null;
  const contracts = await loadContracts(db, restaurantId, supplierId);
  const over: OverContractLine[] = [];
  for (let i = 0; i < invoiceIds.length && contracts.length > 0; i += INVOICES_PER_READ) {
    over.push(...(await findOverContractLines(db, restaurantId, { invoiceIds: invoiceIds.slice(i, i + INVOICES_PER_READ) })).filter((l) => !l.locked));
  }
  const items = new Map<string, PackAgreed>();
  for (const productId of new Set(contracts.map((r) => r.productId))) {
    const now = agreedToday(contracts.filter((r) => r.productId === productId), c.today);
    if (!now) continue;
    items.set(productId, { productId, name: now.name, nameEn: now.nameEn, unit: now.unit, agreed: now.price, lastPaid: now.comparable ? (prices.get(productId) ?? null) : null, lines: 0, overAgorot: 0, endsOn: now.endsOn });
  }
  for (const l of [...over].sort((a, b) => b.invoiceDate.getTime() - a.invoiceDate.getTime())) {
    const item = items.get(l.productId) ?? { productId: l.productId, name: l.productName, nameEn: l.productNameEn, unit: l.unit, agreed: l.contractUnitPrice, lastPaid: l.billedUnitPrice, lines: 0, overAgorot: 0, endsOn: null };
    items.set(l.productId, { ...item, lines: item.lines + 1, overAgorot: item.overAgorot + l.overAgorot });
  }
  const list = [...items.values()].sort((a, b) => b.overAgorot - a.overAgorot || a.name.localeCompare(b.name, 'he'));
  return { items: list, lines: over.length, overAgorot: over.reduce((s, l) => s + l.overAgorot, 0) };
}

async function loadRecord(db: Database, restaurantId: string, supplierId: string, c: PackContext, now: Date) {
  const view: ViewSpec = { period: 'custom', from: c.from, to: c.to, filters: { supplierIds: [supplierId] }, now };
  const [bySupplier, byType, claims] = await Promise.all([
    computeLeakGrouped(db, restaurantId, view, 'supplier', 'off', 200),
    computeLeakGrouped(db, restaurantId, view, 'type', 'off', 200),
    listClaims(db, restaurantId, { supplierId, limit: null, now }),
  ]);
  const within = (at: string | null): at is string => {
    if (!at) return false;
    const day = localDateKey(new Date(at), c.tz);
    return day >= c.from && day <= c.to;
  };
  const ours = claims.filter((x) => !isNeverClaimable(x.discrepancyType));
  const sent = ours.filter((x) => within(x.letterSentAt));
  const credited = ours.filter((x) => x.creditedAgorot > 0 && within(x.creditedAt));
  const waiting = ours.filter((x) => x.daysOverdue > 0 && x.letterSentAt !== null);
  const row = bySupplier.find((r) => r.key === supplierId);
  return {
    leakAgorot: agorot(row?.leakIls ?? 0),
    leakCount: row?.count ?? 0,
    byType: byType.map((r) => ({ type: r.key, agorot: agorot(r.leakIls), count: r.count })),
    sent: { count: sent.length, agorot: sent.reduce((s, x) => s + (x.cappedAgorot ?? x.amountAgorot), 0) },
    credited: { count: credited.length, agorot: credited.reduce((s, x) => s + x.creditedAgorot, 0) },
    medianDays: median(credited.filter((x) => x.letterSentAt).map((x) => calendarDaysBetween(x.letterSentAt!, x.creditedAt!, c.tz))),
    waiting: { count: waiting.length, agorot: waiting.reduce((s, x) => s + x.outstandingAgorot, 0) },
  };
}

export async function loadSupplierPack(db: Database, restaurantId: string, input: { supplierId: string; months: PackMonths }, now = new Date()): Promise<SupplierPack> {
  const { supplierId, months } = input;
  const c = await packContext(db, restaurantId, months, now);
  const at = sql`coalesce(${invoices.invoiceDate}, ${invoices.createdAt})`;
  const [[supplier], billed, { points, risen }, trend, record, counted] = await Promise.all([
    db.select({ id: suppliers.id, name: suppliers.name, nameEn: suppliers.nameEn }).from(suppliers).where(and(eq(suppliers.id, supplierId), eq(suppliers.restaurantId, restaurantId))).limit(1),
    db
      .select({ id: invoices.id })
      .from(invoices)
      .where(and(eq(invoices.restaurantId, restaurantId), eq(invoices.supplierId, supplierId), sql`(${at} at time zone ${c.tz})::date between ${c.from}::date and ${c.to}::date`)),
    loadRises(db, restaurantId, supplierId, c),
    computeLeakTrend(db, restaurantId, { period: 'custom', from: c.from, to: c.to, filters: { supplierIds: [supplierId] }, now }),
    loadRecord(db, restaurantId, supplierId, c, now),
    computeSupplierDeliveries(db, restaurantId, { supplierId, from: c.from, to: c.to }, countedLineSql('gl'), qtyToleranceOf(c.settings).qtyPercent),
  ]);
  const all = priceItems(points, Infinity);
  const agreed = await loadAgreed(db, restaurantId, supplierId, billed.map((b) => b.id), new Map(all.map((p) => [p.productId, p.last])), c);
  const [first] = await db.select({ at: sql<string | null>`min(${invoices.invoiceDate})` }).from(invoices).where(eq(invoices.restaurantId, restaurantId));
  const firstMonth = first?.at ? localDateKey(new Date(first.at), c.tz).slice(0, 7) : '9999';
  const spendOf = new Map<string, number>();
  for (const p of trend.points) {
    const month = localDateKey(new Date(p.bucketStart), c.tz).slice(0, 7);
    spendOf.set(month, (spendOf.get(month) ?? 0) + agorot(p.spendIls));
  }
  const spend = [...spendOf.values()].reduce((a, b) => a + b, 0);
  return {
    supplier: supplier!,
    restaurant: c.name,
    months,
    from: c.from,
    to: c.to,
    preparedOn: c.today,
    spend: { totalAgorot: spend > 0 ? spend : null, months: monthsOf(c.from, months).map((month) => ({ month, agorot: month < firstMonth ? null : (spendOf.get(month) ?? 0) })) },
    prices: priceItems(points),
    risen: { items: risen, totalAgorot: knownTotal(risen.map((r) => r.monthlyAgorot)) },
    agreed,
    record: billed.length === 0 ? { ...record, leakAgorot: null } : record,
    deliveries: { ...counted, share: counted.lines > 0 ? counted.full / counted.lines : null },
  };
}
