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
  flags: { otherMonth: [], billedTwice: [], notInSystem: 0 }, proposalStatus: 'matched', choice: null, ...over,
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
    expect(words).not.toContain('ת.מ. 1 ');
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

  it('none fits, and notes that are not in the system', () => {
    expect(text(data({ result: 'none' })).words).toContain('לא נמצאה התאמה מדויקת. מוצגות כל התעודות הפתוחות בתקופה.');
    const listed = text(data({ result: 'none', mode: 'listed', flags: { otherMonth: [], billedTwice: [], notInSystem: 2 } })).words;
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
    expect(text(data({ chosen: { invoiceId: 'inv', invoiceStatus: 'paid' } as never })).html).not.toContain('<button');
    expect(text(data({ result: 'none', shown: option([]) })).html).toBe('');
    const en = text(data({ shown: option(['9001'], residual({ price: 3600, quantity: 100 })), choice: { choiceId: 'c', role: 'manager', at: '2027-01-03T08:00:00Z', upToDate: false } }), 'en').words;
    expect(en).not.toMatch(/[א-ת]/);
    expect(en).toContain('Checked on 03/01/2027');
  });
});
