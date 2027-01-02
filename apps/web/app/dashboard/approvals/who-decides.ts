/**
 * INV-04 slice 8 · the card "מי מחליט על מה" (SPEC §5.4; WORKPLAN INV-04 slice 8): who decides which gap, in the
 * engine's order, with the restaurant's own numbers. The order and the roles are the engine's (`buildRules` with the
 * restaurant's thresholds, and the engine's own answer when no rule matches, read on the server: `who-decides-data.ts`);
 * the numbers are `settings.effective`'s; the words are this area's messages and INV-00's role and level words. Never a
 * literal number. Pure: the data in, the rows' words out.
 */
import type { Locale } from '@/lib/i18n/config';
import { formatPercent } from '@/lib/i18n/format';
import type { he as approvalsHe } from '@/lib/i18n/messages/approvals/he';
import type { Translator } from '@/lib/i18n/translate';
import { levelText, roleWord } from '@/lib/invoices/words';
import { formatIls } from '@/lib/money';

type T = Translator<typeof approvalsHe>;

/** A role a rule routes a gap to; null: the system closes it. */
export type WhoDecidesRole = 'owner' | 'manager' | 'bookkeeper' | null;

/** The two kinds the matching engine blocks at any amount, by the engine rule that names their threshold. */
export type AnyAmountRuleId = 'large-invoice-without-po' | 'unordered-item-significant';

/** The card's data, built on the server from the engine and `settings.effective` (`who-decides-data.ts`). */
export interface WhoDecidesData {
  /** The engine's rules in its order (the first that matches decides), then its fallback: each rule's id and role. */
  order: { id: string; role: WhoDecidesRole }[];
  /** The engine's answer for each kind the matching engine blocks at any amount, under its threshold (₪0) and at it:
   *  the role, and the rule that gave it. */
  anyAmount: { id: AnyAmountRuleId; small: WhoDecidesRole; large: WhoDecidesRole; smallRule: string; largeRule: string }[];
  /** Consolidated invoices are compared and released here (the feature `consolidatedMatch`). */
  consolidated: boolean;
  /** Whether management may release an invoice with no order too: under the threshold of its rule, and at it. */
  noOrder: { small: boolean; large: boolean };
  /** The restaurant's numbers: amounts in shekels, percents as fractions (settings.effective). */
  values: {
    /** approvalThresholds.largeInvoiceWithoutPo: from it up an invoice with no order is the owner's alone. */
    largeInvoiceWithoutPo: number;
    /** approvalThresholds.cumulativeLargeAmount / cumulativeLargePct: above them, the owner. */
    largeAmount: number;
    largePct: number;
    /** approvalThresholds.cumulativeMediumAmountMin / cumulativeMediumPctMin: from them up to the large ones, management. */
    mediumAmount: number;
    mediumPct: number;
    /** tolerances.blockPricePercent: a price rise from it blocks payment. */
    blockPricePct: number;
  };
}

/**
 * The rows the owner approved (KNOWN-ISSUES, "The card 'מי מחליט על מה' is fixed text"; the owner, 31.12.2026), in the
 * engine's order. The owner, 01.01.2027: an invoice with no order is two rows, by the amount from which it is the
 * owner's alone (under it management may release it as well), and a consolidated invoice, which no rule of the engine
 * routes, is released by either at any amount. Two decisions of 31.12:
 * - An item that was not ordered is listed **with no amount**: "פריט שלא הוזמן, בכל סכום", and so was an invoice with
 *   no order until 01.01. The matching engine blocks both kinds at any amount
 *   (`packages/matching/src/engine.ts`: UNORDERED_ARRIVAL, UNORDERED_ITEM), so under the ₪5,000 / ₪100 of their rules
 *   `severity-block` sends them to the owner as well; the amount changes only the reason shown (the settings screen's
 *   `settings:thresholds.approvals.noPo` / `.unordered` hints). A row that said "מ־₪5,000" would tell the reader that a smaller one
 *   goes to someone else. Their role is the engine's own answer for each kind under the threshold and at it
 *   (`who-decides-data.ts`), and a row shows only while the two agree (a test fails when they part).
 * - The rule for a gap with no ₪ that the system acknowledges by itself (`non-leak-acknowledge`) stays out of the card.
 */
export const CARD_RULES = [
  'duplicate-invoice',
  'large-invoice-without-po',
  'unordered-item-significant',
  'severity-block',
  'cumulative-large',
  'cumulative-medium',
  'minor-info',
  'fallback',
] as const;
export type CardRuleId = (typeof CARD_RULES)[number];

export interface WhoDecidesRow {
  /** The engine's rule, or one of the two rows that are the product's own (owner 01.01.2027). */
  id: CardRuleId | 'no-order-small' | 'consolidated';
  /** "מה נמצא". */
  found: string;
  /** "אצל מי": the role (INV-00's word), or "נסגר לבד". */
  who: string;
}

const isCardRule = (id: string): id is CardRuleId => (CARD_RULES as readonly string[]).includes(id);

/** "‏300 ₪": whole shekels, the one money format (lib/money.ts). */
const ils = (shekels: number, locale: Locale) => formatIls(shekels, { locale, maximumFractionDigits: 0 });
/** "5%", "2.5%". */
const pct = (fraction: number, locale: Locale) => formatPercent(fraction, locale, 1);

/** The table "מה נמצא" · "אצל מי", in the engine's order, with the restaurant's numbers. */
export function whoDecidesRows(d: WhoDecidesData, t: T, locale: Locale): WhoDecidesRow[] {
  const v = d.values;
  const found = (id: CardRuleId): string => {
    switch (id) {
      case 'duplicate-invoice':
        return t('whoDecides.rows.duplicate');
      case 'large-invoice-without-po':
        return t('whoDecides.rows.noOrderAny');
      case 'unordered-item-significant':
        return t('whoDecides.rows.unordered');
      case 'severity-block':
        return t('whoDecides.rows.blocking');
      case 'cumulative-large':
        return t('whoDecides.rows.large', { amount: ils(v.largeAmount, locale), percent: pct(v.largePct, locale) });
      case 'cumulative-medium':
        return t('whoDecides.rows.medium', {
          min: ils(v.mediumAmount, locale),
          max: ils(v.largeAmount, locale),
          pctMin: pct(v.mediumPct, locale),
          pctMax: pct(v.largePct, locale),
        });
      case 'minor-info':
        return t('whoDecides.rows.info', {
          // The level's name in quotes, as the owner wrote it ('פער ברמת "מידע"'): set here, since the copy gate keeps
          // quotes away from a message's placeholder.
          level: `"${levelText('info', locale)}"`,
          amount: ils(v.mediumAmount, locale),
          percent: pct(v.mediumPct, locale),
        });
      case 'fallback':
        return t('whoDecides.rows.fallback');
    }
  };
  const whoOf = (role: WhoDecidesRole) => (role ? roleWord(role, 'bare', locale) : t('whoDecides.auto'));
  const either = t('whoDecides.either', { owner: whoOf('owner'), manager: whoOf('manager') });
  const rows: WhoDecidesRow[] = [];
  for (const r of d.order) {
    if (!isCardRule(r.id) || rows.some((x) => x.id === r.id)) continue;
    if (r.id === 'large-invoice-without-po' || r.id === 'unordered-item-significant') {
      // "בכל סכום": the engine's answer under the threshold and at it, only while they agree.
      const any = d.anyAmount.find((x) => x.id === r.id);
      if (!any || any.small !== any.large) continue;
      if (r.id === 'large-invoice-without-po') {
        const limit = { amount: ils(v.largeInvoiceWithoutPo, locale) };
        const split = d.noOrder.small && !d.noOrder.large;
        rows.push({ id: r.id, found: split ? t('whoDecides.rows.noOrder', limit) : found(r.id), who: d.noOrder.large ? either : whoOf(any.large) });
        if (split) rows.push({ id: 'no-order-small', found: t('whoDecides.rows.noOrderSmall', limit), who: either });
        if (d.consolidated) rows.push({ id: 'consolidated', found: t('whoDecides.rows.consolidated'), who: either });
        continue;
      }
      rows.push({ id: r.id, found: found(r.id), who: whoOf(any.small) });
      continue;
    }
    rows.push({ id: r.id, found: found(r.id), who: whoOf(r.role) });
  }
  return rows;
}

/** "מחיר שעלה ב־10% ומעלה": the restaurant's blocking price rise (`tolerances.blockPricePercent`), never a literal. */
export function priceRiseText(d: WhoDecidesData, t: T, locale: Locale): string {
  return t('whoDecides.blocks.priceRise', { percent: pct(d.values.blockPricePct, locale) });
}
