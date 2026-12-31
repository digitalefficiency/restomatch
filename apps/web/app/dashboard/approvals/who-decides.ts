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

/** The card's data, built on the server from the engine and `settings.effective` (`who-decides-data.ts`). */
export interface WhoDecidesData {
  /** The engine's rules in its order (the first that matches decides), then its fallback: each rule's id and role. */
  order: { id: string; role: WhoDecidesRole }[];
  /** The restaurant's numbers: amounts in shekels, percents as fractions (settings.effective). */
  values: {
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
 * The six rows the owner read (KNOWN-ISSUES, "The card 'מי מחליט על מה' is fixed text"), shown in the engine's order.
 * The engine's other rules are left out: an invoice with no order from ₪5,000, an unordered item over ₪100 (both reach
 * the owner at any amount of gaps) and a gap with no ₪ that the system acknowledges. Whether the card lists them is the
 * owner's to say.
 */
export const CARD_RULES = [
  'duplicate-invoice',
  'severity-block',
  'cumulative-large',
  'cumulative-medium',
  'minor-info',
  'fallback',
] as const;
export type CardRuleId = (typeof CARD_RULES)[number];

export interface WhoDecidesRow {
  id: CardRuleId;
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
  const rows: WhoDecidesRow[] = [];
  for (const r of d.order) {
    if (!isCardRule(r.id) || rows.some((x) => x.id === r.id)) continue;
    rows.push({ id: r.id, found: found(r.id), who: r.role ? roleWord(r.role, 'bare', locale) : t('whoDecides.auto') });
  }
  return rows;
}

/** "מחיר שעלה ב־10% ומעלה": the restaurant's blocking price rise (`tolerances.blockPricePercent`), never a literal. */
export function priceRiseText(d: WhoDecidesData, t: T, locale: Locale): string {
  return t('whoDecides.blocks.priceRise', { percent: pct(d.values.blockPricePct, locale) });
}
