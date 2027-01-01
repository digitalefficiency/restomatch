/**
 * The Masav credit file (מס״ב, "זיכויים"): a header, one movement per payee, a total, an end record.
 * PURE: no DB, no clock, no environment. Everything about the format is in MASAV_LAYOUT and nowhere else.
 *
 * Sources: two documents of Bank Leumi, read on 01.01.2027 through a search engine's text of them
 * (this build had no access to the files themselves):
 *   [acc]  https://www.leumi.co.il/leumi-hebrew/s3fs-public/complex_link_file/12-24/masab_acc.pdf
 *   [clr]  https://www.leumi.co.il/leumi-hebrew/s3fs-public/complex_link_file/12-24/Clearingniss_Acc_sanitized.pdf
 * `read: true` = the position was quoted from one of them. `read: false` = it was not found there and
 * is this build's assumption. Masav's own list of specifications: https://www.masav.co.il/ts_download .
 *
 * To ask the bank before MASAV_LAYOUT_CONFIRMED is turned on (the sample to show it is
 * `__tests__/files/masav-sample.txt`): every field with `read: false`; how Hebrew names are written
 * (here: code page 862, last letter first, against the right edge); whether a file ends with a record
 * of nines; whether the digits of the movement's reference may be any.
 */
export const MASAV_LAYOUT_CONFIRMED: boolean = false;

interface Field {
  name: string;
  from: number;
  to: number;
  /** `num`: digits, zeros before. `text`: see `textField`. `is`: always this. */
  as: 'num' | 'text' | { is: string };
  read: boolean;
}
const f = (name: string, from: number, to: number, as: Field['as'], read: boolean): Field => ({ name, from, to, as, read });
const zeros = (name: string, from: number, to: number, read: boolean) => f(name, from, to, { is: '0'.repeat(to - from + 1) }, read);
const blank = (name: string, from: number, to: number, read: boolean) => f(name, from, to, { is: ' '.repeat(to - from + 1) }, read);

export const MASAV_LAYOUT = {
  /** Characters in a record, before the line end. */
  width: 128,
  lineEnd: '\r\n',
  header: [
    f('record', 1, 1, { is: 'K' }, true),
    f('institute', 2, 9, 'num', true),
    zeros('currency', 10, 11, true),
    f('payOn', 12, 17, 'num', true),
    zeros('zero1', 18, 18, false),
    f('serial', 19, 21, 'num', false),
    zeros('zero2', 22, 22, false),
    f('createdOn', 23, 28, 'num', true),
    f('sender', 29, 33, 'num', true),
    zeros('zeros', 34, 39, false),
    f('instituteName', 40, 69, 'text', true),
    blank('blank', 70, 125, false),
    f('mark', 126, 128, { is: 'KOT' }, true),
  ],
  movement: [
    f('record', 1, 1, { is: '1' }, true),
    f('institute', 2, 9, 'num', true),
    zeros('currency', 10, 11, true),
    zeros('zeros1', 12, 17, true),
    f('bank', 18, 19, 'num', true),
    f('branch', 20, 22, 'num', true),
    zeros('accountType', 23, 26, true),
    f('account', 27, 35, 'num', true),
    zeros('zero', 36, 36, true),
    f('payeeId', 37, 45, 'num', true),
    f('payeeName', 46, 61, 'text', true),
    f('agorot', 62, 74, 'num', true),
    f('reference', 75, 94, 'num', false),
    zeros('period', 95, 102, false),
    zeros('textCode', 103, 105, false),
    f('kind', 106, 108, { is: '006' }, false),
    zeros('zeros2', 109, 126, true),
    blank('blank', 127, 128, true),
  ],
  total: [
    f('record', 1, 1, { is: '5' }, false),
    f('institute', 2, 9, 'num', false),
    zeros('currency', 10, 11, false),
    f('payOn', 12, 17, 'num', true),
    zeros('zero', 18, 18, false),
    f('serial', 19, 21, 'num', false),
    f('agorot', 22, 36, 'num', true),
    zeros('zeros1', 37, 51, false),
    f('count', 52, 58, 'num', false),
    zeros('zeros2', 59, 65, false),
    blank('blank', 66, 128, false),
  ],
  end: [f('nines', 1, 128, { is: '9'.repeat(128) }, false)],
} as const satisfies Record<string, unknown>;

const widthOf = (record: 'header' | 'movement', name: string): number => {
  const at = (MASAV_LAYOUT[record] as readonly Field[]).find((x) => x.name === name)!;
  return at.to - at.from + 1;
};

/** Names the field that does not fit, never what was in it. */
export class MasavError extends Error {
  constructor(readonly field: string) {
    super(`masav file: ${field} does not fit`);
    this.name = 'MasavError';
  }
}

export interface MasavPayment {
  bankCode: string;
  branchCode: string;
  account: string;
  name: string;
  /** The payee's own number (ח״פ / עוסק מורשה), when it is known and is 9 digits. */
  businessId: string | null;
  agorot: number;
}
export interface MasavInput {
  /** קוד מוסד/נושא, 8 digits. */
  instituteCode: string;
  /** מוסד שולח, 5 digits. */
  senderCode: string;
  instituteName: string;
  /** 'YYYY-MM-DD'. */
  payOn: string;
  createdOn: string;
  /** Of the files with the same day of payment: 1, 2, … */
  serial: number;
  payments: readonly MasavPayment[];
}

const digitsFit = (v: string, width: number) => /^\d+$/.test(v) && v.replace(/^0+/, '').length <= width;

/** Do these bank details have a place in the file? Longer codes and numbers are left out, never cut. */
export const fitsMasav = (d: { bankCode: string; branchCode: string; account: string }): boolean =>
  digitsFit(d.bankCode, widthOf('movement', 'bank')) && digitsFit(d.branchCode, widthOf('movement', 'branch')) && digitsFit(d.account, widthOf('movement', 'account')) && /[1-9]/.test(d.account);

function num(name: string, v: string | number, width: number): string {
  const s = String(v);
  if (typeof v === 'number' && !(Number.isSafeInteger(v) && v >= 0)) throw new MasavError(name);
  if (!digitsFit(s, width)) throw new MasavError(name);
  return s.replace(/^0+(?=\d)/, '').padStart(width, '0');
}

const HEBREW = /[א-ת]/;
const back = (s: string) => [...s].reverse().join('');

/** A name in its field: what has no place in the code page becomes a blank, and the rest is cut to the width. */
export function textField(value: string, width: number): string {
  const s = value
    .normalize('NFKC')
    .replace(/[׳’‘]/g, "'")
    .replace(/[״”“]/g, '"')
    .replace(/[–—־]/g, '-')
    .replace(/[^ -~א-ת]/g, ' ')
    .replace(/ +/g, ' ')
    .trim()
    .slice(0, width)
    .trim();
  if (!HEBREW.test(s)) return s.padEnd(width, ' ');
  // Last letter first; a number or a Latin word inside keeps its own order, and a bracket turns.
  return back(s)
    .replace(/[A-Za-z0-9](?:[A-Za-z0-9.,/&' -]*[A-Za-z0-9])?/g, back)
    .replace(/[()]/g, (c) => (c === '(' ? ')' : '('))
    .padStart(width, ' ');
}

const yymmdd = (day: string) => day.slice(2).replaceAll('-', '');

function record(fields: readonly Field[], values: Record<string, string | number>): string {
  return fields
    .map((x) => {
      const width = x.to - x.from + 1;
      if (typeof x.as === 'object') return x.as.is;
      const v = values[x.name];
      if (v === undefined) throw new MasavError(x.name);
      return x.as === 'num' ? num(x.name, v, width) : textField(String(v), width);
    })
    .join('');
}

/** What a person and the bank call this file: the day of payment and its number that day. */
export const masavReference = (payOn: string, serial: number) => `${payOn.replaceAll('-', '')}-${String(serial).padStart(3, '0')}`;

export interface MasavFile {
  bytes: Uint8Array;
  count: number;
  totalAgorot: number;
}

export function buildMasavFile(input: MasavInput): MasavFile {
  const { payments } = input;
  if (payments.length === 0) throw new MasavError('count');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.payOn) || !/^\d{4}-\d{2}-\d{2}$/.test(input.createdOn)) throw new MasavError('payOn');
  const head = { institute: input.instituteCode, payOn: yymmdd(input.payOn), serial: input.serial };
  const reference = masavReference(input.payOn, input.serial).replace('-', '');
  const lines = [
    record(MASAV_LAYOUT.header, { ...head, createdOn: yymmdd(input.createdOn), sender: input.senderCode, instituteName: input.instituteName }),
    ...payments.map((p) => {
      if (!fitsMasav(p)) throw new MasavError('account');
      if (!(p.agorot > 0)) throw new MasavError('agorot');
      return record(MASAV_LAYOUT.movement, {
        institute: input.instituteCode,
        bank: p.bankCode,
        branch: p.branchCode,
        account: p.account,
        payeeId: /^\d{9}$/.test(p.businessId ?? '') ? p.businessId! : 0,
        payeeName: p.name,
        agorot: p.agorot,
        reference,
      });
    }),
  ];
  const totalAgorot = payments.reduce((s, p) => s + p.agorot, 0);
  lines.push(record(MASAV_LAYOUT.total, { ...head, agorot: totalAgorot, count: payments.length }), record(MASAV_LAYOUT.end, {}));
  const text = lines.map((l) => l + MASAV_LAYOUT.lineEnd).join('');
  return { bytes: Uint8Array.from(text, (c) => cp862(c)), count: payments.length, totalAgorot };
}

/** Code page 862: ASCII as it is, the Hebrew letters from 0x80 in Unicode's order. */
function cp862(c: string): number {
  const n = c.charCodeAt(0);
  return n >= 0x5d0 && n <= 0x5ea ? n - 0x5d0 + 0x80 : n;
}

/**
 * May a restaurant see the file at all? Only after a person confirmed the layout with a bank.
 * MASAV_LAYOUT_PREVIEW=1 opens it for a trial build and for the tests, and never on the live site.
 */
export function masavOffered(env: Record<string, string | undefined> = process.env): boolean {
  return MASAV_LAYOUT_CONFIRMED || (env.MASAV_LAYOUT_PREVIEW === '1' && env.VERCEL_ENV !== 'production');
}
