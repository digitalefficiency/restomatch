import type { Locale } from '@/lib/i18n/config';
import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator } from '@/lib/i18n/translate';
import { firstToDecide } from '@/lib/invoices/places';
import type { AgorotByBasis, GapRole, MonthOpenGaps, VatBasis } from '@/lib/invoices/types';
import { countGapsText, openAmountText, roleWord } from '@/lib/invoices/words';
import { formatIls } from '@/lib/money';
import { hasOpenGapWithoutAmount, onlyToLink } from './gaps';
import { DESK_HREF, deskHref } from './links';
import type { ListData, RegisterRow } from './model';
import { monthInText } from './month';
import type { MonthRead } from './read-month';

/**
 * INV-02 · the one sentence that opens the page and its one button (SPEC §3.3): what waits for the
 * viewer, then what waits for others. The counts and the ₪ are `invoices.list.open`, as the server
 * routed them. A side has its ₪ in the sentence when all of it is on one VAT basis, which is said;
 * else its gaps are counted: with no ₪ there is no "₪0", and two sums are for the cards. When only some
 * of a side's gaps carry ₪, how many there are is said beside it: "פערים של ₪40.00" alone would leave
 * out every invoice that arrived with no order. A sentence that says "none" names its month: a gap of
 * another month can wait for the viewer all the same, and the menu and the desk count it. Pure.
 */

const BASES = ['excl', 'incl', 'vat'] as const satisfies ReadonlyArray<VatBasis>;
const NONE: Readonly<AgorotByBasis> = Object.freeze({ excl: 0, incl: 0, vat: 0 });

/** The one basis all of this ₪ is on, or null (none, or several). */
function onlyBasis(open: AgorotByBasis): VatBasis | null {
  const used = BASES.filter((b) => open[b] !== 0);
  return used.length === 1 ? (used[0] ?? null) : null;
}

/** `rows` and `open` are of `month`, the month on screen; `monthOffset` 0 is the present one. */
export function headlineOf(
  rows: readonly RegisterRow[],
  open: MonthOpenGaps,
  month: Pick<MonthRead, 'monthOffset' | 'monthLabel'>,
  locale: Locale,
): string {
  const t = createTranslator(locale, invoices);
  const when = month.monthOffset === 0 ? t('list.lead.thisMonth') : t('list.lead.inMonth', { month: month.monthLabel });
  if (open.count === 0) return t('list.lead.none', { when });

  const own = open.byRouting.find((r) => r.mine);
  const others = open.byRouting.filter((r) => !r.mine && r.count > 0);
  const mine = { count: own?.count ?? 0, agorot: own?.openAgorot ?? NONE };
  const rest = {
    count: open.count - mine.count,
    agorot: {
      excl: open.openAgorot.excl - mine.agorot.excl,
      incl: open.openAgorot.incl - mine.agorot.incl,
      vat: open.openAgorot.vat - mine.agorot.vat,
    },
  };
  const [first, second] = others;
  const role = first && !second ? roleWord(first.role, 'the', locale) : t('list.lead.others');
  const mineBasis = onlyBasis(mine.agorot);
  const restBasis = onlyBasis(rest.agorot);
  const mineAmount = mineBasis && openAmountText(mine.agorot, locale);
  const restAmount = restBasis && openAmountText(rest.agorot, locale);
  /** Some of the side's gaps carry no ₪, as far as whole invoices tell. */
  const isPart = (ofMine: boolean) => rows.some((r) => r.place != null && r.holding?.mine === ofMine && hasOpenGapWithoutAmount(r));
  const restCount = countGapsText(rest.count, locale);

  if (mine.count === 0) {
    if (restAmount == null) return t('list.lead.theirsCount', { count: rest.count, when, role });
    return t(isPart(false) ? 'list.lead.theirsSum' : 'list.lead.theirs', { count: rest.count, when, amount: restAmount, role });
  }
  if (rest.count === 0) {
    if (mineAmount == null) return t('list.lead.mineCount', { count: mine.count });
    return t(isPart(true) ? 'list.lead.mineSum' : 'list.lead.mine', { count: mine.count, amount: mineAmount });
  }
  // After a count, a count: "2 פערים מחכים לכם, ועוד 3 פערים אצל הניהול."
  if (mineAmount == null) return t('list.lead.bothCount', { count: mine.count, rest: restCount, role });
  // One basis for the whole sentence is said once; else each amount keeps its own.
  const restIls =
    restBasis && restBasis === mineBasis
      ? formatIls(rest.agorot[restBasis] / 100, { maximumFractionDigits: 2, locale })
      : restAmount;
  return t(isPart(true) ? 'list.lead.bothSum' : 'list.lead.both', {
    count: mine.count,
    amount: mineAmount,
    rest: restIls == null || isPart(false) ? restCount : restIls,
    role,
  });
}

/**
 * The line under the sentence of the present month: an earlier one still holds gaps that wait for the viewer. Without it
 * the first days of a month read "אין פערים פתוחים החודש." beside a menu that counts last month's, and nothing led there.
 * A count and no ₪: they may be on several bases, and the month's own page says them.
 */
export function earlierText({ monthOffset, count }: NonNullable<ListData['earlier']>, now: Date, locale: Locale): string {
  return createTranslator(locale, invoices)('list.lead.earlier', { count, month: monthInText(monthOffset, now, locale) });
}

/** The one button after the sentence: the first gap the viewer may decide, or the approvals desk; null in a month with no open gap. */
export type HeadlineAction = { kind: 'decide' | 'desk'; href: string } | null;

/**
 * `decide` is the page's one filled button. A gap that the desk can only link (`onlyToLink`) and an
 * invoice with a page open in the inbox (`firstToDecide`) are not offered: another gap can be decided
 * now. With none left the button leads to the desk.
 */
export function headlineAction(rows: readonly RegisterRow[], open: MonthOpenGaps, viewer: GapRole): HeadlineAction {
  if (open.count === 0) return null;
  const first = firstToDecide(
    rows.filter((r) => r.place != null && !onlyToLink(r)),
    viewer,
  );
  return first ? { kind: 'decide', href: deskHref(first.invoiceId, first.gapId) } : { kind: 'desk', href: DESK_HREF };
}
