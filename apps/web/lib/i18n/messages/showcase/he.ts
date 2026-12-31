/**
 * 'showcase' namespace (Hebrew — source of truth).
 * Owner: S6 marketing — /showcase demo pages (except /showcase/receiver).
 * Mock data (supplier/product names, notes) is translated in
 * app/showcase/_lib/mockText.ts, not here.
 */
export const he = {
  meta: {
    title: 'דמו · RestoMatch',
    description:
      'הדמו של RestoMatch: קבלת סחורה, מסך הבית, חשבוניות ואישורים, על נתונים של מסעדה בדויה.',
  },
  layout: {
    brandTag: 'דמו',
    navLabel: 'מסכי הדמו',
    nav: {
      receiver: 'קבלת סחורה',
      dashboard: 'בית',
      invoices: 'חשבוניות',
      approvals: 'אישורים',
    },
    demoNote: 'כל המסעדות, הספקים, האנשים והסכומים בעמודים אלה בדויים ומיועדים להמחשה בלבד.',
    backToSite: 'לאתר',
    cta: 'בדיקת דליפה חינם',
    ctaShort: 'בדיקה חינם',
    skip: 'דילוג לתוכן הראשי',
    pickDemo: 'בחרו מסך',
    pickDemoTitle: 'מסכי הדמו',
    closePicker: 'סגירת רשימת המסכים',
    aboutDemo: 'על נתוני הדמו',
    footerLabel: 'קישורי תחתית',
  },
  endCard: {
    eyebrow: 'מה שראיתם בדמו',
    body: 'רוצים לראות את זה על החשבוניות שלכם? נריץ כ-10 חשבוניות ונראה לכם את הפערים בשקלים.',
    ctaPilot: 'בדיקת דליפה חינם',
    ctaWhatsapp: 'שלחו חשבונית בוואטסאפ',
    whatsappText: 'היי, ראיתי את הדמו של RestoMatch ואשמח לשלוח חשבונית לבדיקה.',
    receiver: '{amount} נתפסו במשלוח הזה, לפני תשלום.',
    receiverClean: 'המשלוח הזה תואם להזמנה. RestoMatch בודקת כל משלוח כזה.',
    dashboard: '{amount} נתפסו לפני תשלום החודש במסעדה לדוגמה, {pending} מהם מחכים להחלטה שלכם.',
    invoices: '{amount} נתפסו בחשבוניות האלה, לפני תשלום.',
  },

  index: {
    title: 'ככה RestoMatch עובדת',
    lead: 'מסכים מתוך המערכת, על נתונים של מסעדה בדויה: מהרגע שהסחורה מגיעה ועד ההחלטה אם לשלם.',
    open: 'פתחו את המסך',
    /** The card titles are the menu names (`layout.nav`). */
    cards: {
      receiver: 'מי שמקבל את הסחורה בודק את המשלוח מול ההזמנה, מצלם את החשבונית ומסמן חוסרים, ישר מהטלפון.',
      dashboard: 'כמה דלף החודש, כמה מזה על חשבוניות שעוד לא שולמו, ומה מחכה לכם עכשיו.',
      invoices: 'כל חשבונית מול ההזמנה ומול מה שהגיע בפועל: מחיר שעלה, כמות חסרה, פריט שלא הוזמן.',
      approvals: 'מי מאשר מה: פערים קטנים עוברים אוטומטית, גדולים נעצרים אצל הניהול או הבעלים, עם תיעוד של כל החלטה.',
    },
    ctaTitle: 'רוצים לראות את זה על החשבוניות שלכם?',
    ctaBody: 'נריץ כ-10 חשבוניות ונראה לכם את הפערים בשקלים.',
    ctaButton: 'בדיקת דליפה חינם',
  },

  lineStatus: {
    matched: 'תואם',
    qtyShort: 'התקבל פחות',
    qtyOver: 'התקבל יותר',
    priceHigher: 'מחיר עלה',
    priceLower: 'מחיר ירד',
    unordered: 'לא הוזמן',
    missing: 'חסר בחשבונית',
  },

  invoiceStatus: {
    clean: 'תקין',
    minor: 'הערה',
    major: 'פערים',
    blocked: 'לא לשלם עד החלטה',
  },

  common: {
    close: 'סגירה',
    zoomIn: 'הגדלה',
    zoomOut: 'הקטנה',
    download: 'הורדה',
    open: 'פתיחה',
    varianceOne: 'פער אחד',
    varianceMany: '{count} פערים',
  },

  dashboard: {
    /** Under the page's title, which is the product's own (`overview.homeTitle.owner`). */
    sample: 'דוגמה: מסעדה בדויה, מספרים להמחשה',
    hero: {
      label: 'דליפה החודש',
      pct: '{pct} מרכש החודש שנבדק',
      base: 'מתוך {amount} לפני מע״מ',
      /** The card's last line. {checked}, {withGap} and {inCheck} are numbers. */
      completeness:
        '{checked, plural, one {חשבונית אחת נבדקה} other {# חשבוניות נבדקו}}, {withGap, plural, =0 {לא נמצא פער} one {באחת מהן נמצא פער} other {ב-# מהן נמצא פער}}, {inCheck, plural, =0 {ואין עוד בבדיקה} one {ואחת עוד בבדיקה} other {ו-# עוד בבדיקה}}',
    },
    needs: {
      zero: 'אין כרגע משהו שמחכה לכם.',
      credit: { label: 'בקשות זיכוי לשליחה', sub: '{count, plural, one {פער אחד} other {# פערים}}', verb: 'לשליחה' },
    },
    goodNews: '{amount} כבר אושרו לקיזוז בתשלום',
  },

  invoices: {
    title: 'חשבוניות',
    lead: 'מה הספקים חייבו, מה הצוות אישר בפועל ואיפה היו פערים. לחצו על חשבונית כדי לראות את ההשוואה המלאה. הסכומים לפני מע״מ.',
    kpi: {
      scanned: 'נסרקו היום',
      withIssues: 'עם פערים',
      withIssuesSub: '{pct}% מהחשבוניות',
      saved: 'נתפס בבדיקה',
      savedSub: 'פערים שהצוות תפס לפני האישור',
      action: 'דורש פעולה',
      actionSub: 'ממתינות להחלטה שלכם',
    },
    filter: {
      all: 'הכול',
      issues: 'עם פערים',
      clean: 'תקינות',
      blocked: 'לא לשלם עד החלטה',
      empty: 'אין חשבוניות שתואמות לסינון.',
    },
    row: {
      toggle: 'פרטי חשבונית {number} של {name}',
      supplierLink: 'לעמוד הספק {name}',
      items: '{count, plural, one {פריט אחד} other {# פריטים}}',
      clean: 'אין פערים',
      billed: 'חויב',
      approved: 'אושר',
      saved: '{amount} נתפסו',
    },
  },

  detail: {
    scannedBy: 'נסרק ע״י {name}',
    compareButton: 'השוואה',
    compareButtonTitle: 'הצגת ההזמנה והחשבונית זו לצד זו',
    scanButton: 'סריקה',
    scanButtonTitle: 'צפייה בסריקת החשבונית המקורית',
    tiles: {
      billed: 'חויב בחשבונית (לפני מע״מ)',
      approved: 'הצוות אישר (לפני מע״מ)',
      saved: 'פערים שתועדו (לפני מע״מ)',
    },
    compareCard: {
      title: 'השוואת הזמנה לחשבונית',
      description: 'שני המסמכים זה לצד זה, והפערים מסומנים',
    },
    scanCard: {
      title: 'הסריקה המקורית',
      description: 'צילום החשבונית, מה נקרא ממנה ורמת הביטחון בקריאה',
    },
    calloutOne: 'נמצא פער אחד בחשבונית הזו',
    calloutMany: 'נמצאו {count} פערים בחשבונית הזו',
    calloutBody: 'לכל שורה: מה הוזמן, מה הגיע בפועל ומה הספק חייב.',
    allClean: 'כל הפריטים תאמו. אין פערים.',
    sections: {
      matched: 'פריטים תואמים · {count}',
      timeline: 'ציר אירועים',
    },
    columns: {
      ordered: 'הוזמן',
      received: 'התקבל בפועל',
      invoiced: 'חויב בחשבונית',
    },
    variance: 'פער',
    actions: {
      flag: 'סימון לבירור מול הספק',
      send: 'שליחה לספק',
      approve: 'אישור לתשלום',
    },
    demoAction: 'בדמו הכפתור לא שולח דבר',
  },

  scan: {
    title: 'סריקת חשבונית {number}',
    original: 'המסמך המקורי, כפי שצולם בקבלה',
    downloadTitle: 'הורדת הסריקה המקורית',
    /** Beside the invoice number: how sure the read is. {pct} is formatted ("94%"). */
    confidence: 'קריאת החשבונית, {pct} ביטחון',
    extracted: 'מה נקרא מהחשבונית',
    extractedBody: 'ליד כל שדה: כמה בטוחה הקריאה האוטומטית.',
    fields: {
      supplier: 'ספק',
      supplierId: 'ח.פ. ספק',
      invoiceNumber: 'מס׳ חשבונית',
      date: 'תאריך',
      customer: 'לקוח',
      total: 'סה״כ כולל מע״מ',
    },
    lines: '{count, plural, one {שורה אחת} other {# שורות}}',
    archived: 'הסריקה המקורית נשמרת עם החשבונית.',
  },

  compare: {
    title: 'השוואת הזמנה לחשבונית',
    downloadTitle: 'הורדת שני המסמכים',
    analysis: 'שורה מול שורה',
    analysisHint: 'לחצו על שורה כדי להבליט אותה בהזמנה.',
    order: 'הזמנה',
    invoice: 'חשבונית',
    missing: 'חסר',
    potentialLoss: 'פער',
    totalOrdered: 'סה״כ הוזמן (לפני מע״מ)',
    totalBilled: 'סה״כ חויב (לפני מע״מ)',
    netDiff: 'פער כולל',
    toReview: '{count, plural, one {שורה אחת לבדיקה} other {# שורות לבדיקה}}. {adjusted, plural, =0 {הצוות עוד לא עדכן אף שורה} one {הצוות עדכן שורה אחת} other {הצוות עדכן # שורות}}.',
    allMatched: 'כל השורות תואמות',
    poLabel: 'ההזמנה שיצאה מהמסעדה',
    poSub: '{number} · נשלחה {date}',
    invoiceLabel: 'החשבונית שהגיעה מהספק',
    invoiceSub: '{number} · נסרקה {date}',
    po: {
      companyNo: 'ח.פ. {id}',
      address: 'רחוב המסעדנים 14, רעננה',
      title: 'הזמנת רכש',
      number: 'מס׳ הזמנה:',
      sent: 'נשלחה:',
      expected: 'מועד אספקה צפוי:',
      to: 'לכבוד',
      item: 'פריט',
      qty: 'כמות',
      price: 'מחיר',
      total: 'סה״כ',
      subtotal: 'סכום ביניים',
      vat: 'מע״מ 18%',
      orderTotal: 'סה״כ הזמנה',
      approvedBy: 'אישור: {name}',
      terms: 'תנאי תשלום: שוטף +30',
      emailed: 'נשלח במייל',
    },
  },

  supplier: {
    breadcrumb: 'חשבוניות',
    companyNo: 'ח״פ {id}',
    activeSince: 'ספק מאז {date}',
    contact: {
      phone: 'טלפון',
      email: 'מייל',
      delivery: 'ימי אספקה',
      terms: 'תנאי תשלום',
    },
    actions: {
      title: 'פעולות',
      whatsapp: 'פתיחת WhatsApp',
      call: 'התקשרות עכשיו',
      priceList: 'בקשת מחירון מעודכן',
      dispute: 'פתיחת בירור על פער',
    },
    status: {
      stable: 'ספק יציב',
      watch: 'במעקב',
      ok: 'תקין',
    },
    kpi: {
      clean: 'משלוחים נקיים',
      cleanSub: 'ממוצע המסעדה: {pct}%',
      variance: 'פער מחיר ממוצע',
      varianceSub: 'מעל מחירי ההזמנה',
      spend: 'הוצאה החודש',
      spendSub: '{delta} מהחודש הקודם',
      disputes: 'בירורים פתוחים',
      disputesSub: '{flagged} מתוך {total} חשבוניות סומנו',
    },
    prices: {
      title: 'מחירי המוצרים המובילים',
      subtitle: '12 השבועות האחרונים, והשינוי מהממוצע של 60 הימים האחרונים',
      perUnit: 'ל{unit}',
      latest: 'מחיר אחרון',
      avg60: 'ממוצע 60 יום',
    },
    recent: {
      title: 'חשבוניות אחרונות',
      subtitle: '{count, plural, one {חשבונית אחת מהחודש האחרון} other {# חשבוניות מהחודש האחרון}}. לחצו על שורה כדי לראות את הסריקה.',
      openInAudit: 'לכל החשבוניות',
    },
    activity: {
      title: 'פעילות',
      subtitle: 'כל מה שקרה מול הספק',
      saved: '{amount} נתפסו',
      blocked: '{amount} בהמתנה',
    },
  },

  /** The receiving demo's own words; the rest of its texts are the product's (`receiving`). */
  receiver: {
    banner: 'נתונים לדוגמה. שום דבר לא נשמר.',
    expected: '{count, plural, one {הזמנה אחת} other {# הזמנות}}',
    items: '{count, plural, one {פריט אחד} other {# פריטים}}',
  },

  approvals: {
    eyebrow: 'אישורים לפני תשלום',
    title: 'מטריצת אישורים',
    lead: 'מי מאשר מה, לפי סוג הפער וגודלו. לחצו על כלל כדי לראות את יומן ההחלטות שלו — מי החליט, מתי ולמה.',
    columns: {
      type: 'סוג פער',
      approver: 'מי מאשר',
      action: 'פעולה אוטומטית',
      month: 'החודש',
    },
    legend: {
      auto: 'אוטומטי',
      reviewManager: 'סקירת ניהול',
      reviewOwner: 'סקירת בעלים',
      block: 'עוצר תשלום',
      hardBlock: 'חסימה מיידית',
    },
    log: {
      title: 'יומן החלטות חתום',
      entryOne: 'רישום אחד',
      entries: '{count} רישומים',
      footnote: '* כל אישור ודחייה נרשמים ביומן הביקורת עם שם, שעה וסיבה.',
      verified: 'אומת ✓',
    },
    decision: {
      approved: 'אושר',
      rejected: 'נדחה',
      escalated: 'הועבר לדרג גבוה',
      auto: 'אוטומטי',
    },
    role: {
      auto: 'אוטומטי',
      clerk: 'קבלת סחורה',
      manager: 'ניהול',
      owner: 'בעלים',
      bookkeeper: 'הנהלת חשבונות',
    },
    action: {
      autoApprove: 'אישור אוטומטי',
      queueReview: 'לתור הסקירה',
      holdInvoice: 'עצירת תשלום',
      whatsappAlert: 'התראת WhatsApp',
      hardBlock: 'חסימה מיידית',
    },
  },
};
