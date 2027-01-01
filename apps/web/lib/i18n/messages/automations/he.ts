/**
 * 'automations' namespace (Hebrew — source of truth).
 * Owner: AU-01 — the owner's "אוטומציות" page (/dashboard/settings/automations)
 * and the admin console's read-only list. Copy never promises ₪ and never names a
 * target percentage; toward suppliers it says "בקשת זיכוי" (GLOSSARY §1–§2).
 */
export const he = {
  page: {
    title: 'אוטומציות',
    subtitle: 'מה רץ אצלכם, מתי ולמי, וכל שינוי נרשם ביומן.',
    readOnly: 'רק הבעלים יכולים להפעיל או לכבות.',
    forbiddenTitle: 'המסך ‘אוטומציות’ לא פתוח לתפקיד שלכם',
    forbiddenAllowed: 'המסך זמין ל: {roles}.',
    back: 'חזרה להגדרות',
    adminTitle: 'אוטומציות (קריאה בלבד)',
    adminHint: 'מה שהבעלים רואים, ודגלים משנים רק בפאנל התכונות.',
  },
  /** AU-12: the preview of the two messages, /dashboard/settings/notifications/digest-preview. */
  preview: {
    title: 'כך ייראו ההודעות שלכם',
    subtitle: 'לפי הנתונים של עכשיו, ושום הודעה לא נשלחת מכאן.',
    linkTitle: 'ההודעות במייל',
    linkHint: 'הודעת הערב והסיכום השבועי, לפני שהן מגיעות.',
    link: 'הצגת ההודעות שלכם',
    back: 'חזרה להתראות',
    which: 'איזו הודעה להציג',
    evening: 'ערב: {role}',
    eveningOwn: 'הודעת הערב',
    weekly: 'סיכום שבועי',
    eveningWhen: 'נשלחת ב-19:00, ובשישי ובשבת מגיעה במוצאי שבת.',
    weeklyWhen: 'נשלחת ביום ראשון ב-19:00 להנהלת החשבונות, במקום הודעת הערב.',
    subject: 'נושא',
    frame: 'ההודעה כפי שתגיע במייל',
    text: 'ההודעה בטקסט פשוט',
    quietTitle: 'כרגע אין על מה לכתוב',
    quietBody: 'ביום כזה לא נשלחת הודעה.',
    offTitle: 'ההודעה הזו כבויה',
    offBody: 'אפשר להפעיל אותה במסך ‘אוטומציות’.',
  },
  row: {
    /** The grey line: "כל יום ב-07:00, לבעלים ולניהול, כולל סכומים. עוד לא רץ." */
    line: '{when}, {audience}, {amounts}. {run}.',
    withIls: 'כולל סכומים',
    noIls: 'ללא סכומים',
    lastRun: 'ריצה אחרונה: {when}',
    lastRunWeek: 'ריצה אחרונה: {when}, השבוע: {count}',
    neverRan: 'עוד לא רץ',
    notMeasured: 'עוד לא נמדד',
    on: 'פעיל',
    off: 'כבוי',
    killed: 'כבוי על ידי מנהל המערכת',
    blocked: 'לא פעיל: דורש ערוץ וואטסאפ',
    always: 'תמיד פעיל',
    adminOnly: 'מופעל על ידי צוות RestoMatch',
    switchLabel: '{name}: {state}',
  },
  /** Who gets it, in a sentence: "לבעלים ולניהול". The names are the role names of lib/roles.ts. */
  audience: {
    first: 'ל{role}',
    middle: ', ל{role}',
    last: ' ול{role}',
  },
  confirm: {
    onTitle: 'להפעיל את ‘{name}’?',
    onBody: 'מעכשיו זה יגיע {audience}. הפעם הראשונה תהיה במועד הבא: {when}. שום דבר לא נשלח על העבר.',
    offTitle: 'לכבות את ‘{name}’?',
    offBody: 'מעכשיו זה לא יגיע {audience}. אפשר להפעיל שוב בכל רגע.',
    on: 'הפעלה',
    off: 'כיבוי',
    cancel: 'ביטול',
    saved: 'נשמר',
    killedNote: 'נשמר, אבל מנהל המערכת כיבה את זה לכולם כרגע.',
  },
  items: {
    priceAlerts: {
      name: 'התראה על עליית מחיר',
      what: 'ספק העלה מחיר של מוצר מעבר לרגיל: מייל עם המוצר, הספק והשינוי.',
      when: 'כל יום ב-07:00',
    },
    recovery: {
      name: 'תזכורת על בקשות זיכוי פתוחות',
      what: 'בקשת זיכוי שלא נסגרה אחרי 7 ימים: תזכורת עם רשימת הספקים.',
      when: 'כל יום ב-08:30',
    },
    monthlyReport: {
      name: 'דוח החודש',
      what: 'סיכום החודש שעבר: מה נמצא, מה נשלח ומה חזר.',
      when: 'ב-1 לכל חודש ב-07:45',
    },
    vatAtRisk: {
      name: 'מע״מ בסיכון',
      what: 'כרטיס בסגירת חודש: חשבוניות מס בלי מספר הקצאה.',
      when: 'מוצג בסגירת חודש, בלי הודעות',
    },
    orderReminders: {
      name: 'תזכורת להזמנה מספק',
      what: 'ביום ההזמנה הקבוע של ספק: תזכורת להכין הזמנה.',
      when: 'כל יום ב-09:00',
    },
    supplierDelays: {
      name: 'משלוח שמאחר',
      what: 'הזמנה שלא הגיעה בזמן: הודעה עם הספק ומספר ההזמנה.',
      when: 'כל יום ב-10:00',
    },
    eveningDigest: {
      name: 'סיכום יומי',
      what: 'הודעה אחת לכל תפקיד: מה מחכה להחלטה ומה נמצא היום.',
      when: 'כל יום ב-19:00',
    },
    // AU-12
    slaNudge: {
      name: 'תזכורת על פער בלי החלטה',
      what: 'אחרי יום תזכורת לתפקיד שמחליט, ואחרי יומיים הודעה לבעלים.',
      when: 'בתוך הודעת הערב, ב-19:00',
    },
    weeklyDigest: {
      name: 'סיכום שבועי להנהלת החשבונות',
      what: 'מה לשלם השבוע, מה בהשהיה ולמה, ובקשות זיכוי בלי תשובה.',
      when: 'יום ראשון ב-19:00, במקום הודעת הערב',
    },
    receiverBrief: {
      name: 'תדריך בוקר לקבלת הסחורה',
      what: 'אילו משלוחים צפויים היום ומה לבדוק בקבלה.',
      when: 'כל יום ב-06:00',
    },
    receiverLateNotice: {
      name: 'משלוח שמאחר: הודעה לקבלת הסחורה',
      what: 'ביום הראשון לאיחור: הודעה לקבלת הסחורה שהמשלוח מאחר וההנהלה מטפלת.',
      when: 'כל יום ב-10:00',
    },
    rematchAlerts: {
      name: 'פער חדש אחרי בדיקה חוזרת',
      what: 'בדיקה חוזרת של חשבונית (תיקון, ספירה או שיוך) מצאה פער חדש.',
      when: 'ברגע שבדיקה חוזרת מוצאת פער חדש',
    },
    matchAlerts: {
      name: 'התראה על פער בחשבונית',
      what: 'חשבונית נבדקה ונמצא פער מול ההזמנה או המחיר המוסכם.',
      when: 'ברגע שחשבונית נבדקת',
    },
    recoveryBookkeeper: {
      name: 'בקשות זיכוי גם להנהלת החשבונות',
      what: 'הנהלת החשבונות מקבלת גם את התזכורת על בקשות זיכוי פתוחות.',
      when: 'כל יום ב-08:30',
    },
    chaseAcknowledged: {
      name: 'תזכורת עדינה לספק שאישר',
      what: 'ספק אישר בקשת זיכוי ולא שלח חשבונית זיכוי: טיוטה מוכנה לשליחה.',
      when: 'כל יום ב-08:30',
    },
    // W3-09 / AU-11 — the order autopilot (nothing is sent to a supplier by itself).
    orderPrepared: {
      name: 'טיוטת הזמנה מוכנה',
      what: 'ביום ההזמנה: טיוטה לפי מדריך ההזמנה, נשלחת לספק רק בלחיצה שלכם.',
      when: 'כל יום ב-09:00',
    },
    orderBackorder: {
      name: 'טיוטת השלמה למשלוח חסר',
      what: 'כשמשלוח מגיע חסר: טיוטה עם הכמויות החסרות, בלי מה שהחשבונית כבר מחייבת.',
      when: 'כשנסגרת קבלת סחורה חלקית',
    },
    orderSendRescue: {
      name: 'הזמנה שלא נשלחה',
      what: 'הזמנה שלא יצאה לספק: השולח מקבל הודעה ושולח מהוואטסאפ שלו.',
      when: 'כל יום ב-09:00',
    },
    orderCapture: {
      name: 'קליטת הזמנה מוואטסאפ',
      what: 'הזמנה שנשלחה בוואטסאפ נקלטת כטיוטה במערכת.',
      when: 'כשמגיעה הודעה',
    },
    priceCreepDigest: {
      name: 'סיכום עליות מחיר',
      what: 'כל עליות המחיר של אתמול במייל אחד.',
      when: 'כל יום ב-07:00',
    },
    contractExpiry: {
      name: 'מחיר מוסכם שעומד להסתיים',
      what: 'מחיר מוסכם עם ספק שמסתיים בתוך 14 יום.',
      when: 'כל יום ב-07:00',
    },
    ruleSuggestions: {
      name: 'הצעה למחיר חוזה',
      what: 'מחיר שאושר שלוש פעמים מוצע לבעלים כמחיר חוזה',
      when: 'כשפותחים את החוזים',
    },
    priceListDiff: {
      name: 'שינויים במחירון ספק',
      what: 'נטען מחירון חדש: מה השתנה מול הקודם.',
      when: 'כל יום ב-07:00',
    },
  },
};
