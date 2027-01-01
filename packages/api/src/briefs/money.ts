import { formatIlsAgorot } from '../reports/money';
import { vatBasisOf, type VatBasis } from '../lib/claims';
import type { BriefLocale } from './types';

/**
 * The ONE place an AU-04 brief turns integer agorot into ₪ text. Interim: the
 * vetted server twin `formatIlsAgorot` (reports/money.ts, parity-tested against the
 * web `formatIls()`); it becomes G-13 `moneyText` in this one line when G-13 merges.
 */
export function briefIls(agorot: number, locale: BriefLocale = 'he', opts: { agorot?: boolean } = {}): string {
  // `agorot`: the per-invoice claim precision of W2-04's first-match alert (up to 2
  // decimals), so a ₪0.40 claim never prints as "₪0".
  return formatIlsAgorot(agorot, { locale, ...(opts.agorot ? { maximumFractionDigits: 2 } : {}) });
}

/** Integer agorot by VAT basis. The three are never added together. */
export interface BasisAgorot {
  excl: number;
  incl: number;
  vat: number;
}

export const NO_AGOROT: Readonly<BasisAgorot> = Object.freeze({ excl: 0, incl: 0, vat: 0 });

export function addBasis(a: BasisAgorot, b: BasisAgorot): BasisAgorot {
  return { excl: a.excl + b.excl, incl: a.incl + b.incl, vat: a.vat + b.vat };
}

/** Whole shekels, but agorot under ₪1: a ₪0.40 gap never reads "₪0". */
export function wholeIls(agorot: number, locale: BriefLocale = 'he'): string {
  return briefIls(agorot, locale, { agorot: agorot < 100 });
}

const BASIS_WORDS = {
  he: { excl: 'לפני מע״מ', incl: 'כולל מע״מ', vat: 'מע״מ', and: ', ועוד ' },
  en: { excl: 'before VAT', incl: 'incl. VAT', vat: 'VAT', and: ', plus ' },
} as const;

/**
 * ₪ with the VAT basis beside each figure, the bases apart ("296 ₪ לפני מע״מ, ועוד 118 ₪ כולל
 * מע״מ"). Null when there is no ₪ to name: the caller then leaves the amount out, never "₪0".
 */
export function basisIls(a: BasisAgorot | null | undefined, locale: BriefLocale = 'he', opts: { exact?: boolean } = {}): string | null {
  if (!a) return null;
  const w = BASIS_WORDS[locale];
  const ils = (v: number) => (opts.exact ? briefIls(v, locale, { agorot: true }) : wholeIls(v, locale));
  const parts = (['excl', 'incl', 'vat'] as const).filter((k) => a[k] > 0).map((k) => `${ils(a[k])} ${w[k]}`);
  return parts.length ? parts.join(w.and) : null;
}

/** One ₪ figure whose parts may sit on more than one VAT basis (the day's findings, capped per invoice). */
export type OneBasis = VatBasis | 'mixed';

/** The basis of a figure made of these gap types. */
export function oneBasisOf(types: readonly string[]): OneBasis {
  const bases = new Set(types.map(vatBasisOf));
  return bases.size === 1 ? [...bases][0]! : 'mixed';
}

/** "90 ₪ לפני מע״מ"; a figure on more than one basis says so. */
export function oneBasisIls(agorot: number, basis: OneBasis, locale: BriefLocale = 'he'): string {
  const words = basis === 'mixed' ? (locale === 'en' ? 'some incl. VAT' : 'חלקם כולל מע״מ') : BASIS_WORDS[locale][basis];
  return `${wholeIls(agorot, locale)} ${words}`;
}

/**
 * The ₪ beside a count of gaps. The count is the desk's (every gap that waits); some carry no ₪
 * yet, and then the figure says how many it covers: "3 gaps · in 1 of them ₪40", never "3 · ₪40".
 */
export function gapsIls(count: number, priced: number, a: BasisAgorot, locale: BriefLocale = 'he'): string | null {
  const ils = basisIls(a, locale);
  if (!ils || priced >= count) return ils;
  if (locale === 'en') return `in ${priced} of them ${ils}`;
  return `${priced === 1 ? 'באחד' : `ב-${priced}`} מהם ${ils}`;
}
