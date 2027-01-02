// INV-04 slice 1 · the desk's decision bar, byte for byte. The bar is rebuilt from the exported decision's views
// (gap-decision/views.tsx); these snapshots were recorded from DS3-04's own decision-bar.tsx (at b652151b, the base of
// this package) before the rebuild, and the rebuilt bar must render every case of the matrix exactly as it did: the
// variants, both layouts, the widths, the key caps, the roles, the notes, the question, the undo and a selection.
// UI-1 recorded them again: below the desk the two decisions now stand side by side inside the page's margins. Its
// 346 cases were compared with the recorded ones without their class attributes, and not one differs: the same
// elements, words, sums, roles and aria, in the same order. The places themselves are in decision-bar-pinned.test.ts.
// Each case is kept as the SHA-256 of its markup and its length (the full markup of 292 cases would be ~730 KB);
// to see a difference, render the case and compare it with the same case on the commit that recorded it.
import '@/lib/components/__tests__/reactGlobal';
import { createHash } from 'node:crypto';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '@/lib/i18n/client';
import { DecisionBar, type DecisionBarProps } from '../decision-bar';
import type { DeskController, QueueItem, QueueSummary, RowNote, UndoView } from '../desk-types';

const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const render = (el: ReactElement) => renderToStaticMarkup(h(I18nProvider, { locale: 'he' }, el));
/** The markup's fingerprint: equal markup, equal fingerprint. */
const digest = (html: string) => `${createHash('sha256').update(html).digest('hex')} · ${html.length}`;
const noop = () => undefined;

const BASE: QueueItem = {
  id: 'g-1',
  type: 'PRICE_HIGHER',
  severity: 'warn',
  resolutionStatus: 'open',
  requiredRole: 'manager',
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
  waitingOn: 'manager',
  reason: { ruleId: null, kind: 'other', blockPricePercent: null, bandAgorot: null },
  passedOn: null,
  routing: 'manager',
  shared: false,
  since: new Date('2026-10-20T08:00:00.000Z'),
  claimBasis: 'excl',
};
const row = (o: Partial<QueueItem>): QueueItem => ({ ...BASE, ...o });

const SUMMARY: QueueSummary = {
  count: 3,
  blockers: 1,
  oldestAt: null,
  claimableIls: 296,
  duplicateIls: 0,
  vatIls: 0,
  toDecide: { count: 3, amountIls: 296 },
  toReview: { count: 0 },
  pageHeld: { count: 0 },
  others: { count: 0, amountIls: 0, byRole: [] },
  byRouting: [],
  supplierChecks: null,
  invoices: { count: 0, totalInclVatAgorot: 0 },
  timeZone: 'Asia/Jerusalem',
};

/** The variants of the bar, each by its row (and the state the controller reports). */
const VARIANTS: Record<string, { row: QueueItem; state?: 'open' | 'elsewhere' }> = {
  claim: { row: BASE },
  claimed: { row: row({ claimed: true, claimable: false, claimAgorot: 0 }) },
  zeroClaim: { row: row({ claimAgorot: 0 }) },
  cappedClaim: { row: row({ claimAgorot: 5000 }) },
  duplicate: {
    row: row({ type: 'DUPLICATE_INVOICE', requiredRole: 'bookkeeper', waitingOn: 'bookkeeper', routing: 'bookkeeper', claimAgorot: 0, claimable: false }),
  },
  duplicateClaimable: { row: row({ type: 'DUPLICATE_INVOICE', requiredRole: 'bookkeeper', waitingOn: 'bookkeeper', routing: 'bookkeeper' }) },
  review: { row: row({ type: 'PRICE_LOWER', claimable: false, claimAgorot: 0 }) },
  link: { row: row({ type: 'UNORDERED_ARRIVAL', claimable: false, claimAgorot: 0 }) },
  ownerRouted: { row: row({ requiredRole: 'owner', waitingOn: 'owner', routing: 'owner' }) },
  conflict: { row: BASE, state: 'elsewhere' },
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
    position: current ? { index: 1, total: 3 } : null,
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

const bar = (c: DeskController, o: Partial<DecisionBarProps> = {}) =>
  render(h(DecisionBar, { c, mode: 'desk', singleKeys: true, wide: true, viewerRole: 'owner', ...o } satisfies DecisionBarProps));

const BLOCK = { title: 'עמוד פתוח', body: 'עמוד של החשבונית הזאת עדיין פתוח בתיבת הקליטה, החליטו עליו קודם', cta: 'להחלטה על העמוד', href: '/dashboard/inbox/compare?invoice=inv-1' };
const UNDO: UndoView = { text: 'נוסף לבקשת הזיכוי · ‏104.80 ₪ לפני מע״מ', sentAt: 1_000, capAt: 13_000, instant: true, failed: false, busy: false, ids: ['g-0'], bulk: false };
const NOTES: Record<string, RowNote> = {
  amountChanged: { kind: 'amountChanged', amountAgorot: 9000 },
  escalatedToYou: { kind: 'escalatedToYou' },
  error: { kind: 'error' },
  forbidden: { kind: 'forbidden' },
  batchError: { kind: 'batchError', text: 'ההחלטה לא נשמרה לכל החשבונית' },
};

describe('DecisionBar, byte for byte with DS3-04 (golden)', () => {
  it('every variant × layout × width × key caps × role', () => {
    for (const [name, v] of Object.entries(VARIANTS)) {
      for (const mode of ['desk', 'single'] as const) {
        for (const wide of [true, false]) {
          for (const singleKeys of [true, false]) {
            for (const viewerRole of ['owner', 'manager', 'bookkeeper']) {
              const c = ctl(v.row, {
                mode,
                currentState: v.state ?? 'open',
                elsewhereText: v.state === 'elsewhere' ? 'כבר הוחלט ע״י בעלים · נוסף לבקשת הזיכוי' : null,
              });
              expect(digest(bar(c, { mode, wide, singleKeys, viewerRole }))).toMatchSnapshot(`${name} · ${mode} · ${wide ? 'wide' : 'narrow'} · keys ${singleKeys ? 'on' : 'off'} · ${viewerRole}`);
            }
          }
        }
      }
    }
  });

  it('the page question (the blocked prop), the notes, the question, the undo, a selection, no gap', () => {
    for (const mode of ['desk', 'single'] as const) {
      for (const wide of [true, false]) {
        const tag = `${mode} · ${wide ? 'wide' : 'narrow'}`;
        expect(digest(bar(ctl(BASE, { mode }), { mode, wide, blocked: BLOCK, viewerRole: 'manager' }))).toMatchSnapshot(`blocked · ${tag}`);
        for (const [n, note] of Object.entries(NOTES)) {
          expect(digest(bar(ctl(BASE, { mode, note }), { mode, wide }))).toMatchSnapshot(`note ${n} · ${tag}`);
        }
        expect(digest(bar(ctl(BASE, { mode, asking: { id: BASE.id, origin: 'bar' } }), { mode, wide }))).toMatchSnapshot(`asking · ${tag}`);
        expect(
          digest(
            bar(
              ctl(row({ type: 'DUPLICATE_INVOICE', requiredRole: 'bookkeeper', waitingOn: 'bookkeeper', routing: 'bookkeeper' }), {
                mode,
                asking: { id: BASE.id, origin: 'queue' },
              }),
              { mode, wide, viewerRole: 'bookkeeper' },
            ),
          ),
        ).toMatchSnapshot(`asking duplicate · ${tag}`);
        expect(digest(bar(ctl(BASE, { mode, undo: UNDO }), { mode, wide }))).toMatchSnapshot(`undo · ${tag}`);
        expect(digest(bar(ctl(null, { mode, undo: UNDO }), { mode, wide }))).toMatchSnapshot(`undo, no gap · ${tag}`);
        expect(digest(bar(ctl(BASE, { mode, undo: { ...UNDO, failed: true, text: 'כבר אי אפשר לבטל.' } }), { mode, wide }))).toMatchSnapshot(`undo failed · ${tag}`);
        const selection = { ids: new Set<string>(['g-9']), rows: [], sumAgorot: 0, disabled: false, reason: null, note: null, busy: false };
        expect(digest(bar(ctl(BASE, { mode, selection }), { mode, wide }))).toMatchSnapshot(`selection · ${tag}`);
        expect(digest(bar(ctl(null, { mode }), { mode, wide }))).toMatchSnapshot(`no gap · ${tag}`);
      }
    }
  });
});

// INV-04 slice 3 · a gap the viewer may not decide (the desk lists every open gap): the read-only form, recorded from
// this package's bar (no DS3-04 counterpart: DS3-04's desk listed only the viewer's own gaps). The 292 cases above
// stay as they are: every row there is one its viewer may decide.
describe('DecisionBar, read-only (golden, INV-04)', () => {
  it('read-only × layout × width × key caps × role, and under a page question', () => {
    const RO: Record<string, QueueItem> = {
      ownerGap: row({ requiredRole: 'owner', waitingOn: 'owner', routing: 'owner', canAct: false }),
      managerGap: row({ requiredRole: 'manager', waitingOn: 'manager', routing: 'manager', canAct: false }),
      duplicateGap: row({ type: 'DUPLICATE_INVOICE', requiredRole: 'bookkeeper', waitingOn: 'bookkeeper', routing: 'bookkeeper', canAct: false }),
    };
    for (const [name, r] of Object.entries(RO)) {
      for (const mode of ['desk', 'single'] as const) {
        for (const wide of [true, false]) {
          for (const singleKeys of [true, false]) {
            for (const viewerRole of ['manager', 'bookkeeper']) {
              expect(digest(bar(ctl(r, { mode }), { mode, wide, singleKeys, viewerRole }))).toMatchSnapshot(
                `read-only ${name} · ${mode} · ${wide ? 'wide' : 'narrow'} · keys ${singleKeys ? 'on' : 'off'} · ${viewerRole}`,
              );
            }
          }
        }
      }
      for (const mode of ['desk', 'single'] as const) {
        expect(digest(bar(ctl(r, { mode }), { mode, wide: true, blocked: BLOCK, viewerRole: 'manager' }))).toMatchSnapshot(
          `read-only ${name} blocked · ${mode}`,
        );
      }
    }
  });
});
