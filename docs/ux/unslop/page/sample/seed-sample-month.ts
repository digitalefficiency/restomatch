/**
 * The public site's ONE sample month (apps/web/app/(marketing)/_components/sampleMonth.ts) as a real month in the
 * product, so that pictures of real screens show the site's own figures. Local database only; nothing is sent.
 *
 *   purchases 150,000.00 before VAT over 35 checked invoices, 7 more wait for their order
 *   leak 2,250.00 on 13 invoices = 1,530.00 not paid yet (910.00 undecided + 620.00 decided) + 720.00 paid
 *
 * Every gap comes out of the real engine (runMatch + evaluateApproval), every credit request out of the product's
 * own code (syncClaims, transitionClaims, recordCreditNote). The script stops if one total is not the site's.
 *
 * Run after the base seed, with the same day, on the same clock:
 *   DEMO_TODAY=2026-12-30 DATABASE_URL=… pnpm --filter @restomatch/db seed
 *   DEMO_TODAY=2026-12-30 DATABASE_URL=… faketime '2026-12-30 08:00:00' pnpm --filter @restomatch/worker exec tsx scripts/seed-sample-month.ts
 */
import {
  buildRules,
  evaluateApproval,
  recordCreditNote,
  resolveApprovalThresholds,
  syncClaims,
  type ApprovalContext,
} from '@restomatch/api';
import { computeBaselines, computeLeakHero, computeLeakPartition } from '@restomatch/charts';
import {
  and,
  assertSeedTarget,
  createDb,
  DEMO_MAIN_BUSINESS_ID,
  discrepancies,
  eq,
  goodsReceipts,
  grLines,
  invoiceLines,
  invoices,
  matchRuns,
  memberships,
  poLines,
  priceHistory,
  products,
  purchaseOrders,
  restaurants,
  sql,
  suppliers,
  users,
  type UserRole,
} from '@restomatch/db';
import { resolveTolerances, runMatch, type InvoiceLineInput } from '@restomatch/matching';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
assertSeedTarget(url, 'seed-sample-month');
const db = createDb(url);

const TODAY = process.env.DEMO_TODAY?.trim() || '2026-12-30';
const MONTH = TODAY.slice(0, 7);
const DAY = 86_400_000;
/** Israel winter time (UTC+2): the sample month is a winter month. */
const at = (day: number, hhmm: string) => new Date(`${MONTH}-${String(day).padStart(2, '0')}T${hhmm}:00+02:00`);
const r2 = (n: number) => Math.round(n * 100) / 100;
const agorot = (n: number) => Math.round(n * 100);

/** [nameEn, agreed price before VAT, usual quantity] per supplier: the base seed's products, for a 150,000 month. */
const BASKET: Record<string, { supplier: string; prefix: string; time: string; items: [string, number, number][] }> = {
  veg: {
    supplier: 'HaSharon Produce', prefix: 'SH', time: '07:30',
    items: [['Cherry tomatoes', 12.9, 30], ['Cucumbers', 5.9, 30], ['Romaine lettuce', 4.5, 40], ['Parsley', 3, 30], ['Coriander', 3, 20], ['Onions', 3.9, 50], ['Peeled garlic', 28, 5], ['Lemons', 7.9, 20], ['Potatoes', 4.2, 75], ['Red bell peppers', 9.9, 25], ['Eggplants', 5.5, 30]],
  },
  meat: {
    supplier: 'HaKerem Butchery', prefix: 'HK', time: '08:30',
    items: [['Entrecôte (rib-eye)', 132, 24], ['Chicken breast', 38.9, 40], ['Boneless chicken thighs', 44.9, 30], ['Lamb shoulder', 89, 10], ['Ground beef', 59.9, 20], ['Merguez sausages', 64, 8]],
  },
  fish: {
    supplier: 'Mediterranean Fish Co.', prefix: 'MF', time: '09:00',
    items: [['Salmon fillet', 89, 20], ['Whole sea bream', 62, 20], ['Red tuna', 145, 6], ['Calamari', 49, 15]],
  },
  dairy: {
    supplier: 'Galilee Dairies', prefix: 'GD', time: '08:00',
    items: [['Mozzarella', 42, 15], ['Bulgarian cheese', 38, 10], ['Heavy cream 38%', 16.5, 30], ['Butter', 46, 12], ['Milk 3%', 6.4, 60], ['Labneh', 24, 10], ['Eggs L (tray of 30)', 34, 15]],
  },
  drinks: {
    supplier: 'Steinberg Beverages', prefix: 'ST', time: '11:30',
    items: [['Cola Zero 330ml (case of 24)', 62, 15], ['Mineral water 1.5L (6-pack)', 13.5, 30], ['Draft beer keg 30L', 520, 3], ['Cabernet red wine', 48, 36], ['Fresh orange juice', 14, 30]],
  },
  bakery: {
    supplier: "Brenner's Bakery", prefix: 'BR', time: '06:30',
    items: [['Burger buns', 2.4, 300], ['Pita bread', 0.9, 400], ['Sourdough loaf', 16, 20], ['Baguette', 6.5, 40]],
  },
  spices: {
    supplier: 'Fresman Spices & Oils', prefix: 'FS', time: '10:00',
    items: [['Extra virgin olive oil', 34, 10], ['Canola oil', 9.5, 40], ['Raw tahini', 24, 15], ['Coarse sea salt', 6, 10], ['Cracked black pepper', 68, 3], ['Sweet paprika', 42, 3], ['Ground cumin', 48, 2], ['Sumac', 55, 2]],
  },
  dry: {
    supplier: 'Ben-Ami Dry Goods', prefix: 'BA', time: '10:30',
    items: [['Jasmine rice', 9.8, 50], ['Coarse bulgur', 8.5, 20], ['White flour', 4.9, 50], ['White sugar', 5.2, 20], ['Dried chickpeas', 9, 30]],
  },
  disposables: {
    supplier: 'Quick Disposables', prefix: 'QD', time: '12:00',
    items: [['Paper napkins (pack)', 18, 20], ['Take-away boxes (pack of 50)', 39, 15], ['Nitrile gloves (box)', 28, 10]],
  },
};

type Fate = 'open' | 'credited' | 'sent' | 'toSend';
interface Gap {
  nameEn: string;
  fate: Fate;
  ils: number;
  /** ordered (= billed) quantity of this line, when it is not the usual one */
  qty?: number;
  /** billed price, for a price that rose */
  billed?: number;
  /** units that did not arrive but were billed */
  missing?: number;
  /** a line nobody ordered */
  extra?: { qty: number; price: number };
}
interface Delivery { key: string; day: number; paid?: boolean; gap?: Gap; scale?: number; closing?: boolean }

/** The 35 checked deliveries. 13 carry one gap each; their ₪ is asserted one by one. */
const DELIVERIES: Delivery[] = [
  { key: 'veg', day: 1, paid: true },
  { key: 'meat', day: 2, paid: true },
  { key: 'fish', day: 3, paid: true },
  { key: 'dairy', day: 3, paid: true },
  { key: 'veg', day: 4, paid: true, gap: { nameEn: 'Romaine lettuce', qty: 120, missing: 40, ils: 180, fate: 'toSend' } },
  { key: 'meat', day: 6, paid: true, gap: { nameEn: 'Entrecôte (rib-eye)', qty: 30, billed: 142, ils: 300, fate: 'toSend' } },
  { key: 'bakery', day: 6, paid: true },
  { key: 'drinks', day: 7, paid: true },
  { key: 'veg', day: 8, paid: true },
  { key: 'fish', day: 8, paid: true, gap: { nameEn: 'Salmon fillet', qty: 30, billed: 97, ils: 240, fate: 'toSend' } },
  { key: 'spices', day: 9, gap: { nameEn: 'Extra virgin olive oil', qty: 10, billed: 38, ils: 40, fate: 'sent' } },
  { key: 'meat', day: 9, paid: true },
  { key: 'dairy', day: 10, paid: true },
  { key: 'veg', day: 11 },
  { key: 'meat', day: 13 },
  { key: 'fish', day: 13 },
  { key: 'drinks', day: 14 },
  { key: 'dry', day: 15 },
  { key: 'veg', day: 15 },
  { key: 'meat', day: 16, gap: { nameEn: 'Chicken breast', missing: 3, ils: 116.7, fate: 'credited' } },
  { key: 'fish', day: 17, gap: { nameEn: 'Whole sea bream', missing: 1.5, ils: 93, fate: 'credited' } },
  { key: 'dairy', day: 17, gap: { nameEn: 'Mozzarella', qty: 12, billed: 46, ils: 48, fate: 'sent' } },
  { key: 'veg', day: 18, gap: { nameEn: 'Cherry tomatoes', missing: 5, ils: 64.5, fate: 'credited' } },
  { key: 'bakery', day: 20, gap: { nameEn: 'Challah', extra: { qty: 6, price: 12 }, ils: 72, fate: 'sent' } },
  { key: 'meat', day: 20, gap: { nameEn: 'Ground beef', missing: 2, ils: 119.8, fate: 'credited' } },
  { key: 'disposables', day: 21, paid: true },
  { key: 'veg', day: 22 },
  { key: 'fish', day: 22 },
  { key: 'meat', day: 23, closing: true },
  { key: 'dairy', day: 24, gap: { nameEn: 'Heavy cream 38%', missing: 4, ils: 66, fate: 'sent' } },
  { key: 'veg', day: 25 },
  { key: 'fish', day: 27 },
  { key: 'meat', day: 28, gap: { nameEn: 'Entrecôte (rib-eye)', qty: 24, missing: 6.1, ils: 805.2, fate: 'open' } },
  { key: 'drinks', day: 28, gap: { nameEn: 'Draft beer keg 30L', qty: 2, billed: 572.4, ils: 104.8, fate: 'open' } },
  { key: 'veg', day: 29 },
];
/** 7 more invoices that still wait for their order: no match run, in neither the leak nor the purchases. */
const WAITING: { key: string; day: number }[] = [
  { key: 'bakery', day: 22 }, { key: 'bakery', day: 23 }, { key: 'bakery', day: 24 }, { key: 'bakery', day: 25 },
  { key: 'bakery', day: 27 }, { key: 'bakery', day: 28 }, { key: 'disposables', day: 28 },
];

const PURCHASES = 150_000;
/** A quiet swing between deliveries, in whole units. */
const SWING = [1, 1.1, 0.9, 1.05, 0.95, 1];

async function main() {
  if (DELIVERIES.length !== 35 || WAITING.length !== 7) throw new Error(`deliveries ${DELIVERIES.length} + ${WAITING.length}`);
  const [restaurant] = await db.select().from(restaurants).where(eq(restaurants.businessId, DEMO_MAIN_BUSINESS_ID)).limit(1);
  if (!restaurant) throw new Error('run the base seed first');
  const rid = restaurant.id;
  const todayStart = new Date(`${TODAY}T00:00:00+02:00`);

  // Roles, not people's names, and a restaurant that is plainly an example.
  await db.update(restaurants).set({ name: 'מסעדה לדוגמה' }).where(eq(restaurants.id, rid));
  const team = await db
    .select({ id: users.id, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.restaurantId, rid));
  const ROLE_NAME: Partial<Record<UserRole, string>> = { owner: 'בעלים', manager: 'ניהול', receiver: 'קבלת סחורה', bookkeeper: 'הנהלת חשבונות', chef: 'מטבח' };
  for (const m of team) await db.update(users).set({ name: ROLE_NAME[m.role] ?? m.role }).where(eq(users.id, m.id));
  const userOf = (role: UserRole) => team.find((t) => t.role === role)!.id;

  // Only the open orders of today and the coming days stay from the base seed.
  await db.execute(sql`DELETE FROM purchase_orders WHERE restaurant_id = ${rid} AND expected_delivery_at < ${todayStart.toISOString()}::timestamptz`);
  // The delivery that is counted in the picture holds kilograms only, so the English screen reads "9 kg" and never "9 bunch".
  await db.execute(sql`DELETE FROM po_lines l USING purchase_orders p, suppliers s WHERE l.po_id = p.id AND s.id = p.supplier_id AND p.restaurant_id = ${rid}
    AND s.name_en = 'HaSharon Produce' AND p.status = 'sent' AND l.unit NOT IN ('kg', 'ק״ג', 'ק"ג')`);
  await db.execute(sql`UPDATE purchase_orders p SET total_estimated = (SELECT round(sum(l.qty_ordered * l.unit_price_expected), 2) FROM po_lines l WHERE l.po_id = p.id)
    FROM suppliers s WHERE s.id = p.supplier_id AND p.restaurant_id = ${rid} AND s.name_en = 'HaSharon Produce' AND p.status = 'sent'`);
  await db.execute(sql`UPDATE supplier_catalog_items SET list_price = 132.00 WHERE restaurant_id = ${rid} AND product_id = (SELECT id FROM products WHERE restaurant_id = ${rid} AND name_en = ${'Entrecôte (rib-eye)'})`);

  const supplierRows = await db.select().from(suppliers).where(eq(suppliers.restaurantId, rid));
  const productRows = await db.select().from(products).where(eq(products.restaurantId, rid));
  const sup = (en: string) => supplierRows.find((s) => s.nameEn === en)!;
  const prod = (en: string) => {
    const p = productRows.find((x) => x.nameEn === en);
    if (!p) throw new Error(`no product ${en}`);
    return p;
  };
  const tolerances = resolveTolerances(restaurant.settings?.tolerances);
  const rules = buildRules(resolveApprovalThresholds(restaurant.settings?.approvalThresholds));
  const restaurantVat = Number(restaurant.vatRate ?? '0.18');

  interface Line { nameEn: string; agreed: number; ordered: number; received: number; billedQty: number; billedPrice: number; unordered?: boolean }
  const linesOf = (d: Delivery, i: number): Line[] => {
    const lines: Line[] = BASKET[d.key]!.items.map(([nameEn, agreed, usual], j) => {
      const own = d.gap && d.gap.nameEn === nameEn ? d.gap : undefined;
      const ordered = own?.qty ?? Math.max(1, Math.round(usual * SWING[(i + j) % SWING.length]! * (d.scale ?? 1)));
      return { nameEn, agreed, ordered, received: r2(ordered - (own?.missing ?? 0)), billedQty: ordered, billedPrice: own?.billed ?? agreed };
    });
    if (d.gap?.extra) lines.push({ nameEn: d.gap.nameEn, agreed: 0, ordered: 0, received: 0, billedQty: d.gap.extra.qty, billedPrice: d.gap.extra.price, unordered: true });
    return lines;
  };
  const sumAgorot = (ls: Line[]) => ls.reduce((a, l) => a + agorot(l.billedQty * l.billedPrice), 0);
  const plan = DELIVERIES.map((d, i) => ({ d, lines: linesOf(d, i) }));

  // The one delivery that makes the month exactly 150,000.00: whole quantities near the usual ones.
  const closing = plan.find((p) => p.d.closing)!;
  const rest = PURCHASES * 100 - plan.filter((p) => p !== closing).reduce((a, p) => a + sumAgorot(p.lines), 0);
  const ls = closing.lines;
  let found = false;
  search: for (let a = 4; a <= 60; a++) for (let b = 5; b <= 80; b++) for (let c = 5; c <= 60; c++) for (let e = 2; e <= 20; e++) {
    const used = a * agorot(ls[0]!.agreed) + b * agorot(ls[1]!.agreed) + c * agorot(ls[2]!.agreed) + e * agorot(ls[3]!.agreed);
    if (used > rest) break;
    for (let f = 5; f <= 40; f++) {
      const left = rest - used - f * agorot(ls[4]!.agreed);
      if (left < 0) break;
      if (left % agorot(ls[5]!.agreed) === 0) {
        const g = left / agorot(ls[5]!.agreed);
        if (g >= 2 && g <= 20 && Math.abs(a - 24) <= 12) {
          [a, b, c, e, f, g].forEach((q, k) => { ls[k]!.ordered = ls[k]!.received = ls[k]!.billedQty = q; });
          found = true;
          break search;
        }
      }
    }
  }
  if (!found) throw new Error(`no whole quantities make the last ${(rest / 100).toFixed(2)}`);
  console.log(`[sample] the closing delivery is ${(rest / 100).toFixed(2)}: ${ls.map((l) => `${l.nameEn} ${l.billedQty}`).join(', ')}`);

  const seq = new Map<string, number>();
  const nextNumber = (key: string) => {
    const n = (seq.get(key) ?? 24100) + 1;
    seq.set(key, n);
    return `${BASKET[key]!.prefix}-${n}`;
  };
  const known = new Map<string, Set<string>>();
  const fates: { discrepancyId: string; fate: Fate; supplierId: string; ils: number; day: number }[] = [];

  for (const { d, lines } of plan) {
    const b = BASKET[d.key]!;
    const supplier = sup(b.supplier);
    const vat = supplier.vatRate != null ? Number(supplier.vatRate) : restaurantVat;
    const receivedAt = new Date(at(d.day, b.time).getTime() + 20 * 60_000);
    const orderedAt = new Date(receivedAt.getTime() - DAY);
    const ordered = lines.filter((l) => !l.unordered);
    const [po] = await db
      .insert(purchaseOrders)
      .values({
        restaurantId: rid, supplierId: supplier.id, expectedDeliveryAt: at(d.day, b.time), status: 'closed', source: 'manual',
        totalEstimated: r2(ordered.reduce((a, l) => a + l.ordered * l.agreed, 0)).toFixed(2),
        createdBy: userOf('manager'), sentAt: orderedAt, sentChannel: 'whatsapp', createdAt: orderedAt, updatedAt: receivedAt,
      })
      .returning();
    const pol = await db
      .insert(poLines)
      .values(ordered.map((l) => {
        const p = prod(l.nameEn);
        return { poId: po!.id, productId: p.id, rawDescription: p.canonicalName, rawDescriptionEn: p.nameEn, qtyOrdered: String(l.ordered), unit: p.defaultUnit ?? 'יח׳', unitPriceExpected: l.agreed.toFixed(2) };
      }))
      .returning();
    const [gr] = await db
      .insert(goodsReceipts)
      .values({ restaurantId: rid, poId: po!.id, receivedAt, receivedBy: userOf('receiver'), status: 'completed', createdAt: receivedAt, updatedAt: receivedAt })
      .returning();
    const grl = await db
      .insert(grLines)
      .values(pol.map((l, i) => ({ grId: gr!.id, poLineId: l.id, productId: l.productId, qtyReceived: String(ordered[i]!.received), qtyRejected: '0' })))
      .returning();

    const number = nextNumber(d.key);
    const inputs: InvoiceLineInput[] = lines.map((l) => ({
      id: crypto.randomUUID(), productId: prod(l.nameEn).id, qtyBilled: l.billedQty, unit: prod(l.nameEn).defaultUnit ?? 'יח׳',
      unitPriceBilled: l.billedPrice, lineTotal: r2(l.billedQty * l.billedPrice),
    }));
    const excl = sumAgorot(lines) / 100;
    const vatAmount = r2(excl * vat);
    const incl = r2(excl + vatAmount);
    const [inv] = await db
      .insert(invoices)
      .values({
        restaurantId: rid, supplierId: supplier.id, invoiceNumber: number, invoiceDate: receivedAt, dueDate: new Date(receivedAt.getTime() + 30 * DAY),
        totalExclVat: excl.toFixed(2), vatAmount: vatAmount.toFixed(2), totalInclVat: incl.toFixed(2),
        // Above 5,000 before VAT the tax authority's number is needed; the sample restaurant has it.
        allocationNumber: excl >= 5000 && vat > 0 ? String(700_000_000 + d.day * 1_000 + number.length) : null,
        status: d.paid ? 'paid' : 'matched', source: 'photo', ocrConfidence: '0.970', createdBy: userOf('receiver'), createdAt: receivedAt, updatedAt: receivedAt,
      })
      .returning();
    await db.insert(invoiceLines).values(inputs.map((l, i) => {
      const p = prod(lines[i]!.nameEn);
      return { id: l.id, invoiceId: inv!.id, productId: p.id, rawDescription: p.canonicalName, rawDescriptionEn: p.nameEn, qtyBilled: String(l.qtyBilled), unit: l.unit, unitPriceBilled: l.unitPriceBilled.toFixed(2), lineTotal: l.lineTotal.toFixed(2), vatRate: String(vat) };
    }));
    for (const l of inputs) {
      await db.insert(priceHistory).values({ restaurantId: rid, productId: l.productId!, supplierId: supplier.id, observedAt: receivedAt, unitPrice: l.unitPriceBilled.toFixed(2), qty: String(l.qtyBilled), sourceInvoiceId: inv!.id });
    }

    const seen = known.get(supplier.id) ?? new Set<string>();
    const result = runMatch({
      invoice: { invoiceNumber: number, invoiceDate: receivedAt, supplierId: supplier.id, totalExclVat: excl, vatAmount, totalInclVat: incl },
      poLines: pol.map((l) => ({ id: l.id, productId: l.productId, qtyOrdered: Number(l.qtyOrdered), unit: l.unit, unitPriceExpected: Number(l.unitPriceExpected) })),
      grLines: grl.map((g) => ({ id: g.id, poLineId: g.poLineId, productId: g.productId, qtyReceived: Number(g.qtyReceived) })),
      invoiceLines: inputs, vatRate: vat, tolerances, knownInvoiceNumbers: new Set(seen), expectedDeliveryDate: po!.expectedDeliveryAt ?? undefined,
    });
    seen.add(number);
    known.set(supplier.id, seen);
    const found = result.discrepancies.map((x) => `${x.type}/${x.severity} ${x.deltaAmount}`);
    // Goods billed in full that did not all come are two findings: the short delivery (no ₪) and the overcharge.
    const withMoney = result.discrepancies.filter((x) => x.deltaAmount !== 0);
    if (d.gap ? withMoney.length !== 1 || agorot(Math.abs(withMoney[0]!.deltaAmount)) !== agorot(d.gap.ils) : found.length > 0) {
      throw new Error(`${number} (${d.key} ${d.day}): wanted ${d.gap ? d.gap.ils : 'no gap'}, the engine says ${found.join(' | ') || 'nothing'}`);
    }
    const [run] = await db
      .insert(matchRuns)
      .values({ restaurantId: rid, poId: po!.id, grId: gr!.id, invoiceId: inv!.id, runAt: receivedAt, overallStatus: result.status, totalDiscrepancyAmount: result.totalDiscrepancyAmount.toFixed(2) })
      .returning();
    for (const x of result.discrepancies) {
      const ctx: ApprovalContext = {
        discrepancy: { type: x.type, severity: x.severity, deltaAmount: x.deltaAmount },
        matchRun: { totalDiscrepancyAmount: result.totalDiscrepancyAmount, totalInvoiceAmount: incl, poExists: true },
      };
      const decision = evaluateApproval(ctx, rules);
      const auto = decision.action === 'auto_approve';
      const open = d.gap!.fate === 'open' && !auto;
      const [row] = await db
        .insert(discrepancies)
        .values({
          matchRunId: run!.id, restaurantId: rid, type: x.type, severity: x.severity, productId: x.productId, poLineId: x.poLineId ?? null, grLineId: x.grLineId ?? null, invoiceLineId: x.invoiceLineId ?? null,
          expectedValue: x.expected?.toString() ?? null, actualValue: x.actual?.toString() ?? null, deltaAmount: x.deltaAmount.toFixed(2), toleranceUsed: x.toleranceUsed,
          requiresRole: decision.requiredRole, ruleId: decision.ruleId, ruleName: decision.ruleName,
          resolutionStatus: open ? 'open' : 'accepted', resolvedBy: open || auto ? null : userOf('owner'), resolvedAt: open || auto ? null : new Date(receivedAt.getTime() + DAY), createdAt: receivedAt,
        })
        .returning();
      if (open && x.severity === 'block') await db.update(invoices).set({ status: 'disputed' }).where(eq(invoices.id, inv!.id));
      console.log(`[sample] ${number} ${d.key} ${d.day}.${MONTH.slice(5)}: ${x.type} ${x.severity} ${x.deltaAmount.toFixed(2)} → ${d.gap!.fate}, decides: ${decision.requiredRole ?? decision.action}`);
      if (x.deltaAmount !== 0) fates.push({ discrepancyId: row!.id, fate: d.gap!.fate, supplierId: supplier.id, ils: d.gap!.ils, day: d.day });
    }
  }

  for (const [i, w] of WAITING.entries()) {
    const b = BASKET[w.key]!;
    const supplier = sup(b.supplier);
    const receivedAt = new Date(at(w.day, b.time).getTime() + 20 * 60_000);
    const ls2 = b.items.map(([en, price, usual], j) => ({ p: prod(en), qty: Math.max(1, Math.round(usual * 0.5 * SWING[(i + j) % SWING.length]!)), price }));
    const excl = r2(ls2.reduce((a, l) => a + l.qty * l.price, 0));
    const vatAmount = r2(excl * restaurantVat);
    const [inv] = await db
      .insert(invoices)
      .values({ restaurantId: rid, supplierId: supplier.id, invoiceNumber: nextNumber(w.key), invoiceDate: receivedAt, dueDate: new Date(receivedAt.getTime() + 30 * DAY), totalExclVat: excl.toFixed(2), vatAmount: vatAmount.toFixed(2), totalInclVat: r2(excl + vatAmount).toFixed(2), status: 'parsed', source: 'photo', ocrConfidence: '0.960', createdBy: userOf('receiver'), createdAt: receivedAt, updatedAt: receivedAt })
      .returning();
    await db.insert(invoiceLines).values(ls2.map((l) => ({ invoiceId: inv!.id, productId: l.p.id, rawDescription: l.p.canonicalName, rawDescriptionEn: l.p.nameEn, qtyBilled: String(l.qty), unit: l.p.defaultUnit ?? 'יח׳', unitPriceBilled: l.price.toFixed(2), lineTotal: r2(l.qty * l.price).toFixed(2), vatRate: String(restaurantVat) })));
  }

  // ── the credit requests, by the product's own code ──
  await syncClaims(db, rid, userOf('owner'));
  const claimOf = async (discrepancyId: string) => {
    const rows = (await db.execute(sql`SELECT id, amount_agorot FROM recovery_claims WHERE restaurant_id = ${rid} AND discrepancy_id = ${discrepancyId}::uuid`)) as unknown as { id: string; amount_agorot: string }[];
    if (!rows[0]) throw new Error(`no credit request for ${discrepancyId}`);
    return { id: rows[0].id, agorot: Number(rows[0].amount_agorot) };
  };
  for (const f of fates) {
    if (f.fate !== 'sent' && f.fate !== 'credited') continue;
    const c = await claimOf(f.discrepancyId);
    if (c.agorot !== agorot(f.ils)) throw new Error(`credit request ${c.agorot} for ${f.ils}`);
    // Every letter is younger than the week a supplier has to answer: the sample owner has two things to do, not three.
    const sentAt = at(Math.min(Math.max(f.day + 2, 24), 28), '10:00');
    await db.execute(sql`UPDATE recovery_claims SET status = 'letter_sent', letter_sent_at = ${sentAt.toISOString()}::timestamptz WHERE id = ${c.id}::uuid AND restaurant_id = ${rid}`);
    await db.execute(sql`INSERT INTO recovery_events (restaurant_id, claim_id, from_status, to_status, amount_agorot, actor_id) VALUES (${rid}, ${c.id}::uuid, 'claimed', 'letter_sent', ${c.agorot}, ${userOf('owner')}::uuid)`);
    if (f.fate === 'credited') {
      const day = Math.min(Math.max(f.day + 7, 27), 29);
      const out = await recordCreditNote(db, rid, { claimIds: [c.id], supplierId: f.supplierId, number: `CR-${700 + f.day}`, amountAgorot: c.agorot, issuedOn: `${MONTH}-${String(day).padStart(2, '0')}`, actorId: userOf('bookkeeper'), at: at(day, '12:00') });
      if (out.allocatedAgorot !== c.agorot) throw new Error(`credit note took ${out.allocatedAgorot} of ${c.agorot}`);
    }
  }
  await computeBaselines(db, rid, { windowDays: 90 });
  await db.execute(sql`DELETE FROM worker_heartbeats`);
  await db.execute(sql`INSERT INTO worker_heartbeats (worker_id, host, pid, workers, started_at, beat_at) VALUES ('sample', 'sample', 1, 1, ${at(30, '00:00').toISOString()}::timestamptz, ${new Date(`${TODAY}T23:00:00+02:00`).toISOString()}::timestamptz)`);

  // ── the site's own figures, or nothing ──
  const now = new Date(`${TODAY}T10:00:00+02:00`);
  const hero = await computeLeakHero(db, rid, { now });
  const partition = await computeLeakPartition(db, rid, { period: 'this_month', now });
  const want = { leakIls: 2250, spendIls: PURCHASES, caughtBeforePaymentIls: 1530, matchedInvoiceCount: 35, invoicesWithLeak: 13, pendingLinkCount: 7 };
  for (const [k, v] of Object.entries(want)) {
    const got = hero[k as keyof typeof hero];
    console.log(`[sample] ${k}: ${String(got)}${got === v ? '' : `  ✗ wanted ${v}`}`);
    if (got !== v) process.exitCode = 1;
  }
  console.log(`[sample] all invoices ${hero.invoiceCount} · waiting for an order ${hero.pendingLinkIls.toFixed(2)} incl. VAT`);
  console.log('[sample] money states', JSON.stringify(partition, (key, v) => (key === 'rows' ? undefined : v)).slice(0, 900));
  await db.$client.end();
}

main().catch((err) => {
  console.error('[sample] failed', err);
  process.exit(1);
});
