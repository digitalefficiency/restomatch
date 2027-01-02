import {
  and,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  or,
  products,
  sql,
  supplierContractPrices,
  type Database,
} from '@restomatch/db';
import type { PoLineInput } from '@restomatch/matching';
import { featureEnabled } from '../lib/features';
import { contractInForce, contractPriceInUnit, indexContracts, LOCKED_PRICE_NOTE, localDateKey, type ContractRow } from './core';

/** Is this row a price the restaurant locked by itself (never agreed with the supplier)? An imported list replaces the lock. */
export const lockedPriceSql = sql<boolean>`coalesce(${supplierContractPrices.source} = 'manual' and ${supplierContractPrices.note} = ${LOCKED_PRICE_NOTE}, false)`;

/**
 * Contract rows covering `day` (with `until`: any day from `day` to it) for one
 * supplier (or several) and a set of products. Scoped by restaurant_id explicitly (runs on
 * the worker's service connection too).
 */
export async function loadContractsInForce(
  db: Database,
  restaurantId: string,
  supplierId: string | readonly string[],
  productIds: string[],
  day: string,
  until: string = day,
): Promise<ContractRow[]> {
  if (productIds.length === 0) return [];
  return db
    .select({
      id: supplierContractPrices.id,
      supplierId: supplierContractPrices.supplierId,
      productId: supplierContractPrices.productId,
      // A contract without its own unit is quoted in the product's default unit.
      unit: sql<string | null>`coalesce(${supplierContractPrices.unit}, ${products.defaultUnit})`,
      contractPrice: supplierContractPrices.contractPrice,
      validFrom: supplierContractPrices.validFrom,
      validTo: supplierContractPrices.validTo,
      locked: lockedPriceSql,
    })
    .from(supplierContractPrices)
    .innerJoin(products, eq(products.id, supplierContractPrices.productId))
    .where(
      and(
        eq(supplierContractPrices.restaurantId, restaurantId),
        typeof supplierId === 'string' ? eq(supplierContractPrices.supplierId, supplierId) : inArray(supplierContractPrices.supplierId, [...supplierId]),
        inArray(supplierContractPrices.productId, productIds),
        lte(supplierContractPrices.validFrom, until),
        or(isNull(supplierContractPrices.validTo), gte(supplierContractPrices.validTo, day)),
      ),
    );
}

/**
 * Rule 3: the contract is a CEILING. Its price on `day` when the order is above it
 * or has none; null when the order's price stands, so a supplier billing the
 * (lower) PO price never shows a false PRICE_LOWER.
 */
function ceilingOn(rows: ContractRow[], day: string, unit: string, ordered: number | null): number | null {
  const contract = contractInForce(rows, day);
  const price = contract && contractPriceInUnit(contract, unit);
  if (price === null || !(price > 0)) return null; // a ≤ 0 contract is never a ceiling
  return ordered !== null && ordered <= price ? null : price;
}

/**
 * Rule 3 (contracts/core.ts): replace each PO line's expected unit price with
 * the contract price in force on the invoice day, converted to the PO line's
 * unit. Lines without a product, without a contract or with an unconvertible
 * unit keep their PO price. Returns new objects; the input is not mutated.
 */
export async function applyContractPrices(
  db: Database,
  restaurantId: string,
  supplierId: string,
  poLines: PoLineInput[],
  day: string,
): Promise<{ poLines: PoLineInput[]; applied: number }> {
  const productIds = [...new Set(poLines.map((l) => l.productId).filter((p): p is string => !!p))];
  const rows = await loadContractsInForce(db, restaurantId, supplierId, productIds, day);
  if (rows.length === 0) return { poLines, applied: 0 };
  const byKey = indexContracts(rows);
  let applied = 0;
  const out = poLines.map((l) => {
    if (!l.productId) return l;
    const price = ceilingOn(byKey.get(`${supplierId}:${l.productId}`) ?? [], day, l.unit, l.unitPriceExpected);
    if (price === null) return l;
    applied += 1;
    return { ...l, unitPriceExpected: price };
  });
  return { poLines: out, applied };
}

/**
 * Rule 3 for the delivery notes of a month invoice, where one date cannot stand for
 * all: each line is held against the contract of the day it came. Returns the price
 * of each line, its own where no contract is below it or the feature is off.
 */
export async function contractPricesByDelivery(
  db: Database,
  restaurantId: string,
  lines: ReadonlyArray<{ supplierId: string; productId: string | null; unit: string; price: number | null; receivedAt: Date }>,
  restaurant: () => Promise<{ settings: unknown; timezone: string } | null>,
): Promise<Array<number | null>> {
  const own = lines.map((l) => l.price);
  const productIds = [...new Set(lines.flatMap((l) => l.productId ?? []))];
  if (productIds.length === 0) return own;
  const r = await restaurant();
  if (!featureEnabled(r?.settings, 'contracts')) return own;
  const days = lines.map((l) => localDateKey(l.receivedAt, r?.timezone ?? 'Asia/Jerusalem'));
  const [first, last] = [days.reduce((a, b) => (b < a ? b : a)), days.reduce((a, b) => (b > a ? b : a))];
  const byKey = indexContracts(await loadContractsInForce(db, restaurantId, [...new Set(lines.map((l) => l.supplierId))], productIds, first, last));
  return lines.map((l, i) => (l.productId ? ceilingOn(byKey.get(`${l.supplierId}:${l.productId}`) ?? [], days[i]!, l.unit, l.price) : null) ?? l.price);
}
