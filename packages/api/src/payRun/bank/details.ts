/**
 * A supplier's bank details as a person types and reads them. PURE and dependency-free: the form in
 * the browser and the server read the same rules (`@restomatch/api/bank`).
 */

/**
 * Names by bank code, for reading only: a code that is not here can still be typed.
 * Source: Masav's participants list, https://www.masav.co.il/participants-list/ , checked against the
 * Bank of Israel's cheque clearing annex (dated 26.3.2026), https://www.boi.org.il/media/fsvbtk1r/302.pdf .
 * Read on 01.01.2027 through a search engine's text of both, not from the files themselves.
 */
export const BANKS: Readonly<Record<string, { he: string; en: string }>> = {
  '04': { he: 'יהב', en: 'Yahav' },
  '10': { he: 'לאומי', en: 'Leumi' },
  '11': { he: 'דיסקונט', en: 'Discount' },
  '12': { he: 'הפועלים', en: 'Hapoalim' },
  '17': { he: 'מרכנתיל דיסקונט', en: 'Mercantile Discount' },
  '18': { he: 'וואן זירו', en: 'One Zero' },
  '20': { he: 'מזרחי טפחות', en: 'Mizrahi Tefahot' },
  '31': { he: 'הבינלאומי הראשון', en: 'First International' },
  '46': { he: 'מסד', en: 'Massad' },
  '54': { he: 'ירושלים', en: 'Bank of Jerusalem' },
  '99': { he: 'בנק ישראל', en: 'Bank of Israel' },
};

export const bankName = (code: string, locale: 'he' | 'en' = 'he'): string | null => BANKS[code]?.[locale] ?? null;

/** What a person types between the digits: spaces, dashes, slashes. Anything else stays and is refused. */
const bare = (s: string) => s.replace(/[\s/\-–־.]/g, '');

/** One marking takes up to 200 invoices (`payRun.markPaid`), so one list and one file do. */
export const TRANSFERS_MAX = 200;

/** The width of an account number in Masav's own file (./masav.ts). */
export const ACCOUNT_WIDTH = 9;

export interface BankDetails {
  bankCode: string;
  branchCode: string;
  account: string;
}

/** The typed details as they are kept, or null when one of them is not a number of a possible length. */
export function readBankDetails(typed: BankDetails): BankDetails | null {
  const bank = bare(typed.bankCode);
  const branch = bare(typed.branchCode);
  let account = bare(typed.account);
  // Zeros before a long number add nothing and would push it out of the file's field.
  if (account.length > ACCOUNT_WIDTH) account = account.replace(/^0+/, '').padStart(ACCOUNT_WIDTH, '0');
  if (!/^\d{1,3}$/.test(bank) || !/^\d{1,4}$/.test(branch) || !/^\d{4,20}$/.test(account)) return null;
  return { bankCode: bank.padStart(2, '0'), branchCode: branch.padStart(3, '0'), account };
}

/** The last digits that may be shown: at most 4, and never more than half of the number. */
export const lastDigits = (account: string): string => account.slice(-Math.min(4, Math.floor(account.length / 2)));

export type BankWarning = 'unknownBank' | 'accountShort' | 'accountLong' | 'accountRepeats' | 'branchLong';

/** What looks odd. A person decides: none of these refuses the details. */
export function bankWarnings(d: BankDetails): BankWarning[] {
  const out: BankWarning[] = [];
  if (!BANKS[d.bankCode]) out.push('unknownBank');
  if (d.branchCode.length > 3) out.push('branchLong');
  if (d.account.length < 5) out.push('accountShort');
  if (d.account.length > ACCOUNT_WIDTH) out.push('accountLong');
  if (/^(\d)\1+$/.test(d.account)) out.push('accountRepeats');
  return out;
}
