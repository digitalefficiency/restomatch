// DS3-04 §7.1 (S3): the evidence side views as static markup (react-dom/server, as ds3-density.test.ts) — the 12 gap
// types, the decision bar's variants, the reasons row, the documents and the empty panel.
import '@/lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/lib/i18n/client';
import { BILLED_OVER_RECEIVED } from '../desk-facts';
import { EvidencePanel, blockText, type EvidencePanelProps } from '../evidence';
import { DecisionBar, type DecisionBarProps, type DecisionBlockText } from '../decision-bar';
import { KeysLegend, NowProvider, QueueRow } from '../queue';
import { DecidedSection, decidedResultText } from '../decided';
import { he as apHe } from '@/lib/i18n/messages/approvals/he';
import { gapHe } from '@/lib/i18n/messages/invoices/gap';
import { gapLine } from '@/lib/invoices/words';
import type { DecidedGroupView, DecidedItem, DeskController, GapDocument, PaperLine, QueueItem, QueueSummary } from '../desk-types';
import { stripTags } from '@/test/stripTags';

// HistoryDisclosure (history.tsx) keeps its own read: a quiet stand-in for the tRPC hook, nothing on the network.
vi.mock('@/lib/trpc/client', () => ({
  trpc: { approvals: { history: { useQuery: () => ({ isLoading: false, isError: false, data: [], refetch: () => undefined }) } } },
}));

// Loosely typed createElement: two @types/react majors are hoisted in the workspace (STATE.md).
const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const render = (el: ReactElement) => renderToStaticMarkup(h(I18nProvider, { locale: 'he' }, el));
const noop = () => undefined;
const count = (html: string, re: RegExp) => (html.match(re) ?? []).length;

const VOID = new Set(['img', 'input', 'col', 'br', 'hr', 'meta', 'link', 'source', 'area', 'base', 'wbr', 'track', 'embed']);
/** The outer HTML of the first element whose start tag holds `marker` ('' when absent). React's markup is well formed. */
function outer(html: string, marker: string): string {
  const at = html.indexOf(marker);
  if (at < 0) return '';
  const start = html.lastIndexOf('<', at);
  const tag = /^<([a-z0-9]+)/.exec(html.slice(start))?.[1] ?? '';
  if (VOID.has(tag)) return html.slice(start, html.indexOf('>', at) + 1);
  const re = new RegExp(`<(/?)${tag}(?=[\\s>])`, 'g');
  re.lastIndex = start;
  let depth = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, html.indexOf('>', m.index) + 1);
  }
  return html.slice(start);
}
const byTestId = (html: string, id: string) => outer(html, `data-testid="${id}"`);
const decode = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** The words a reader sees: tags out, entities decoded, bidi marks (FSI/PDI, LRM/RLM) out, no-break spaces as spaces. */
const text = (html: string) =>
  decode(stripTags(html))
    .replace(/[⁦-⁩‎‏]/g, '')
    .replace(/ /g, ' ');
const classOf = (html: string, marker: string) => decode(outer(html, marker).match(/^<[^>]*class="([^"]*)"/)?.[1] ?? '');
/** Every money figure of a fragment, in DOM order ("‏1,180.00 ₪" → 1180). */
const figures = (html: string) => [...text(html).matchAll(/(\d[\d,]*\.\d{2})/g)].map((m) => Number(m[1]!.replace(/,/g, '')));

// ── fixtures: one row per gap type (stack.md's demo rows where one exists) ──────────────────────────────
const BASE: QueueItem = {
  id: 'r-price',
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
  invoiceDate: new Date('2026-10-15T09:00:00.000Z'),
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
  poRef: 'PO-STEIN',
  poDate: new Date('2026-10-14T06:00:00.000Z'),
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
const invoiceLevel: Partial<QueueItem> = {
  invoiceLineId: null,
  productName: null,
  productNameEn: null,
  qtyBilled: null,
  billedUnit: null,
  unitPriceBilled: null,
  lineTotal: null,
  qtyOrdered: null,
  orderedUnit: null,
  unitPriceExpected: null,
};

const ROWS = {
  PRICE_HIGHER: BASE, // ST-24108: 2 חבית × (575 − 522.60) = 104.80
  PRICE_LOWER: row({
    id: 'r-lower',
    type: 'PRICE_LOWER',
    severity: 'info',
    deltaAmount: '-5.00',
    expectedValue: '10.0000',
    actualValue: '9.0000',
    qtyBilled: '5.000',
    billedUnit: 'ק״ג',
    qtyOrdered: '5.000',
    orderedUnit: 'ק״ג',
    unitPriceExpected: '10.0000',
    unitPriceBilled: '9.0000',
    lineTotal: '45.00',
    claimable: false,
    claimAgorot: 0,
  }),
  QTY_SHORT: row({
    id: 'r-short',
    type: 'QTY_SHORT',
    severity: 'info',
    deltaAmount: '6.00',
    expectedValue: '3.0000',
    actualValue: '2.0000',
    toleranceUsed: 'qty: ±2% or 1 unit',
    qtyBilled: '3.000',
    billedUnit: 'יח׳',
    qtyOrdered: '3.000',
    orderedUnit: 'יח׳',
    unitPriceExpected: '6.0000',
    unitPriceBilled: '6.0000',
    lineTotal: '18.00',
    claimable: false,
    claimAgorot: 0,
  }),
  QTY_OVER: row({
    id: 'r-over',
    type: 'QTY_OVER', // SH-24121, 5b: (9.5 − 6.5) ק״ג × 12.90 = 38.70
    severity: 'block',
    deltaAmount: '38.70',
    expectedValue: '6.5000',
    actualValue: '9.5000',
    toleranceUsed: BILLED_OVER_RECEIVED,
    productName: 'עגבניות שרי',
    supplierName: 'ירקות השרון',
    invoiceNumber: 'SH-24121',
    qtyBilled: '9.500',
    billedUnit: 'ק״ג',
    qtyOrdered: '9.500',
    orderedUnit: 'ק״ג',
    qtyReceived: '6.500',
    unitPriceExpected: '12.9000',
    unitPriceBilled: '12.9000',
    lineTotal: '122.55',
    claimAgorot: 3870,
  }),
  UNORDERED_ITEM: row({
    id: 'r-unordered',
    type: 'UNORDERED_ITEM',
    deltaAmount: '100.00',
    expectedValue: null,
    actualValue: '4.0000',
    qtyBilled: '4.000',
    billedUnit: 'יח׳',
    unitPriceBilled: '25.0000',
    lineTotal: '100.00',
    qtyOrdered: null,
    orderedUnit: null,
    unitPriceExpected: null,
    poId: null,
    poDate: null,
    claimAgorot: 10000,
  }),
  MISSING_ON_INVOICE: row({
    id: 'r-missing',
    type: 'MISSING_ON_INVOICE',
    deltaAmount: '50.00',
    expectedValue: '5.0000',
    actualValue: null,
    invoiceLineId: null,
    qtyBilled: null,
    billedUnit: null,
    unitPriceBilled: null,
    lineTotal: null,
    qtyOrdered: '5.000',
    orderedUnit: 'ק״ג',
    unitPriceExpected: '10.0000',
    qtyReceived: '5.000',
    claimable: false,
    claimAgorot: 0,
  }),
  UNIT_MISMATCH: row({
    id: 'r-unit',
    type: 'UNIT_MISMATCH',
    deltaAmount: '0.00',
    qtyBilled: '2.000',
    billedUnit: 'ארגז',
    qtyOrdered: '24.000',
    orderedUnit: 'יח׳',
    claimable: false,
    claimAgorot: 0,
  }),
  UNORDERED_ARRIVAL: row({
    ...invoiceLevel,
    id: 'r-arrival',
    type: 'UNORDERED_ARRIVAL',
    severity: 'info',
    deltaAmount: '1180.00',
    expectedValue: null,
    actualValue: null,
    poId: null,
    poDate: null,
    claimable: false,
    claimAgorot: 0,
  }),
  DUPLICATE_INVOICE: row({
    ...invoiceLevel,
    id: 'r-dup',
    type: 'DUPLICATE_INVOICE',
    severity: 'block',
    deltaAmount: '1180.00',
    expectedValue: null,
    actualValue: null,
    claimAgorot: 118000,
  }),
  DATE_ANOMALY: row({
    ...invoiceLevel,
    id: 'r-date',
    type: 'DATE_ANOMALY',
    severity: 'info',
    deltaAmount: '0.00',
    expectedValue: null,
    actualValue: null,
    claimable: false,
    claimAgorot: 0,
  }),
  VAT_MISMATCH: row({
    ...invoiceLevel,
    id: 'r-vat',
    type: 'VAT_MISMATCH', // printed 178.30 against 180.00 by the rate: the larger figure first (R4)
    deltaAmount: '1.70',
    expectedValue: '180.0000',
    actualValue: '178.3000',
    toleranceUsed: '18% VAT on subtotal, ±₪1',
    claimAgorot: 170,
  }),
  TOTAL_MISMATCH: row({
    ...invoiceLevel,
    id: 'r-total',
    type: 'TOTAL_MISMATCH', // E = the sum of the lines, A = the printed subtotal
    severity: 'block',
    deltaAmount: '10.00',
    expectedValue: '990.0000',
    actualValue: '1000.0000',
    toleranceUsed: 'total: ±₪1',
    claimable: false,
    claimAgorot: 0,
  }),
} satisfies Record<string, QueueItem>;

const SUMMARY: QueueSummary = {
  count: 4,
  blockers: 2,
  oldestAt: null,
  claimableIls: 296,
  duplicateIls: 0,
  vatIls: 0,
  toDecide: { count: 4, amountIls: 296 },
  toReview: { count: 0 },
  pageHeld: { count: 0 },
  others: { count: 0, amountIls: 0, byRole: [] },
  // INV-00's summary facts (#397): every open row by the role that decides it, the open invoices, the zone.
  byRouting: [],
  supplierChecks: null,
  invoices: { count: 0, totalInclVatAgorot: 0 },
  timeZone: 'Asia/Jerusalem',
};

const HIT: PaperLine = { id: 'line-1', name: 'בירה מהחבית', qty4: 20000n, unit: 'חבית', unitPrice4: 5_750_000n, totalAgorot: 115_000n, hit: true };
const READY: GapDocument = {
  status: 'ready',
  lines: [HIT, { id: 'line-2', name: 'סודה', qty4: 10000n, unit: 'ארגז', unitPrice4: 300_000n, totalAgorot: 3_000n, hit: false }],
  more: 4,
  hasImage: false,
  grId: 'gr-1',
  grReceivedAt: new Date('2026-10-15T07:30:00.000Z'),
  duplicateOf: 'ST-24001',
};

function ctl(current: QueueItem | null, o: Partial<DeskController> = {}): DeskController {
  return {
    mode: 'desk',
    rows: current ? [{ row: current, state: 'open', result: null, current: true, checked: false, roving: true }] : [],
    groups: [],
    live: current ? [current] : [],
    current,
    currentState: current ? 'open' : null,
    next: null,
    position: current ? { index: 1, total: 4 } : null,
    canPrev: false,
    canNext: true,
    summary: SUMMARY,
    hasMore: false,
    loadingMore: false,
    siblings: current ? [current] : [],
    note: null,
    elsewhereText: null,
    asking: null,
    undo: null,
    announcement: '',
    selection: { ids: new Set<string>(), rows: [], sumAgorot: 0, disabled: true, reason: null, note: null, busy: false },
    escalateFor: null,
    keysOpen: false,
    focus: null,
    motion: null,
    select: noop,
    move: noop,
    claim: noop,
    openReasons: noop,
    closeReasons: noop,
    pay: noop,
    requestEscalate: noop,
    escalate: noop,
    closeEscalate: noop,
    undoLast: noop,
    expireUndo: noop,
    toggleChecked: noop,
    clearChecked: noop,
    approveChecked: noop,
    approveInvoice: noop,
    hideElsewhere: noop,
    retry: noop,
    loadMore: noop,
    setKeysOpen: noop,
    focusQueue: noop,
    consumeFocus: noop,
    ...o,
  };
}

/** The render's clock, as ApprovalsList provides it (NowCtx, #418): the waiting pill counts days from it. */
const NOW = Date.parse('2026-10-22T10:00:00.000Z');
const panel = (c: DeskController, o: Partial<EvidencePanelProps> = {}) =>
  render(
    h(
      NowProvider,
      { value: NOW },
      h(EvidencePanel, {
        c,
        doc: READY,
        mode: 'desk',
        density: 'regular',
        singleKeys: true,
        wide: true,
        filtered: false,
        onEvidenceKeyDown: noop,
        viewerRole: 'owner',
        ...o,
      } satisfies EvidencePanelProps),
    ),
  );
const bar = (c: DeskController, o: Partial<DecisionBarProps> = {}) =>
  render(h(DecisionBar, { c, mode: 'desk', singleKeys: true, wide: true, viewerRole: 'owner', ...o } satisfies DecisionBarProps));

// ── the 12 types ───────────────────────────────────────────────────────────────────────────────

describe('the evidence of each of the 12 gap types', () => {
  const TABLE = ['PRICE_HIGHER', 'PRICE_LOWER', 'QTY_SHORT', 'QTY_OVER', 'UNORDERED_ITEM', 'MISSING_ON_INVOICE'] as const;
  const FACT = ['UNIT_MISMATCH', 'UNORDERED_ARRIVAL', 'DUPLICATE_INVOICE', 'DATE_ANOMALY'] as const;
  const CALC_ONLY = ['VAT_MISMATCH', 'TOTAL_MISMATCH'] as const;

  it('covers every type exactly once', () => {
    expect(new Set([...TABLE, ...FACT, ...CALC_ONLY]).size).toBe(12);
    expect(Object.keys(ROWS).sort()).toEqual([...TABLE, ...FACT, ...CALC_ONLY].sort());
  });

  for (const type of TABLE) {
    it(`${type}: the three-way table with exactly one flagged cell, then the calculation line`, () => {
      const html = panel(ctl(ROWS[type]));
      const body = byTestId(html, 'approval-evidence');
      expect(body).toContain(`data-id="${ROWS[type].id}"`);
      const table = byTestId(body, 'match-table');
      expect(table).not.toBe('');
      expect(count(table, /data-testid="match-cell-off"/g)).toBe(1);
      expect(table).toContain('<caption class="sr-only">השוואה בין מה שהוזמן, מה שהתקבל ומה שחויב</caption>');
      expect(text(table)).toContain('מחיר ליחידה');
      expect(text(table)).toContain('לפני מע״מ'); // the unit-price row's basis (R7g)
      expect(byTestId(body, 'calc-line')).not.toBe('');
      expect(byTestId(body, 'desk-fact')).toBe('');
      // the result is always the stored |Δ|
      const delta = Math.abs(Number(ROWS[type].deltaAmount));
      expect(figures(byTestId(body, 'calc-result'))).toEqual([delta]);
      // no money figure in the table or the result is ever red: the one red is a written quantity / percent gap
      expect(byTestId(body, 'calc-line')).not.toContain('text-danger');
      expect(table).not.toMatch(/<bdi[^>]*text-danger/);
      expect(count(table, /text-danger/g)).toBe(ROWS[type].severity === 'block' ? 1 : 0);
    });
  }

  it('the demo rows factorise: 2 חבית × 52.40 and (9.5 − 6.5) ק״ג × 12.90', () => {
    const price = text(byTestId(panel(ctl(ROWS.PRICE_HIGHER)), 'calc-line'));
    expect(price).toMatch(/2 חבית\s*×\s*52\.40 ₪ יותר לחבית\s*=\s*104\.80 ₪\s*לפני מע״מ/);
    const over = text(byTestId(panel(ctl(ROWS.QTY_OVER)), 'calc-line'));
    expect(over).toMatch(/3 ק״ג שלא התקבלו\s*×\s*12\.90 ₪\s*=\s*38\.70 ₪\s*לפני מע״מ/);
    expect(over).toContain('הכלל: הכמות שחויבה עולה על הכמות שהתקבלה');
    // the fold opens the same formula with a source for each operand
    const fold = byTestId(panel(ctl(ROWS.QTY_OVER)), 'calc-line');
    expect(fold).toContain('data-calculation-fold=""');
    expect(count(fold, /data-calc-source=/g)).toBe(2);
    expect(text(fold)).toContain('9.5 ק״ג חויבו, 6.5 ק״ג נספרו');
  });

  it('the flagged cell of 5b is the received quantity, its gap written in the leak tone (a quantity, never ₪)', () => {
    const table = byTestId(panel(ctl(ROWS.QTY_OVER)), 'match-table');
    const off = outer(table, 'data-testid="match-cell-off"');
    expect(off).toContain('data-cell="received"');
    expect(text(off)).toContain('3 ק״ג פחות');
    expect(off).toMatch(/<span class="[^"]*\btext-danger\b[^"]*">3 ק״ג פחות<\/span>/);
    expect(text(table)).toContain('הזמנה מ־'); // the order by its date, never its code
    expect(table).not.toContain('PO-STEIN');
  });

  for (const type of CALC_ONLY) {
    it(`${type}: the calculation alone, a minus with the larger figure first — in both directions (R4)`, () => {
      const r = ROWS[type];
      const flipped = row({ ...r, actualValue: type === 'VAT_MISMATCH' ? '181.7000' : '980.0000' });
      for (const g of [r, flipped]) {
        const body = byTestId(panel(ctl(g)), 'approval-evidence');
        expect(byTestId(body, 'match-table')).toBe('');
        expect(byTestId(body, 'desk-fact')).toBe('');
        const line = byTestId(body, 'calc-line');
        expect(text(line)).toContain('−');
        const [left, right, result] = figures(outer(line, 'class="num flex'));
        expect(left).toBeGreaterThanOrEqual(right!);
        expect(result).toBe(Math.abs(Number(g.deltaAmount)));
        expect(result).toBeCloseTo(left! - right!, 2);
      }
      if (type === 'VAT_MISMATCH') {
        // the printed VAT below the rate: "180.00 by the rate − 178.30 on the invoice", the VAT itself as the basis
        expect(text(byTestId(panel(ctl(r)), 'calc-line'))).toMatch(/180\.00 ₪ המע״מ לפי השיעור\s*−\s*178\.30 ₪ המע״מ בחשבונית/);
        expect(text(byTestId(panel(ctl(r)), 'calc-line'))).toContain('סכום המע״מ עצמו');
      }
    });
  }

  for (const type of FACT) {
    it(`${type}: one fact card, no table and no calculation`, () => {
      const body = byTestId(panel(ctl(ROWS[type])), 'approval-evidence');
      expect(byTestId(body, 'desk-fact')).not.toBe('');
      expect(byTestId(body, 'match-table')).toBe('');
      expect(byTestId(body, 'calc-line')).toBe('');
    });
  }

  it('the fact cards say their facts with their basis', () => {
    const dup = text(byTestId(panel(ctl(ROWS.DUPLICATE_INVOICE)), 'desk-fact'));
    expect(dup).toContain('סה״כ העותק, כולל מע״מ: 1,180.00 ₪');
    expect(dup).toContain('עותק של חשבונית ST-24001'); // from the ready document
    expect(text(byTestId(panel(ctl(ROWS.UNORDERED_ARRIVAL)), 'desk-fact'))).toContain('סה״כ החשבונית, כולל מע״מ: 1,180.00 ₪');
    expect(text(byTestId(panel(ctl(ROWS.UNIT_MISMATCH)), 'desk-fact'))).toBe('בחשבונית 2 ארגז, בהזמנה 24 יח׳');
    expect(text(byTestId(panel(ctl(ROWS.DATE_ANOMALY)), 'desk-fact'))).toBe('תאריך החשבונית רחוק ממועד האספקה.');
  });
});

// ── the top line, the title, the body ────────────────────────────────────────────────────────────

describe('the evidence top line and body', () => {
  it('pills, position and prev / next; the type as a heading that never takes focus on mount', () => {
    const html = panel(ctl(ROWS.QTY_OVER));
    expect(text(byTestId(html, 'desk-pill-severity'))).toBe('חוסם תשלום');
    expect(byTestId(html, 'desk-pill-severity')).toContain('data-pill="solid"');
    expect(text(byTestId(html, 'desk-pill-waiting'))).toBe('ממתין יומיים'); // 20.10 08:00 → the server clock 22.10 10:00
    expect(text(byTestId(html, 'desk-position'))).toBe('1 מתוך 4');
    expect(classOf(html, 'data-testid="desk-position"').split(' ')).toContain('num');
    expect(byTestId(html, 'desk-prev')).toContain('disabled=""');
    expect(byTestId(html, 'desk-next')).not.toContain('disabled=""');
    expect(byTestId(html, 'desk-next')).toContain('aria-label="הפער הבא"');
    expect(outer(html, 'data-desk-heading=""')).toMatch(/^<h2 tabindex="-1" data-desk-heading=""/);
    expect(text(outer(html, 'data-desk-heading=""'))).toBe('חיוב על יותר ממה שהתקבל');
    expect(html).toContain('עגבניות שרי');
    expect(text(html)).toContain('חשבונית SH-24121 מיום 15.10.2026');
    // the top line is not keyed with the body; both are data for the copy meter
    expect(html.indexOf('data-testid="desk-position"')).toBeLessThan(html.indexOf('data-testid="approval-evidence"'));
    expect(count(html, /data-record=""/g)).toBeGreaterThanOrEqual(3); // top line, body, decision bar
    expect(byTestId(html, 'approval-evidence')).toContain('data-pane="document"');
    expect(byTestId(html, 'approval-history')).not.toBe('');
  });

  it('warn and info pills; a gap decided elsewhere shows its result and "הוחלט"', () => {
    expect(text(byTestId(panel(ctl(ROWS.PRICE_HIGHER)), 'desk-pill-severity'))).toBe('אזהרה');
    expect(text(byTestId(panel(ctl(ROWS.QTY_SHORT)), 'desk-pill-severity'))).toBe('לידיעה');
    const away = ctl(BASE, {
      currentState: 'elsewhere',
      rows: [{ row: BASE, state: 'elsewhere', result: 'נוסף לבקשת הזיכוי', current: true, checked: false, roving: false }],
      elsewhereText: 'כבר הוחלט ע״י מנהל · 21.10.2026 10:00 · נוסף לבקשת הזיכוי',
      position: null,
    });
    const html = panel(away);
    expect(text(byTestId(html, 'desk-pill-severity'))).toBe('נוסף לבקשת הזיכוי');
    expect(text(byTestId(html, 'desk-position'))).toBe('הוחלט');
  });

  it('a capped claim: the note says why with its basis, and the primary is described by it', () => {
    const capped = row({ id: 'r-cap', deltaAmount: '150.00', expectedValue: '10.0000', actualValue: '25.0000', qtyBilled: '10.000', qtyOrdered: '10.000', billedUnit: 'יח׳', orderedUnit: 'יח׳', unitPriceExpected: '10.0000', unitPriceBilled: '25.0000', claimAgorot: 11800 });
    const html = panel(ctl(capped));
    const note = byTestId(html, 'desk-claim-note');
    expect(note).toMatch(/^<p id="desk-claim-note"/);
    expect(text(note)).toBe('עד סכום החשבונית: 118.00 ₪ מתוך פער של 150.00 ₪, לפני מע״מ');
    expect(byTestId(html, 'decide-approve')).toContain('aria-describedby="desk-claim-note"');
    expect(text(byTestId(html, 'decide-approve'))).toMatch(/^בקשת זיכוי · 118\.00 ₪/);
  });

  it('a ₪0 claim is never printed: "בקשת זיכוי" alone, and the note says why (R5)', () => {
    const html = panel(ctl(row({ id: 'r-zero', claimAgorot: 0 })));
    const approve = byTestId(html, 'decide-approve');
    expect(text(approve).replace(/1$/, '')).toBe('בקשת זיכוי'); // the key cap "1" is aria-hidden
    expect(approve).not.toContain('0.00');
    expect(approve).not.toContain('<bdi');
    expect(text(byTestId(html, 'desk-claim-note'))).toBe('בחשבונית הזו אין כרגע סכום פתוח לבקשת זיכוי');
    expect(approve).toContain('aria-describedby="desk-claim-note"');
  });

  it('a claim equal to |Δ| has no note and no description', () => {
    const html = panel(ctl(BASE));
    expect(byTestId(html, 'desk-claim-note')).toBe('');
    expect(byTestId(html, 'decide-approve')).not.toContain('aria-describedby');
  });

  it('the effect line on claim rows only', () => {
    expect(text(byTestId(panel(ctl(BASE)), 'desk-effect'))).toBe('החשבונית לא סומנה כשולמה, ובקשת הזיכוי תקוזז בתשלום');
    expect(text(byTestId(panel(ctl(row({ invoiceStatus: 'paid' }))), 'desk-effect'))).toBe('החשבונית סומנה כשולמה, ובקשת הזיכוי תישלח לספק');
    expect(byTestId(panel(ctl(ROWS.QTY_SHORT)), 'desk-effect')).toBe('');
  });

  it('a pointer move animates the body only through motion tokens; keys never animate', () => {
    expect(classOf(panel(ctl(BASE, { motion: 'next' })), 'data-testid="approval-evidence"')).toContain('motion-safe:duration-short');
    expect(classOf(panel(ctl(BASE)), 'data-testid="approval-evidence"')).not.toContain('motion-safe');
  });

  it('no current gap: the empty panel keeps a level-2 heading, never an <h2> inside a <p> (P11e)', () => {
    const html = panel(ctl(null));
    const empty = byTestId(html, 'approvals-empty');
    expect(empty).toContain('data-desk-empty=""');
    expect(outer(empty, 'role="heading"')).toMatch(/^<span role="heading" aria-level="2">הכול מטופל<\/span>$/);
    expect(empty).not.toMatch(/<p[^>]*>(?:(?!<\/p>).)*<h2/s);
    expect(empty).not.toContain('data-record');
    expect(byTestId(html, 'decision-bar')).toBe(''); // no gap and no toast: no bar
  });

  it('INV-04 (SPEC §5.5): unfiltered, "הכול מטופל" and "פערים חדשים יופיעו כאן" (the calm inbox zero)', () => {
    // A summary that still counts gaps waiting for others (DS3-04 printed "N פערים ממתינים לבעלים" from it): gone.
    const others = { count: 3, amountIls: 120, byRole: [{ role: 'owner', count: 3, amountIls: 120 }] };
    const empty = byTestId(panel(ctl(null, { summary: { ...SUMMARY, others } })), 'approvals-empty');
    expect(empty).toContain('data-empty-kind="inbox-zero"');
    // INV-04 slice 10: in calm grey, never the green of DS3's inbox zero.
    expect(classOf(empty, 'data-testid="approvals-empty-mark"')).toContain('bg-surface-sunken');
    expect(empty).not.toContain('bg-ok-subtle');
    expect(empty).not.toContain('data-filtered');
    expect(text(empty)).toContain('פערים חדשים יופיעו כאן.');
    expect(text(empty)).not.toContain('ממתינים'); // the "waiting for others" lines are gone
    expect(text(empty)).not.toContain('120');
  });

  it('INV-04 slice 10: "הכול מטופל" only when the server counts no open gap for anyone; else "אין פער שמחכה לכם."', () => {
    const open = { ...SUMMARY, byRouting: [{ role: 'owner' as const, count: 2, unroutedCount: 0, openAgorot: { excl: 0, incl: 0, vat: 0 }, mine: false, canAct: false, actCount: 0 }] };
    const empty = byTestId(panel(ctl(null, { summary: open })), 'approvals-empty');
    expect(text(empty)).not.toContain('הכול מטופל');
    expect(text(outer(empty, 'role="heading"'))).toBe('אין פער שמחכה לכם.');
    expect(text(empty)).not.toContain('פערים חדשים יופיעו כאן.');
  });

  it('INV-04 (SPEC §5.5): filtered, never "הכול מטופל": the filter\'s title, its note and the way out', () => {
    const clear = h('button', { type: 'button', 'data-testid': 'approvals-empty-clear' }, 'ניקוי הסינון');
    const html = panel(ctl(null), {
      filtered: true,
      filteredTitle: 'כל הפערים בחשבונית טופלו',
      filteredNote: 'מוצג לפי הסינון',
      clearAction: clear,
    });
    const empty = byTestId(html, 'approvals-empty');
    expect(empty).toContain('data-desk-empty=""');
    expect(empty).toContain('data-filtered="true"');
    expect(empty).toContain('data-empty-kind="no-results"'); // hidden by a filter: grey, with the way out
    expect(outer(empty, 'role="heading"')).toBe('<span role="heading" aria-level="2">כל הפערים בחשבונית טופלו</span>');
    expect(text(empty)).toContain('מוצג לפי הסינון');
    expect(text(empty)).not.toContain('הכול מטופל');
    expect(byTestId(empty, 'approvals-empty-clear')).toContain('ניקוי הסינון');
    // No title given (a view filter): "אין פער פתוח בסינון הזה".
    const generic = byTestId(panel(ctl(null), { filtered: true, filteredNote: 'מוצג לפי הסינון', clearAction: clear }), 'approvals-empty');
    expect(outer(generic, 'role="heading"')).toBe('<span role="heading" aria-level="2">אין פער פתוח בסינון הזה</span>');
  });

  it('INV-04: the way out waits while the undo of the decision that emptied the desk is live (a clear remounts the desk)', () => {
    const clear = h('button', { type: 'button', 'data-testid': 'approvals-empty-clear' }, 'ניקוי הסינון');
    const undo = { text: 'נוסף', sentAt: 1, capAt: 13_000, instant: true, failed: false, busy: false, ids: ['x'], bulk: false };
    const live = byTestId(panel(ctl(null, { undo }), { filtered: true, filteredNote: 'מוצג לפי הסינון', clearAction: clear }), 'approvals-empty');
    expect(live).toContain('data-empty-kind="no-results"');
    expect(live).not.toContain('approvals-empty-clear');
    const after = byTestId(panel(ctl(null), { filtered: true, filteredNote: 'מוצג לפי הסינון', clearAction: clear }), 'approvals-empty');
    expect(after).toContain('approvals-empty-clear');
  });

  it('INV-04: the one-invoice landing (no way out in the state): its title, no description, still never "הכול מטופל"', () => {
    const empty = byTestId(panel(ctl(null), { mode: 'single', filtered: true, filteredTitle: 'כל הפערים בחשבונית טופלו' }), 'approvals-empty');
    expect(empty).toContain('data-empty-kind="inbox-zero"');
    // The grey mark of "הכול מטופל", never DS3's green (SPEC §2: none of these screens draws green).
    expect(classOf(empty, 'data-testid="approvals-empty-mark"')).toContain('bg-surface-sunken');
    expect(empty).not.toContain('bg-ok-subtle');
    expect(text(empty)).toBe('כל הפערים בחשבונית טופלו');
    expect(empty).not.toContain('approvals-empty-clear');
  });

  it('INV-04 slice 4: the owner on another role\'s gap reads "גם אתם רשאים להחליט" under the title; the manager does not', () => {
    const managerGap = row({ ...BASE, requiredRole: 'manager', waitingOn: 'manager', routing: 'manager' });
    expect(text(byTestId(panel(ctl(managerGap)), 'desk-who-also'))).toBe('גם אתם רשאים להחליט');
    expect(byTestId(panel(ctl(managerGap), { viewerRole: 'manager' }), 'desk-who-also')).toBe('');
    const ownerGap = row({ ...BASE, requiredRole: 'owner', waitingOn: 'owner', routing: 'owner' });
    expect(byTestId(panel(ctl(ownerGap)), 'desk-who-also')).toBe('');
  });

  it('INV-02, second round: in a restaurant with no manager the gap the rules sent to the manager is the owner\'s own', () => {
    const html = panel(ctl(row({ ...BASE, requiredRole: 'manager', waitingOn: 'owner', routing: 'owner' })));
    expect(text(byTestId(html, 'desk-who-line'))).toBe('אצלכם יומיים.');
    expect(byTestId(html, 'desk-who-also')).toBe('');
  });

  it('INV-04 slice 5: the who line is INV-00\'s gapLine (with whom, since when, why) on the restaurant\'s calendar', () => {
    const ownerGap = row({ ...BASE, requiredRole: 'owner', waitingOn: 'owner', routing: 'owner' });
    const line = (r: QueueItem, viewer: 'owner' | 'manager', mine: boolean) =>
      text(
        gapLine(
          { role: r.waitingOn === 'manager' ? 'manager' : r.waitingOn === 'bookkeeper' ? 'bookkeeper' : 'owner', mine, since: r.createdAt, reason: r.reason, passedOn: r.passedOn },
          new Date(NOW),
          'he',
          'Asia/Jerusalem',
        ),
      );
    expect(text(byTestId(panel(ctl(ownerGap)), 'desk-who-line'))).toBe(line(ownerGap, 'owner', true));
    expect(text(byTestId(panel(ctl(ownerGap)), 'desk-who-line'))).toBe('אצלכם יומיים.');
    const managerGap = row({ ...BASE, requiredRole: 'manager', waitingOn: 'manager', routing: 'manager' });
    expect(text(byTestId(panel(ctl(managerGap)), 'desk-who-line'))).toBe('אצל הניהול יומיים.');
    expect(text(byTestId(panel(ctl(managerGap), { viewerRole: 'manager' }), 'desk-who-line'))).toBe('אצלכם יומיים.');
    // A decided gap has no who line.
    expect(byTestId(panel(ctl(ownerGap, { currentState: 'elsewhere', elsewhereText: 'x' })), 'desk-who')).toBe('');
  });

  it('no current gap while the next page loads: the evidence shape, never "הכול מטופל"', () => {
    const html = panel(ctl(null, { loadingNext: true, hasMore: true, loadingMore: true }));
    expect(byTestId(html, 'approvals-empty')).toBe('');
    expect(html).toContain('aria-busy="true"');
  });
});

// ── the documents ─────────────────────────────────────────────────────────────────────────────

describe('the documents block', () => {
  it('ready: the hit line first, marked for screen readers, with "and N more lines"; the receipt with its start', () => {
    const html = panel(ctl(BASE));
    const paper = byTestId(html, 'desk-docs-paper');
    const hit = outer(paper, 'data-testid="desk-paper-hit"');
    expect(hit).toContain('aria-current="true"');
    expect(hit).toContain('<span class="sr-only">השורה של הפער</span>');
    expect(text(hit)).toContain('בירה מהחבית');
    expect(text(hit)).toContain('575.00 ₪');
    expect(text(hit)).toContain('1,150.00 ₪');
    expect(paper.indexOf('desk-paper-hit')).toBeLessThan(paper.indexOf('סודה'));
    expect(text(paper)).toContain('ועוד 4 שורות');
    expect(text(paper)).toContain('לפני מע״מ');
    const receipt = byTestId(html, 'desk-docs-receipt');
    expect(text(receipt)).toContain('התחלה');
    expect(receipt).toContain('<time');
  });

  it('loading: three fixed slots — the row\'s own line at once, two delayed skeletons that never flash (R12)', () => {
    const html = panel(ctl(BASE), { doc: { status: 'loading', own: HIT } });
    const paper = byTestId(html, 'desk-docs-paper');
    expect(byTestId(paper, 'desk-paper-hit')).not.toBe('');
    expect(count(outer(paper, '<tbody'), /<tr/g)).toBe(3);
    expect(count(paper, /motion-essential motion-reduce:duration-0/g)).toBe(2);
    expect(count(paper, /\[@starting-style\]:opacity-0/g)).toBe(2);
  });

  it('error: the hit line only, then "did not load" and a retry', () => {
    const html = panel(ctl(BASE), { doc: { status: 'error', own: HIT, retry: noop } });
    const paper = byTestId(html, 'desk-docs-paper');
    expect(count(outer(paper, '<tbody'), /<tr/g)).toBe(1);
    expect(text(paper)).toContain('שורות החשבונית לא נטענו');
    expect(text(paper)).toContain('נסו שוב');
  });

  it('a scanned invoice: the photo behind a closed disclosure, loaded lazily; the link goes to the gap\'s line (P4)', () => {
    const html = panel(ctl(row({ hasScan: true })));
    const photo = byTestId(html, 'desk-docs-photo');
    expect(photo).toMatch(/^<details data-testid="desk-docs-photo" class="group\/photo mt-2.5">/);
    expect(photo).not.toMatch(/^<details[^>]*\sopen/);
    const img = outer(photo, '<img');
    expect(img).toContain('src="/scans/inv-1/file"');
    expect(img).toContain('loading="lazy"');
    expect(img).toContain('alt="צילום החשבונית"');
    const link = outer(byTestId(html, 'desk-docs-paper'), 'href="/dashboard/invoices/inv-1');
    expect(link).toContain('href="/dashboard/invoices/inv-1#line-line-1"');
    expect(text(link)).toBe('פתחו את החשבונית המלאה');
    expect(byTestId(panel(ctl(BASE)), 'desk-docs-photo')).toBe(''); // no scan, no placeholder
  });

  it('the receipt counts only what the row carries; no receipt is said once the document is known', () => {
    expect(text(byTestId(panel(ctl(ROWS.QTY_OVER)), 'desk-docs-receipt'))).toContain('נספר6.5 ק״ג');
    const none = panel(ctl(BASE), { doc: { ...READY, grId: null, grReceivedAt: null } as GapDocument });
    expect(text(byTestId(none, 'desk-docs-receipt'))).toContain('אין קבלת סחורה מקושרת');
  });

  it('the table never denies a delivery its own header names', () => {
    const withReceipt = text(panel(ctl(ROWS.UNORDERED_ITEM)));
    expect(withReceipt).toContain('קבלת סחורה מ־15.10.2026');
    expect(withReceipt).toContain('לא נרשם בקבלת הסחורה');
    expect(withReceipt).not.toContain('אין קבלת סחורה מקושרת');
    const without = text(panel(ctl(ROWS.UNORDERED_ITEM), { doc: { ...READY, grId: null, grReceivedAt: null } as GapDocument }));
    expect(without).toContain('אין קבלת סחורה מקושרת');
    expect(without).not.toContain('לא נרשם בקבלת הסחורה');
  });
});

// ── the decision bar ────────────────────────────────────────────────────────────────────────────

describe('the decision bar variants', () => {
  const manager = (r: QueueItem) => row({ ...r, requiredRole: 'manager', waitingOn: 'manager' });
  const primaries = (html: string) => html.match(/<(?:button|a)\b[^>]*data-desk-primary=""[^>]*>/g) ?? [];

  it('claim: exactly one filled primary (the claim with its amount), "שלמו כפי שחויב" secondary, key caps 1 · 2', () => {
    const html = bar(ctl(BASE));
    expect(byTestId(html, 'decision-bar')).toContain('data-variant="claim"');
    expect(byTestId(html, 'decision-bar')).toContain('data-pane="decision"');
    expect(primaries(html)).toHaveLength(1);
    expect(classOf(html, 'data-testid="decide-approve"')).toContain('bg-primary-bold');
    expect(classOf(html, 'data-testid="decide-reject"')).not.toContain('bg-primary-bold');
    expect(text(byTestId(html, 'decide-approve'))).toBe('בקשת זיכוי · 104.80 ₪1');
    expect(text(byTestId(html, 'decide-reject'))).toBe('שלמו כפי שחויב2');
    expect(byTestId(html, 'decide-approve')).toContain('aria-keyshortcuts="1"');
    expect(byTestId(html, 'decide-reject')).toContain('aria-keyshortcuts="2"');
    // the claim button's first <bdi> is the money (one text node: the W1-07 ₪ checks)
    expect(byTestId(html, 'decide-approve')).toMatch(/<bdi class="num whitespace-nowrap"[^>]*>[^<]*104\.80[^<]*<\/bdi>/);
    expect(byTestId(html, 'decide-escalate')).toBe(''); // the owner never escalates
    // INV-04 slice 10: the hint counts what the viewer may decide (the server's byRouting), less this gap.
    const four = { ...SUMMARY, byRouting: [{ role: 'owner' as const, count: 4, unroutedCount: 0, openAgorot: { excl: 0, incl: 0, vat: 0 }, mine: true, canAct: true, actCount: 4 }] };
    expect(text(byTestId(bar(ctl(BASE, { summary: four })), 'desk-next-line'))).toBe('אחריו נשארים עוד 3 פערים');
  });

  it('INV-04 slice 3, read-only: the sentence in place of every button, no pass-on, no hint (SPEC §2.7)', () => {
    // The manager reads the owner's gap (the desk lists every open gap): canAct false.
    const ownerGap = row({ ...BASE, requiredRole: 'owner', waitingOn: 'owner', routing: 'owner', canAct: false });
    const html = bar(ctl(ownerGap), { viewerRole: 'manager' });
    expect(byTestId(html, 'decision-bar')).toContain('data-variant="readOnly"');
    expect(text(byTestId(html, 'gap-readonly'))).toBe('ההחלטה אצל הבעלים, ואין צורך בפעולה מצדכם.');
    expect(html).not.toMatch(/data-testid="decide-/);
    expect(primaries(html)).toHaveLength(0);
    expect(byTestId(html, 'desk-next-line')).toBe('');
    // The bookkeeper on the manager's gap: the role it is with.
    const managerGap = row({ ...BASE, requiredRole: 'manager', waitingOn: 'manager', routing: 'manager', canAct: false });
    expect(text(byTestId(bar(ctl(managerGap), { viewerRole: 'bookkeeper' }), 'gap-readonly'))).toBe(
      'ההחלטה אצל הניהול, ואין צורך בפעולה מצדכם.',
    );
    // A gap with no routed role reads as the manager's (INV-00's routing).
    const unrouted = row({ ...BASE, requiredRole: null, waitingOn: 'unrouted', routing: 'manager', canAct: false });
    expect(text(byTestId(bar(ctl(unrouted), { viewerRole: 'bookkeeper' }), 'gap-readonly'))).toBe(
      'ההחלטה אצל הניהול, ואין צורך בפעולה מצדכם.',
    );
  });

  it('INV-04 slice 3, read-only under a page question: the page\'s note and the sentence, never a decision button', () => {
    const ownerGap = row({ ...BASE, requiredRole: 'owner', waitingOn: 'owner', routing: 'owner', canAct: false, pageQuestion: true });
    const block = { title: 'עמוד פתוח', body: 'גוף', cta: 'להחלטה על העמוד', href: '/dashboard/inbox/compare?invoice=inv-1' };
    const html = bar(ctl(ownerGap), { viewerRole: 'manager', blocked: block });
    expect(byTestId(html, 'decision-bar')).toContain('data-variant="readOnly"');
    expect(byTestId(html, 'dq-page-question')).toContain('להחלטה על העמוד');
    expect(text(byTestId(html, 'gap-readonly'))).toBe('ההחלטה אצל הבעלים, ואין צורך בפעולה מצדכם.');
    expect(html).not.toMatch(/data-testid="decide-/);
  });

  it('INV-04 slice 3, read-only: the reasons question never opens over it; a decided-elsewhere gap keeps the conflict note', () => {
    const ownerGap = row({ ...BASE, requiredRole: 'owner', waitingOn: 'owner', routing: 'owner', canAct: false });
    const asking = bar(ctl(ownerGap, { asking: { id: ownerGap.id, origin: 'bar' } }), { viewerRole: 'manager' });
    expect(byTestId(asking, 'waive-reasons')).toBe('');
    expect(text(byTestId(asking, 'gap-readonly'))).toContain('ההחלטה אצל הבעלים');
    const away = bar(ctl(ownerGap, { currentState: 'elsewhere', elsewhereText: 'כבר הוחלט ע״י בעלים · נוסף לבקשת הזיכוי' }), {
      viewerRole: 'manager',
    });
    expect(byTestId(away, 'decision-bar')).toContain('data-variant="conflict"');
    expect(byTestId(away, 'gap-readonly')).toBe('');
  });

  it('duplicate: hold the copy (no amount) · pay, it is not a duplicate', () => {
    const html = bar(ctl(ROWS.DUPLICATE_INVOICE));
    expect(byTestId(html, 'decision-bar')).toContain('data-variant="duplicate"');
    expect(text(byTestId(html, 'decide-approve'))).toBe('אל תשלמו את העותק1');
    expect(text(byTestId(html, 'decide-reject'))).toBe('שלמו · זו לא כפולה2');
    expect(primaries(html)).toHaveLength(1);
  });

  it('review: one secondary "סמנו כנבדק" as the primary target, and the quiet escalate for a manager', () => {
    const html = bar(ctl(manager(ROWS.QTY_SHORT)), { viewerRole: 'manager' });
    expect(byTestId(html, 'decision-bar')).toContain('data-variant="review"');
    expect(text(byTestId(html, 'decide-review'))).toBe('סמנו כנבדק1');
    expect(byTestId(html, 'decide-review')).toContain('data-desk-primary=""');
    expect(classOf(html, 'data-testid="decide-review"')).not.toContain('bg-primary-bold');
    expect(byTestId(html, 'decide-reject')).toBe('');
    expect(text(byTestId(html, 'decide-escalate'))).toBe('העבירו לבעלים3');
    expect(byTestId(html, 'decide-escalate')).toContain('aria-keyshortcuts="3"');
  });

  it('link: the invoice link carries key 1 (P11a), and the escalate stays for a manager (P11b)', () => {
    const html = bar(ctl(manager(ROWS.UNORDERED_ARRIVAL)), { viewerRole: 'manager' });
    const link = byTestId(html, 'decide-link');
    expect(link).toMatch(/^<a /);
    expect(link).toContain('href="/dashboard/invoices/inv-1"');
    expect(link).toMatch(/<kbd aria-hidden="true" data-kbd=""[^>]*>1<\/kbd>/);
    expect(link).toContain('data-desk-primary=""');
    expect(byTestId(html, 'decide-escalate')).not.toBe('');
  });

  it('conflict (decided elsewhere): the note and "הסתירו", no decision and no next line', () => {
    const html = bar(ctl(BASE, { currentState: 'elsewhere', elsewhereText: 'כבר הוחלט ע״י מנהל · נוסף לבקשת הזיכוי' }), { viewerRole: 'manager' });
    expect(byTestId(html, 'decision-bar')).toContain('data-variant="conflict"');
    expect(outer(html, 'data-testid="row-note"')).toMatch(/^<p role="status" data-testid="row-note"/);
    expect(text(byTestId(html, 'row-note'))).toBe('כבר הוחלט ע״י מנהל · נוסף לבקשת הזיכוי');
    expect(text(byTestId(html, 'row-hide'))).toBe('הסתירו');
    expect(html).not.toMatch(/data-testid="decide-/);
    expect(byTestId(html, 'desk-next-line')).toBe('');
  });

  const BLOCK: DecisionBlockText = { title: 'שאלה על העמוד', body: 'יש עמוד בלי תשובה', cta: 'לתיבת השאלות', href: '/dashboard/inbox/compare?invoice=inv-1' };

  it('blocked (#190): the page-question note with its link replaces claim + pay; the quiet escalate stays (P13)', () => {
    const html = bar(ctl(manager(BASE)), { viewerRole: 'manager', blocked: BLOCK });
    expect(byTestId(html, 'decision-bar')).toContain('data-variant="blocked"');
    const note = byTestId(html, 'dq-page-question');
    expect(note).toMatch(/^<div role="note" data-testid="dq-page-question"/);
    expect(text(note)).toContain('שאלה על העמוד');
    expect(note).toContain('href="/dashboard/inbox/compare?invoice=inv-1"');
    expect(byTestId(html, 'decide-approve')).toBe('');
    expect(byTestId(html, 'decide-reject')).toBe('');
    expect(byTestId(html, 'decide-escalate')).not.toBe('');
    expect(byTestId(html, 'desk-next-line')).toBe('');
    expect(primaries(html)).toHaveLength(1);
    expect(classOf(html, 'data-desk-primary=""')).toContain('bg-primary-bold');
  });

  it('blockText: the page question words and the compare link (#190); no block, no words', () => {
    expect(blockText(null, ((k: string) => k) as never)).toBeNull();
    expect(blockText({ kind: 'pageQuestion', invoiceId: 'inv-1' }, ((k: string) => k) as never)).toEqual({
      title: 'card.pageQuestion',
      body: 'card.pageQuestionBody',
      cta: 'card.pageQuestionCta',
      href: '/dashboard/inbox/compare?invoice=inv-1',
    });
  });

  it('a row with an open page question: the panel offers no decision, only the note and its link (G-09)', () => {
    const html = panel(ctl(row({ pageQuestion: true })));
    expect(byTestId(html, 'decision-bar')).toContain('data-variant="blocked"');
    const note = byTestId(html, 'dq-page-question');
    expect(note).toMatch(/^<div role="note" data-testid="dq-page-question"/);
    expect(text(note)).toContain('עמוד פתוח');
    expect(text(note)).toContain('עמוד של החשבונית הזאת עדיין פתוח בתיבת הקליטה, החליטו עליו קודם');
    expect(text(note)).toContain('להחלטה על העמוד');
    expect(note).toContain('href="/dashboard/inbox/compare?invoice=inv-1"');
    expect(byTestId(html, 'decide-approve')).toBe('');
    expect(byTestId(html, 'decide-reject')).toBe('');
    // the same row without the question is decided as usual
    expect(byTestId(panel(ctl(BASE)), 'decide-approve')).not.toBe('');
  });

  it('a claimed row (reopened, already in a credit request): its own approve, no amount; pay stays (G-14 Q3)', () => {
    const html = bar(ctl(row({ claimable: false, claimed: true, claimAgorot: 0 })));
    expect(byTestId(html, 'decision-bar')).toContain('data-variant="claim"');
    expect(text(byTestId(html, 'decide-approve'))).toBe('אשרו · כבר בבקשת זיכוי1');
    expect(byTestId(html, 'decide-approve')).not.toMatch(/₪|<bdi class="num/);
    expect(text(byTestId(html, 'decide-reject'))).toBe('שלמו כפי שחויב2');
    expect(byTestId(html, 'decide-review')).toBe(''); // never "mark as reviewed" (it would waive the claim)
    expect(byTestId(html, 'desk-claim-note')).toBe('');
    // not claimable and not claimed → the review check, as before
    expect(byTestId(bar(ctl(row({ claimable: false, claimed: false, claimAgorot: 0 }))), 'decide-review')).not.toBe('');
  });

  it('a selection at ≥1280: the BatchBar has the one filled primary, so no bar primary is filled (R13)', () => {
    const selected = { selection: { ids: new Set(['r-x']), rows: [], sumAgorot: 0, disabled: false, reason: null, note: null, busy: false } };
    for (const html of [bar(ctl(BASE, selected)), bar(ctl(ROWS.DUPLICATE_INVOICE, selected)), bar(ctl(BASE, selected), { blocked: BLOCK })]) {
      const list = primaries(html);
      expect(list.length).toBeGreaterThan(0);
      for (const p of list) expect(p).not.toContain('bg-primary-bold');
    }
    // below 1280 the selection is cleared by the controller; the bar never steps down there
    expect(classOf(bar(ctl(BASE, selected), { wide: false }), 'data-testid="decide-approve"')).toContain('bg-primary-bold');
  });

  it('the reasons row belongs to its own gap only (R9)', () => {
    expect(byTestId(bar(ctl(BASE, { asking: { id: 'r-other', origin: 'bar' } })), 'waive-reasons')).toBe('');
    const html = bar(ctl(BASE, { asking: { id: BASE.id, origin: 'bar' } }));
    const reasons = byTestId(html, 'waive-reasons');
    expect(reasons).toMatch(/^<div id="desk-reasons" role="group" aria-labelledby="desk-reasons-cost desk-reasons-q"/);
    expect(byTestId(html, 'decide-pair')).toBe(''); // the row replaces the bar's content
  });

  it('the reasons row: cost line with its basis, the question, the chips (first button first), then "חזרה"', () => {
    const html = bar(ctl(ROWS.QTY_OVER, { asking: { id: ROWS.QTY_OVER.id, origin: 'bar' } }));
    const reasons = byTestId(html, 'waive-reasons');
    expect(text(byTestId(reasons, 'desk-cost-line'))).toBe('תשלמו לירקות השרון 38.70 ₪ לפני מע״מ על 3 ק״ג שלא התקבלו.');
    const firstButton = reasons.indexOf('<button');
    expect(reasons.slice(firstButton)).toMatch(/^<button type="button" data-reason-chip=""/);
    expect(count(reasons, /data-reason-chip=""/g)).toBe(5);
    expect(text(reasons)).toContain('הגיע בפועל, הקבלה שגויה');
    expect(reasons.indexOf('data-testid="reasons-back"')).toBeGreaterThan(reasons.lastIndexOf('data-reason-chip'));
    expect(byTestId(reasons, 'reasons-back')).toContain('aria-keyshortcuts="Escape"');
    expect(byTestId(reasons, 'reasons-back')).not.toContain('aria-expanded');
    // a VAT gap below the rate never reads "מעל" (R4)
    const vat = byTestId(bar(ctl(ROWS.VAT_MISMATCH, { asking: { id: ROWS.VAT_MISMATCH.id, origin: 'bar' } })), 'desk-cost-line');
    expect(text(vat)).toBe('המע״מ בחשבונית נמוך מהשיעור ב־1.70 ₪.');
  });

  it('single keys off: no key cap and no aria-keyshortcuts anywhere, except "חזרה"\'s Escape', () => {
    const off = bar(ctl(manager(BASE)), { singleKeys: false, viewerRole: 'manager' });
    expect(byTestId(off, 'decide-escalate')).not.toBe(''); // the three buttons are all there
    expect(off).not.toMatch(/data-kbd=""/);
    expect(off).not.toContain('aria-keyshortcuts');
    const asking = bar(ctl(BASE, { asking: { id: BASE.id, origin: 'bar' } }), { singleKeys: false });
    expect(count(asking, /aria-keyshortcuts=/g)).toBe(1);
    expect(byTestId(asking, 'reasons-back')).toContain('aria-keyshortcuts="Escape"');
    expect(count(asking, /data-kbd=""/g)).toBe(1); // Esc always works
  });

  it('the landing (single): the narrow view at every width — no xl: class anywhere in the bar; caps hidden by CSS', () => {
    for (const c of [ctl(BASE), ctl(BASE, { asking: { id: BASE.id, origin: 'bar' } }), ctl(manager(ROWS.QTY_SHORT))]) {
      const html = byTestId(bar(c, { mode: 'single', viewerRole: 'manager' }), 'decision-bar');
      expect(html).not.toBe('');
      expect(html).not.toContain('xl:');
      expect(classOf(html, 'data-testid="decision-bar"')).toContain('[&_[data-kbd]]:hidden');
    }
    const body = byTestId(panel(ctl(BASE), { mode: 'single' }), 'approval-evidence');
    expect(byTestId(body, 'match-table')).not.toContain('xl:');
    // INV-04 slice 10: the landing says what the desk says (it is narrowed to one invoice, and so are the counts).
    const four = { ...SUMMARY, byRouting: [{ role: 'owner' as const, count: 4, unroutedCount: 0, openAgorot: { excl: 0, incl: 0, vat: 0 }, mine: true, canAct: true, actCount: 4 }] };
    expect(text(byTestId(bar(ctl(BASE, { summary: four }), { mode: 'single' }), 'desk-next-line'))).toBe('אחריו נשארים עוד 3 פערים');
  });

  it('notes: a status line for a changed amount (with its basis), an alert with retry for an error, never a red ₪', () => {
    const changed = bar(ctl(BASE, { note: { kind: 'amountChanged', amountAgorot: 9000 } }));
    expect(changed).toMatch(/<p role="status"[^>]*>/);
    expect(text(outer(changed, 'role="status"'))).toBe('הסכום לבקשת הזיכוי השתנה ל־90.00 ₪ לפני מע״מ, בדקו ואשרו שוב');
    const error = bar(ctl(BASE, { note: { kind: 'error' } }));
    const alert = outer(error, 'role="alert"');
    expect(text(alert)).toBe('ההחלטה לא נשמרה. נסו שוב.נסו שוב');
    expect(alert).not.toMatch(/\d\.\d{2}/);
    expect(byTestId(error, 'decide-approve')).not.toMatch(/\sdisabled=""|aria-busy/); // the primary stays enabled
    expect(text(outer(bar(ctl(BASE, { note: { kind: 'batchError', text: 'השרת סירב לאישור ודבר לא השתנה' } })), 'role="alert"'))).toBe(
      'השרת סירב לאישור ודבר לא השתנה',
    );
  });

  it('the toast sits in the bar below 1280 and on the landing; at the desk it belongs to the queue column', () => {
    const undo = { text: 'נוסף לבקשת הזיכוי · 104.80 ₪ לפני מע״מ', sentAt: 1_000, capAt: 13_000, instant: false, failed: false, busy: false, ids: [BASE.id], bulk: false };
    const narrow = bar(ctl(BASE, { undo }), { wide: false });
    const toast = byTestId(narrow, 'approvals-undo');
    expect(toast).not.toBe('');
    expect(byTestId(narrow, 'decision-bar').indexOf('approvals-undo')).toBeLessThan(byTestId(narrow, 'decision-bar').indexOf('decide-pair'));
    expect(byTestId(toast, 'approvals-undo-button')).not.toContain('aria-keyshortcuts'); // no Z cap in the bar
    expect(byTestId(bar(ctl(BASE, { undo })), 'approvals-undo')).toBe('');
    // no current gap, the toast alone keeps the bar (the landing's last decision)
    expect(byTestId(bar(ctl(null, { undo }), { mode: 'single', wide: false }), 'approvals-undo')).not.toBe('');
  });
});

// ── "approve the whole invoice" ───────────────────────────────────────────────────────────────

describe('approve the whole invoice (§5.8)', () => {
  const a = row({ id: 'g-a', severity: 'warn', claimAgorot: 10000 });
  const b = row({ id: 'g-b', severity: 'warn', claimAgorot: 5000, productName: 'שמן קנולה' });
  const group = (rows: QueueItem[]) => ctl(rows[0]!, { live: rows, siblings: rows });

  it('qualifying invoice: a secondary button with the Σ, the basis beside it (outside the button)', () => {
    const html = panel(group([a, b]));
    const box = byTestId(html, 'desk-group');
    expect(text(byTestId(box, 'desk-group-more'))).toBe('עוד פער אחד בחשבונית');
    const button = byTestId(box, 'group-approve');
    expect(text(button)).toBe('אשרו את כל החשבונית · 150.00 ₪');
    expect(classOf(box, 'data-testid="group-approve"')).not.toContain('bg-primary-bold');
    expect(button).not.toContain('לפני מע״מ');
    expect(text(box)).toContain('לפני מע״מ');
    expect(byTestId(box, 'group-why')).toBe('');
  });

  it('a block row or a VAT gap: one line says why, no button (R6)', () => {
    const blocking = text(byTestId(panel(group([a, row({ id: 'g-c', severity: 'block' })])), 'group-why'));
    expect(blocking).toBe('יש בחשבונית פער חוסם: החליטו על כל פער לבד');
    const vat = byTestId(panel(group([a, row({ ...ROWS.VAT_MISMATCH, id: 'g-v' })])), 'desk-group');
    expect(text(byTestId(vat, 'group-why'))).toBe('יש בחשבונית פער מע״מ: החליטו על כל פער לבד');
    expect(byTestId(vat, 'group-approve')).toBe('');
  });

  it('INV-04: only the gaps the viewer may decide join the invoice; on a gap the viewer only reads, no group at all', () => {
    // The manager: two own gaps and the owner's on the same invoice (the desk lists every open gap).
    const ownerGap = row({ id: 'g-o', severity: 'warn', claimAgorot: 7000, requiredRole: 'owner', waitingOn: 'owner', routing: 'owner', canAct: false });
    const html = panel(ctl(a, { live: [a, b, ownerGap], siblings: [a, b] }), { viewerRole: 'manager' });
    expect(text(byTestId(byTestId(html, 'desk-group'), 'group-approve'))).toBe('אשרו את כל החשבונית · 150.00 ₪'); // never 220.00
    expect(byTestId(panel(ctl(ownerGap, { live: [a, b, ownerGap], siblings: [a, b] }), { viewerRole: 'manager' }), 'desk-group')).toBe('');
  });

  it('over the cap: why, with the cap; a single gap: no group at all', () => {
    const over = text(byTestId(panel(group([a, row({ id: 'g-d', claimAgorot: 15000 })])), 'group-why'));
    expect(over).toBe('מעל 200.00 ₪ לחשבונית: החליטו על כל פער לבד');
    expect(byTestId(panel(ctl(a)), 'desk-group')).toBe('');
  });
});

// ── INV-04 slice 6 · a gap passed on ───────────────────────────────────────────────────────────────────────────
describe('INV-04 slice 6 · a gap passed on: by whom and when, the note for the owner', () => {
  const passedOn = row({
    ...BASE,
    requiredRole: 'owner',
    waitingOn: 'owner',
    routing: 'owner',
    resolutionStatus: 'escalated',
    message: 'הספק התקשר, נא להחליט',
    passedOn: { byRole: 'manager', at: new Date('2026-10-22T07:05:00.000Z'), waitedDays: 2, carried: false },
  });

  it('every viewer reads "הועבר לבעלים · ניהול · {date · time}" in the restaurant\'s zone', () => {
    expect(text(byTestId(panel(ctl(passedOn)), 'desk-passed-on'))).toBe('הועבר לבעלים · ניהול · 22.10.2026 · 10:05');
    const forManager = panel(ctl({ ...passedOn, canAct: false }), { viewerRole: 'manager' });
    expect(text(byTestId(forManager, 'desk-passed-on'))).toBe('הועבר לבעלים · ניהול · 22.10.2026 · 10:05');
    // Carried through a re-match: the role alone.
    const carried = { ...passedOn, passedOn: { byRole: 'manager' as const, at: null, waitedDays: null, carried: true } };
    expect(text(byTestId(panel(ctl(carried)), 'desk-passed-on'))).toBe('הועבר לבעלים · ניהול');
  });

  it('the owner reads the note ("ההערה לבעלים: …"); the manager who passed it does not, and reads the sentence instead of buttons', () => {
    expect(text(byTestId(panel(ctl(passedOn)), 'desk-passed-on-note'))).toBe('ההערה לבעלים: הספק התקשר, נא להחליט');
    const forManager = panel(ctl({ ...passedOn, canAct: false }), { viewerRole: 'manager' });
    expect(byTestId(forManager, 'desk-passed-on-note')).toBe('');
    expect(text(byTestId(bar(ctl({ ...passedOn, canAct: false }), { viewerRole: 'manager' }), 'gap-readonly'))).toBe(
      'ההחלטה אצל הבעלים, ואין צורך בפעולה מצדכם.',
    );
  });

  it('no line for a gap that was never passed on, or one with no role recorded', () => {
    expect(byTestId(panel(ctl(BASE)), 'desk-passed-on')).toBe('');
    const noRole = { ...passedOn, passedOn: { byRole: null, at: null, waitedDays: null, carried: false } };
    expect(byTestId(panel(ctl(noRole)), 'desk-passed-on')).toBe('');
  });
});

// ── INV-04 slice 5 · the row: the days it has waited, and why ─────────────────────────────────────────────────────
describe('INV-04 slice 5 · a queue row: its days and its why line', () => {
  const rowHtml = (r: QueueItem, locale: 'he' | 'en' = 'he') =>
    renderToStaticMarkup(
      h(
        I18nProvider,
        { locale },
        h(
          NowProvider,
          { value: NOW },
          h(QueueRow, { v: { row: r, state: 'open', result: null, current: false, checked: false, roving: false }, c: ctl(r), selectable: true }),
        ),
      ),
    );
  const blocking = row({
    ...BASE,
    type: 'QTY_OVER',
    severity: 'block',
    reason: { ruleId: 'severity-block', kind: 'billed_over_received', blockPricePercent: null, bandAgorot: null },
  });

  it('the meta is the days since the gap waits where it is, on the restaurant\'s calendar ("יומיים"), never the due date', () => {
    const html = rowHtml(BASE);
    expect(text(byTestId(html, 'card-evidence'))).toContain('יומיים');
    expect(text(byTestId(html, 'card-evidence'))).not.toContain('לתשלום עד');
  });

  it('the why line: INV-00\'s phrase with a full stop for a rule the owner read; none for the others; English starts upper-case', () => {
    expect(text(byTestId(rowHtml(blocking), 'row-why'))).toBe('חיוב על יותר ממה שהתקבל חוסם תשלום.');
    expect(byTestId(rowHtml(blocking), 'row-kind')).toBe('');
    // No phrase for its rule yet: the gap's kind stands there, so no row loses it.
    expect(byTestId(rowHtml(BASE), 'row-why')).toBe('');
    expect(text(byTestId(rowHtml(BASE), 'row-kind'))).toBe('מחיר גבוה מהמצופה');
    // The reason is never cut (the owner's approval of 31.12.2026, Unslop item 21).
    expect(byTestId(rowHtml(blocking), 'row-reason')).not.toContain('truncate');
    expect(text(byTestId(rowHtml(blocking, 'en'), 'row-why'))).toMatch(/^[A-Z][^.]*\.$/);
    // After the sub line: DS3-04's `span:nth-child(2) > span:nth-child(2)` still reads the sub line.
    const cell = byTestId(rowHtml(blocking), 'card-evidence');
    expect(cell.indexOf('data-testid="row-why"')).toBeGreaterThan(cell.indexOf('text-row-sub'));
  });
});

// ── the second line of a row, of an open gap and of a decided one ────────────────────────────────────────────────
describe('a queue row: its second line is never cut, and the invoice\'s number stands whole', () => {
  const VAT = { type: 'VAT_MISMATCH', productName: null, productNameEn: null } as const;
  const view = { current: false, roving: false };
  const open = (r: QueueItem) => h(QueueRow, { v: { ...view, row: r, state: 'open', result: null, checked: false }, c: ctl(r), selectable: true });
  const decided = (r: QueueItem) => {
    const decision = {
      gapId: r.id, result: 'credit', at: new Date(NOW), role: 'owner', inPlaceOf: null, amountAgorot: 170, basis: 'vat', reasonCode: null, reasonText: null, byYou: true,
    };
    const g = { kind: 'decided', count: 1, amountAgorot: { excl: 0, incl: 0, vat: 170 }, rows: [{ ...view, row: { ...r, decision } }] };
    return h(DecidedSection, { g, c: ctl(null), today: new Date(NOW) });
  };

  describe.each([
    ['an open gap', open],
    ['a decided gap', decided],
  ])('%s', (_kind, draw) => {
    const line = (over: Partial<QueueItem> = {}, locale: 'he' | 'en' = 'he') =>
      byTestId(renderToStaticMarkup(h(I18nProvider, { locale }, h(NowProvider, { value: NOW }, draw(row({ ...BASE, ...over }))))), 'row-sub');

    it('is the supplier and the number, after the basis of an amount that is not before VAT', () => {
      expect(text(line())).toBe('משקאות שטיינברג · ST-24108');
      expect(text(line(VAT))).toBe('המע״מ עצמו, משקאות שטיינברג · ST-24108');
      expect(text(line({ ...VAT, type: 'DUPLICATE_INVOICE' }))).toBe('כולל מע״מ, משקאות שטיינברג · ST-24108');
      expect(text(line(VAT, 'en'))).toBe('The VAT itself, Steinberg Drinks · ST-24108');
    });

    it('is the supplier alone when the invoice has no number, with no dot left over', () => {
      expect(text(line({ invoiceNumber: null }))).toBe('משקאות שטיינברג');
      expect(text(line({ ...VAT, invoiceNumber: null }))).toBe('המע״מ עצמו, משקאות שטיינברג');
    });

    it('wraps in place of losing its end: after the basis first, and never inside a number that the column can hold', () => {
      const html = line(VAT);
      expect(html).not.toContain('truncate');
      expect(text(outer(html, 'class="inline-block max-w-full"'))).toBe('משקאות שטיינברג · ST-24108');
      expect(text(outer(html, 'class="inline-block max-w-full [overflow-wrap:anywhere]"'))).toBe('ST-24108');
    });
  });
});

// ── INV-04 slice 7 · "הוחלט היום" ───────────────────────────────────────────────────────────────────────────────
describe('INV-04 slice 7 · "הוחלט היום": its rows, a picked gap\'s grey evidence and its bar', () => {
  const D = (id: string, o: Partial<DecidedItem['decision']> = {}, r: Partial<QueueItem> = {}): DecidedItem => ({
    ...BASE,
    ...r,
    id,
    resolutionStatus: 'accepted',
    canAct: false,
    decision: {
      gapId: id,
      result: 'credit',
      at: new Date('2026-10-22T07:05:00.000Z'),
      role: 'owner',
      inPlaceOf: null,
      amountAgorot: 3870,
      basis: 'excl',
      reasonCode: null,
      reasonText: null,
      byYou: true,
      ...o,
    },
  });
  const group = (rows: DecidedItem[], o: Partial<DecidedGroupView> = {}): DecidedGroupView => ({
    kind: 'decided',
    count: rows.length,
    amountAgorot: { excl: rows.reduce((n, r) => n + r.decision.amountAgorot, 0), incl: 0, vat: 0 },
    rows: rows.map((row, i) => ({ row, current: false, roving: i === 0 })),
    ...o,
  });
  const section = (g: DecidedGroupView, c: DeskController = ctl(null)) =>
    render(h(NowProvider, { value: NOW }, h(DecidedSection, { g, c, today: new Date(NOW) })));
  const rowOf = (html: string, id: string) => outer(html, `data-id="${id}"`);

  it('the head: "הוחלט היום", the count and the ₪ with its basis; no note; one grid', () => {
    const html = section(group([D('d1'), D('d2', { amountAgorot: 1290 })]));
    const head = text(outer(html, 'id="desk-group-decided-h"'));
    expect(head).toContain(gapHe.decided.today);
    expect(head).toContain('2');
    expect(head).toContain('51.60');
    expect(head).toContain('לפני מע״מ');
    expect(byTestId(html, 'desk-group-note')).toBe('');
    expect(count(html, /role="grid"/g)).toBe(1);
    expect(byTestId(html, 'desk-group-decided')).toContain('data-count="2"');
  });

  it('a row: the grey dot, the item, the result and the role on both results, the decision\'s ₪; no checkbox, no why line', () => {
    const html = section(
      group([
        D('credit'),
        D('billed', { result: 'as_billed', role: 'manager' }),
        D('inplace', { inPlaceOf: 'manager' }),
        D('norole', { role: null }),
        D('checked', { result: 'reviewed', amountAgorot: 0 }),
      ]),
    );
    const credit = rowOf(html, 'credit');
    expect(credit).toContain('data-testid="approval-decided-row"');
    expect(credit).toContain('data-dot="neutral"');
    expect(text(byTestId(credit, 'decided-result'))).toBe(`${gapHe.result.credit} · ${gapHe.role.owner.bare}`);
    expect(text(byTestId(rowOf(html, 'billed'), 'decided-result'))).toBe(`הפער: ${gapHe.result.asBilled} · ${gapHe.role.manager.bare}`);
    expect(text(byTestId(rowOf(html, 'inplace'), 'decided-result'))).toBe(`${gapHe.result.credit} · בעלים, במקום הניהול`);
    expect(text(byTestId(rowOf(html, 'norole'), 'decided-result'))).toBe(gapHe.result.credit);
    expect(figures(byTestId(credit, 'decided-amount'))).toEqual([38.7]);
    expect(byTestId(rowOf(html, 'checked'), 'decided-amount')).toBe(''); // never ₪0
    expect(html).not.toContain('data-testid="card-select"');
    expect(html).not.toContain('data-testid="row-why"');
    expect(credit).not.toContain('data-dot="leak"');
    expect(credit).not.toContain('data-dot="warn"');
  });

  it('one tab stop, on the row the controller names; the picked row is aria-current', () => {
    const g = group([D('d1'), D('d2')]);
    const picked = { ...g, rows: [{ ...g.rows[0]!, roving: false }, { ...g.rows[1]!, current: true, roving: true }] };
    const html = section(picked);
    expect(rowOf(html, 'd1')).toContain('tabindex="-1"');
    expect(rowOf(html, 'd2')).toContain('tabindex="0"');
    expect(rowOf(html, 'd2')).toContain('aria-current="true"');
    expect(rowOf(html, 'd1')).not.toContain('aria-current');
    expect(section(group([]))).toBe('');
  });

  it('decidedResultText: a credit without the prefix; paid as billed and not a duplicate with "הפער:"', () => {
    expect(decidedResultText(D('a'), 'he')).toBe(gapHe.result.credit);
    expect(decidedResultText(D('a', { result: 'as_billed' }), 'he')).toBe(`הפער: ${gapHe.result.asBilled}`);
    expect(decidedResultText(D('a', { result: 'not_duplicate' }), 'he')).toBe(`הפער: ${gapHe.result.asBilled}`);
    expect(decidedResultText(D('a', { result: 'duplicate_held' }), 'he')).toBe(gapHe.result.duplicateHeld);
  });

  it('the bar: a tick, the result, "{date · time} · {role} · {reason}" in the restaurant\'s zone; no button, no next line', () => {
    const d = D('d1', { result: 'as_billed', reasonCode: 'price_agreed' });
    const html = bar(ctl(null, { decided: d }));
    expect(byTestId(html, 'decision-bar')).toContain('data-variant="decided"');
    expect(text(byTestId(html, 'decided-bar-result'))).toBe(gapHe.result.asBilled);
    expect(text(byTestId(html, 'decided-bar-hint'))).toBe(`22.10.2026 · 10:05 · ${gapHe.role.owner.bare} · ${apHe.reasons.price_agreed}`);
    expect(byTestId(html, 'decided-bar')).toContain('<svg');
    expect(html).not.toMatch(/data-testid="decide-/);
    expect(html).not.toContain('desk-next-line');
    // Typed words are the person's own (isolated); no role recorded: the time and the reason; neither: the time.
    const typed = bar(ctl(null, { decided: D('d2', { role: null, reasonText: 'סוכם בטלפון' }) }));
    expect(text(byTestId(typed, 'decided-bar-hint'))).toBe('22.10.2026 · 10:05 · סוכם בטלפון');
    expect(byTestId(typed, 'decided-bar-hint')).toContain('<bdi>');
    expect(text(byTestId(bar(ctl(null, { decided: D('d3', { role: null }) })), 'decided-bar-hint'))).toBe('22.10.2026 · 10:05');
    expect(text(byTestId(bar(ctl(null, { decided: D('d4') })), 'decided-bar-hint'))).toBe(`22.10.2026 · 10:05 · ${gapHe.role.owner.bare}`);
  });

  it('the evidence in grey: the result as the pill, no waiting pill, its place over every group, no who line', () => {
    const d = D('d1', {}, { severity: 'warn', invoiceLineId: 'line-1' });
    const html = panel(ctl(null, { decided: d, position: { index: 5, total: 6 }, canPrev: true, canNext: false }));
    const ev = byTestId(html, 'approval-evidence');
    expect(ev).toContain(`data-id="d1"`);
    expect(ev).toContain('data-state="decided"');
    expect(text(byTestId(html, 'desk-pill-severity'))).toBe(gapHe.result.credit);
    expect(byTestId(html, 'desk-pill-waiting')).toBe('');
    expect(text(byTestId(html, 'desk-position'))).toBe('5 מתוך 6');
    expect(byTestId(html, 'desk-who')).toBe('');
    expect(byTestId(html, 'desk-claim-note')).toBe('');
    expect(byTestId(html, 'desk-effect')).toBe('');
    expect(byTestId(html, 'desk-group')).toBe(''); // no "approve the whole invoice"
    // The flagged cell and the paper's line in the neutral grey, never the warning's tint.
    expect(html).not.toContain('bg-warn-subtle');
    expect(html).toContain('bg-surface-sunken');
    expect(classOf(html, 'data-testid="desk-paper-hit"')).toContain('bg-surface-sunken');
    // The bar under it is the decided bar.
    expect(byTestId(html, 'decided-bar')).not.toBe('');
    // An open gap of the same kind keeps its warning tint (control).
    expect(panel(ctl(row({ id: 'open', severity: 'warn', invoiceLineId: 'line-1' })))).toContain('bg-warn-subtle');
  });

  it('the owner, 31.12: where the rows are not on screen, the empty evidence links to "הוחלט היום"; never at the desk from 1280 px', () => {
    const g = group([D('d1'), D('d2', { amountAgorot: 1290 })]);
    const focusHeading = vi.fn();
    const c = ctl(null, { decidedGroup: g, focusHeading });
    const link = (html: string) => byTestId(html, 'desk-decided-link');
    // Narrow desk and the one-invoice landing (any width): the link, in the group head's words and count.
    for (const o of [{ wide: false }, { mode: 'single' as const, wide: true }, { mode: 'single' as const, wide: false }]) {
      const html = panel(c, o);
      expect(link(html), JSON.stringify(o)).not.toBe('');
      expect(text(link(html))).toContain('הוחלט היום');
      expect(text(link(html))).toContain('2');
      expect(byTestId(html, 'approvals-empty')).toContain('desk-decided-link');
    }
    // The desk from 1280 px: the group is on screen beside the empty evidence, so no link.
    expect(link(panel(c, { wide: true }))).toBe('');
    // Nothing decided today (no group, or a group with no row): no link, and no empty room kept for it.
    for (const decidedGroup of [null, group([])]) {
      const html = panel(ctl(null, { decidedGroup, focusHeading }), { wide: false });
      expect(link(html)).toBe('');
      expect(byTestId(html, 'approvals-empty')).not.toContain('mt-3 flex justify-center');
    }
    // A gap open: the evidence is that gap's, no empty state and no link.
    expect(link(panel(ctl(BASE, { decidedGroup: g, focusHeading }), { wide: false }))).toBe('');
  });

});

// ── INV-04 slice 10 · the keys legend by the current row ──────────────────────────────────────────────────────────
describe('INV-04 slice 10 · the keys legend draws only what the current row allows', () => {
  const legend = (keys: { decide: 'claimPay' | 'duplicate' | 'review' | 'link' | null; escalate: boolean; undo: boolean }) =>
    text(render(h(KeysLegend, { singleKeys: true, asking: false, keys, onOpenHelp: noop })));
  it('J K always; 1 and 2 by the bar\'s kind; 3 "לבעלים" where allowed; Z only while an undo is live', () => {
    expect(legend({ decide: null, escalate: false, undo: false })).toBe('JKמעבר');
    expect(legend({ decide: 'claimPay', escalate: true, undo: true })).toBe('JKמעבר1בקשת זיכוי2כפי שחויב3לבעליםZביטול');
    expect(legend({ decide: 'duplicate', escalate: false, undo: false })).toBe('JKמעבר1אל תשלמו2שלמו');
    expect(legend({ decide: 'review', escalate: false, undo: false })).toBe('JKמעבר1סמנו כנבדק');
    expect(legend({ decide: 'link', escalate: false, undo: false })).toBe('JKמעבר1שייכו להזמנה2כפי שחויב');
  });
});
