import type { Shape } from '../../translate';

/**
 * The strings of deciding a gap from the invoice screen, merged into the 'invoices' namespace
 * as `decide.*` by ./index.ts. Owner: INV-05. Created empty by INV-00 (seam S3); both
 * languages live here, Hebrew first.
 *
 * Only what the desk does not have (WORKPLAN, INV-05): every button of a decision, its reasons, refusals,
 * message and undo are the desk's own words (`messages/approvals`, drawn by its export); the result on a
 * decided card, the role words and every amount with its VAT basis are `lib/invoices/words.ts` (INV-00).
 * Keys under an `aria` segment are names for assistive technology.
 */
export const decideHe = {
  /** The two lines under the buttons: what each one does (SPEC §4.5). `{amount}` carries its VAT basis. */
  effect: {
    credit: '"בקשת זיכוי" מוסיפה {amount} לבקשה שנשלחת לספק.',
    asBilled: 'תשלום כפי שחויב סוגר את הפער בלי בקשת זיכוי.',
    /** Beside a claim on a VAT or a total that is lower than it should be: the card has no figures for these two. The
     *  desk says it with the sum (`desk.cost.vatBelow`, `totalBelow`), which its export does not hand on yet; here the
     *  sum stands right above. */
    billedLess: {
      vat: 'המע״מ בחשבונית נמוך מהשיעור.',
      total: 'הסה״כ לפני מע״מ בחשבונית נמוך מסכום השורות.',
    },
  },
  actions: {
    /** On a decided gap: the next gap the viewer may decide. Their own first. */
    nextMine: 'לפער הבא שמחכה לכם',
    /** Another role's gap, which the owner may decide too: "לפער הבא, אצל הניהול". */
    nextAt: 'לפער הבא, אצל {role}',
    /** The bookkeeper's gap: "…, אצל הנהלת החשבונות" would be five words and a button holds four (SPEC §8, point
     *  19), so the button names no role until the owner picks a shorter label. */
    nextPlain: 'לפער הבא',
  },
  /** The pinned amount's button reads "להחלטה" (`screen.actions.decideButton`); its name says on what. */
  bar: { aria: { decide: 'להחלטה על הפער' } },
};

export const decideEn: Shape<typeof decideHe> = {
  effect: {
    credit: 'Requesting credit adds {amount} to the request to the supplier.',
    asBilled: 'Paying as billed closes the gap without a credit request.',
    billedLess: {
      vat: 'The VAT on the invoice is below the rate.',
      total: 'The invoice total before VAT is below the sum of its lines.',
    },
  },
  actions: {
    nextMine: 'Your next gap',
    nextAt: 'Next gap, with {role}',
    nextPlain: 'Next gap',
  },
  bar: { aria: { decide: 'To decide on the gap' } },
};
