import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUTOMATIONS, MASAV_ROW, optionDefault } from '../automations/registry';
import { BANKS, bankWarnings, lastDigits, readBankDetails } from '../payRun/bank/details';
import { MASAV_LAYOUT, MASAV_LAYOUT_CONFIRMED, MasavError, buildMasavFile, fitsMasav, masavOffered, textField, type MasavInput } from '../payRun/bank/masav';

/** AU-19 · the Masav file, every field by its place. All numbers and names are made up. */
const SAMPLE = join(__dirname, 'files', 'masav-sample.txt');
const INPUT: MasavInput = {
  instituteCode: '12345678',
  senderCode: '54321',
  instituteName: 'מסעדה לדוגמה בע"מ',
  payOn: '2027-01-10',
  createdOn: '2027-01-03',
  serial: 1,
  payments: [
    { bankCode: '12', branchCode: '601', account: '123456', name: 'ירקות השדה', businessId: '500000009', agorot: 123_456 },
    { bankCode: '04', branchCode: '0045', account: '987654321', name: 'Fish 24 Ltd', businessId: null, agorot: 7 },
    { bankCode: '10', branchCode: '800', account: '000111222', name: 'מאפיית 3 האחים והבנות בע״מ', businessId: '51', agorot: 500_000_00 },
  ],
};
const build = (o: Partial<MasavInput> = {}) => buildMasavFile({ ...INPUT, ...o });
/** One character per byte. */
const text = (b: Uint8Array) => Buffer.from(b).toString('latin1');
const lines = (b: Uint8Array) => text(b).split('\r\n');
const heb = (s: string) => [...s].map((c) => (c >= 'א' && c <= 'ת' ? String.fromCharCode(c.charCodeAt(0) - 0x5d0 + 0x80) : c)).join('');
const at = (line: string, from: number, to: number) => line.slice(from - 1, to);

describe('the layout', () => {
  it('is not offered to anyone until a person confirmed it with a bank', () => {
    expect(MASAV_LAYOUT_CONFIRMED).toBe(false);
    expect(masavOffered({})).toBe(false);
    expect(masavOffered({ MASAV_LAYOUT_PREVIEW: '1', VERCEL_ENV: 'production' })).toBe(false);
    expect(masavOffered({ MASAV_LAYOUT_PREVIEW: '1' })).toBe(true);
    // Its switch appears together with the confirmation, and starts off.
    expect(AUTOMATIONS.some((a) => a.key === 'masavFile')).toBe(MASAV_LAYOUT_CONFIRMED);
    expect(MASAV_ROW.control).toMatchObject({ option: 'masavFile', default: false });
    expect(optionDefault('masavFile')).toBe(false);
  });

  it('every record is 128 characters with no hole and no overlap, and each fixed part has its width', () => {
    for (const fields of [MASAV_LAYOUT.header, MASAV_LAYOUT.movement, MASAV_LAYOUT.total, MASAV_LAYOUT.end]) {
      let next = 1;
      for (const x of fields) {
        expect([x.name, x.from]).toEqual([x.name, next]);
        if (typeof x.as === 'object') expect([x.name, x.as.is.length]).toEqual([x.name, x.to - x.from + 1]);
        next = x.to + 1;
      }
      expect(next).toBe(MASAV_LAYOUT.width + 1);
    }
  });
});

describe('the file', () => {
  it('is, byte for byte, the sample that is shown to the bank', () => {
    const { bytes } = build();
    if (process.env.WRITE_MASAV_SAMPLE === '1' || !existsSync(SAMPLE)) writeFileSync(SAMPLE, bytes);
    expect(text(bytes)).toBe(readFileSync(SAMPLE).toString('latin1'));
  });

  it('has each value in its place', () => {
    const [head, one, two, three, total, end, rest] = lines(build().bytes) as [string, string, string, string, string, string, string];
    expect(rest).toBe('');
    for (const l of [head, one, two, three, total, end]) expect(l).toHaveLength(128);
    expect([at(head, 1, 1), at(head, 2, 9), at(head, 12, 17), at(head, 19, 21), at(head, 23, 28), at(head, 29, 33), at(head, 126, 128)]).toEqual(['K', '12345678', '270110', '001', '270103', '54321', 'KOT']);
    expect(at(head, 40, 69)).toBe(heb('מ"עב המגודל הדעסמ').padStart(30));
    expect([at(one, 1, 1), at(one, 2, 9), at(one, 18, 19), at(one, 20, 22), at(one, 27, 35), at(one, 37, 45), at(one, 62, 74), at(one, 106, 108)]).toEqual(['1', '12345678', '12', '601', '000123456', '500000009', '0000000123456', '006']);
    expect(at(one, 46, 61)).toBe(heb('הדשה תוקרי').padStart(16));
    expect(at(one, 75, 94)).toBe('00000000020270110001'.slice(0, 20));
    expect([at(two, 18, 22), at(two, 27, 35), at(two, 37, 45), at(two, 46, 61), at(two, 62, 74)]).toEqual(['04045', '987654321', '000000000', 'Fish 24 Ltd     ', '0000000000007']);
    // A business number that is not 9 digits is not sent, and a long name is cut at its end.
    expect([at(three, 37, 45), at(three, 46, 61)]).toEqual(['000000000', heb('בהו םיחאה 3 תייפאמ').slice(-16)]);
    expect([at(total, 1, 1), at(total, 12, 17), at(total, 22, 36), at(total, 52, 58)]).toEqual(['5', '270110', '000000050123463', '0000003']);
    expect(end).toBe('9'.repeat(128));
  });

  it('the total is the sum of the lines, for any number of payments', () => {
    for (const n of [1, 2, 37, 200]) {
      const payments = Array.from({ length: n }, (_, i) => ({ ...INPUT.payments[0]!, agorot: (i * 7919) % 1_000_003 + 1 }));
      const file = build({ payments });
      const all = lines(file.bytes);
      const sum = all.filter((l) => l[0] === '1').reduce((s, l) => s + Number(at(l, 62, 74)), 0);
      const total = all.find((l) => l[0] === '5')!;
      expect([Number(at(total, 22, 36)), Number(at(total, 52, 58)), file.totalAgorot, file.count]).toEqual([sum, n, sum, n]);
    }
  });

  it('what does not fit is refused, never cut, and the refusal does not repeat it', () => {
    const one = INPUT.payments[0]!;
    const bad: Array<Partial<typeof one>> = [{ account: '1234567890' }, { account: '000000000' }, { account: '12a456' }, { bankCode: '123' }, { branchCode: '1234' }, { agorot: 0 }, { agorot: -5 }, { agorot: 1.5 }, { agorot: 10 ** 13 }];
    for (const b of bad) {
      let e: unknown;
      try {
        build({ payments: [{ ...one, ...b }] });
      } catch (x) {
        e = x;
      }
      expect(e, JSON.stringify(b)).toBeInstanceOf(MasavError);
      for (const v of Object.values({ ...one, ...b })) if (String(v).length > 5) expect(String((e as Error).message)).not.toContain(String(v));
    }
    expect(() => build({ payments: [] })).toThrow(MasavError);
    expect(() => build({ instituteCode: '123456789' })).toThrow(MasavError);
    expect(fitsMasav({ bankCode: '012', branchCode: '0601', account: '0001234567' })).toBe(true);
  });

  it('a name only ever holds characters of the code page', () => {
    for (const n of ['קפה ☕ טוב', 'a\u202eb', 'שף (ירושלים) 24/7', '\r\n5', '', 'Ünï']) {
      const s = textField(n, 16);
      expect(s).toHaveLength(16);
      expect(s).toMatch(/^[ -~א-ת]*$/);
    }
    expect(textField('שף (חיפה) 24/7', 16)).toBe('24/7 (הפיח) ףש'.padStart(16));
  });
});

describe('the details a person types', () => {
  it('keeps digits only, with the zeros before', () => {
    expect(readBankDetails({ bankCode: '4', branchCode: ' 45 ', account: '12-345/67' })).toEqual({ bankCode: '04', branchCode: '045', account: '1234567' });
    expect(readBankDetails({ bankCode: '10', branchCode: '800', account: '0000123456789' })?.account).toBe('123456789');
    for (const d of [{ account: '123' }, { account: '12345x' }, { account: '' }, { bankCode: '' }, { bankCode: '1234' }, { branchCode: '12345' }, { account: '1'.repeat(21) }])
      expect(readBankDetails({ bankCode: '10', branchCode: '800', account: '123456', ...d })).toBeNull();
  });
  it('never shows more than half of a number', () => {
    expect(['1234', '12345', '123456', '12345678', '1234567890'].map(lastDigits)).toEqual(['34', '45', '456', '5678', '7890']);
  });
  it('says what looks odd', () => {
    const w = (o: object) => bankWarnings({ bankCode: '12', branchCode: '601', account: '123456', ...o });
    expect(w({})).toEqual([]);
    expect(w({ bankCode: '77' })).toEqual(['unknownBank']);
    expect(w({ account: '1234' })).toEqual(['accountShort']);
    expect(w({ account: '1234567890' })).toEqual(['accountLong']);
    expect(w({ account: '777777' })).toEqual(['accountRepeats']);
    expect(w({ branchCode: '1234' })).toEqual(['branchLong']);
    for (const code of Object.keys(BANKS)) expect(code).toMatch(/^\d{2}$/);
  });
});
