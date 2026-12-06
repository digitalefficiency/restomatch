import type { UserRole } from '@restomatch/db';

/**
 * PILOT (train B) — ₪ strip for staff roles at the API boundary.
 *
 * Owner rule: the receiver never sees ₪; the chef sees ₪ only on orders and
 * recipes. Their screens don't render these figures, but tRPC is callable
 * directly, so the money fields are nulled server-side. Same shape, same tier.
 * G-07 (#182) supersedes this with the CAP table (`money.view`,
 * `order.money.view`, `recipe.money.view`). H-11 slice b types the stripped
 * keys honestly as `| null`.
 */
export const NO_MONEY_ROLES: ReadonlySet<UserRole> = new Set<UserRole>(['receiver', 'chef']);

/** Roles without `money.view` (outside the orders and recipes screens). */
export function seesNoMoney(role: UserRole): boolean {
  return NO_MONEY_ROLES.has(role);
}

/** `T` with the keys `K` widened to `| null` (H-11 slice b: the honest type of a stripped row). */
export type WithNull<T, K extends keyof T> = Omit<T, K> & { [P in K]: T[P] | null };

/**
 * A copy of `row` with `fields` set to null, typed honestly: each stripped key
 * is `T[K] | null`, so a consumer that can receive a staff role's copy has to
 * handle the null (H-11 slice b). Values are unchanged for the money roles.
 */
export function nullFields<T extends object, K extends keyof T>(row: T, fields: ReadonlyArray<K>): WithNull<T, K> {
  const out = { ...row } as Record<keyof T, unknown>;
  for (const f of fields) out[f] = null;
  return out as WithNull<T, K>;
}

/** The keys of `T` that end in `Ils` / `Agorot` (what `moneyKeys` finds at runtime). */
export type MoneyKeyOf<T> = Extract<keyof T, `${string}Ils` | `${string}Agorot`>;

/** Every key of `row` that ends in `Ils` / `Agorot`, plus `extra`. */
export function moneyKeys<T extends object>(row: T): Array<MoneyKeyOf<T>>;
export function moneyKeys<T extends object, E extends keyof T>(row: T, extra: ReadonlyArray<E>): Array<MoneyKeyOf<T> | E>;
export function moneyKeys<T extends object>(row: T, extra: ReadonlyArray<keyof T> = []): Array<keyof T> {
  return [
    ...(Object.keys(row) as Array<keyof T>).filter((k): k is MoneyKeyOf<T> => /(Ils|Agorot)$/.test(String(k))),
    ...extra,
  ];
}

/** Shekel currency token in any spelling we've seen in data or OCR text. */
const CUR = String.raw`(?:₪|ש(?:''|["״”'׳])ח|(?<!\p{L})שח(?!\p{L})|(?<!\p{L})שקל(?:ים)?(?!\p{L})|(?<![A-Za-z])(?:ILS|NIS)(?![A-Za-z]))`;
const NUM = String.raw`[-−+]?\d[\d.,]*`;
const BIDI = String.raw`[‎‏⁦-⁩]*`;

export const SHEKEL_TOKEN = new RegExp(CUR, 'iu');
const SHEKEL_TOKEN_G = new RegExp(CUR, 'giu');
const SHEKEL_FIGURE_G = new RegExp(
  String.raw`${BIDI}(?:${NUM}${BIDI}\s*${BIDI}${CUR}|${CUR}${BIDI}\s*${BIDI}${NUM})${BIDI}`,
  'giu',
);

/** Does the text carry a shekel amount or currency mark? */
export function hasShekel(text: string): boolean {
  return SHEKEL_TOKEN.test(text);
}

/** Cut every shekel figure (token + adjacent digit group) and stray token out of `text`. */
export function stripShekelFigures(text: string): string {
  return text
    .replace(SHEKEL_FIGURE_G, '')
    .replace(SHEKEL_TOKEN_G, '')
    .replace(/\s*[·:,–-]\s*$/u, '')
    .replace(/\s{2,}/gu, ' ')
    .trim();
}

/** `…Ils`, `…Agorot`, and a bare `agorot` (the ledger's `{ count, agorot }`). */
const MONEY_KEY = /(Ils|Agorot)$|^agorot$/;

/**
 * The honest type of `stripMoneyDeep(value)`: every `…Ils` / `…Agorot` / `agorot`
 * key, at any depth, becomes `| null`; everything else keeps its type.
 */
export type MoneyStripped<T> = T extends Date
  ? T
  : T extends ReadonlyArray<infer U>
    ? Array<MoneyStripped<U>>
    : T extends object
      ? { [K in keyof T]: K extends `${string}Ils` | `${string}Agorot` | 'agorot' ? T[K] | null : MoneyStripped<T[K]> }
      : T;

/**
 * A deep copy of `value` with every `…Ils` / `…Agorot` / `agorot` key set to null, at any
 * depth (arrays and nested objects included). Counts, ids, dates and statuses
 * are kept. Typed honestly as `MoneyStripped<T>` (H-11 slice b).
 */
export function stripMoneyDeep<T>(value: T): MoneyStripped<T> {
  if (Array.isArray(value)) return value.map((v) => stripMoneyDeep(v)) as MoneyStripped<T>;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = MONEY_KEY.test(k) ? null : stripMoneyDeep(v);
    }
    return out as MoneyStripped<T>;
  }
  return value as MoneyStripped<T>;
}

/**
 * Discrepancy types whose expected / actual are QUANTITIES. For every other type
 * (price, VAT, total, duplicate, date, unit) they are ₪ or not shown at the dock.
 */
export const QTY_DISCREPANCY_TYPES: ReadonlySet<string> = new Set([
  'QTY_SHORT',
  'QTY_OVER',
  'MISSING_ON_INVOICE',
  'UNORDERED_ITEM',
  'UNORDERED_ARRIVAL',
]);
