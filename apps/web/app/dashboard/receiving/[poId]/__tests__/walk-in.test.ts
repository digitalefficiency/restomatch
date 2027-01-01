import { describe, expect, it } from 'vitest';
import { lineKey, MISSING_PATCH, type LineMark } from '@/app/showcase/receiver/_state';
import { createTranslator } from '@/lib/i18n/translate';
import { overview } from '@/lib/i18n/messages/overview';
import { walkIn } from '@/lib/i18n/messages/walkIn';
import { taskRow } from '@/lib/components/notifications/rows';
import type { Task } from '@/lib/components/notifications/model';
import { adaptReconciliation, type PoLineRow } from '../_adapters';
import { dockGaps, mainAction, rowNote, rowState } from '../_dock';
import { adaptCount, walkInLines } from '../_walkIn';

/** Goods that came without an order (owner decision 21): the count compares with nothing. */

const po = { id: 'po', supplierId: 's', supplierName: 'ספק', expectedAt: null, status: 'draft', totalEstimated: null };
const poLines: PoLineRow[] = [{ id: 'pl1', productId: null, rawDescription: 'נענע', qtyOrdered: '0', unit: 'ארגז', unitPriceExpected: '20' }];
const input = { po, poLines, receiptLines: [], invoiceLines: [] };
const { result } = adaptCount(true, input);
const line = result.lines[0]!;
const mark = (over: Partial<LineMark>): LineMark => ({
  poLineId: 'pl1',
  invoiceLineIndex: null,
  productId: null,
  productName: 'נענע',
  qtyReceived: 0,
  qtyRejected: 0,
  condition: 'ok',
  touched: true,
  method: 'per_line',
  ...over,
});
const action = (marks: Record<string, LineMark>) =>
  mainAction({ result, marks, closing: false, blocked: false } as unknown as Parameters<typeof mainAction>[0]).kind;

describe('the count of goods without an order', () => {
  it('has no ordered quantity and no price on any line; a regular count is as it was', () => {
    expect(line).toMatchObject({ noOrder: true, poQty: null, poUnitPrice: null, deltaIls: 0, poLineId: 'pl1' });
    expect(adaptCount(false, input)).toEqual(adaptReconciliation(input));
  });

  it('a counted line is done and says nothing of an order; only damage is a gap', () => {
    expect(rowState(line, undefined)).toBe('open');
    expect(rowState(line, mark({ qtyReceived: 3 }))).toBe('ok');
    expect(rowNote(line, mark({ qtyReceived: 3 }))).toBeNull();
    const hurt = mark({ qtyReceived: 3, condition: 'damaged', rejectReason: 'damaged' });
    expect(rowNote(line, hurt)).toEqual({ kind: 'damaged' });
    expect(dockGaps(result, { [lineKey(line)]: hurt })).toHaveLength(1);
    expect(dockGaps(result, { [lineKey(line)]: mark({ qtyReceived: 3 }) })).toEqual([]);
  });

  it('nothing is marked in bulk: an uncounted item keeps the delivery open', () => {
    expect(action({})).toBe('wait');
    expect(action({ [lineKey(line)]: mark({ qtyReceived: 3 }) })).toBe('close');
    expect(MISSING_PATCH.qtyReceived).toBe(0); // the sheet offers "remove" in its place
  });

  it('the lines read again from the server carry no price', () => {
    const rows = walkInLines([{ id: 'x', rawDescription: 'חסה', qtyOrdered: '0', unit: 'יח׳' }], {});
    expect(rows[0]).toMatchObject({ id: 'x', rawDescription: 'חסה', unitPriceExpected: null });
  });
});

describe('the words', () => {
  it('no sentence of it says "in the order", names a gap as an approval, or is longer than 12 words', () => {
    const all: string[] = [];
    const walk = (v: unknown) => (typeof v === 'string' ? all.push(v) : Object.values(v as object).forEach(walk));
    walk(walkIn.he);
    for (const s of all) {
      expect(s, s).not.toMatch(/בהזמנה|נחסם|נחסך|הפסד|חיסכון|חריגה|ריכוז|הפרש|ממצא|דרישה|תביעה|יעד/);
      for (const sentence of s.replace(/\{count, plural[^]*$/, '').split(/[.?!]\s*/)) expect(sentence.split(/\s+/).filter(Boolean).length, sentence).toBeLessThanOrEqual(12);
    }
  });

  it('the home row: the count when a total is missing, ₪ when every delivery has its invoice', () => {
    const t = createTranslator('he', overview);
    const task = (ilsAgorot: number | null): Task =>
      ({ type: 'receipt_exception', entityId: 'receiving:walkIn', title: 'walkIn', ilsAgorot, count: 2, blocking: 0, tier: 'T2', tone: 'neutral', due: null, ageDays: 0, verb: 'check', deepLink: '/dashboard/receiving?receipt=x', scope: 'mine', detail: {} }) as unknown as Task;
    expect(taskRow(task(null), t, 'he', String)).toMatchObject({ agorot: null, countText: '2 משלוחים', href: '/dashboard/receiving?receipt=x' });
    expect(taskRow(task(11800), t, 'he', String)).toMatchObject({ agorot: 11800, countText: null, sub: '2 משלוחים' });
  });
});
