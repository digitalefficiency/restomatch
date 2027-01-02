// INV-01 · the lines by the three documents and what happened (SPEC §4.7, §4.8; acceptance 8, 9, 15).
import { describe, expect, it } from 'vitest';
import type { DecisionRecord, DetailFinding, DetailLine, HistoryEvent, InvoiceDetail } from '@/lib/invoices/types';
import { amountText } from '@/lib/invoices/words';
import { chainOf, historyItems, lineIdOfHash, lineRows, visibleLines } from '../screen-model';

const finding = (over: Partial<DetailFinding>): DetailFinding =>
  ({ id: 'g1', type: 'QTY_OVER', severity: 'block', resolutionStatus: 'open', deltaAgorot: 3870, basis: 'excl', decision: null, ...over }) as DetailFinding;
const line = (id: string, findings: DetailFinding[] = []): DetailLine =>
  ({ id, name: id, qtyOrdered: 1, qtyReceived: 1, qtyBilled: 1, unit: null, unitPriceBilled: 1, expectedPrice: 1, notCounted: false, ocrConfidenceLine: 1, findings }) as unknown as DetailLine;
const decision = (over: Partial<DecisionRecord> = {}): DecisionRecord =>
  ({ gapId: 'g9', result: 'credit', role: 'owner', inPlaceOf: null, at: new Date('2026-12-06T08:00:00Z'), amountAgorot: 3870, basis: 'excl', reasonCode: null, reasonText: null, ...over }) as DecisionRecord;

describe('lineRows: a row is a gap row only for one of the screen\'s gaps', () => {
  const d = {
    lines: [
      line('tomatoes', [finding({ id: 'g1', type: 'QTY_OVER' })]),
      line('oil', [finding({ id: 'g2', type: 'PRICE_HIGHER', severity: 'warn', deltaAgorot: 5000 })]),
      // The ₪0 twin: a finding that is not a row of the desk's queue and not decided.
      line('onions', [finding({ id: 'twin', deltaAgorot: 0 })]),
      line('lemons', [finding({ id: 'g9', decision: decision() })]),
      line('parsley'),
    ],
  } as Pick<InvoiceDetail, 'lines'>;
  const open = new Map([
    ['g1', 'block' as const],
    ['g2', 'warn' as const],
  ]);
  const rows = lineRows(d, open, new Set(['g9']));

  it('tints by the open gap\'s level, grey once decided, none for the twin or a clean line', () => {
    expect(rows.map((r) => [r.line.id, r.hit])).toEqual([
      ['tomatoes', 'block'],
      ['oil', 'warn'],
      ['onions', null],
      ['lemons', 'done'],
      ['parsley', null],
    ]);
  });

  it('marks the cells that disagree, and sums the gap before VAT (never ₪0)', () => {
    expect(rows[0]).toMatchObject({ off: { ordered: false, received: true, billed: true, price: false }, gapAgorot: 3870 });
    expect(rows[1]).toMatchObject({ off: { ordered: false, received: false, billed: false, price: true }, gapAgorot: 5000 });
    expect(rows[2]!.gapAgorot).toBeNull();
  });

  it('weights ordered and received for a delivery short of the order, or over it at a warning (rule 5a)', () => {
    const lines = {
      lines: [
        line('short', [finding({ id: 's1', type: 'QTY_SHORT', severity: 'warn' })]),
        line('over', [finding({ id: 'o1', type: 'QTY_OVER', severity: 'warn' })]),
      ],
    } as Pick<InvoiceDetail, 'lines'>;
    const r = lineRows(lines, new Map([['s1', 'warn' as const], ['o1', 'warn' as const]]), new Set());
    expect(r[0]!.off).toEqual({ ordered: true, received: true, billed: false, price: false });
    expect(r[1]!.off).toEqual({ ordered: true, received: true, billed: false, price: false });
  });

  it('shows the gap lines alone by default, with how many more there are', () => {
    expect(visibleLines(rows, false)).toMatchObject({ hidden: 2, switchable: true });
    expect(visibleLines(rows, false).shown.map((r) => r.line.id)).toEqual(['tomatoes', 'oil', 'lemons']);
    expect(visibleLines(rows, true)).toMatchObject({ hidden: 0, switchable: true });
  });

  it('with no gap line, or only gap lines, there is nothing to choose: every line', () => {
    const none = lineRows({ lines: [line('a'), line('b')] } as Pick<InvoiceDetail, 'lines'>, new Map(), new Set());
    expect(visibleLines(none, false)).toMatchObject({ hidden: 0, switchable: false });
    const only = lineRows({ lines: [line('a', [finding({ id: 'g1' })])] } as Pick<InvoiceDetail, 'lines'>, open, new Set());
    expect(visibleLines(only, false)).toMatchObject({ hidden: 0, switchable: false });
  });
});

describe('historyItems: a role beside every act, never a name', () => {
  const at = new Date('2026-12-06T08:30:00Z');
  const base = { at, gapId: null, by: 'system', byYou: false } as const;
  const events: HistoryEvent[] = [
    { ...base, kind: 'decided', gapId: 'g1', by: 'owner', byYou: true, decision: decision({ inPlaceOf: 'manager', reasonText: 'הספק אישר בטלפון' }) },
    { ...base, kind: 'passed_on', gapId: 'g1', by: 'manager', passedOn: { byRole: 'manager', at, waitedDays: 2, carried: false } },
    { ...base, kind: 'routed', gapId: 'g1', role: 'owner', reason: { kind: 'billed_over_received' } },
    { ...base, kind: 'checked', gapsFound: 1 },
    { ...base, kind: 'invoice_read', source: 'photo' },
    { ...base, kind: 'goods_received', by: 'receiver', counted: true },
    { ...base, kind: 'order_sent', by: null },
  ] as HistoryEvent[];
  const items = historyItems(events, 'he', 'Asia/Jerusalem');

  it('words each act as SPEC §4.8 does, newest first as the server sends them', () => {
    expect(items.map((i) => i.text)).toEqual([
      `נוסף לבקשת הזיכוי, ${amountText(3870, 'excl', 'he')}`,
      'הועבר לבעלים',
      'הפער הגיע לבעלים',
      'החשבונית נבדקה מול ההזמנה והקבלה, נמצא פער אחד',
      'החשבונית נקלטה מצילום',
      'הסחורה התקבלה ונספרה',
      'ההזמנה נשלחה לספק',
    ]);
  });

  it('the roles: in whose place, the system, the receipt, nobody recorded; "it was you" is a flag', () => {
    expect(items.map((i) => i.by)).toEqual(['בעלים, במקום הניהול', 'ניהול', 'המערכת', 'המערכת', 'המערכת', 'קבלת סחורה', null]);
    expect(items[0]!.byYou).toBe(true);
    expect(items.slice(1).every((i) => !i.byYou)).toBe(true);
  });

  it('the line under it: the person\'s reason, the rule\'s sentence', () => {
    expect(items[0]!.why).toBe('הספק אישר בטלפון');
    expect(items[2]!.why).toBe('חיוב על יותר ממה שהתקבל חוסם תשלום');
  });

  it('the time on the restaurant\'s clock', () => {
    expect(items[0]!.at).toBe('06.12.2026 · 10:30');
  });

  it('a payment: the day when it is known, the old invoices together, and the mark taken back with its reason', () => {
    const base = { at: new Date('2026-10-25T10:00:00Z'), gapId: null, by: 'bookkeeper', byYou: false } as const;
    const items = historyItems(
      [
        { ...base, kind: 'unmarked_paid', reasonText: 'חשבונית אחרת' },
        { ...base, kind: 'unmarked_paid', reasonText: null },
        { ...base, kind: 'marked_paid', paidOn: '2026-10-24', past: false },
        { ...base, kind: 'marked_paid', paidOn: null, past: true },
      ],
      'he',
      'Asia/Jerusalem',
    );
    expect(items.map((i) => [i.text.replace(/[\u200e\u200f\u2066-\u2069]/g, ''), i.why])).toEqual([
      ['הסימון כשולמה בוטל', 'חשבונית אחרת'],
      ['הסימון כשולמה בוטל', null],
      ['החשבונית סומנה כשולמה, יום התשלום 24.10.2026', null],
      ['החשבונית סומנה כשולמה עם החשבוניות הישנות', null],
    ]);
    expect(items[0]!.by).toBe('הנהלת חשבונות');
  });

  it('a check that found nothing, and an undo', () => {
    const more = historyItems(
      [
        { ...base, kind: 'checked', gapsFound: 0 },
        { ...base, kind: 'checked', gapsFound: 0, cameShort: true },
        { ...base, kind: 'checked', gapsFound: 1, cameShort: true },
        { ...base, kind: 'undone', by: 'owner', undid: 'decision', role: 'owner' },
      ] as HistoryEvent[],
      'he',
      'Asia/Jerusalem',
    );
    expect(more.map((i) => i.text)).toEqual([
      'החשבונית נבדקה מול ההזמנה והקבלה, ולא נמצא פער',
      'החשבונית נבדקה מול ההזמנה והקבלה: חלק מהסחורה לא הגיע ולא חויב',
      'החשבונית נבדקה מול ההזמנה והקבלה, נמצא פער אחד',
      'ההחלטה בוטלה',
    ]);
  });

  it('how the invoice came in: an uploaded file is not one that was typed', () => {
    const read = (source: string, by: string) => historyItems([{ ...base, kind: 'invoice_read', source, by }] as HistoryEvent[], 'he', 'Asia/Jerusalem')[0]!;
    expect(read('upload', 'bookkeeper')).toMatchObject({ text: 'החשבונית הועלתה כקובץ', by: 'הנהלת חשבונות' });
    expect(read('manual', 'bookkeeper')).toMatchObject({ text: 'החשבונית הוקלדה ביד', by: 'הנהלת חשבונות' });
  });
});

describe('chainOf: the phone\'s documents', () => {
  const now = new Date('2026-12-06T12:00:00Z');
  const d = {
    match: { poId: 'po1', poRef: 'PO-1042', grId: 'gr1', grReceivedAt: new Date('2026-12-04T06:00:00Z') },
    orderSentAt: new Date('2026-12-01T06:00:00Z'),
    invoiceDate: new Date('2026-12-05T06:00:00Z'),
    supplierId: 'sup1',
    lines: [line('x', [finding({ id: 'g9', decision: decision() })])],
    headerFindings: [],
  } as unknown as Parameters<typeof chainOf>[0];

  it('the order, the receipt, this invoice, and a credit request opened today', () => {
    expect(chainOf(d, now, 'he', 'Asia/Jerusalem').map((n) => [n.key, n.sub, n.here, n.off])).toEqual([
      ['po', 'PO-1042', false, false],
      ['gr', '04.12.2026', false, false],
      ['invoice', '05.12.2026', true, false],
      ['claim', 'נפתחה היום', false, false],
    ]);
  });

  it('no credit request: "אין", and no link', () => {
    const plain = { ...d, lines: [line('x')] } as typeof d;
    const claim = chainOf(plain, now, 'he', 'Asia/Jerusalem')[3]!;
    expect(claim).toMatchObject({ sub: 'אין', href: null, off: true });
  });
});

describe('lineIdOfHash: a link names a line, and a broken link never takes the screen away', () => {
  it('reads the line from #line-<id>, decoded', () => {
    expect(lineIdOfHash('#line-4f1c2a9e-0000-4000-8000-000000000001')).toBe('4f1c2a9e-0000-4000-8000-000000000001');
    expect(lineIdOfHash('#line-a%2Db')).toBe('a-b');
  });
  it('names no line for another fragment, or none', () => {
    expect(lineIdOfHash('')).toBeNull();
    expect(lineIdOfHash('#history')).toBeNull();
    expect(lineIdOfHash('#line-')).toBeNull();
  });
  it('names no line for a broken percent sequence instead of throwing', () => {
    expect(() => lineIdOfHash('#line-%E0')).not.toThrow();
    expect(lineIdOfHash('#line-%E0')).toBeNull();
    expect(lineIdOfHash('#line-%')).toBeNull();
  });
});
