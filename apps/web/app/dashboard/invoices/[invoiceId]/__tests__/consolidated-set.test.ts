import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ConsolidatedSetProposal, Residual, SetOption } from '@restomatch/api';
import { createTranslator } from '@/lib/i18n/translate';
import { consolidated } from '@/lib/i18n/messages/consolidated';
import { formatIls } from '@/lib/money';

(globalThis as unknown as { React?: typeof React }).React = React;
vi.mock('../consolidated-set-check', () => ({
  ConsolidatedSetCheck: (p: { label: string; grIds: string[] }) => createElement('button', { 'data-gr': p.grIds.join(',') }, p.label),
  ConsolidatedSetUndo: (p: { choiceId: string }) => createElement('button', { 'data-undo': p.choiceId }, 'undo'),
}));
const { ConsolidatedSet } = await import('../consolidated-set');

/** AU-09 · acceptance 6: what the invoice screen says about the notes a consolidated invoice covers. */
type Cause = 'price' | 'quantity' | 'discount' | 'otherMonth' | 'billedTwice' | 'unexplained';
const residual = (parts: Partial<Record<Cause, number>> = {}, rest = 0): Residual => {
  const part = (c: Cause) => ({
    agorot: parts[c] ?? 0,
    lines: parts[c]
      ? [{ productId: 'p', name: 'חלב', nameEn: 'Milk', unit: 'ליטר', qtyBilled: 24, qtyReceived: 20, billedPrice: 7.9, orderPrice: 6.4, noteNumber: null, agorot: parts[c]! - (c === 'unexplained' ? rest : 0) }]
      : [],
  });
  return {
    gapAgorot: Object.values(parts).reduce((a, b) => a + b, 0),
    parts: {
      price: part('price'), quantity: part('quantity'), discount: part('discount'), otherMonth: part('otherMonth'), billedTwice: part('billedTwice'),
      unexplained: { ...part('unexplained'), restAgorot: rest },
    },
    notInSystem: 0,
  };
};
const option = (ids: string[], r = residual()): SetOption => ({
  grIds: ids, qtyMisfit: 0, valueGapAgorot: 0, seen: ids.join('-'), residual: r,
  notes: ids.map((id) => ({ grId: id, number: id, receivedAt: '2026-12-05T06:00:00.000Z', valueAgorot: 8500 })),
});
const plain = (v: string) => v.replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\u00a0/g, ' ');
const ils = (v: number) => plain(formatIls(v, { locale: 'he', maximumFractionDigits: 2 }));
const data = (over: Partial<ConsolidatedSetProposal> = {}): ConsolidatedSetProposal => ({
  mode: 'search', result: 'exact', sets: [], more: false, shown: option(['9001', '9002']),
  chosen: { invoiceId: 'inv', invoiceStatus: 'parsed' } as never,
  flags: { otherMonth: [], billedTwice: [], notInSystem: 0, checkedElsewhere: 0, sameMonth: [], notGoods: null }, canCheck: true, canUndo: false, proposalStatus: 'matched', choice: null, ...over,
});
const text = (d: ConsolidatedSetProposal, locale: 'he' | 'en' = 'he') => {
  const html = renderToStaticMarkup(createElement(ConsolidatedSet, { data: d, t: createTranslator(locale, consolidated), locale }));
  return { html, words: plain(html.replace(/<[^>]*>/g, '|')) };
};

describe('ConsolidatedSet', () => {
  it('one set fits: how many notes cover the invoice, and the button; no gap line when there is none', () => {
    const { words } = text(data());
    expect(words).toContain('2 תעודות משלוח מכסות את החשבונית');
    expect(words).toContain('סמנו כנבדק');
    expect(words).not.toContain('פער');
    expect(text(data({ shown: option(['9001']) })).words).toContain('תעודת משלוח אחת מכסה את החשבונית');
  });

  it('the gap: one row per cause that is not zero, each with its lines, neutral', () => {
    const { html, words } = text(data({ shown: option(['9001'], residual({ price: 3600, unexplained: 250 }, 50)) }));
    expect(words).toContain(`פער של ${ils(38.5)} לפני מע״מ`);
    expect([...html.matchAll(/set-cause-(\w+)/g)].map((m) => m[1])).toEqual(['price', 'unexplained']);
    expect(words).toContain(`חלב · מחיר ממוצע בחשבונית ${ils(7.9)} · מחיר הזמנה ${ils(6.4)}`);
    expect(words).toContain('סכום החשבונית שונה מסכום השורות');
    expect(html).not.toMatch(/danger|success|text-primary|warn/);
  });

  it('two sets fit: only the notes that differ, a button for each, and no gap of an unknown set', () => {
    const sets = [option(['1', '2']), option(['1', '3'])];
    const d = data({ result: 'ambiguous', sets, shown: option(['1', '2', '3'], residual({ quantity: -5000 })) });
    const { html, words } = text(d);
    expect(words).toContain('יש 2 אפשרויות שמתאימות לכמויות');
    expect(words).toContain('ת.מ. 2 · 05.12.2026');
    expect(words).toContain('ת.מ. 3 · 05.12.2026');
    // What they share is said once, above them.
    expect(words.match(/ת\.מ\. 1(?!\d)/g)).toHaveLength(1);
    expect(words).toMatch(/בכל האפשרויות: ת\.מ\. 1\|/);
    expect(words.indexOf('בכל האפשרויות')).toBeLessThan(words.indexOf('אפשרות 1'));
    expect([...html.matchAll(/data-gr="([^"]+)"/g)].map((m) => m[1])).toEqual(['1,2', '1,3']);
    expect(words.match(/בחרו את האפשרות הזאת/g)).toHaveLength(2);
    expect(words).not.toContain('סמנו כנבדק');
    expect(words).not.toContain('פער');
    // Chosen: the same words as one set that fits.
    const after = text({ ...d, shown: sets[1]!, choice: { choiceId: 'c', role: 'owner', at: '2027-01-03T08:00:00.000Z', upToDate: true } });
    expect(after.words).toContain('2 תעודות משלוח מכסות את החשבונית');
    expect(after.words).toContain('נבדק · בעלים · 03.01.2027');
    expect(after.html).not.toContain('<button');
  });

  it('the search was cut: one option to choose, with all its notes, never "covers"', () => {
    const { html, words } = text(data({ result: 'ambiguous', more: true, sets: [option(['1', '2'])], shown: option(['1', '2', '3']) }));
    expect(words).toContain('אפשרות אחת מתאימה לכמויות');
    expect(words).toContain('ייתכן שיש אפשרויות נוספות.');
    expect(words).toContain('ת.מ. 1 · 05.12.2026');
    expect(words).not.toMatch(/מכס|בכל האפשרויות|רק התעודות/);
    expect([...html.matchAll(/data-gr="([^"]+)"/g)].map((m) => m[1])).toEqual(['1,2']);
  });

  it('an invoice lower than its notes: said in words, never with a minus', () => {
    const low = option(['1', '2'], residual({ quantity: -5000 }));
    const words = [data({ shown: low }), data({ result: 'ambiguous', sets: [low, option(['1', '3'])], shown: option(['1', '2', '3']) })].map((d) => text(d).words);
    for (const w of words) {
      expect(w).toContain(`החשבונית נמוכה מהתעודות ב-${ils(50)} לפני מע״מ`);
      expect(w).not.toContain('פער של');
    }
  });

  it('gaps that cancel out are shown, though the totals are the same', () => {
    const { html, words } = text(data({ shown: option(['1'], residual({ quantity: -5100, billedTwice: 5100 })) }));
    expect(words).toContain('הסכומים זהים, ויש פערים שמתקזזים');
    expect([...html.matchAll(/set-cause-(\w+)/g)].map((m) => m[1])).toEqual(['quantity', 'billedTwice']);
  });

  it('a named note could not be compared: what was found is not said to cover the invoice, checked or not', () => {
    const one = option(['1'], residual({ unexplained: 4250 }));
    const d = data({ result: 'none', sets: [one], shown: one });
    expect(text(d).words).toContain('ההשוואה היא רק לתעודות שנמצאו');
    for (const choice of [null, { choiceId: 'c', role: 'owner' as const, at: '2027-01-03T08:00:00.000Z', upToDate: true }]) {
      expect(text({ ...d, choice }).words).not.toMatch(/מכס|כל התעודות הפתוחות/);
    }
  });

  it('notes checked on another invoice are counted; the server decides whether there is a button', () => {
    const none = data({ result: 'none', shown: option([]), canCheck: false, flags: { otherMonth: [], billedTwice: [], notInSystem: 0, checkedElsewhere: 2, sameMonth: [], notGoods: null } });
    expect(text(none).words).toContain('2 תעודות בתקופה נבדקו בחשבונית אחרת');
    expect(text(none).html).not.toContain('<button');
    expect(text(data({ canCheck: false })).html).not.toContain('<button');
  });

  it('a note billed twice as a whole: its number, and no "unnamed product"', () => {
    const r0 = residual({ billedTwice: 5100 });
    r0.parts.billedTwice.lines = [{ productId: null, name: null, nameEn: null, unit: null, qtyBilled: null, qtyReceived: null, billedPrice: null, orderPrice: null, noteNumber: '9002', agorot: 5100 }];
    const { words } = text(data({ shown: option(['1'], r0) }));
    expect(words).toContain('|ת.מ. 9002|');
    expect(words).not.toContain('מוצר ללא שם');
  });

  it('none fits, and notes that are not in the system', () => {
    expect(text(data({ result: 'none' })).words).toContain('לא נמצאה התאמה מדויקת. מוצגות כל התעודות הפתוחות בתקופה.');
    const listed = text(data({ result: 'none', mode: 'listed', flags: { otherMonth: [], billedTwice: [], notInSystem: 2, checkedElsewhere: 0, sameMonth: [], notGoods: null } })).words;
    expect(listed).toContain('2 תעודות בחשבונית לא נקלטו במערכת');
    expect(listed).not.toMatch(/מכסות|לא נמצאה/);
  });

  it('checked: the role and the date; out of date: says so, and can be checked again', () => {
    const at = '2027-01-03T08:00:00.000Z';
    const ok = text(data({ choice: { choiceId: 'c', role: 'bookkeeper', at, upToDate: true } }));
    expect(ok.words).toContain('נבדק · הנהלת חשבונות · 03.01.2027');
    expect(ok.html).not.toContain('<button');
    const old = text(data({ choice: { choiceId: 'c', role: 'bookkeeper', at, upToDate: false } }));
    expect(old.words).toContain('נבדק ב-03.01.2027, ומאז החשבונית השתנתה');
    expect(old.html).toContain('<button');
  });

  it('a settled invoice, or one with no notes, has no button; English has no Hebrew words', () => {
    expect(text(data({ canCheck: false, chosen: { invoiceId: 'inv', invoiceStatus: 'paid' } as never })).html).not.toContain('<button');
    expect(text(data({ result: 'none', shown: option([]), canCheck: false })).html).toBe('');
    const en = text(data({ shown: option(['9001'], residual({ price: 3600, quantity: 100 })), choice: { choiceId: 'c', role: 'manager', at: '2027-01-03T08:00:00Z', upToDate: false } }), 'en').words;
    expect(en).not.toMatch(/[א-ת]/);
    expect(en).toContain('Checked on 03/01/2027');
  });

  it('what is left to look at: a row each, and not what the comparison under it says already', () => {
    const twice = (noteNumber: string | null, over = {}) => ({ flag: 'note_billed_twice' as const, tier: 'T2' as const, noteNumber, amountIls: null, otherInvoice: { invoiceId: 'x', invoiceNumber: 'A-7' }, blocksMatched: true, ...over });
    const flags = {
      otherMonth: [], billedTwice: [twice('9001'), twice('9002'), twice(null, { receivedOn: '2026-10-05' })], notInSystem: 0, checkedElsewhere: 0,
      sameMonth: [{ invoiceId: 'm', invoiceNumber: 'M-8' }], notGoods: { plusAgorot: 4000, minusAgorot: -4000 },
    };
    const d = data({ flags, chosen: { invoiceId: 'inv', invoiceStatus: 'parsed', reviewItems: [twice('9002')] } as never });
    const { words } = text(d);
    expect(words).toContain('אפשר שחויב פעמיים · ת.מ. 9001 · חשבונית A-7');
    expect(words).toContain('אפשר שחויב פעמיים · התקבלה ב-05.10.2026 · חשבונית A-7');
    expect(words).not.toContain('9002 ·');
    expect(words).toContain('בתקופה הזאת יש עוד חשבונית מרכזת: M-8');
    expect(words).toContain(`שורות שאינן מוצר: ${ils(40)} · ${ils(-40)} לפני מע״מ`);
    expect(text(d, 'en').words).toContain('There is another consolidated invoice for this period: M-8');
    expect(text(data()).html).not.toContain('set-review');
  });

  it('a check can be taken back from the screen while the server says so, also one that is out of date', () => {
    const choice = { choiceId: 'c1', role: 'owner' as const, at: '2027-01-03T08:00:00.000Z', upToDate: true };
    expect(text(data({ choice, canUndo: true })).html).toContain('data-undo="c1"');
    expect(text(data({ choice: { ...choice, upToDate: false }, canUndo: true })).html).toContain('data-undo="c1"');
    expect(text(data({ choice, canUndo: false })).html).not.toContain('data-undo');
  });
});

describe('ConsolidatedSet · an invoice that lists notes and their sums', () => {
  const rows = (...lines: Array<[string, number]>) => {
    const r = residual();
    const sum = lines.reduce((t, [, a]) => t + a, 0);
    return {
      ...r, gapAgorot: sum,
      parts: { ...r.parts, unexplained: { agorot: sum, restAgorot: 0, lines: lines.map(([noteNumber, agorot]) => ({ productId: null, name: null, nameEn: null, unit: null, qtyBilled: null, qtyReceived: null, billedPrice: null, orderPrice: null, noteNumber, agorot })) } },
    };
  };
  const noteSums = { invoiceId: 'inv', invoiceStatus: 'parsed', noteSums: [{ number: '9001' }] } as never;

  it('a row for each note; less is said in words, never with a minus', () => {
    const { words } = text(data({ mode: 'listed', chosen: noteSums, shown: option(['9001', '9002'], rows(['9001', 2000], ['9002', -3000])) }));
    expect(words).toContain('ת.מ. 9001|');
    expect(words).toContain(ils(20));
    expect(words).toContain(`פחות ${ils(30)}`);
    expect(words).not.toMatch(/(?<!ב)[-−]\s?₪?\d/); // "ב-10.00" is a word, not a minus
    expect(words).not.toContain('מוצר ללא שם');
  });
  it('the row over the notes is named for them; without note sums it is still "not explained"', () => {
    const shown = option(['9001'], rows(['9001', 2000]));
    const byNote = text(data({ mode: 'listed', chosen: noteSums, shown })).words;
    expect(byNote).toContain('לפי תעודות');
    expect(byNote).not.toContain('לא מוסבר');
    const byLines = text(data({ shown })).words;
    expect(byLines).toContain('לא מוסבר');
    expect(byLines).not.toContain('לפי תעודות');
  });
  it('the rest of the gap is between the subtotal and the notes, not its lines', () => {
    const r = rows();
    r.gapAgorot = 2000;
    r.parts.unexplained = { agorot: 2000, lines: [], restAgorot: 2000 };
    const { words } = text(data({ mode: 'listed', chosen: noteSums, shown: option(['9001'], r) }));
    expect(words).toContain('סכום החשבונית שונה מסכום התעודות');
    expect(words).not.toContain('סכום השורות');
  });
});
