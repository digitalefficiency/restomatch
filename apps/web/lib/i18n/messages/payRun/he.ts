/**
 * Pay run (/dashboard/approvals/pay-run, flag payRun). Owner: INV-03.
 * Role words, rule phrases, waits, gap amounts and decision results are INV-00's
 * (`apps/web/lib/invoices/words.ts`, `messages/invoices/gap.ts`): none is written here.
 * The app has no payment rail: marking as paid records a payment that was made elsewhere.
 */
export const he = {
  title: 'ריצת תשלומים',
  open: 'ריצת תשלומים',
  month: {
    this: 'החודש',
    last: 'חודש קודם',
  },
  desk: {
    all: 'כל מה שפתוח',
    filterLabel: 'סינון לפי חודש חשבונית',
    payable: 'ניתן לשלם',
    held: 'בהשהיה',
    /** The two forms stay within two words of each other: W2-16 counts this line whichever form shows. */
    credit: 'זיכויים לקזז',
    zeroCredit: 'אין זיכויים לקזז.',
    creditGiven: 'חשבוניות זיכוי לקיזוז: {amount} כולל מע״מ',
  },
  /** After INV-00's "פער של ₪X לפני מע״מ" / "פערים של …" (`gapsOfText`) or "N פערים" (`countGapsText`). */
  sentence: {
    holds: '{gaps, plural, one {מחזיק} other {מחזיקים}} {invoices, plural, one {חשבונית של {amount}} other {חשבוניות של {amount}}}.',
    // An invoice without a total is never summed as known: the count instead of the invoices' ₪.
    holdsNoAmount: '{gaps, plural, one {מחזיק} other {מחזיקים}} {invoices, plural, one {חשבונית ללא סכום ידוע} other {# חשבוניות ללא סכום ידוע}}.',
    holdsSomeAmount: '{gaps, plural, one {מחזיק} other {מחזיקים}} {invoices, plural, other {# חשבוניות}}, {unknown, plural, other {#}} ללא סכום ידוע.',
    none: 'אין פער שמחזיק חשבונית.',
    /** Some `invoices.holding` reads failed: no sum rather than a short one. */
    unknown: 'לא כל הפרטים נטענו, רעננו את הדף.',
  },
  groups: {
    heading: 'למה חשבוניות בהשהיה',
    mine: '{count, plural, one {מחכה} other {מחכות}} להחלטה שלכם',
    role: '{count, plural, one {מחכה} other {מחכות}} להחלטה של {role}',
    other: 'מסיבות אחרות',
    decide: 'להחלטה',
  },
  payable: {
    select: 'בחירה',
    supplier: 'ספק',
    number: 'מספר',
    due: 'לתשלום עד',
    note: 'הערה',
    amount: 'סכום כולל מע״מ',
    amountDense: 'סכום, ₪ כולל מע״מ',
    total: 'סך הכול, {invoices}',
    /** An invoice total the server does not know (it sends 0): never printed as ₪0. */
    unknown: 'לא זמין',
  },
  basis: {
    incl: 'כולל מע״מ',
    /** A credit whose VAT basis cannot be proved from its claim lines (never a guessed basis). */
    mixed: 'בסיסי מע״מ שונים',
  },
  due: {
    unknown: 'אין תנאי תשלום · הגדירו',
    lawLimit: 'מעבר לתקרת החוק',
    shorterTerms: 'תנאים קצרים מהמוסכם · בחשבונית {printed} · מוסכם {agreed}',
  },
  holdReason: {
    pageQuestion: 'עמוד של החשבונית מחכה להחלטה בתיבת הקליטה',
    includedIn: 'נכללת בחשבונית אחרת שמשולמת, ולא משולמת לחוד',
    duplicate: 'עותק כפול · לא לשלם',
    pendingLink: 'ממתינה לשיוך',
    awaitingCount: 'ממתינה לספירת קבלת הסחורה',
    awaitingQuestion: 'מחכה לשאלה: זה אותו מוצר?',
    awaitingReview: 'לבדיקה',
    missingAllocation: 'חסר מספר הקצאה · {vat}\u00a0מע״מ · בקשו מהספק',
    // Dormant: the server sends no `note_billed_twice` until G-04's addendum; its basis is to be named then.
    noteBilledTwice: 'אפשר שחויב פעמיים · {amount}',
    decisionNoRole: 'ממתינה להחלטה על פער',
    // The no-break space keeps the amount on one line with its basis.
    allocAsk: 'בקשו את המספר מהספק, כדי לקזז {vat}\u00a0מע״מ.',
  },
  holdShort: {
    pageQuestion: 'עמוד פתוח',
    duplicate: 'עותק כפול',
    pendingLink: 'ממתינה לשיוך',
    awaitingCount: 'ממתינה לספירה',
    awaitingQuestion: 'שאלה פתוחה',
    awaitingReview: 'לבדיקה',
    missingAllocation: 'חסר מספר הקצאה',
    noteBilledTwice: 'אפשר שחויב פעמיים',
  },
  /** The note of a decided gap on a payable row (SPEC §6.4); the other results are INV-00's words. */
  note: {
    credit: '{amount} בבקשת זיכוי, {basis}',
  },
  table: {
    toInbox: 'להחלטה על העמוד',
    openCarrier: 'לחשבונית שמשולמת',
    toQuestions: 'לשאלות',
    openInvoice: 'פתיחת החשבונית',
    toRelease: 'לשחרור לתשלום',
  },
  csv: {
    /** `{role}`: INV-00's `roleWord('bookkeeper', 'to')` ("להנהלת החשבונות"). */
    button: 'ייצוא {role}',
    // ASCII on purpose: some browsers / accounting tools mangle non-Latin file names.
    file: 'pay-run-{month}',
    supplier: 'ספק',
    invoice: 'מספר חשבונית',
    date: 'תאריך',
    due: 'לתשלום עד',
    group: 'קבוצה',
    reason: 'סיבה או הערה',
    total: 'סכום החשבונית (כולל מע״מ)',
    openExcl: 'פער פתוח, ₪ לפני מע״מ',
    openIncl: 'פער פתוח, ₪ כולל מע״מ',
    openVat: 'פער פתוח, ₪ מע״מ',
    creditExcl: 'זיכוי לבקש, ₪ לפני מע״מ',
    creditVat: 'זיכוי לבקש, ₪ מע״מ',
  },
  empty: 'אין חשבוניות פתוחות ב{month}.',
  emptyAll: 'אין חשבוניות פתוחות.',
  disabled: 'ריצת התשלומים עוד לא הופעלה למסעדה הזו.',
  batch: {
    select: 'בחירת {invoice}',
    markPaid: 'סמנו כשולמו…',
    exportSel: 'ייצוא',
    dialogTitle: 'סימון {count, plural, one {חשבונית אחת כשולמה} other {# חשבוניות כשולמו}} · {amount} כולל מע״מ',
    /** What was chosen and stays: nobody finds out after the press. */
    leftOwner: '{count, plural, one {חשבונית אחת שנבחרה נשארת לבעלים.} other {# חשבוניות שנבחרו נשארות לבעלים.}}',
    leftNoAmount: '{count, plural, one {חשבונית אחת שנבחרה לא תסומן, אין סכום לסמן.} other {# חשבוניות שנבחרו לא יסומנו, אין סכום לסמן.}}',
    paidOn: 'תאריך תשלום',
    method: 'אמצעי תשלום',
    reference: 'אסמכתא (לא חובה)',
    /** Said only when one of them has an open credit request. */
    creditStays: 'בקשת הזיכוי נשארת פתוחה מול הספק.',
    /** What comes off, per supplier: a press takes a row out, and it waits for the next payment. */
    off: {
      title: 'מה יורד מהתשלום',
      supplier: '{count, plural, one {חשבונית אחת} other {# חשבוניות}}',
      credit: 'חשבונית זיכוי {number}',
      gap: 'פער בחשבונית {number}',
      noNumber: 'בלי מספר',
      notTold: 'הספק עוד לא קיבל על זה מכתב.',
      waits: 'מחכה לתשלום הבא.',
      rest: 'נשארו {amount} לתשלום הבא.',
      pay: 'לתשלום',
      basis: 'כולל מע״מ',
      nothing: 'אין מה להעביר, הזיכוי מכסה הכול.',
      failed: 'לא ידוע מה יורד, אי אפשר לסמן.',
      retry: 'נסו שוב',
      left: 'לתשלום {amount} אחרי קיזוז',
    },
    /** After the marking: a text a person copies or opens. Nothing is sent by itself. */
    note: {
      title: 'הודעה לספק על התשלום',
      open: 'הציגו הודעה',
      copy: 'העתיקו',
      copied: 'ההודעה הועתקה',
      whatsapp: 'פתחו בוואטסאפ',
      mail: 'פתחו במייל',
      failed: 'ההודעה לא נטענה.',
      close: 'סגירה',
    },
    check: 'כדאי לבדוק לפני הסימון',
    checked: 'בדקנו, אפשר לסמן',
    blocked: 'אי אפשר לסמן חשבונית שהיא עותק.',
    confirm: '{count, plural, one {סמנו כשולמה} other {סמנו כשולמו}}',
    cancel: 'ביטול',
    done: '{count, plural, one {חשבונית אחת סומנה כשולמה} other {# חשבוניות סומנו כשולמו}} · {amount} כולל מע״מ',
    undo: 'בטלו',
    undoTitle: 'ביטול הסימון כשולם',
    reason: 'סיבה (חובה)',
    undoConfirm: 'בטלו את הסימון',
    undone: 'הסימון בוטל',
    checkAgain: 'יש בחשבונית משהו לבדוק, פתחו שוב את הסימון.',
    notYet: 'סימון כשולם לא פעיל כרגע.',
    methods: { bank_transfer: 'העברה בנקאית', check: 'צ׳ק', cash: 'מזומן', card: 'כרטיס אשראי', offset: 'קיזוז מזיכוי', other: 'אחר' },
  },
  /** What a payable row says of its marking, before any press. Never an amount or a reason. */
  mark: {
    ownerOnly: 'רק הבעלים מסמנים כשולמה',
    onlyYou: 'מחכה רק לכם',
    onlyYouCount: '{count, plural, one {חשבונית אחת מחכה} other {# חשבוניות מחכות}} רק לכם לסימון כשולם.',
    noAmount: 'אין סכום לסמן',
  },
  /** One invoice, on its own screen. */
  invoice: {
    mark: 'סמנו כשולמה…',
    ownerOnly: 'רק הבעלים מסמנים חשבונית זו כשולמה.',
    noAmount: 'אין בחשבונית סכום לסמן כשולם.',
    paidOn: 'שולמה ב־{date}',
    unknownDay: 'שולמה, התאריך לא ידוע.',
    reference: 'אסמכתא',
    undo: 'בטלו את הסימון…',
    paid: 'שולם {amount} כולל מע״מ',
    off: 'ירדו מהתשלום',
    waits: 'מחכה לחשבונית זיכוי',
  },
  /** The first day: old invoices that were paid before anything here recorded it. */
  past: {
    offer: 'יש כאן חשבוניות ישנות שכבר שולמו?',
    open: 'סמנו אותן יחד',
    dismiss: 'אל תציגו שוב',
    standing: '{count, plural, one {חשבונית ישנה אחת סומנה} other {# חשבוניות ישנות סומנו}} כשולמו ב־{date}.',
    undo: 'בטלו את הסימון…',
    undoTitle: 'ביטול הסימון של כל החשבוניות הישנות',
    undone: 'הסימון בוטל',
    title: 'חשבוניות ישנות ששולמו',
    back: 'ריצת תשלומים',
    intro: 'בחרו תאריך, הסירו מה שעוד לא שולם, וסמנו.',
    unknownDay: 'יום התשלום יירשם כלא ידוע.',
    until: 'חשבוניות עד תאריך',
    suppliers: 'לפי ספק',
    include: 'סימון {name}',
    invoices: 'חשבוניות',
    noSupplier: 'ספק לא ידוע',
    total: 'לסימון, {invoices}',
    confirm: 'סמנו כשולמו',
    none: 'אין חשבוניות לסמן עד תאריך זה.',
    tooMany: 'יותר מאלף חשבוניות, בחרו תאריך מוקדם יותר.',
    held: 'בהשהיה, לא יסומנו',
    done: '{count, plural, one {חשבונית אחת סומנה כשולמה} other {# חשבוניות סומנו כשולמו}}',
    failed: 'הרשימה לא נטענה.',
    retry: 'נסו שוב',
  },
  errorPage: {
    title: 'ריצת התשלומים לא נטענה',
    body: 'דבר לא שולם ולא שונה, נסו שוב',
    retry: 'נסו שוב',
    back: 'חזרה לאישורים',
  },
};
