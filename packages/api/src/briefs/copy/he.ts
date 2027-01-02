import type { BriefCopy } from './types';

const hours = (n: number) => (n === 1 ? 'שעה אחת' : `${n} שעות`);
const gaps = (n: number) => (n === 1 ? 'פער אחד' : `${n} פערים`);
const invoices = (n: number) => (n === 1 ? 'חשבונית אחת' : `${n} חשבוניות`);
const since = (n: number) => (n === 0 ? 'מהיום' : n === 1 ? 'יום אחד' : n === 2 ? 'יומיים' : `${n} ימים`);
/** Joins the parts that exist: an unknown part is left out, never shown as 0 or as a dash. */
const dot = (...parts: Array<string | null | false>) => parts.filter(Boolean).join(' · ');
const lines = (n: number) => (n === 1 ? 'שורה אחת' : `${n} שורות`);
/** When the message's gaps were found: today, or since the last evening that was not held by Shabbat. */
const when = (d: number) => (d <= 1 ? 'היום' : d === 2 ? 'ביומיים האחרונים' : `ב־${d} הימים האחרונים`);

/**
 * Hebrew copy. Glossary 7.11 (`docs/ux/terms/GLOSSARY.md` §1–§2): "בקשת זיכוי",
 * "מחכות 7+ ימים" (answered or not); never דרישה / תביעה / מחלוקת / חוב / דליפה; late DELIVERIES
 * keep "מאחר". The supplier draft asks, it does not demand.
 */
export const he: BriefCopy = {
  receiverMorning: {
    subject: (n) => (n === 1 ? 'בוקר טוב · היום צפוי משלוח אחד' : `בוקר טוב · היום צפויים ${n} משלוחים`),
    heading: 'המשלוחים של היום',
    delivery: (s, t, l) => `${s} ${t ? `~${t}` : '(ללא שעה)'} (${lines(l)})`,
    lead: (n) => (n === 1 ? 'בוקר טוב · היום צפוי משלוח אחד:' : `בוקר טוב · היום צפויים ${n} משלוחים:`),
    cta: 'לקבלת סחורה',
  },
  evening: {
    subject: (n) => (n === 1 ? 'לסיום היום · דבר אחד מחכה לכם' : `לסיום היום · ${n} דברים מחכים לכם`),
    heading: 'מה מחכה לכם לפני מחר',
    newsHeading: 'לסיום היום',
    awaiting: (n, ils, d) => dot(`מחכים להחלטה שלכם: ${gaps(n)}`, ils, `הוותיק ${since(d)}`),
    unrouted: (n, ils) => dot(`פערים שעוד אין להם אחראי: ${n}`, ils),
    pendingLink: (n) => `חשבוניות שממתינות לקישור להזמנה: ${n}`,
    caughtToday: (n, ils, d) => `${n === 1 ? 'נמצא' : 'נמצאו'} ${when(d)}: ${gaps(n)} · ${ils}`,
    awaitingSubject: (n, ils) => `לסיום היום · ${n === 1 ? 'פער אחד מחכה' : `${n} פערים מחכים`} להחלטה שלכם · ${ils}`,
    caughtSubject: (n, d) => `לסיום היום · ${n === 1 ? `נמצא ${when(d)} פער אחד` : `נמצאו ${when(d)} ${n} פערים`}`,
    dueSoonHeld: (n) => `חשבוניות בהשהיה שמועד התשלום שלהן עד מחרתיים: ${n}`,
    openReceiptsToday: (n, d) => `קבלות סחורה פתוחות ${d <= 1 ? 'מהיום' : d === 2 ? 'מהיומיים האחרונים' : `מ־${d} הימים האחרונים`}: ${n}`,
    noReplyClaims: (n, ils) => `בקשות זיכוי שמחכות 7+ ימים: ${n} · ${ils}`,
    intake: (n, h) => `מסמכים ממתינים לבדיקה: ${n} · הוותיק ${hours(h)}`,
    open: 'פתיחה',
  },
  waiting: {
    role: { owner: 'הבעלים', manager: 'הניהול', bookkeeper: 'הנהלת החשבונות' },
    dayTitle: (n, ils, d) => dot(`עבר יום בלי החלטה שלכם: ${gaps(n)}`, ils, `הוותיק ${since(d)}`),
    twoDaysTitle: (role, n, ils, d) => dot(`עברו יומיים בלי החלטה, אצל ${role}: ${gaps(n)}`, ils, `הוותיק ${since(d)}`),
    item: (s, ref, ils, d) => dot(s, ref && `חשבונית ${ref}`, ils, `מחכה ${since(d)}`),
    more: (n) => (n === 1 ? 'ועוד פער אחד' : `ועוד ${n} פערים`),
    decide: 'לפער',
  },
  weekly: {
    subject: (d) => `סיכום שבועי · השבוע של ${d}`,
    heading: 'השבוע בהנהלת החשבונות',
    toPay: (n, ils) => `לתשלום השבוע: ${invoices(n)} · ${ils}`,
    overdue: (n, ils) => `מועד התשלום עבר: ${invoices(n)} · ${ils}`,
    held: (n, ils) => `בהשהיה: ${invoices(n)} · ${ils}`,
    heldTitle: 'למה הן בהשהיה',
    reasonDecision: (role, n, ils) => dot(`מחכות להחלטה אצל ${role}: ${n}`, ils && `בפערים ${ils}`),
    reason: {
      duplicate: (n) => `חשבונית כפולה: ${n}`,
      pending_link: (n) => `ממתינות לקישור להזמנה: ${n}`,
      awaiting_count: (n) => `ממתינות לספירה בקבלה: ${n}`,
      awaiting_question: (n) => `ממתינות לתשובה על מוצר: ${n}`,
      awaiting_review: (n) => `ממתינות לבדיקה: ${n}`,
      missing_allocation: (n) => `חסר מספר הקצאה: ${n}`,
      note_billed_twice: (n) => `תעודת משלוח שחויבה פעמיים: ${n}`,
      page_question: (n) => `עמוד שממתין לתשובה: ${n}`,
    },
    vat: (n, ils, d) => `מע״מ בסיכון: ${invoices(n)} · ${ils} · המועד הקרוב ${d}`,
    claims: (n, ils) => `בקשות זיכוי שמחכות 7+ ימים: ${n} · ${ils}`,
    eveningTitle: 'ומה מחכה לכם מהיום',
    open: 'פתיחה',
  },
  allocation: {
    subject: (n) => `חסר מספר הקצאה · ${invoices(n)}`,
    heading: 'חשבוניות שהמועד שלהן מתקרב',
    item: (s, ref, ils, d, left) =>
      dot(s, ref && `חשבונית ${ref}`, ils, `עד ${d}`, left === 0 ? 'היום' : left === 1 ? 'נשאר יום אחד' : `נשארו ${left} ימים`),
    open: 'פתיחה',
  },
  lateTruck: {
    supplierText: (s, ref, d, r) =>
      `שלום ${s}, ההזמנה ${ref ? `${ref} ` : ''}שתוכננה ל-${d} עדיין לא הגיעה. מתי צפוי המשלוח? תודה, ${r}`,
    supplierSubject: (ref, d) => `ההזמנה ${ref ?? `שתוכננה ל-${d}`}: מתי צפוי המשלוח?`,
  },
  matchAlert: {
    subject: (n, s) => (n === 1 ? `פער חדש בחשבונית של ${s}` : `${n} פערים חדשים בחשבונית של ${s}`),
    line: (n, ref, s) =>
      n === 1 ? `נמצא פער חדש בחשבונית ${ref} של ${s}.` : `נמצאו ${n} פערים חדשים בחשבונית ${ref} של ${s}.`,
    ils: (ils) => `אפשר לבקש זיכוי: ${ils}`,
    cta: 'לבדיקת החשבונית',
  },
  consolidatedReceived: {
    subject: (s) => (s ? `התקבלה חשבונית מרכזת מ${s}` : 'התקבלה חשבונית מרכזת'),
    notes: (n) => (n === 1 ? 'תעודת משלוח אחת' : `${n} תעודות משלוח`),
    ready: 'ההצעה מוכנה לבדיקה',
    unknownSupplier: 'ספק לא מזוהה · בחרו ספק כדי לראות את ההצעה',
    cta: 'לחשבונית',
  },
};
