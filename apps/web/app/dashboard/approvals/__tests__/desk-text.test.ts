import { describe, expect, it } from 'vitest';
import { createTranslator, stripIsolates } from '@/lib/i18n/translate';
import { approvals } from '@/lib/i18n/messages/approvals';
import { formatIls } from '@/lib/money';
import { countWords } from '@/lib/copy/words';
import { costOf, type CostForm } from '../desk-facts';
import {
  announceDecided,
  announceDecidedNoNext,
  announceNoneMine,
  basisText,
  batchToastText,
  costText,
  decisionAmount,
  headLines,
  ilsText,
  itemName,
  hintText,
  keysAllowed,
  keysAskingSrText,
  keysSrText,
  mayDecideCount,
  qtyText,
  rowKind,
  rowSub,
  rowTitle,
  sentenceCase,
  toastText,
  unitText,
} from '../desk-text';
import type { QueueItem, QueueSummary } from '../desk-types';
import { amountText, countInvoicesText, openAmountText } from '@/lib/invoices/words';

/**
 * DS3-04 spec §2.8 / §7.1 (S3): the desk's strings from facts. Every ₪ is formatIls with the viewer's locale and two
 * decimals (R3), every amount carries its basis (R7), the figure a decision names is one figure (P6, R5).
 */

const he = createTranslator('he', approvals);
const en = createTranslator('en', approvals);
/** The text a reader sees, minus the bidi marks (FSI/PDI isolates, LRM/RLM). */
const plain = (s: string) => stripIsolates(s).replace(/[‎‏]/g, '');
const ilsHe = (v: number) => formatIls(v, { locale: 'he', maximumFractionDigits: 2 });

const BASE: QueueItem = {
  id: 'r-1',
  type: 'PRICE_HIGHER',
  severity: 'warn',
  resolutionStatus: 'open',
  requiredRole: 'owner',
  deltaAmount: '104.80',
  expectedValue: '522.6000',
  actualValue: '575.0000',
  toleranceUsed: 'price: ±2% or ₪5',
  ruleName: null,
  ruleId: null,
  productName: 'בירה מהחבית',
  productNameEn: 'Draught beer',
  supplierName: 'משקאות שטיינברג',
  supplierNameEn: 'Steinberg Drinks',
  invoiceNumber: 'ST-24108',
  invoiceDueDate: null,
  invoiceStatus: 'matched',
  invoiceDate: null,
  hasScan: false,
  message: null,
  createdAt: new Date('2026-10-20T08:00:00.000Z'),
  matchRunId: 'mr-1',
  invoiceId: 'inv-1',
  invoiceLineId: 'line-1',
  lineDescription: null,
  lineDescriptionEn: null,
  qtyBilled: '2.000',
  billedUnit: 'חבית',
  unitPriceBilled: '575.0000',
  lineTotal: '1150.00',
  qtyOrdered: '2.000',
  orderedUnit: 'חבית',
  unitPriceExpected: '522.6000',
  qtyReceived: null,
  poId: 'po-1',
  poRef: null,
  poDate: null,
  claimable: true,
  claimAgorot: 10480,
  claimed: false,
  pageQuestion: false,
  canAct: true,
  waitingOn: 'owner',
  // INV-00's row facts (#397, merged into this branch): why it is with its role, its pass-on, the role it reads as,
  // since when it waits there, and the VAT basis of its claim.
  reason: { ruleId: null, kind: 'other', blockPricePercent: null, bandAgorot: null },
  passedOn: null,
  routing: 'owner',
  shared: false,
  since: new Date('2026-10-20T08:00:00.000Z'),
  claimBasis: 'excl',
};
const row = (o: Partial<QueueItem>): QueueItem => ({ ...BASE, ...o });
/** An invoice-level gap: no product, no line. */
const invoiceLevel = (o: Partial<QueueItem>): QueueItem =>
  row({ productName: null, productNameEn: null, lineDescription: null, lineDescriptionEn: null, invoiceLineId: null, ...o });

describe('ilsText (R3): two decimals, the viewer locale', () => {
  it('he: formatIls(…, 2 dp) — 104.80, never "105"', () => {
    expect(ilsText('he', 10480)).toBe(formatIls(104.8, { locale: 'he', maximumFractionDigits: 2 }));
    expect(ilsText('he', 10480)).toContain('104.80');
    expect(ilsText('he', 10480n)).toBe(ilsText('he', 10480));
  });
  it('en: ₪ first', () => {
    expect(ilsText('en', 10480n)).toBe('₪104.80');
    expect(ilsText('en', 0)).toBe('₪0.00');
  });
});

describe('basisText (R7)', () => {
  it('the three bases, he and en', () => {
    expect(basisText(he, 'excl')).toBe('לפני מע״מ');
    expect(basisText(he, 'incl')).toBe('כולל מע״מ');
    expect(basisText(he, 'vat')).toBe('סכום המע״מ עצמו');
    expect(basisText(en, 'excl')).toBe('before VAT');
    expect(basisText(en, 'incl')).toBe('incl. VAT');
    expect(basisText(en, 'vat')).toBe('the VAT itself');
  });
});

describe('INV-04 slice 5 · headLines: what is with the viewer, then the open invoices (SPEC §5.2)', () => {
  type Entry = QueueSummary['byRouting'][number];
  const entry = (role: Entry['role'], count: number, excl: number, incl = 0, mine = false): Entry => ({
    role,
    count,
    unroutedCount: 0,
    openAgorot: { excl, incl, vat: 0 },
    mine,
    canAct: true,
    actCount: count,
  });
  const NO_INVOICES = { count: 0, totalInclVatAgorot: 0 };
  const amountHe = (excl: number, incl = 0) => stripIsolates(openAmountText({ excl, incl, vat: 0 }, 'he')!);

  it('the owner with three gaps of their own: the count, "אצלכם", every basis of their ₪; then the invoices', () => {
    const s = { byRouting: [entry('owner', 3, 14350, 118000, true), entry('manager', 2, 2500)], invoices: { count: 2, totalInclVatAgorot: 236000 } };
    const lines = headLines(he, 'he', s);
    expect(stripIsolates(lines.mine)).toBe(`3 פערים אצלכם, ${amountHe(14350, 118000)}.`);
    expect(stripIsolates(lines.invoices!)).toBe(`2 חשבוניות עם פער פתוח, ${stripIsolates(amountText(236000, 'incl', 'he'))}.`);
    const e = headLines(en, 'en', s);
    expect(stripIsolates(e.mine)).toBe(`3 gaps with you, ${stripIsolates(openAmountText({ excl: 14350, incl: 118000, vat: 0 }, 'en')!)}.`);
    expect(stripIsolates(e.invoices!)).toMatch(/ with an open gap, .+\.$/);
  });
  it('one gap reads "פער אחד אצלכם" (no {n}); no ₪ reads "{gaps} אצלכם."', () => {
    expect(stripIsolates(headLines(he, 'he', { byRouting: [entry('owner', 1, 3870, 0, true)], invoices: NO_INVOICES }).mine)).toBe(
      `פער אחד אצלכם, ${amountHe(3870)}.`,
    );
    const noSum = headLines(he, 'he', { byRouting: [entry('owner', 2, 0, 0, true)], invoices: NO_INVOICES });
    expect(stripIsolates(noSum.mine)).toBe('2 פערים אצלכם.');
    expect(headLines(en, 'en', { byRouting: [entry('owner', 2, 0, 0, true)], invoices: NO_INVOICES }).mine).toBe('2 gaps with you.');
  });
  it('the manager and the bookkeeper read their own routing, never the others\' ₪', () => {
    const s = { byRouting: [entry('owner', 4, 99900), entry('manager', 2, 2500, 0, true), entry('bookkeeper', 1, 0, 118000)], invoices: NO_INVOICES };
    expect(stripIsolates(headLines(he, 'he', s).mine)).toBe(`2 פערים אצלכם, ${amountHe(2500)}.`);
    const b = { byRouting: [entry('owner', 4, 99900), entry('bookkeeper', 1, 0, 118000, true)], invoices: NO_INVOICES };
    expect(stripIsolates(headLines(he, 'he', b).mine)).toBe(`פער אחד אצלכם, ${amountHe(0, 118000)}.`);
  });
  it('nothing with the viewer while gaps are open elsewhere: "אין פער שמחכה לכם."; nothing open: "אין פערים פתוחים."', () => {
    expect(headLines(he, 'he', { byRouting: [entry('owner', 4, 99900)], invoices: { count: 1, totalInclVatAgorot: 118000 } }).mine).toBe(
      'אין פער שמחכה לכם.',
    );
    expect(headLines(en, 'en', { byRouting: [entry('owner', 4, 99900)], invoices: NO_INVOICES }).mine).toBe('No gap is waiting for you.');
    expect(headLines(he, 'he', { byRouting: [], invoices: NO_INVOICES })).toEqual({ mine: 'אין פערים פתוחים.', invoices: null });
    expect(headLines(en, 'en', { byRouting: [], invoices: NO_INVOICES }).mine).toBe('No open gaps.');
  });
  it('line 2: absent with no open invoice; one invoice in the singular', () => {
    expect(headLines(he, 'he', { byRouting: [entry('owner', 1, 3870, 0, true)], invoices: NO_INVOICES }).invoices).toBeNull();
    const one = headLines(he, 'he', { byRouting: [entry('owner', 1, 3870, 0, true)], invoices: { count: 1, totalInclVatAgorot: 118000 } });
    expect(stripIsolates(one.invoices!)).toBe(`${countInvoicesText(1, 'he')} עם פער פתוח, ${stripIsolates(amountText(118000, 'incl', 'he'))}.`);
  });
  it('sentenceCase: an English phrase written for "because" starts a line upper-case', () => {
    expect(sentenceCase('billing for more than was received blocks payment')).toBe('Billing for more than was received blocks payment');
    expect(sentenceCase('')).toBe('');
  });
});

describe('costText: the reasons row cost line, every form', () => {
  const SUPPLIER_3 = 'ירקות השרון הטובים';
  const COST: Record<CostForm, ReturnType<typeof costOf>> = {
    priceOrder: { form: 'priceOrder', amountAgorot: 10480n },
    priceContract: { form: 'priceContract', amountAgorot: 15000n },
    priceP90: { form: 'priceP90', amountAgorot: 10000n },
    qtyNotReceived: { form: 'qtyNotReceived', amountAgorot: 3870n, qty4: 30000n, unit: 'ק״ג' },
    qtyOverOrder: { form: 'qtyOverOrder', amountAgorot: 2000n, qty4: 20000n, unit: 'ק״ג' },
    qtyShort: { form: 'qtyShort', amountAgorot: 1200n, qty4: 10000n, unit: 'יח׳' },
    unordered: { form: 'unordered', amountAgorot: 9800n },
    arrival: { form: 'arrival', amountAgorot: 480_000n },
    duplicate: { form: 'duplicate', amountAgorot: 118000n },
    vat: { form: 'vat', amountAgorot: 170n },
    vatBelow: { form: 'vatBelow', amountAgorot: 170n },
    total: { form: 'total', amountAgorot: 500n },
    totalBelow: { form: 'totalBelow', amountAgorot: 500n },
    other: { form: 'other', amountAgorot: 1000n },
  };
  const FORMS = Object.keys(COST) as CostForm[];
  const NO_SUPPLIER = new Set<CostForm>(['vatBelow', 'totalBelow']);

  it('he and en: the amount at 2 dp in the locale, no placeholder left, the supplier named', () => {
    for (const form of FORMS) {
      const cost = COST[form];
      const h = costText(he, 'he', cost, SUPPLIER_3);
      const e = costText(en, 'en', cost, 'Sharon Fresh Farms');
      expect(h, form).toContain(ilsText('he', cost.amountAgorot));
      expect(e, form).toContain(ilsText('en', cost.amountAgorot));
      expect(h, form).not.toMatch(/[{}]/);
      expect(e, form).not.toMatch(/[{}]/);
      if (!NO_SUPPLIER.has(form)) {
        expect(h, form).toContain(`ל${SUPPLIER_3}`);
        expect(e, form).toContain('Sharon Fresh Farms');
      }
    }
  });
  it('the basis sits beside the amount (R7): before VAT, incl. VAT, of VAT', () => {
    expect(costText(he, 'he', COST.priceOrder, 'ספק א')).toContain('לפני מע״מ מעל המחיר שבהזמנה');
    expect(costText(he, 'he', COST.duplicate, 'ספק א')).toContain('כולל מע״מ על העותק');
    expect(costText(he, 'he', COST.vat, 'ספק א')).toContain('של מע״מ מעל השיעור');
    expect(costText(en, 'en', COST.qtyNotReceived, 'Acme')).toContain('before VAT for 3 kg that did not arrive');
  });
  it('the demo 5b line, exactly', () => {
    expect(plain(costText(he, 'he', COST.qtyNotReceived, 'ירקות השרון'))).toBe(
      `תשלמו לירקות השרון ${plain(ilsHe(38.7))} לפני מע״מ על 3 ק״ג שלא התקבלו.`,
    );
  });
  it('a lower printed figure is never "מעל" (R4)', () => {
    const below = costText(he, 'he', COST.vatBelow, 'ספק א');
    expect(below).toContain('נמוך מהשיעור');
    expect(below).not.toContain('מעל');
    const total = costText(he, 'he', COST.totalBelow, 'ספק א');
    expect(total).toContain('נמוך מסכום השורות');
    expect(total).not.toContain('מעל');
  });
  it('no supplier → the fallback ("ספק" / "the supplier")', () => {
    expect(plain(costText(he, 'he', COST.priceOrder, null))).toBe(`תשלמו לספק ${plain(ilsHe(104.8))} לפני מע״מ מעל המחיר שבהזמנה.`);
    expect(costText(en, 'en', COST.priceOrder, '  ')).toBe('You will pay the supplier ₪104.80 before VAT above the order price.');
  });
  it('he: ≤ 12 rendered words per form with a three-word supplier', () => {
    for (const form of FORMS) {
      const words = countWords(plain(costText(he, 'he', COST[form], SUPPLIER_3)));
      expect(words, form).toBeLessThanOrEqual(12);
    }
  });
});

describe('INV-04 slice 10 · hintText: what is left for the viewer after this gap (SPEC §5.3)', () => {
  const routing = (role: 'owner' | 'manager' | 'bookkeeper', count: number, canAct: boolean) => ({
    role,
    count,
    unroutedCount: 0,
    openAgorot: { excl: 0, incl: 0, vat: 0 },
    mine: false,
    canAct,
    actCount: canAct ? count : 0,
  });
  const own = { routing: 'owner' as const, canAct: true };

  it('the server\'s count over the routings the viewer may decide, less this gap: never the loaded rows', () => {
    const owner = { byRouting: [routing('owner', 3, true), routing('manager', 2, true)] };
    expect(plain(hintText(he, owner, own, 'owner'))).toBe('אחריו נשארים עוד 4 פערים');
    const manager = { byRouting: [routing('manager', 2, true), routing('owner', 3, false)] };
    expect(plain(hintText(he, manager, { routing: 'manager', canAct: true }, 'manager'))).toBe('אחריו נשאר עוד פער אחד');
    expect(mayDecideCount(manager)).toBe(2);
    // Management may release one of the owner's three gaps (an arrival under the limit): it counts, the two others do not.
    const withArrival = { byRouting: [routing('manager', 2, true), { ...routing('owner', 3, false), actCount: 1 }] };
    expect(mayDecideCount(withArrival)).toBe(3);
  });

  it('nothing left: "הפער האחרון שמחכה לכם" on the viewer\'s own gap, else "הפער האחרון שנשאר פתוח"; never "זה הפער האחרון"', () => {
    const last = { byRouting: [routing('owner', 1, true), routing('bookkeeper', 4, false)] };
    expect(plain(hintText(he, last, own, 'owner'))).toBe('הפער האחרון שמחכה לכם');
    const ownersLast = { byRouting: [routing('manager', 1, true)] };
    expect(plain(hintText(he, ownersLast, { routing: 'manager', canAct: true }, 'owner'))).toBe('הפער האחרון שנשאר פתוח');
    expect(plain(hintText(he, last, own, 'owner'))).not.toContain('זה הפער האחרון');
    expect(hintText(en, { byRouting: [routing('owner', 3, true)] }, own, 'owner')).toBe('After it, 2 more gaps are left');
    expect(hintText(en, last, own, 'owner')).toBe('The last gap waiting for you');
  });

  it('"waiting for you" follows the group the desk draws the gap in: an unrouted gap is the manager\'s own', () => {
    // No routed role: `waitingOn` 'unrouted', `routing` 'manager' (INV-00's gapRoleOf) — the manager's own group.
    const last = { byRouting: [routing('manager', 1, true)] };
    expect(plain(hintText(he, last, { routing: 'manager', canAct: true }, 'manager'))).toBe('הפער האחרון שמחכה לכם');
    expect(plain(hintText(he, last, { routing: 'manager', canAct: true }, 'owner'))).toBe('הפער האחרון שנשאר פתוח');
  });
});

describe('decisionAmount (P6, R5): the figure the button, the toast and the announcer name', () => {
  it('claim → claimAgorot with the row basis; delta → |Δ|', () => {
    const capped = row({ claimAgorot: 11800, deltaAmount: '150.00' });
    expect(decisionAmount(capped, 'claim')).toEqual({ agorot: 11800n, basis: 'excl' });
    expect(decisionAmount(capped, 'delta')).toEqual({ agorot: 15000n, basis: 'excl' });
    expect(decisionAmount(row({ deltaAmount: '-104.80' }), 'delta')).toEqual({ agorot: 10480n, basis: 'excl' });
    expect(decisionAmount(invoiceLevel({ type: 'DUPLICATE_INVOICE', deltaAmount: '1180.00' }), 'delta')).toEqual({
      agorot: 118000n,
      basis: 'incl',
    });
    expect(decisionAmount(invoiceLevel({ type: 'VAT_MISMATCH', claimAgorot: 170, deltaAmount: '1.70' }), 'claim')).toEqual({
      agorot: 170n,
      basis: 'vat',
    });
  });
  it('null for a ₪0 claim and for Δ 0', () => {
    expect(decisionAmount(row({ claimAgorot: 0 }), 'claim')).toBeNull();
    expect(decisionAmount(row({ deltaAmount: '0.00' }), 'delta')).toBeNull();
    expect(decisionAmount(row({ deltaAmount: null }), 'delta')).toBeNull();
  });
});

describe('toastText / batchToastText', () => {
  it('with an amount: "{verb} · {amount} {basis}", ≤ 8 words', () => {
    const text = toastText(he, 'he', he('decision.approved'), { agorot: 3870n, basis: 'excl' });
    expect(plain(text)).toBe(`נוסף לבקשת הזיכוי · ${plain(ilsHe(38.7))} לפני מע״מ`);
    expect(countWords(plain(text))).toBeLessThanOrEqual(8);
    const held = toastText(he, 'he', he('decision.duplicateHeld'), { agorot: 118000n, basis: 'incl' });
    expect(plain(held)).toBe(`העותק מוחזק · לא ישולם · ${plain(ilsHe(1180))} כולל מע״מ`);
    expect(countWords(plain(held))).toBeLessThanOrEqual(8);
    expect(toastText(en, 'en', en('decision.approved'), { agorot: 3870n, basis: 'excl' })).toBe(
      `${en('decision.approved')} · ₪38.70 before VAT`,
    );
  });
  it('null → the verb alone (a ₪0 claim prints no amount, R5)', () => {
    expect(toastText(he, 'he', he('decision.approved'), null)).toBe('נוסף לבקשת הזיכוי');
  });
  it('bulk: the count as a plural and the Σ before VAT', () => {
    expect(plain(batchToastText(he, 'he', 2, 4500))).toBe(`אושרו 2 פערים · ${plain(ilsHe(45))} לפני מע״מ`);
    expect(plain(batchToastText(he, 'he', 1, 3000))).toBe(`אושר פער אחד · ${plain(ilsHe(30))} לפני מע״מ`);
    expect(batchToastText(en, 'en', 2, 4500)).toBe('2 gaps approved · ₪45.00 before VAT');
  });
});

describe('announceDecided (§5.12)', () => {
  const next = row({ id: 'r-2', type: 'QTY_OVER', productName: 'עגבניות שרי', productNameEn: 'Cherry tomatoes' });
  it('with a next gap: the count as an ICU plural, then "הבא:" (P8)', () => {
    const one = announceDecided(he, 'he', he('decision.approved'), BASE, { agorot: 10480n, basis: 'excl' }, next, 1, false);
    expect(plain(one)).toContain('נוסף לבקשת הזיכוי · בירה מהחבית · 104.80');
    expect(one).toContain('לפני מע״מ');
    expect(one).toContain('נותר פער אחד');
    expect(one).toContain('הבא: חיוב על יותר ממה שהתקבל, עגבניות שרי');
    const three = announceDecided(he, 'he', he('decision.approved'), BASE, { agorot: 10480n, basis: 'excl' }, next, 3, false);
    expect(three).toContain('נותרו 3 פערים');
  });
  it('the last gap: "אין עוד פערים"', () => {
    const last = announceDecided(he, 'he', he('decision.rejected'), BASE, { agorot: 10480n, basis: 'excl' }, null, 0, false);
    expect(plain(last)).toBe(`שולם כפי שחויב · בירה מהחבית · ${plain(ilsHe(104.8))} לפני מע״מ. אין עוד פערים`);
  });
  it('the undo key follows only while single keys are on (R15)', () => {
    const on = announceDecided(he, 'he', he('decision.approved'), BASE, null, next, 2, true);
    expect(on.endsWith(' לביטול ההחלטה: Z')).toBe(true);
    const off = announceDecided(he, 'he', he('decision.approved'), BASE, null, next, 2, false);
    expect(off).not.toContain('Z');
  });
  it('a claim of 10480 agorot is "104.80" (he, never "105") and "₪104.80" (en), with its basis (R3, R7d)', () => {
    const amount = decisionAmount(BASE, 'claim');
    const h = plain(announceDecided(he, 'he', he('decision.approved'), BASE, amount, next, 3, false));
    expect(h).toContain('104.80');
    expect(h).not.toMatch(/\b105\b/);
    expect(h).toContain('לפני מע״מ');
    const e = announceDecided(en, 'en', en('decision.approved'), BASE, amount, next, 3, false);
    expect(e).toContain('₪104.80 before VAT');
    expect(e).toContain('Draught beer');
    expect(e).toContain('3 gaps left');
  });
  it('no amount (a ₪0 claim): the title alone', () => {
    const text = announceDecided(he, 'he', he('decision.approved'), BASE, null, null, 0, false);
    expect(text).toBe('נוסף לבקשת הזיכוי · בירה מהחבית. אין עוד פערים');
  });
});

describe('INV-04 slice 4: "החלטתם במקום …" ends the toast and the announcer\'s first sentence', () => {
  const manager = he('desk.toast.inPlace', {
    done: toastText(he, 'he', he('decision.approved'), { agorot: 3870n, basis: 'excl' }),
    inPlace: 'החלטתם במקום הניהול',
  });
  it('the toast: "{done}, {inPlace}"; the manager\'s ending keeps it within 8 words, bookkeeping\'s goes past (named)', () => {
    expect(plain(manager)).toBe(`נוסף לבקשת הזיכוי · ${plain(ilsHe(38.7))} לפני מע״מ, החלטתם במקום הניהול`);
    expect(countWords(plain(manager))).toBeLessThanOrEqual(8);
    const books = he('desk.toast.inPlace', {
      done: toastText(he, 'he', he('decision.approved'), { agorot: 3870n, basis: 'excl' }),
      inPlace: 'החלטתם במקום הנהלת החשבונות',
    });
    // An owner decision (KNOWN-ISSUES 271-275): the bookkeeping's ending is one word longer than the budget.
    expect(countWords(plain(books))).toBe(9);
    expect(en('desk.toast.inPlace', { done: 'Added to the credit request', inPlace: 'you decided in place of management' })).toBe(
      'Added to the credit request, you decided in place of management',
    );
  });
  it('the announcer: the first sentence ends with it, then the count, the next gap and the Z hint', () => {
    const next = row({ id: 'r-2', type: 'QTY_OVER', productName: 'עגבניות שרי' });
    const said = plain(announceDecided(he, 'he', he('decision.approved'), BASE, { agorot: 10480n, basis: 'excl' }, next, 2, true, 'החלטתם במקום הניהול'));
    expect(said).toContain(`נוסף לבקשת הזיכוי · בירה מהחבית · ${plain(ilsHe(104.8))} לפני מע״מ, החלטתם במקום הניהול. נותרו 2 פערים`);
    expect(said.endsWith('לביטול ההחלטה: Z')).toBe(true);
    const noNext = plain(announceDecidedNoNext(he, 'he', he('decision.approved'), BASE, null, false, 'החלטתם במקום הניהול'));
    expect(noNext).toBe('נוסף לבקשת הזיכוי · בירה מהחבית, החלטתם במקום הניהול');
    // No ending: the sentence as before.
    expect(plain(announceDecided(he, 'he', he('decision.approved'), BASE, null, null, 0, false))).toBe('נוסף לבקשת הזיכוי · בירה מהחבית. אין עוד פערים');
  });
});

describe('INV-04: announceNoneMine — nothing more for the viewer while the others\' gaps stay open', () => {
  it('"{verb} · {what}. אין פער שמחכה לכם", never "אין עוד פערים"; the ending and the undo key as elsewhere', () => {
    const said = plain(announceNoneMine(he, 'he', he('decision.approved'), BASE, { agorot: 10480n, basis: 'excl' }, true));
    expect(said).toBe(`נוסף לבקשת הזיכוי · בירה מהחבית · ${plain(ilsHe(104.8))} לפני מע״מ. אין פער שמחכה לכם לביטול ההחלטה: Z`);
    expect(said).not.toContain('אין עוד פערים');
    expect(plain(announceNoneMine(he, 'he', he('decision.approved'), BASE, null, false, 'החלטתם במקום הניהול'))).toBe(
      'נוסף לבקשת הזיכוי · בירה מהחבית, החלטתם במקום הניהול. אין פער שמחכה לכם',
    );
    expect(announceNoneMine(en, 'en', en('decision.approved'), BASE, null, false)).toContain('No gap is waiting for you');
  });
});

describe('announceDecidedNoNext: the next page did not load, so the queue is not called empty', () => {
  it('"{verb} · {what}": the title and the amount with its basis, no count, never "אין עוד פערים"', () => {
    const text = announceDecidedNoNext(he, 'he', he('decision.approved'), BASE, { agorot: 10480n, basis: 'excl' }, false);
    expect(plain(text)).toBe(`נוסף לבקשת הזיכוי · בירה מהחבית · ${plain(ilsHe(104.8))} לפני מע״מ`);
    expect(text).not.toContain('אין עוד פערים');
    expect(text).not.toContain('נותר');
    expect(announceDecidedNoNext(en, 'en', en('decision.approved'), BASE, { agorot: 10480n, basis: 'excl' }, false)).toBe(
      `${en('decision.approved')} · Draught beer · ₪104.80 before VAT`,
    );
  });
  it('no amount: the verb and the title; the undo key follows only while single keys are on (R15)', () => {
    expect(announceDecidedNoNext(he, 'he', he('decision.approved'), BASE, null, false)).toBe('נוסף לבקשת הזיכוי · בירה מהחבית');
    const on = announceDecidedNoNext(he, 'he', he('decision.approved'), BASE, null, true);
    expect(on).toBe(`נוסף לבקשת הזיכוי · בירה מהחבית ${he('desk.sr.undoKey')}`);
  });
  it('the same "what" as announceDecided', () => {
    const amount = { agorot: 10480n, basis: 'excl' as const };
    const full = announceDecided(he, 'he', he('decision.approved'), BASE, amount, null, 0, false);
    const only = announceDecidedNoNext(he, 'he', he('decision.approved'), BASE, amount, false);
    expect(full.startsWith(`${only}.`)).toBe(true);
  });
});

describe('row names and sub-lines', () => {
  it('itemName: the product, else the line text; English when it exists', () => {
    expect(itemName('he', BASE)).toBe('בירה מהחבית');
    expect(itemName('en', BASE)).toBe('Draught beer');
    expect(itemName('he', row({ productName: null, lineDescription: 'שורה חופשית' }))).toBe('שורה חופשית');
    expect(itemName('he', invoiceLevel({}))).toBe('');
  });
  it('rowTitle: the item, else the type label', () => {
    expect(rowTitle(he, 'he', BASE)).toBe('בירה מהחבית');
    expect(rowTitle(he, 'he', invoiceLevel({ type: 'TOTAL_MISMATCH' }))).toBe('סה״כ לא תואם לשורות');
  });
  // Drawn by `RowSub` (evidence-render.test.ts has the words of the line).
  it('rowSub: the supplier and the number of every row; the basis of an invoice-level row that is not before VAT (R7a)', () => {
    const line = { basis: null, supplier: 'משקאות שטיינברג', number: 'ST-24108' };
    expect(rowSub(he, 'he', BASE)).toEqual(line);
    expect(rowSub(he, 'he', invoiceLevel({ type: 'TOTAL_MISMATCH' }))).toEqual(line);
    expect(rowSub(he, 'he', invoiceLevel({ type: 'DUPLICATE_INVOICE' }))).toEqual({ ...line, basis: 'incl' });
    expect(rowSub(he, 'he', invoiceLevel({ type: 'VAT_MISMATCH' }))).toEqual({ ...line, basis: 'vat' });
    expect(rowSub(en, 'en', BASE)).toEqual({ ...line, supplier: 'Steinberg Drinks' });
  });
  it('rowSub: no supplier → the fallback; an empty number → none', () => {
    expect(rowSub(he, 'he', row({ supplierName: null, supplierNameEn: null })).supplier).toBe('ספק');
    for (const none of [null, '', '  ']) expect(rowSub(he, 'he', row({ invoiceNumber: none })).number).toBeNull();
  });
  it('rowKind: the kind is said once: not when the title or the reason says it, always when nothing else does', () => {
    const reason = (kind: QueueItem['reason']['kind']) => ({ reason: { ruleId: 'r', kind, blockPricePercent: null, bandAgorot: null } });
    const kind = 'מחיר גבוה מהמצופה';
    // No phrase yet for its rule (or a decided row, which prints none).
    expect(rowKind(he, 'he', row(reason('large')), null)).toBe(kind);
    expect(rowKind(he, 'he', row(reason('billed_over_received')), null)).toBe(kind);
    // The phrase names the gap itself.
    expect(rowKind(he, 'he', row(reason('billed_over_received')), 'x')).toBeNull();
    expect(rowKind(he, 'he', row(reason('price_rise')), 'x')).toBeNull();
    // A band of amounts, and any gap that was passed on: the phrase says nothing about the gap.
    expect(rowKind(he, 'he', row(reason('medium')), 'x')).toBe(kind);
    const passedOn = { byRole: 'manager', at: new Date(0), waitedDays: 2, carried: false } as unknown as QueueItem['passedOn'];
    expect(rowKind(he, 'he', row({ ...reason('price_rise'), passedOn }), 'x')).toBe(kind);
    // An invoice-level row has its kind as the title.
    expect(rowKind(he, 'he', invoiceLevel({ type: 'TOTAL_MISMATCH' }), null)).toBeNull();
  });
});

describe('units and quantities', () => {
  it('unitText: he as written, en translated when known', () => {
    expect(unitText('he', 'ק״ג')).toBe('ק״ג');
    expect(unitText('en', 'ק״ג')).toBe('kg');
    expect(unitText('en', 'יחידה מוזרה')).toBe('יחידה מוזרה');
    expect(unitText('he', null)).toBe('');
  });
  it('qtyText: up to 3 decimals and the unit; no trailing space without one', () => {
    expect(qtyText('he', 30000n, 'ק״ג')).toBe('3 ק״ג');
    expect(qtyText('he', 95000n, 'ק״ג')).toBe('9.5 ק״ג');
    expect(qtyText('en', 12340n, 'ק״ג')).toBe('1.234 kg');
    expect(qtyText('he', 20000n, null)).toBe('2');
  });
});

describe('INV-04 slice 10 · keysAllowed and keysSrText: only what the current row allows (SPEC §5.2)', () => {
  const gap = (o: Partial<QueueItem>) => ({ ...BASE, ...o }) as QueueItem;
  const undo = { text: 'x', sentAt: 1, capAt: 13_000, instant: true, failed: false, busy: false, ids: ['x'], bulk: false };
  const c = (current: QueueItem | null, o: { state?: 'open' | 'done' | 'elsewhere'; undo?: typeof undo | null } = {}) => ({
    current,
    currentState: current ? (o.state ?? 'open') : null,
    undo: o.undo ?? null,
  });

  it('the owner on a claim gap: 1 and 2; never 3; Z only while an undo is live, never after it failed', () => {
    const own = gap({ requiredRole: 'owner', waitingOn: 'owner', canAct: true });
    expect(keysAllowed(c(own), 'owner')).toEqual({ decide: 'claimPay', escalate: false, undo: false });
    expect(keysAllowed(c(own, { undo }), 'owner').undo).toBe(true);
    expect(keysAllowed(c(own, { undo: { ...undo, failed: true } }), 'owner').undo).toBe(false);
  });

  it('the manager: 3 on its own gap (where canEscalate allows it), nothing to decide on the owner\'s; a page question stops 1 and 2, not 3', () => {
    const mine = gap({ requiredRole: 'manager', waitingOn: 'manager', canAct: true });
    expect(keysAllowed(c(mine), 'manager')).toEqual({ decide: 'claimPay', escalate: true, undo: false });
    const owners = gap({ requiredRole: 'owner', waitingOn: 'owner', canAct: false });
    expect(keysAllowed(c(owners), 'manager')).toEqual({ decide: null, escalate: false, undo: false });
    const held = gap({ requiredRole: 'manager', waitingOn: 'manager', canAct: true, pageQuestion: true, invoiceId: 'inv' });
    expect(keysAllowed(c(held), 'manager')).toEqual({ decide: null, escalate: true, undo: false });
    expect(keysAllowed(c(null), 'manager')).toEqual({ decide: null, escalate: false, undo: false });
    expect(keysAllowed(c(mine, { state: 'elsewhere' }), 'manager').decide).toBeNull();
  });

  it('the sentence says the same keys, in order', () => {
    expect(plain(keysSrText(he, 'he', { decide: 'claimPay', escalate: true, undo: true }))).toBe(
      'מקשי J ו־K למעבר, 1 לבקשת זיכוי, 2 לתשלום כפי שחויב, 3 להעברה לבעלים, Z לביטול',
    );
    expect(plain(keysSrText(he, 'he', { decide: null, escalate: false, undo: false }))).toBe('מקשי J ו־K למעבר');
    expect(plain(keysSrText(he, 'he', { decide: 'duplicate', escalate: false, undo: false }))).toBe(
      'מקשי J ו־K למעבר, 1 לעצירת התשלום על העותק, 2 לתשלום',
    );
    expect(keysSrText(en, 'en', { decide: 'link', escalate: false, undo: true })).toBe('J and K move, 1 links it to an order, 2 pays as billed, Z undoes');
    // The reasons question open: only Escape acts, in the legend's own words.
    expect(keysAskingSrText(he)).toBe('Esc חזרה בלי להחליט');
    expect(keysAskingSrText(en)).toBe(`Esc ${en('desk.legend.asking')}`);
  });
});
