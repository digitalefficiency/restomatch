import type { Locale } from '@/lib/i18n/config';
import { invoices } from '@/lib/i18n/messages/invoices';
import { createTranslator } from '@/lib/i18n/translate';
import { firstToDecide } from '@/lib/invoices/places';
import type { AgorotByBasis, GapRole, MonthOpenGaps, VatBasis } from '@/lib/invoices/types';
import { countGapsText, gapsOfText, openAmountText, roleWord } from '@/lib/invoices/words';
import { formatIls } from '@/lib/money';
import { DESK_HREF, deskHref } from './links';
import type { RegisterRow } from './model';

/**
 * INV-02 · the one sentence that opens the page and its one button (SPEC §3.3): what waits for the
 * viewer, then what waits for others. The counts and the ₪ are `invoices.list.open`, as the server
 * routed them; an amount always has its VAT basis, and a gap with no ₪ is counted, never "₪0". Pure.
 */

const BASES = ['excl', 'incl', 'vat'] as const satisfies ReadonlyArray<VatBasis>;
const NONE: Readonly<AgorotByBasis> = Object.freeze({ excl: 0, incl: 0, vat: 0 });

/** The one basis all of this ₪ is on, or null (none, or several). */
function onlyBasis(open: AgorotByBasis): VatBasis | null {
  const used = BASES.filter((b) => open[b] !== 0);
  return used.length === 1 ? (used[0] ?? null) : null;
}

export function headlineOf(open: MonthOpenGaps, locale: Locale): string {
  const t = createTranslator(locale, invoices);
  if (open.count === 0) return t('list.lead.none');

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
  const mineAmount = openAmountText(mine.agorot, locale);
  const restAmount = openAmountText(rest.agorot, locale);

  if (mine.count === 0) {
    return restAmount != null
      ? t('list.lead.theirs', { count: rest.count, amount: restAmount, role })
      : t('list.lead.theirsCount', { count: rest.count, role });
  }
  if (rest.count === 0) {
    return mineAmount != null
      ? t('list.lead.mine', { count: mine.count, amount: mineAmount })
      : t('list.lead.mineCount', { count: mine.count });
  }
  if (mineAmount == null) {
    // "ועוד פערים של …": the viewer's own part gave no amount for "ועוד ₪…" to follow.
    return t('list.lead.bothCount', {
      count: mine.count,
      rest: gapsOfText(rest.count, rest.agorot, locale) ?? countGapsText(rest.count, locale),
      role,
    });
  }
  // One basis for the whole sentence is said once; else each amount keeps its own.
  const basis = onlyBasis(rest.agorot);
  const sameBasis = basis != null && basis === onlyBasis(mine.agorot);
  return t('list.lead.both', {
    count: mine.count,
    amount: mineAmount,
    rest: sameBasis
      ? formatIls(rest.agorot[basis] / 100, { maximumFractionDigits: 2, locale })
      : (restAmount ?? countGapsText(rest.count, locale)),
    role,
  });
}

/** The one button after the sentence: the first gap the viewer may decide, or the approvals desk; null in a month with no open gap. */
export type HeadlineAction = { kind: 'decide' | 'desk'; href: string } | null;

/**
 * `decide` is the page's one filled button. An invoice still waiting to be linked has no gap to
 * decide on the desk (it is linked there), and one with a page open in the inbox cannot be decided
 * before the page is answered: neither is offered; with none left the button leads to the desk.
 */
export function headlineAction(rows: readonly RegisterRow[], open: MonthOpenGaps, viewer: GapRole): HeadlineAction {
  if (open.count === 0) return null;
  const first = firstToDecide(
    rows.filter((r) => r.place != null && r.place !== 'wait'),
    viewer,
  );
  return first ? { kind: 'decide', href: deskHref(first.invoiceId, first.gapId) } : { kind: 'desk', href: DESK_HREF };
}
