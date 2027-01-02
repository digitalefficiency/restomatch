import type { Shape } from '../../translate';

/**
 * The invoices list's own strings, merged into the 'invoices' namespace as `list.*` by
 * ./index.ts. Owner: INV-02 (the invoices list). Created empty by INV-00 (seam S3); both
 * languages live here, Hebrew first.
 *
 * With whom a gap is, how long, why and what was decided are never written here: they come from
 * `gap.*` through `lib/invoices/words.ts`. Amounts arrive formatted and with their VAT basis
 * (`openAmountText`, `amountText`), so no string here writes a basis for a gap (but the heads in
 * `csv`) or a ₪ sign beside a placeholder; `{role}` is `roleWord(role, 'the', locale)` or `lead.others`.
 */
export const listHe = {
  /** The one sentence that opens the page: what waits for the viewer, then what waits for others. */
  lead: {
    /** `{when}`: "none" is said of the month on screen and of no other, so it names it (the desk counts every month). */
    thisMonth: 'החודש',
    inMonth: 'ב{month}',
    none: 'אין פערים פתוחים {when}.',
    mine: '{count, plural, one {פער של {amount} מחכה לכם.} other {פערים של {amount} מחכים לכם.}}',
    /** The gaps carry no ₪ (an arrival with no order, a line missing on the invoice). */
    mineCount: '{count, plural, one {פער אחד מחכה לכם.} other {# פערים מחכים לכם.}}',
    /** Only some of them carry ₪: how many there are, and what those come to. */
    mineSum: '{count, plural, one {פער אחד בסך {amount} מחכה לכם.} other {# פערים בסך {amount} מחכים לכם.}}',
    both: '{count, plural, one {פער של {amount} מחכה לכם, ועוד {rest} אצל {role}.} other {פערים של {amount} מחכים לכם, ועוד {rest} אצל {role}.}}',
    bothCount: '{count, plural, one {פער אחד מחכה לכם, ועוד {rest} אצל {role}.} other {# פערים מחכים לכם, ועוד {rest} אצל {role}.}}',
    bothSum:
      '{count, plural, one {פער אחד בסך {amount} מחכה לכם, ועוד {rest} אצל {role}.} other {# פערים בסך {amount} מחכים לכם, ועוד {rest} אצל {role}.}}',
    theirs:
      '{count, plural, one {אין פער שמחכה לכם {when}, ופער של {amount} אצל {role}.} other {אין פער שמחכה לכם {when}, ופערים של {amount} אצל {role}.}}',
    theirsCount:
      '{count, plural, one {אין פער שמחכה לכם {when}, ופער אחד אצל {role}.} other {אין פער שמחכה לכם {when}, ו־# פערים אצל {role}.}}',
    theirsSum:
      '{count, plural, one {אין פער שמחכה לכם {when}, ופער אחד בסך {amount} אצל {role}.} other {אין פער שמחכה לכם {when}, ו־# פערים בסך {amount} אצל {role}.}}',
    /** In place of a role when the gaps are with two other roles. */
    others: 'אחרים',
    /** On the present month, under the sentence: a link to the newest earlier month with gaps of the viewer's own. */
    earlier: '{count, plural, one {מ{month} מחכה לכם עוד פער אחד.} other {מ{month} מחכים לכם עוד # פערים.}}',
  },
  actions: {
    decide: 'להחלטה',
    toDesk: 'למסך האישורים',
    clearFilter: 'נקו את הסינון',
    wholeMonth: 'לכל חשבוניות החודש',
    firstInvoice: 'צלמו חשבונית',
    showAll: 'הציגו את כל {total}',
    showLess: 'הציגו פחות',
  },
  places: {
    groupSr: 'איפה הכסף של החודש, הסכומים כוללים מע״מ',
    all: 'כל החודש',
    open: '{count, plural, one {פער פתוח של {amount}} other {פערים פתוחים של {amount}}}',
    openCount: '{count, plural, one {פער פתוח אחד} other {# פערים פתוחים}}',
    noneOpen: 'אין פערים פתוחים',
    consolidated: '{count, plural, one {חשבונית מרכזת} other {חשבוניות מרכזות}}',
    allClear: '{count, plural, one {תקינה} other {כולן תקינות}}',
    someClaims: '{count, plural, one {אחת מהן בבקשת זיכוי} other {# מהן בבקשת זיכוי}}',
    allClaims: '{count, plural, one {בבקשת זיכוי} other {כולן בבקשת זיכוי}}',
    askSupplier: 'צריך לבקש מהספק',
  },
  search: {
    placeholder: 'ספק או מספר חשבונית',
    labelAria: 'חיפוש ספק או מספר חשבונית',
  },
  supplier: {
    all: 'כל הספקים',
    labelAria: 'סינון לפי ספק',
  },
  count: {
    all: '{count, plural, one {החשבונית היחידה של החודש} two {שתי החשבוניות של החודש} other {כל # החשבוניות של החודש}}',
    some: '{count, plural, one {מוצגת חשבונית אחת מתוך {total}} other {מוצגות # מתוך {total}}}',
    /** A phone shows the first eight of the rows that match a filter. */
    someMatching:
      '{count, plural, one {מוצגת חשבונית אחת מתוך {total} שמתאימות} other {מוצגות # מתוך {total} שמתאימות}}',
  },
  /** The lists that are not a place of the month (invoices to complete, documents that came in). */
  more: { groupSr: 'רשימות נוספות' },
  table: {
    captionSr: 'חשבוניות החודש. Enter על שורה פותח את התקציר שלה.',
    who: 'אצל מי ולמה',
    whoShort: 'אצל מי',
    /** The bookkeeper's dense table: the ₪ once, in the head. */
    totalFigures: 'סכום, ₪ כולל מע״מ',
    gapFigures: 'פער, ₪ לפני מע״מ',
    /** Beside a gap that is the VAT itself, under a head that says "לפני מע״מ". */
    vatOnly: 'מע״מ בלבד',
  },
  foot: {
    total: 'סך הכול, {count, plural, one {חשבונית אחת} other {# חשבוניות}}',
    open: 'פתוח {amount}',
  },
  empty: {
    noMatch: 'אין חשבונית שמתאימה לסינון',
    nothing: 'אין כאן חשבוניות',
  },
  /** The month could not be read again: what is on screen may be from before a gap was decided. */
  older: 'הרשימה לא התעדכנה.',
  /** The export's own columns, added only when a row has a gap on that basis. */
  csv: { gapIncl: 'פער כולל מע״מ', gapVat: 'פער, מע״מ בלבד' },
  /** The read-only summary of a row. Unit prices, quantities and percents arrive formatted. */
  summary: {
    aria: { title: 'תקציר החשבונית', close: 'סגירת התקציר' },
    total: 'סכום, כולל מע״מ',
    billedReceived: 'חויבו {billed}, התקבלו {received}',
    price: '{actual} במקום {expected} ל{unit}, {pct} יותר',
    priceNoUnit: '{actual} במקום {expected}, {pct} יותר',
    priceBasis: '{actual} במקום {expected} ל{unit}, {basis}',
    priceBasisNoUnit: '{actual} במקום {expected}, {basis}',
    times: '{qty} × {price} = {amount}',
    asBilled: 'הפער נסגר, שולם כפי שחויב',
    waitOrder: 'החשבונית מחכה לשיוך להזמנה.',
    consolidated: 'חשבונית מרכזת.',
    consolidatedNote: 'השיוך שלה לתעודות המשלוח עוד לא פעיל.',
    consolidatedRelease: 'בעלים או ניהול משחררים אותה לתשלום במסך החשבונית.',
    notCounted: 'עד השיוך היא לא נספרת בדליפה או בהוצאה.',
    clear: 'הותאמה להזמנה ולקבלת הסחורה, בלי פער.',
  },
};

export const listEn: Shape<typeof listHe> = {
  lead: {
    thisMonth: 'this month',
    inMonth: 'in {month}',
    none: 'No open gaps {when}.',
    mine: '{count, plural, one {A gap of {amount} is waiting for you.} other {Gaps of {amount} are waiting for you.}}',
    mineCount: '{count, plural, one {# gap is waiting for you.} other {# gaps are waiting for you.}}',
    mineSum: '{count, plural, one {# gap of {amount} is waiting for you.} other {# gaps, {amount} in total, are waiting for you.}}',
    both: '{count, plural, one {A gap of {amount} is waiting for you, and {rest} with {role}.} other {Gaps of {amount} are waiting for you, and {rest} with {role}.}}',
    bothCount:
      '{count, plural, one {# gap is waiting for you, and {rest} with {role}.} other {# gaps are waiting for you, and {rest} with {role}.}}',
    bothSum:
      '{count, plural, one {# gap of {amount} is waiting for you, and {rest} with {role}.} other {# gaps, {amount} in total, are waiting for you, and {rest} with {role}.}}',
    theirs:
      '{count, plural, one {No gap is waiting for you {when}, and a gap of {amount} is with {role}.} other {No gap is waiting for you {when}, and gaps of {amount} are with {role}.}}',
    theirsCount:
      '{count, plural, one {No gap is waiting for you {when}, and # gap is with {role}.} other {No gap is waiting for you {when}, and # gaps are with {role}.}}',
    theirsSum:
      '{count, plural, one {No gap is waiting for you {when}, and # gap of {amount} is with {role}.} other {No gap is waiting for you {when}, and # gaps, {amount} in total, are with {role}.}}',
    others: 'others',
    earlier: '{count, plural, one {# more gap from {month} is waiting for you.} other {# more gaps from {month} are waiting for you.}}',
  },
  actions: {
    decide: 'Decide',
    toDesk: 'Go to approvals',
    clearFilter: 'Clear the filter',
    wholeMonth: 'All invoices of the month',
    firstInvoice: 'Snap an invoice',
    showAll: 'Show all {total}',
    showLess: 'Show fewer',
  },
  places: {
    groupSr: "Where the month's money is, amounts include VAT",
    all: 'The whole month',
    open: '{count, plural, one {An open gap of {amount}} other {Open gaps of {amount}}}',
    openCount: '{count, plural, one {# open gap} other {# open gaps}}',
    noneOpen: 'No open gaps',
    consolidated: '{count, plural, one {Consolidated invoice} other {Consolidated invoices}}',
    allClear: 'All clean',
    someClaims: '{count, plural, one {One of them in a credit request} other {# of them in a credit request}}',
    allClaims: '{count, plural, one {In a credit request} other {All in a credit request}}',
    askSupplier: 'Ask the supplier for it',
  },
  search: {
    placeholder: 'Supplier or invoice number',
    labelAria: 'Search by supplier or invoice number',
  },
  supplier: {
    all: 'All suppliers',
    labelAria: 'Filter by supplier',
  },
  count: {
    /** `=2`: the English plural rules have no form for two. */
    all: '{count, plural, =2 {Both invoices of the month} one {# invoice in the month} other {All # invoices of the month}}',
    some: '{count, plural, one {Showing # invoice of {total}} other {Showing # of {total}}}',
    someMatching: '{count, plural, one {Showing # invoice of {total} that match} other {Showing # of {total} that match}}',
  },
  more: { groupSr: 'More lists' },
  table: {
    captionSr: 'Invoices of the month. Enter on a row opens its summary.',
    who: 'With whom and why',
    whoShort: 'With whom',
    totalFigures: 'Total, ₪ incl. VAT',
    gapFigures: 'Gap, ₪ before VAT',
    vatOnly: 'VAT only',
  },
  foot: {
    total: 'Total, {count, plural, one {# invoice} other {# invoices}}',
    /** The word first: after "₪290.00 before VAT · ₪236.00 incl. VAT" it would seem to be about the last amount alone. */
    open: 'Open: {amount}',
  },
  empty: {
    noMatch: 'No invoice matches the filter',
    nothing: 'No invoices here',
  },
  older: 'The list was not updated.',
  csv: { gapIncl: 'Gap incl. VAT', gapVat: 'Gap, VAT only' },
  summary: {
    aria: { title: 'Invoice summary', close: 'Close the summary' },
    total: 'Total, incl. VAT',
    billedReceived: '{billed} billed, {received} received',
    price: '{actual} instead of {expected} per {unit}, {pct} more',
    priceNoUnit: '{actual} instead of {expected}, {pct} more',
    priceBasis: '{actual} instead of {expected} per {unit}, {basis}',
    priceBasisNoUnit: '{actual} instead of {expected}, {basis}',
    times: '{qty} × {price} = {amount}',
    asBilled: 'The gap was closed, paid as billed',
    waitOrder: 'The invoice is waiting to be linked to an order.',
    consolidated: 'Consolidated invoice.',
    consolidatedNote: 'Linking it to its delivery notes is not active yet.',
    consolidatedRelease: 'The owner or management releases it on the invoice screen.',
    notCounted: 'Until it is linked, it is counted in neither the leak nor the spend.',
    clear: 'Matched to the order and the goods receipt, with no gap.',
  },
};
