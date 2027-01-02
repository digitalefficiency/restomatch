import '@/lib/components/__tests__/reactGlobal';
import { createElement, type ComponentProps, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/lib/i18n/client';

/**
 * UI-14 (improvement 5) · a role that cannot correct an invoice reads its details in plain rows, and once,
 * in words that are true in that very state, who completes them. No field that is there and cannot be
 * used, and no "type it in" to a person who may not. Who can correct keeps the fields and the words.
 */
const { trpc } = vi.hoisted(() => {
  const answer = () => ({ isPending: false, fetchStatus: 'idle', data: undefined, variables: undefined, mutate: () => undefined });
  const node: unknown = new Proxy(() => undefined, { get: (_t, key) => (key === 'useMutation' || key === 'useQuery' ? answer : node) });
  return { trpc: node };
});
vi.mock('@/lib/trpc/client', () => ({ trpc }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));

const { InvoiceCorrection } = await import('../correction-client');

type Props = ComponentProps<typeof InvoiceCorrection>;
const Provider = I18nProvider as ComponentType<{ locale: 'he' | 'en' }>;
const LINE = {
  id: 'l1', rawDescription: 'עגבניות', rawDescriptionEn: null, productNameEn: null, qtyBilled: '3', unit: 'ק״ג',
  unitPriceBilled: '10', lineTotal: '30', supplierSku: null, charge: null, priceRead: true,
};
const UNREAD = {
  id: 'inv', status: 'parsed', supplierId: 's', supplierName: 'ירקות השרון', supplierNameEn: 'Sharon Vegetables',
  invoiceNumber: null, invoiceDate: null, totalExclVat: null, vatAmount: null, totalInclVat: null,
  ocrFailed: true, ocrFailureReason: 'extraction_failed', deliveryNote: null, duplicateOf: null, consolidated: false,
  rematchBlocked: false, linesEditable: true, linesLockReason: null, lineEditLock: null, deletableLineIds: [], orderLines: [], lines: [],
};
const READ = {
  ...UNREAD, status: 'matched', ocrFailed: false, ocrFailureReason: null, invoiceNumber: 'HS-50613', invoiceDate: new Date('2026-12-30T00:00:00Z'),
  totalExclVat: '1046243.97', vatAmount: '188323.92', totalInclVat: '1234567.89', lines: [LINE],
};
const plain = (html: string) =>
  html.replace(/<[^>]*>/g, '|').replace(/&#x27;/g, "'").replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\u00a0/g, ' ');
const draw = (invoice: object, { role = 'bookkeeper', waits = false, locale = 'he' as 'he' | 'en' } = {}) => {
  const canEdit = role !== 'bookkeeper';
  const props = { invoice, canEdit, canRematch: true, waits } as unknown as Props;
  const html = renderToStaticMarkup(createElement(Provider, { locale }, createElement(InvoiceCorrection, props)));
  return { html, words: plain(html) };
};
const times = (text: string, part: string) => text.split(part).length - 1;

const WAITS = 'את הפרטים משלימים ניהול או בעלים, והיא כבר מחכה אצלם.';
const WHO = 'את הפרטים משלימים ניהול או בעלים.';
const FIXES = 'את הפרטים מתקנים ניהול או בעלים.';
const EMPTY = 'עוד לא הוקלד';

describe('the bookkeeper', () => {
  it.each<[string, object, boolean]>([
    ['not read', UNREAD, true],
    ['not read, the month\'s scans ran out', { ...UNREAD, ocrFailureReason: 'quota_exceeded' }, true],
    ['not read, the lines typed by hand', { ...UNREAD, lines: [LINE] }, false],
    ['still being read', { ...UNREAD, ocrFailed: false, ocrFailureReason: null, status: 'ocr_pending' }, false],
    ['read with no lines', { ...READ, lines: [] }, true],
    ['read', READ, false],
    ['a possible copy', { ...READ, duplicateOf: { invoiceId: 'x', invoiceNumber: 'HS-1' } }, false],
  ])('%s: no field, no button that saves, and no instruction to type', (_what, invoice, waits) => {
    const { html, words } = draw(invoice, { waits });
    expect(html).not.toMatch(/<input|<select|<textarea| disabled="/);
    expect(words).not.toMatch(/הזינו|צלמו|תקנו|הוסיפו|שמרו/);
    // Five details, each with its name, and who completes them at most once.
    expect(html.match(/<dt/g)).toHaveLength(5);
    expect(times(words, 'ניהול או בעלים') - times(words, 'מספר שגוי מתקנים ניהול או בעלים.')).toBeLessThanOrEqual(1);
  });

  it('not read: says so, who completes it, and that it waits there; every empty detail says "not typed yet"', () => {
    const { html, words } = draw(UNREAD, { waits: true });
    expect(words).toContain('|החשבונית לא נקראה.|');
    expect(times(words, WAITS)).toBe(1);
    expect(words.indexOf('החשבונית לא נקראה.')).toBeLessThan(words.indexOf(WAITS));
    expect(times(words, EMPTY)).toBe(5);
    for (const label of ['מספר חשבונית', 'תאריך', 'סכום לפני מע״מ', 'מע״מ', 'סכום כולל מע״מ']) expect(words).toContain(`|${label}|`);
    expect(words).not.toContain('(₪)');
    expect(html).toContain('data-testid="invoice-ocr-failed"');
  });

  it('"already waits" only when it does: an invoice that is not on the list of those to complete waits for nobody', () => {
    const { words } = draw(UNREAD, { waits: false });
    expect(words).toContain(WHO);
    expect(words).not.toContain('מחכה');
  });

  it('the month\'s scans ran out: that is the reason it says, and who completes it', () => {
    const { words } = draw({ ...UNREAD, ocrFailureReason: 'quota_exceeded' }, { waits: true });
    expect(words).toContain('|החשבונית לא נקראה, מכסת הסריקות החודשית נגמרה.|');
    expect(times(words, 'החשבונית לא נקראה')).toBe(1);
    expect(times(words, WAITS)).toBe(1);
  });

  it('the lines were typed by hand: says that, and never that it waits', () => {
    const { words } = draw({ ...UNREAD, invoiceNumber: 'HS-50412', lines: [LINE] });
    expect(words).toContain('|החשבונית לא נקראה.|');
    expect(words).toContain('|השורות הוקלדו ידנית.|');
    expect(words).toContain('|HS-50412|');
    expect(words).not.toContain('מחכה');
  });

  it('still being read: nobody types yet, so the details are "not read yet"', () => {
    const { words } = draw({ ...UNREAD, ocrFailed: false, ocrFailureReason: null, status: 'ocr_pending' });
    expect(words).toContain('החשבונית עדיין בקריאה. רעננו את העמוד בעוד דקה.');
    expect(times(words, 'עוד לא נקרא')).toBe(5);
    expect(words).not.toContain(EMPTY);
    expect(words).not.toContain('ניהול או בעלים');
  });

  it('read with no lines: who completes them is said where the lines are missing', () => {
    const { words } = draw({ ...READ, lines: [] }, { waits: true });
    expect(words.indexOf(WAITS)).toBeGreaterThan(words.indexOf('אין שורות בחשבונית זו.'));
  });

  it('read: every detail to the agora through the money component, the date as everywhere, and who corrects', () => {
    const { html, words } = draw(READ);
    for (const value of ['HS-50613', '30.12.2026']) expect(words).toContain(`|${value}|`);
    const money = words.replace(/\|/g, '');
    // As the money component writes it (the ₪ after the digits in the text stands left of them on the screen: e2e/UI-14).
    for (const sum of ['1,046,243.97 ₪', '188,323.92 ₪', '1,234,567.89 ₪']) expect(money).toContain(sum);
    expect(html).not.toContain(EMPTY);
    expect(words).toContain(FIXES);
  });

  it('one detail missing on a read invoice: that one says so, and who completes', () => {
    const { words } = draw({ ...READ, invoiceNumber: null });
    expect(times(words, EMPTY)).toBe(1);
    expect(words).toContain(WHO);
  });

  it('a delivery note whose number is on its receipt waits for nobody to complete it', () => {
    const { words } = draw({ ...READ, ocrFailed: false, totalExclVat: null, lines: [], deliveryNote: { number: '8841' } });
    expect(words).not.toContain('ניהול או בעלים');
  });

  it('a possible copy: the number, and who corrects it', () => {
    const { words } = draw({ ...READ, duplicateOf: { invoiceId: 'x', invoiceNumber: 'HS-1' } });
    expect(words).toContain('חשבונית כפולה אפשרית: מספר HS-1 כבר קיים אצל הספק.');
    expect(words).toContain('מספר שגוי מתקנים ניהול או בעלים.');
  });

  it('in English the same', () => {
    const { words } = draw(UNREAD, { waits: true, locale: 'en' });
    expect(words).toContain('|The invoice was not read.|');
    expect(words).toContain('It already waits for management or the owner to complete the details.');
    expect(times(words, 'Not entered yet')).toBe(5);
    expect(words).not.toMatch(/enter it|retake|₪/i);
  });
});

describe('who can correct (owner, management) keeps the fields and the words', () => {
  it('five fields that can be used, and the instruction to type or photograph', () => {
    const { html, words } = draw(UNREAD, { role: 'manager', waits: true });
    for (const id of ['inv-num', 'inv-date', 'inv-excl', 'inv-vat', 'inv-incl']) expect(html).toContain(`id="${id}"`);
    expect(html.match(/<input[^>]* disabled="/)).toBeNull();
    expect(words).toContain('לא הצלחנו לקרוא את החשבונית. הזינו ידנית או צלמו שוב.');
    expect(words).not.toContain('ניהול או בעלים');
  });

  it('the other two reasons, and a possible copy, as before', () => {
    expect(draw({ ...UNREAD, ocrFailureReason: 'quota_exceeded' }, { role: 'owner' }).words).toContain('מכסת הסריקות החודשית נגמרה. הזינו את הנתונים ידנית.');
    expect(draw({ ...READ, duplicateOf: { invoiceId: 'x', invoiceNumber: 'HS-1' } }, { role: 'owner' }).words).toContain(
      'חשבונית כפולה אפשרית: מספר HS-1 כבר קיים אצל הספק. מספר שגוי? תקנו למטה.',
    );
  });
});
