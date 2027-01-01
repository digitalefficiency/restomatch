import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { payRun } from '@/lib/i18n/messages/payRun';
import { buildPayRun } from '../model';
import { markText, payRunT, type Ctx } from '../text';
import { DEMO_NOW, row, TZ } from './fixtures';

(globalThis as unknown as { React?: typeof React }).React = React;
vi.mock('../selection', () => ({ RowCheck: ({ id, disabled }: { id: string; disabled?: boolean }) => createElement('i', { 'data-check': id, 'data-off': disabled ? '' : undefined }) }));
const { PayableTable } = await import('../payable');

const he: Ctx = { t: payRunT('he'), locale: 'he', now: DEMO_NOW, timeZone: TZ, today: '2026-10-25' };
const rows = [
  { ...row({ number: 'OWN', total: 9000 }), ownerOnly: true, canMark: false },
  { ...row({ number: 'NIL', total: 0 }), noAmount: true, ownerOnly: true, canMark: false },
  row({ number: 'ANY', total: 100 }),
];
const html = (rs: typeof rows, marking: boolean) => {
  const m = buildPayRun(rs, new Map());
  return renderToStaticMarkup(createElement(PayableTable, { rows: m.payable, totalAgorot: m.payableAgorot, count: rs.length, figuresOnly: false, marking, ctx: he, supplierOf: () => 'ספק' }));
};
const off = (h: string, id: string) => [...h.matchAll(/<i data-check="([^"]+)"( data-off="")?/g)].filter((m) => m[1] === id).map((m) => !!m[2]);

describe('a payable row says who marks it as paid before anyone presses', () => {
  it('the owner’s row: in words to others, never the amount rule or its reason; the owner reads that it waits for them', () => {
    expect(markText(rows[0]!, he)).toBe('רק הבעלים מסמנים כשולמה');
    expect(markText({ ...rows[0]!, canMark: true }, he)).toBe('מחכה רק לכם');
    expect(markText(rows[1]!, he)).toBe('אין סכום לסמן');
    expect(markText(rows[2]!, he)).toBeNull();
  });

  it('while marking is on, a row that cannot be marked by this viewer cannot be picked, at a desk and on a phone', () => {
    const h = html(rows, true);
    expect(off(h, rows[0]!.invoiceId)).toEqual([true, true]);
    expect(off(h, rows[1]!.invoiceId)).toEqual([true, true]);
    expect(off(h, rows[2]!.invoiceId)).toEqual([false, false]);
  });

  it('while it is off nothing changes: every row is picked for the export, and nothing is said of marking', () => {
    const h = html(rows, false);
    expect(h).not.toContain('data-off');
    expect(h).not.toContain('מסמנים');
  });
});

describe('the words keep the owner’s rules', () => {
  const leaves = (o: object): string[] => Object.values(o).flatMap((v) => (typeof v === 'string' ? [v] : leaves(v as object)));
  const words = (s: string) => s.replace(/\{[^{}]*\}/g, 'x').split(/\s+/).filter((w) => /[\p{L}\d]/u.test(w)).length;
  const { batch, mark, invoice, past } = payRun.he;
  it('no forbidden word, and no sentence over 12 words', () => {
    for (const text of leaves({ batch, mark, invoice, past })) {
      expect(text).not.toMatch(/נחסם|נחסך|הפסד|חיסכון|חריגה|ריכוז|הפרש|ממצא|דרישה|תביעה|יעד/);
      if (!text.includes('plural')) for (const s of text.split(/[.·]/)) expect(words(s), s).toBeLessThanOrEqual(12);
    }
  });
  it('a button is at most four words', () => {
    for (const b of [batch.markPaid, batch.undo, batch.undoConfirm, invoice.mark, invoice.undo, past.open, past.dismiss, past.undo, past.confirm]) expect(words(b), b).toBeLessThanOrEqual(4);
  });
});
