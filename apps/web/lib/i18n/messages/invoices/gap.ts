import type { Shape } from '../../translate';

/**
 * The words every screen of the invoices area shares (SPEC §2.2): with whom a gap is, since
 * when, why, what was decided and by which role. Merged into the 'invoices' namespace as
 * `gap.*` by ./index.ts. Owner: INV-00. Screens print these through
 * `apps/web/lib/invoices/words.ts` and `places.ts`, and write no role word or rule phrase of
 * their own.
 *
 * Role words, three forms each (`bare` · `the` · `to`): בעלים, ניהול, הנהלת חשבונות. The
 * retired singular role word of the glossary never appears here. Amounts and percents arrive
 * pre-formatted (`formatIls()`, `formatPercent()`), so no ₪ or % sign touches a placeholder.
 * Only phrases the owner read are shipped (SPEC §2.2, the reference, PAGE-TEXT); every other
 * routing rule prints no "כי" until the owner approves its words.
 */
export const gapHe = {
  role: {
    owner: { bare: 'בעלים', the: 'הבעלים', to: 'לבעלים' },
    manager: { bare: 'ניהול', the: 'הניהול', to: 'לניהול' },
    bookkeeper: { bare: 'הנהלת חשבונות', the: 'הנהלת החשבונות', to: 'להנהלת החשבונות' },
  },
  /** With whom a gap is: "אצלכם" when it is routed to the viewer's own role. */
  who: {
    mine: 'אצלכם',
    owner: 'אצל הבעלים',
    manager: 'אצל הניהול',
    bookkeeper: 'אצל הנהלת החשבונות',
  },
  /** The owner's and management's alike: an invoice without an order under the owner's limit. */
  either: { the: 'הבעלים או הניהול', who: 'אצל הבעלים או הניהול' },
  /** How long it has waited: whole days on the restaurant's calendar. */
  wait: {
    today: 'מהיום',
    days: '{days, plural, one {יום אחד} two {יומיים} other {# ימים}}',
  },
  /** Why, one phrase per routing rule the owner read (no "כי": the line adds it). */
  reason: {
    billedOverReceived: 'חיוב על יותר ממה שהתקבל חוסם תשלום',
    priceRise: 'עליית מחיר של {percent} ומעלה חוסמת תשלום',
    // The spaces around the first amount do not break (SPEC §2.2).
    mediumBand: 'הפערים בחשבונית בין {min} ל־{max} לפני מע״מ',
    passedOnByManager: 'הניהול העביר אחרי {days, plural, one {יום אחד} two {יומיים} other {# ימים}}',
  },
  /** The full line: with whom, how long, and why when there is a phrase. */
  line: {
    days: '{who} {wait}, כי {reason}.',
    today: '{who} מהיום, כי {reason}.',
    daysPlain: '{who} {wait}.',
    todayPlain: '{who} מהיום.',
  },
  /** A gap's level ("מידע" is the level the rules card names). */
  level: { block: 'חוסם תשלום', warn: 'אזהרה', info: 'מידע' },
  /** The result of a person's decision: the desk's own words (notifications copy, `decision`). */
  result: {
    credit: 'נוסף לבקשת הזיכוי',
    asBilled: 'שולם כפי שחויב',
    duplicateHeld: 'העותק מוחזק · לא ישולם',
    reviewed: 'סומן כנבדק',
  },
  /** Beside the gap's amount ("הפער: שולם כפי שחויב"): the amount is the gap's, nothing records a payment. */
  gapResult: 'הפער: {result}',
  /** A decision as a history line. */
  history: {
    credit: 'נוסף לבקשת הזיכוי, {amount}',
    asBilled: 'הפער של {amount} נסגר, שולם כפי שחויב',
  },
  decided: {
    today: 'הוחלט היום',
    inPlaceOf: '{role}, במקום {other}',
    youInPlaceOf: 'החלטתם במקום {role}',
  },
  note: {
    readOnly: 'לקריאה בלבד',
    mayDecideToo: 'גם אתם רשאים להחליט',
  },
  /** For a role that may not decide. */
  notYours: {
    full: 'ההחלטה אצל {role}, ואין צורך בפעולה מצדכם.',
    short: 'ההחלטה אצל {role}.',
  },
  /** An invoice that waits to be linked (no full stop: a screen adds it in a sentence). */
  link: {
    order: 'מחכה לשיוך להזמנה',
    deliveryNotes: 'השיוך לתעודות המשלוח עוד לא פעיל',
    release: 'מחכה לשחרור לתשלום',
  },
  /** The quiet remainder after a due date (SPEC §2.3). */
  payBy: {
    lastDay: 'היום האחרון',
    late: 'באיחור',
    left: '{days, plural, one {נותר יום אחד} two {נותרו יומיים} other {נותרו # ימים}}',
  },
  /** The role beside an act of an invoice's story that is not a deciding role (SPEC §4.8). */
  actor: {
    receiver: 'קבלת סחורה',
    chef: 'מטבח',
    system: 'המערכת',
  },
  count: {
    gaps: '{count, plural, one {פער אחד} other {# פערים}}',
    invoices: '{count, plural, one {חשבונית אחת} other {# חשבוניות}}',
  },
  /** "פער של ₪38.70 לפני מע״מ" / "פערים של ₪143.50 לפני מע״מ" (`amount` carries its basis). */
  gapsOf: '{count, plural, one {פער של {amount}} other {פערים של {amount}}}',
  basis: { excl: 'לפני מע״מ', incl: 'כולל מע״מ', vat: 'מע״מ' },
  /** An amount with its VAT basis. */
  amount: '{amount} {basis}',
  /** The places of the month that are not a role's (SPEC §3.4); the held duplicate's is `state.held_duplicate`. */
  place: {
    wait: 'ממתינות לשיוך',
    alloc: 'חסר מספר הקצאה',
    ok: 'בלי פער פתוח',
    paid: 'שולמו',
  },
};

export const gapEn: Shape<typeof gapHe> = {
  role: {
    owner: { bare: 'Owner', the: 'the owner', to: 'to the owner' },
    manager: { bare: 'Management', the: 'management', to: 'to management' },
    bookkeeper: { bare: 'Bookkeeping', the: 'bookkeeping', to: 'to bookkeeping' },
  },
  who: {
    mine: 'With you',
    owner: 'With the owner',
    manager: 'With management',
    bookkeeper: 'With bookkeeping',
  },
  either: { the: 'the owner or management', who: 'With the owner or management' },
  wait: {
    today: 'Since today',
    days: '{days, plural, one {# day} other {# days}}',
  },
  reason: {
    billedOverReceived: 'a bill for more than was received blocks payment',
    priceRise: 'a price rise of {percent} or more blocks payment',
    mediumBand: "the invoice's gaps are between {min} and {max} before VAT",
    passedOnByManager: 'management passed it on after {days, plural, one {# day} other {# days}}',
  },
  line: {
    days: '{who} for {wait}, because {reason}.',
    today: '{who} since today, because {reason}.',
    daysPlain: '{who} for {wait}.',
    todayPlain: '{who} since today.',
  },
  level: { block: 'Blocks payment', warn: 'Warning', info: 'Info' },
  result: {
    credit: 'Added to credit request',
    asBilled: 'Paid as billed',
    duplicateHeld: 'Copy held · not paid',
    reviewed: 'Marked as checked',
  },
  gapResult: 'The gap: {result}',
  history: {
    credit: 'Added to credit request, {amount}',
    asBilled: 'The gap of {amount} was closed, paid as billed',
  },
  decided: {
    today: 'Decided today',
    inPlaceOf: '{role}, in place of {other}',
    youInPlaceOf: 'You decided in place of {role}',
  },
  note: {
    readOnly: 'Read only',
    mayDecideToo: 'You may decide too',
  },
  notYours: {
    full: 'The decision is with {role}, and nothing is needed from you.',
    short: 'The decision is with {role}.',
  },
  link: {
    order: 'Waiting to be linked to an order',
    deliveryNotes: 'Linking to delivery notes is not active yet',
    release: 'Waiting to be released for payment',
  },
  payBy: {
    lastDay: 'Last day',
    late: 'Overdue',
    left: '{days, plural, one {# day left} other {# days left}}',
  },
  actor: {
    receiver: 'Receiving',
    chef: 'Kitchen',
    system: 'System',
  },
  count: {
    gaps: '{count, plural, one {# gap} other {# gaps}}',
    invoices: '{count, plural, one {# invoice} other {# invoices}}',
  },
  gapsOf: '{count, plural, one {A gap of {amount}} other {Gaps of {amount}}}',
  basis: { excl: 'before VAT', incl: 'incl. VAT', vat: 'VAT' },
  amount: '{amount} {basis}',
  place: {
    wait: 'Awaiting link',
    alloc: 'Missing allocation number',
    ok: 'No open gap',
    paid: 'Paid',
  },
};
