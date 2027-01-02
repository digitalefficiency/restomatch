/**
 * E-mail copy, Hebrew (source of truth). Pure data: `templates.ts` builds the HTML
 * and plain text from it, and the web `emails` namespace wraps the same object,
 * so he/en parity and the copy gate (apps/web/lib/i18n/__tests__/copy-gate.test.ts)
 * cover every string.
 *
 * House style: plural address ("ביקשתם", "פתחו"), noun-form buttons, no emoji,
 * no slash forms, no ₪/%/quote marks typed next to a placeholder (₪ values arrive
 * already formatted), plurals in ICU form with the Hebrew dual.
 * Glossary: פער · בקשת זיכוי · קבלת סחורה · מרכזת. An undecided ₪ is never "הפסד" or "חיסכון".
 */
export const he = {
  frame: {
    footer: 'ההודעה נשלחה אוטומטית מ-RestoMatch. אם אינכם מזהים אותה, אפשר להתעלם ממנה.',
    unsubscribe: 'להסרה מרשימת הדיוור',
  },
  magicLink: {
    subject: 'הקישור שלכם להתחברות ל-RestoMatch',
    preview: 'לחיצה אחת ואתם בפנים. הקישור תקף ל-24 שעות.',
    heading: 'התחברות ל-RestoMatch',
    body: 'ביקשתם להתחבר לחשבון. הכפתור מכניס אתכם, בלי סיסמה.',
    note: 'הקישור תקף ל-24 שעות ולשימוש אחד.',
    cta: 'כניסה לחשבון',
    textIntro: 'כדי להיכנס, פתחו את הקישור (תקף ל-24 שעות, לשימוש אחד):',
    ignore: 'אם לא ביקשתם להתחבר, אפשר להתעלם מההודעה.',
  },
  passwordReset: {
    subject: 'איפוס הסיסמה שלכם ב-RestoMatch',
    preview: 'קישור לאיפוס הסיסמה, תקף לשעה.',
    heading: 'איפוס סיסמה',
    body: 'קיבלנו בקשה לאפס את הסיסמה לחשבון. הכפתור פותח בחירה של סיסמה חדשה.',
    note: 'הקישור תקף לשעה ולשימוש אחד. אם לא ביקשתם איפוס, אפשר להתעלם מההודעה. הסיסמה הנוכחית נשארת בתוקף.',
    cta: 'בחירת סיסמה חדשה',
    textIntro: 'כדי לבחור סיסמה חדשה, פתחו את הקישור (תקף לשעה, לשימוש אחד):',
    ignore: 'אם לא ביקשתם איפוס, אפשר להתעלם מההודעה.',
  },
  invite: {
    subject: 'הוזמנתם לצוות של {restaurant} ב-RestoMatch',
    previewBy: 'קיבלתם הזמנה מ-{inviter} להצטרף לצוות של {restaurant}.',
    preview: 'הוזמנתם להצטרף לצוות של {restaurant}.',
    heading: 'הוזמנתם לצוות',
    bodyBy: 'קיבלתם הזמנה מ-{inviter} להצטרף לצוות של {restaurant} בתפקיד {role}.',
    body: 'הוזמנתם להצטרף לצוות של {restaurant} בתפקיד {role}.',
    note: 'הקישור תקף ל-7 ימים.',
    cta: 'הצטרפות לצוות',
    text: 'הוזמנתם לצוות של {restaurant} ב-RestoMatch (תפקיד: {role}).',
    textIntro: 'להצטרפות, פתחו את הקישור (תקף ל-7 ימים):',
  },
  supplierDelay: {
    subject: 'איחור באספקה מ-{supplier}',
    late: 'באיחור של {days, plural, one {יום אחד} two {יומיים} other {# ימים}}',
    notOnTime: 'לא סופקה במועד',
    preview: 'ההזמנה מ-{supplier} {late}.',
    heading: 'האספקה מ-{supplier} מתעכבת',
    callout: 'ההזמנה {late}.',
    expected: 'מועד האספקה הצפוי: {date}',
    body: 'בהזמנה {lines, plural, one {פריט אחד} two {שני פריטים} other {# פריטים}}, והיא עדיין לא התקבלה. כדאי ליצור קשר עם הספק או לעדכן את הסטטוס.',
    cta: 'צפייה בהזמנה',
    text: 'ההזמנה {late}. מועד צפוי: {date}. {lines, plural, one {פריט אחד} two {שני פריטים} other {# פריטים}}, עדיין לא התקבלה.',
    /** AU-04 A6: the manager's pre-addressed question to the supplier (a draft, never sent by us). */
    sendToSupplier: 'שלחו לספק:',
    whatsapp: 'וואטסאפ',
    emailLink: 'מייל',
    noContact: 'אין פרטי קשר לספק · הוסיפו בכרטיס הספק',
    /** AU-04 A6: the receiver's day-1 notice (no supplier link: the manager follows up). */
    receiverBody: 'ההנהלה מטפלת מול הספק.',
    /** The order's own message failed: the supplier may never have heard of it. */
    neverLeftBody: 'ההודעה עם ההזמנה לא יצאה מהמערכת לספק. אם היא לא נשלחה אליו בדרך אחרת, הוא לא יודע עליה.',
  },
  orderNotPlaced: {
    subject: 'לא בוצעה הזמנה מ-{supplier}',
    preview: 'היום ({day}) יום הזמנה מ-{supplier}, ועדיין לא הוזמן.',
    heading: 'תזכורת: הזמנה מ-{supplier}',
    callout: 'היום {day} הוא יום הזמנה קבוע מ-{supplier}, ועדיין לא נוצרה הזמנה.',
    cutoff: 'מועד אחרון להזמנה היום: {cutoff}',
    body: 'כדי לא לפספס את חלון האספקה, אפשר ליצור את ההזמנה עכשיו.',
    cta: 'יצירת הזמנה',
    /** AU-04 A5: the supplier has an unsent draft. A draft is not an order. */
    draftSubject: 'טיוטת הזמנה מ-{supplier} עדיין לא נשלחה',
    draftPreview: 'טיוטה היא עדיין לא הזמנה. ההזמנה מ-{supplier} לא נשלחה.',
    draftHeading: 'טיוטה שלא נשלחה: הזמנה מ-{supplier}',
    draftCallout: 'יש טיוטת הזמנה מ-{supplier} שעדיין לא נשלחה. טיוטה היא עדיין לא הזמנה.',
    draftBody: 'כדי לא לפספס את חלון האספקה, אפשר לשלוח אותה עכשיו.',
    draftCta: 'פתיחת הטיוטה',
  },
  approvalNeeded: {
    subject: 'דרושה החלטה: {count, plural, one {פער אחד} two {שני פערים} other {# פערים}} בחשבונית מ-{supplier}',
    preview: '{count, plural, one {פער אחד} two {שני פערים} other {# פערים}} בסך {amount} ממתינים להחלטה.',
    /** Review-only match (no ₪ by the leak rule): names no amount. */
    reviewSubject: 'דרושה החלטה: {count, plural, one {פער אחד} two {שני פערים} other {# פערים}} לבדיקה בחשבונית מ-{supplier}',
    reviewPreview: '{count, plural, one {פער אחד ממתין} two {שני פערים ממתינים} other {# פערים ממתינים}} לבדיקה.',
    reviewFound: '{count, plural, one {פער אחד} two {שני פערים} other {# פערים}} לבדיקה בחשבונית מ-{supplier}.',
    /** The invoice still waits for its order link: no ₪ to claim yet (W2-04, Train C B1). */
    pendingSubject: 'ממתינה לקישור להזמנה: {count, plural, one {פער אחד} two {שני פערים} other {# פערים}} בחשבונית מ-{supplier}',
    pendingPreview: 'החשבונית ממתינה לקישור להזמנה, ואז יתברר הסכום לבקשת זיכוי.',
    pendingFound: '{count, plural, one {פער אחד} two {שני פערים} other {# פערים}} בחשבונית מ-{supplier}, שממתינה לקישור להזמנה.',
    heading: 'דרושה החלטה על חשבונית',
    found: '{count, plural, one {נמצא פער אחד} two {נמצאו שני פערים} other {נמצאו # פערים}} בחשבונית מ-{supplier}.',
    atRisk: 'סכום בפערים: {amount}',
    claimable: 'אפשר לבקש זיכוי: {amount}',
    /** One gap by name (UI-14): its item and its kind, or the kind alone when the gap is the invoice's own. */
    gap: '{item}: {kind}',
    more: '{count, plural, one {ועוד פער אחד} two {ועוד שני פערים} other {ועוד # פערים}}.',
    /** The approvals queue's own words (apps/web messages/approvals `types.*.label`; a web unit test locks them equal). */
    kinds: {
      PRICE_HIGHER: 'מחיר גבוה מהמצופה',
      PRICE_LOWER: 'מחיר נמוך מהמצופה',
      QTY_SHORT: 'חסר בכמות שהתקבלה',
      QTY_OVER: 'חיוב על יותר ממה שהתקבל',
      UNORDERED_ITEM: 'פריט בחשבונית ללא הזמנה',
      MISSING_ON_INVOICE: 'שורת הזמנה לא חויבה',
      UNIT_MISMATCH: 'אי-התאמת יחידות',
      UNORDERED_ARRIVAL: 'ממתינה לשיוך להזמנה',
      DUPLICATE_INVOICE: 'חשבונית כפולה',
      DATE_ANOMALY: 'תאריך לא צפוי',
      VAT_MISMATCH: 'אי-התאמת מע״מ',
      TOTAL_MISMATCH: 'סה״כ לא תואם לשורות',
    },
    choices: 'לכל פער שתי אפשרויות: {approve} או {reject}.',
    cta: 'לתור האישורים',
    ctaInvoice: 'להחלטה על החשבונית',
  },
  weekly: {
    subject: '{week}: נמצאו {found} בפערים · {open} עוד פתוחים',
    preview: 'נמצאו {found} בפערים השבוע · {open} עוד פתוחים.',
    heading: 'הסיכום השבועי · {week}',
    found: 'נמצא בפערים השבוע: {amount}',
    open: 'עוד פתוח, בלי החלטה: {amount}',
    topSupplier: 'הספק עם הכי הרבה פערים השבוע: {supplier}.',
    cta: 'למסך הבית',
  },
  endOfDay: {
    subject: 'סיכום יומי · {count, plural, =0 {אין זיכויים פתוחים} one {זיכוי פתוח אחד} two {שני זיכויים פתוחים} other {# זיכויים פתוחים}} ({amount})',
    preview: '{count, plural, one {זיכוי פתוח אחד} two {שני זיכויים פתוחים} other {# זיכויים פתוחים}} בסך {amount} · {caught, plural, one {פער אחד נמצא} two {שני פערים נמצאו} other {# פערים נמצאו}} היום.',
    heading: 'סיכום יומי · {date}',
    openLabel: 'זיכויים פתוחים',
    /** No ₪ to name (W2-04, Train C R4-2): never '(₪0)'. */
    subjectNoAmount: 'סיכום יומי · {count, plural, =0 {אין זיכויים פתוחים} one {זיכוי פתוח אחד} two {שני זיכויים פתוחים} other {# זיכויים פתוחים}}',
    /** Invoices whose claimable rows wait for an order link: not open credits yet, no ₪. */
    pendingLinkLabel: 'ממתינות לקישור להזמנה',
    caughtLabel: 'פערים שנמצאו היום',
    pendingLabel: 'ממתינים להחלטה',
    topLabel: 'הספק עם הכי הרבה זיכויים',
    openNote: 'זיכויים פתוחים הם כסף שעוד אפשר לקבל חזרה מהספקים. כדאי לסגור אותם לפני התשלום הבא.',
    clean: 'אין זיכויים פתוחים.',
    cta: 'לתור האישורים',
  },
  /** The match summary and decision alert (persist.ts matchActivitySummary / matchAlert; push, WhatsApp, e-mail). */
  matchSummary: {
    gaps: '{count, plural, one {פער אחד} two {שני פערים} other {# פערים}}',
    toReview: '{count, plural, one {פער אחד לבדיקה} two {שני פערים לבדיקה} other {# פערים לבדיקה}}',
    inGaps: '{amount} בפערים',
    pendingLink: 'ממתינה לשיוך להזמנה',
    noPo: 'ללא הזמנה מקושרת',
    matches: 'תואמת להזמנה ולקבלת הסחורה',
    matchesReceipt: 'תואמת לסחורה שהתקבלה',
    alert: '{gaps}, סה״כ {amount} בפערים',
    alertReview: 'לבדיקה',
  },
  invoiceOcrFailed: {
    subject: 'לא הצלחנו לקרוא חשבונית',
    subjectSupplier: 'לא הצלחנו לקרוא את החשבונית מ-{supplier}',
    heading: 'קריאת החשבונית לא הצליחה',
    uploader: 'לא הצלחנו לקרוא את החשבונית שהעליתם. צלמו אותה שוב, או שהמנהלים יטפלו בה.',
    uploaderFile: 'לא הצלחנו לקרוא את הקובץ {file}. צלמו את החשבונית שוב, או שהמנהלים יטפלו בה.',
    managers: 'לא הצלחנו לקרוא חשבונית שהועלתה על ידי {uploader}. צלמו אותה שוב או הזינו אותה ידנית.',
    managersFile: 'לא הצלחנו לקרוא את הקובץ {file}, שהועלה על ידי {uploader}. צלמו אותו שוב או הזינו אותו ידנית.',
    someone: 'מישהו מהצוות',
    reason: 'הסיבה: {reason}',
    cta: 'לחשבונית',
  },
  taskNotice: {
    amount: 'סכום: {amount}',
    cta: 'לפרטים',
  },
  /** The approval decision vocabulary (W1-07). Values pinned by W2-04's approvals-router test. */
  decision: {
    approve: 'בקשת זיכוי · {amount}',
    reject: 'שלמו כפי שחויב',
    escalate: 'העבירו לבעלים',
    approved: 'נוסף לבקשת הזיכוי',
    rejected: 'שולם כפי שחויב',
    escalated: 'הועבר לבעלים',
    reopened: 'ההחלטה בוטלה',
    duplicateHeld: 'העותק מוחזק · לא ישולם',
    reviewed: 'סומן כנבדק',
  },
} as const;
