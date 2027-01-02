import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { letterView } from '../claims/letter-view';
import { lettersFromServer, type ServerLetter } from '../claims/letters';

/** The link goes out inside the message only, and only while the reply page is on. */
const URL_ = 'https://app.example/s/c/c2.token';
const server = (replyUrl: string | null): ServerLetter => ({
  supplierId: 's1',
  supplierName: 'קצביית הכרם',
  supplierNameEn: 'HaKerem Butchery',
  beforePayment: [],
  forCredit: [
    {
      claimId: 'c1',
      discrepancyId: 'd1',
      invoiceId: 'i1',
      invoiceNumber: 'HK-1',
      invoiceDate: '2026-12-20T10:00:00.000Z',
      type: 'PRICE_HIGHER',
      severity: 'warn',
      productName: 'אנטריקוט',
      productNameEn: 'Entrecote',
      lineDescription: null,
      lineDescriptionEn: null,
      amountAgorot: 7200,
      basis: 'excl',
      expected: null,
      actual: null,
      deltaAmount: null,
      priceBasis: 'order',
      poRef: null,
      orderDate: null,
    },
  ],
  claimIds: ['c1'],
  handoff: { letterId: 'l1', token: replyUrl ? 'c2.token' : null, replyUrl, fingerprint: 'f'.repeat(64), whatsapp: '972501234567', email: null },
});
const from = {
  restaurant: 'כפר הזיתים',
  signer: 'דנה',
  sender: { legalName: null, businessId: null, address: null, phone: null, email: null } as never,
  nowIso: '2027-01-01T10:00:00.000Z',
};
const view = (replyUrl: string | null, locale: 'he' | 'en' = 'he') => letterView(lettersFromServer([server(replyUrl)], []).letters[0]!, from, locale);

describe('the link inside the letter', () => {
  it('on: alone on its line, after the date and before the signature', () => {
    for (const locale of ['he', 'en'] as const) {
      const lines = view(URL_, locale).message.split('\n');
      // Exactly the address on its line: one more sign, even an unseen one, and the link is broken.
      expect(lines.filter((l) => l.includes(URL_))).toEqual([URL_]);
      expect(lines.at(-2)).toBe(URL_);
    }
  });
  it('the message is the request itself: it never says that something is attached', () => {
    const he = view(URL_).message;
    expect(he).not.toMatch(/מצור[פף]/);
    expect(he.split('\n')[1]).toMatch(/^זו בקשת זיכוי מ/);
    expect(view(URL_, 'en').message).not.toMatch(/attach/i);
  });

  it('off: the message is the one that always went out, with no word about a link', () => {
    const on = view(URL_).message.split('\n');
    const off = view(null).message;
    expect(off.split('\n')).toEqual([...on.slice(0, -3), on.at(-1)]);
    expect(off).not.toMatch(/קישור|https?:|כאן/);
    expect(view(null).handoff).toMatchObject({ token: null, letterId: 'l1', whatsapp: '972501234567' });
  });
  it('the amount, the lines and the printed document are the same either way', () => {
    const { message: _a, handoff: _b, ...on } = { ...view(URL_), texts: null };
    const { message: _c, handoff: _d, ...off } = { ...view(null), texts: null };
    expect(on).toEqual(off);
    const printed = readFileSync(new URL('../claims/letter-document.tsx', import.meta.url), 'utf8');
    expect(printed).not.toMatch(/handoff|replyUrl|token/);
  });
});
