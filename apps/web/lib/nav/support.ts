/**
 * Help, the accessibility statement and contact: the same links, in the same
 * place, on every dashboard route (ia-nav-20; sidebar spec §1.1 footer, §4.1).
 * One list, in one order, for the side menu's help rows, its rail tile and the phone sheet.
 * Pure data (no React, no icons): `icon` names a glyph in `UTILITY_ICONS`. In the side menu a
 * link without one stands on the quiet second line, so those links come last.
 */
import { isReceiverLocale, type AppLocale } from '@/lib/i18n/config';
import { legalHref } from '@/lib/legal/registry';

export const SUPPORT_LINKS = [
  { key: 'help', href: '/accessibility#help', icon: 'help' }, // PLACEHOLDER until a help page exists (owner decision #3)
  { key: 'accessibility', href: legalHref('accessibility'), icon: 'accessibility' }, // the statement page itself (W1-12)
  { key: 'contact', href: '/accessibility#contact', icon: 'contact' }, // PLACEHOLDER until contact channels are set (owner decision #3)
  // Privacy + terms join the help cluster, never the top-level nav (G-11; same hrefs and order as the legal registry).
  { key: 'privacy', href: legalHref('privacy') },
  { key: 'terms', href: legalHref('terms') },
] as const;

export type SupportLink = (typeof SUPPORT_LINKS)[number];

/** The text's whole words, one space around each. Words in parentheses do not count: axe leaves them out as well. */
const words = (text: string) =>
  ` ${(text.replace(/\([^()]*\)/g, ' ').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).join(' ')} `;

/**
 * The accessible name of a help row link. It contains the link's visible word (label in name, WCAG
 * 2.5.3), because that is the word people say when they navigate by voice:
 *  • the full name when it has that word: "הצהרת נגישות" for "נגישות";
 *  • otherwise the word itself: "תנאים", which "תנאי שימוש" does not have;
 *  • in a receiver language the word is the Hebrew fallback and the full name is translated: both.
 */
export function supportLinkName(shown: string, full: string, locale: AppLocale): string {
  if (words(full).includes(words(shown))) return full;
  return isReceiverLocale(locale) ? `${shown}, ${full}` : shown;
}
