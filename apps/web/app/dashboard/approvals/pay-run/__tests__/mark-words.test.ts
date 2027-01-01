import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { payRun } from '@/lib/i18n/messages/payRun';
import { splitChosen } from '../chosen';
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

describe('a payable row says who marks it as paid before anyone presses', () => {
  it('the owner’s row: in words to others, never the amount rule or its reason; the owner reads that it waits for them', () => {
    expect(markText(rows[0]!, he)).toBe('רק הבעלים מסמנים כשולמה');
    expect(markText({ ...rows[0]!, canMark: true }, he)).toBe('מחכה רק לכם');
    expect(markText(rows[1]!, he)).toBe('אין סכום לסמן');
    expect(markText(rows[2]!, he)).toBeNull();
  });

  it('every payable row can be picked, marking on or off: the export needs the owner’s rows too', () => {
    for (const marking of [true, false]) expect(html(rows, marking)).not.toContain('data-off');
  });

  it('of the chosen, only what this viewer may mark is marked; the rest is counted by what keeps it', () => {
    const pick = (r: (typeof rows)[number]) => ({ id: r.invoiceId, canMark: r.canMark, noAmount: r.noAmount });
    const [own, nil, any] = rows.map(pick) as [ReturnType<typeof pick>, ReturnType<typeof pick>, ReturnType<typeof pick>];
    expect(splitChosen([own, nil, any])).toEqual({ items: [any], left: { owner: 1, noAmount: 1 } });
    expect(splitChosen([own, nil])).toEqual({ items: [], left: { owner: 1, noAmount: 1 } });
    expect(splitChosen([{ ...own, canMark: true }, any]).left).toEqual({ owner: 0, noAmount: 0 });
  });

  it('what stays is said in one line', () => {
    const t = payRunT('he');
    expect(t('batch.leftOwner', { count: 1 })).toBe('חשבונית אחת שנבחרה נשארת לבעלים.');
    expect(t('batch.leftOwner', { count: 3 })).toBe('3 חשבוניות שנבחרו נשארות לבעלים.');
    expect(t('batch.leftNoAmount', { count: 1 })).toBe('חשבונית אחת שנבחרה לא תסומן, אין סכום לסמן.');
  });

  it('while it is off, nothing is said of marking', () => {
    expect(html(rows, false)).not.toContain('מסמנים');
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
