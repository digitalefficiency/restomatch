# רשימה לבדיקה משפטית: העמודים המשפטיים באתר

> ⚖️ **טיוטה לאימות משפטי.** המסמך אוסף את מה שעורכי הדין צריכים לבדוק. אין בו ייעוץ
> משפטי, ואין בו קביעה שמשהו עומד בדרישות הדין.

נכתב ב-31.12.2026, יחד עם שינוי באתר שמחכה לאישור שלכם. השינוי לא עולה לפני שתענו.

## מה משתנה

- **תיבה אחת במקום תגיות.** עד עכשיו עמדה התגית "לאימות עו״ד" אחרי 49 פסקאות במדיניות
  הפרטיות, בתנאי השימוש ובמדיניות העוגיות. התגיות יורדות, ובראש כל אחד מהעמודים תהיה תיבה
  אחת: "זו טיוטה שעוד לא נבדקה משפטית. אין להסתמך עליה." התיבה תרד רק אחרי אישור שלכם.
- **הנוסח לא משתנה.** בעמודים באנגלית נשאר גם המשפט "This English version is provided for
  convenience; the Hebrew version prevails.", עכשיו מתחת לפתיח.
- **חלון העוגיות לא מוצג.** באתר אין היום עוגיות מדידה או פרסום, ולכן החלון שמבקש הסכמה
  לא יופיע. כשעוגייה כזאת תתווסף לרשימת העוגיות שבקוד החלון יחזור לבד, והיא תפעל רק אחרי
  הסכמה. מי שכבר בחרו בחלון לא יראו אותו שוב עד 180 יום מהבחירה: ראו שאלה 4.

## לפני שהשינוי עולה: ארבע שאלות

### 1. האם ארבע עוגיות ההעדפה צריכות הודעה או הסכמה?

ארבע עוגיות זוכרות בחירות של שפה ותצוגה. הן לא משמשות למדידה, והמערכת עובדת גם בלעדיהן.

| עוגייה | מה היא זוכרת | מה כותב אותה | כמה זמן היא נשמרת |
|---|---|---|---|
| `rm_locale` | שפת הממשק | בחירת שפה באתר, בדמו, בעמוד הכניסה או במערכת. היא נכתבת גם בלי בחירה כזאת: מקישור שיש בו `?lang=`, מטופס ההיכרות שאחרי ההצטרפות (שפה אחת כבר מסומנת בו), ובמקרה נדיר מהמערכת עצמה, לפי השפה ששמורה בחשבון | שנה מהכתיבה האחרונה |
| `rm_nav_rail` | אם תפריט הצד מכווץ או פתוח | כיווץ או פתיחה של תפריט הצד במערכת | שנה מהכתיבה האחרונה |
| `rm_density` | צפיפות התצוגה: רגיל או צפוף | בחירה בהגדרות או בחיפוש שבמערכת. חזרה לברירת המחדל מוחקת אותה | שנה, ומתחדשת בכל טעינה של המערכת |
| `rm_text` | גודל הטקסט: רגיל או גדול | בחירה בהגדרות או בחיפוש שבמערכת. חזרה לברירת המחדל מוחקת אותה | שנה, ומתחדשת בכל טעינה של המערכת |

- לשלוש האחרונות יש עותק ב-`localStorage`. את `rm_density` ואת `rm_text` המערכת כותבת מחדש
  מהעותק: מי שמוחקים רק את העוגייה יקבלו אותה שוב בטעינה הבאה.
- החלון לא שלט בארבע העוגיות גם קודם: הן נכתבו גם אחרי בחירה ב"רק חיוניות". הסתרת החלון
  לא משנה בהן דבר.

### 2. האם הרישום של מקור ההגעה לאתר צריך הודעה או הסכמה?

בעמודי האתר ובדמו, ולא במסכי הכניסה, נשמר בדפדפן פריט בשם `rm.attribution`
(ב-`sessionStorage`). יש בו עד חמש תגיות הקמפיין שבקישור (`utm_source`, `utm_medium`,
`utm_campaign`, `utm_content`, `utm_term`), המסלול שנבחר בעמוד המחירים והעמוד הראשון בביקור.
הוא נמחק כשסוגרים את הלשונית, ונכתב בלי לשאול. גם בו החלון לא שלט.

רק טופס יצירת הקשר שולח אותו אלינו: את שלוש התגיות הראשונות, את המסלול ואת העמוד הראשון.
`utm_content` ו-`utm_term` נשמרות בדפדפן ולא נשלחות.

פסקה 2.4 במדיניות הפרטיות והטבלה שבסעיף 3 של מדיניות העוגיות מזכירות אותו. פסקה 8.1
במדיניות הפרטיות אומרת שהאחסון בדפדפן נדרש לכניסה, לאבטחה, לשפה ולעבודה במערכת, ולא מזכירה
אותו.

### 3. האם לשנות את מה שכתוב על החלון כשהוא לא מוצג?

מדיניות העוגיות מזכירה את החלון בשלושה מקומות, ושם הוא נקרא "באנר":

- פסקה 2.1: עוגיות אנליטיקה או פרסום "יופעלו רק אחרי הסכמה בבאנר".
- הטבלה שבסעיף 2: `rm_cookie_consent`, "שמירת הבחירה בבאנר העוגיות". העוגייה הזאת לא נכתבת
  כשהחלון לא מוצג.
- פסקה 4.1: "בבאנר ההסכמה אפשר לקבל או לדחות עוגיות לא-חיוניות, ולשנות את הבחירה בכל עת על
  ידי מחיקת עוגיית ההסכמה בדפדפן".

### 4. האם בחירה קודמת בחלון מספיקה גם למדידה שתתווסף?

מי שכבר בחרו בחלון מחזיקים את `rm_cookie_consent` עד 180 יום מהבחירה. אם תתווסף מדידה בזמן
הזה החלון לא יופיע אצלם, ומי שבחרו "קבלת הכל" ייחשבו כמי שהסכימו לה.

זה מה שהיה כתוב בחלון:

- במחשב, בעמודי האתר: "עוגיות לא-חיוניות (כגון אנליטיקה) יופעלו רק לאחר אישורכם."
- בטלפון, במסכי הכניסה, בעמוד שספקים מקבלים ובתוך המערכת: "רק עוגיות חיוניות, אלא אם תאשרו אחרת."

האם ההסכמה הזאת מספיקה, או שצריך לשאול את כולם מחדש כשמתווסף כלי מדידה?

## לנוסח הבא: שני תיקונים במדיניות העוגיות

שני הדברים קיימים באתר גם בלי השינוי. לא תיקנו אותם, כי הנוסח לא משתנה עכשיו.

### תיקון 1. כמה זמן נשמרת עוגיית הכניסה

בטבלה שבסעיף 2 כתוב שעוגיית הכניסה, `__Secure-authjs.session-token`, נשמרת "עד סגירת הדפדפן,
או 30 יום עם "זכור אותי"". בפועל היא נשארת בדפדפן 30 יום מהשימוש האחרון גם בלי "זכור אותי".
בלי "זכור אותי" הכניסה עצמה פגה אחרי 24 שעות.

### תיקון 2. פריטים שחסרים בטבלה של מה שנשמר במכשיר

מדיניות הפרטיות מפנה למדיניות העוגיות כ"פירוט מלא", אבל הטבלה שבסעיף 3 שלה לא מונה את אלה:

| היכן | השם | מה נשמר | כמה זמן |
|---|---|---|---|
| `localStorage` | `rm:orders:cart:*` | טיוטת הזמנה לספק | עד שההזמנה נשלחת או נמחקת. טיוטה שלא השתנתה 14 יום לא נטענת יותר |
| `localStorage` | `rm.inventory.outbox.*` | שורות של ספירת מלאי שעוד לא נשלחו, והשם של מי שספרו אותן | עד שהן נשלחות, או עד שהספירה מסתיימת או נמחקת |
| `localStorage` | `rm.inventory.confirmed.*` | כמויות חריגות שאושרו בספירת מלאי | עד סיום הספירה. אם הספירה נמחקה: עד ניקוי נתוני הדפדפן |
| `localStorage` | `rm-rcv-precount:*` | כמויות שנספרו לפני שנפתחה תעודת הקבלה | עד שהתעודה נפתחת |
| `localStorage` | `rm-rcv-close:*` | מספר שמונע סגירה כפולה של תעודת הקבלה | עד שהסגירה מאושרת |
| `localStorage` | `rm:views:*`, `rm:nav:fav:*`, `rm.palette.recents.v1`, `rm.bell.seen.v1` | תצוגות שמורות, מועדפים בתפריט, עמודים שנפתחו לאחרונה והתראות שכבר נראו | עד ניקוי נתוני הדפדפן |
| `localStorage` | `rm.pwa.install.v1` | כמה משימות הושלמו, מתי הוצע להתקין את האפליקציה ואם היא הותקנה | עד ניקוי נתוני הדפדפן |
| `localStorage` | `rm_show_hebrew_original` | האם להציג את שם המוצר בעברית כשהממשק באנגלית (גם בדמו) | עד ניקוי נתוני הדפדפן |
| `sessionStorage` | `rm.ask.thread.v1` | השיחה עם העוזר במערכת | עד סגירת הלשונית |
| `sessionStorage` | `rm-portal-attempt:*` | התשובה שספקים ניסו לשלוח מהקישור שקיבלו | עד הטעינה הבאה של הדף, או עד סגירת הלשונית |
| IndexedDB | `restomatch-outbox` | עבודת הקבלה שמחכה לחיבור לרשת, כולל התמונות והשם של מי שקלטו אותה. הוא נוסף על `restomatch-receiver` שבטבלה, שבו נשמר עותק של התמונות | עד שהעבודה נשלחת או נמחקת. פריט שלא הצליח להישלח נמחק 14 יום אחרי שהוצגה עליו אזהרה. יציאה מהחשבון לא מוחקת |
| Cache Storage | `rm-receiver-*` | קבצי האתר, ועמודי הקבלה של היום | עמודי הקבלה: עד היציאה מהחשבון. קבצי האתר: עד ניקוי נתוני הדפדפן |
| Cache Storage | `rm-share-v1` | מה ששותף עם האפליקציה: קבצים, כותרת, טקסט וקישור. ובכל טעינה של המערכת, גם בלי שיתוף: מזהה המשתמש, מזהה הכניסה והשעה שבה היא מסתיימת | עד היציאה מהחשבון. שיתוף נמחק גם אחרי השימוש בו, או בשיתוף הבא אם עברה יממה |

## הפסקאות לבדיקה

- המספר הוא סעיף ופסקה: 3.3 היא הפסקה השלישית בסעיף 3.
- כשהעמודה "מה לבדוק" ריקה, צריך לבדוק את הנוסח עצמו.
- שבע פסקאות אומרות בעצמן שמשהו עוד פתוח: 3.3, 4.3, 5.2 ו-6.2 במדיניות הפרטיות, 6.1, 7.1
  ו-8.1 בתנאי השימוש.
- הטבלאות שבתוך העמודים ושורות ההפניה לא סומנו בתגית, ולכן אינן כאן. כדאי לקרוא אותן בעמוד
  עצמו.

### מדיניות פרטיות (`/privacy`)

| מקום | בעברית | באנגלית | מה לבדוק |
|---|---|---|---|
| פתיח | מי אנחנו, איזה מידע אנו מעבדים, אצל מי ובאילו מדינות, כמה זמן הוא נשמר — ואיך תוכלו לממש את זכויותיכם. | Who we are, what information we process, where and with whom, how long it is kept — and how you can exercise your rights. | |
| 1.1 מי אנחנו ומה תפקידנו | את RestoMatch מפעילה דיגיטל אפישנסי בע״מ. לפניות בנושא פרטיות: info@digitalefficiency.co.il | RestoMatch is operated by Digital Efficiency Ltd.. Privacy inquiries: info@digitalefficiency.co.il | באנגלית כתוב "Digital Efficiency Ltd.. Privacy inquiries", עם שתי נקודות ברצף, כי שם החברה כבר מסתיים בנקודה. לא תיקנו, כי הנוסח לא משתנה עכשיו. |
| 1.2 מי אנחנו ומה תפקידנו | אנחנו בעל השליטה במאגר רק במידע של מבקרי האתר, של מי שהשאיר פרטים בטופס יצירת הקשר, של אבטחת החשבון ושל החיוב | We are the database controller only for information about website visitors, people who submitted the contact form, account security and billing | |
| 1.3 מי אנחנו ומה תפקידנו | במידע שמסעדה-לקוחה מזינה למערכת — על עובדיה, ספקיה, הזמנותיה וחשבוניותיה — המסעדה היא בעלת השליטה, ואנחנו המחזיק: אנו מעבדים את המידע מטעמה ולפי הוראותיה, לפי הסכם עיבוד מידע איתה | For the information a customer restaurant enters into the system — about its staff, suppliers, orders and invoices — the restaurant is the controller and we are the holder: we process that information on its behalf and on its instructions, under a data processing agreement with it | |
| 2.1 קטגוריות המידע | מידע חשבון: שם, תפקיד, כתובת דוא"ל, מספר טלפון, שפת ממשק ופרטי ההזדהות הדרושים לכניסה ולניהול ההרשאות | Account information: name, role, email address, phone number, interface language and the identification details required for sign-in and permission management | |
| 2.2 קטגוריות המידע | מידע על ספקים ורכש: פרטי ספקים ואנשי קשר אצלם, הזמנות, קטלוגים ומחירים שמוזנים או נטענים על ידי המשתמשים | Supplier and procurement information: supplier details and their contact people, orders, catalogs and prices entered or uploaded by users | |
| 2.3 קטגוריות המידע | תמונות של חשבוניות ותעודות משלוח, והנתונים המופקים מהן בקריאה האוטומטית | Images of invoices and delivery notes, and the data extracted from them by automated reading | |
| 2.4 קטגוריות המידע | פרטים שנמסרו מרצון בטופס יצירת הקשר באתר, ומקור ההגעה לאתר (למשל קמפיין), שנשמר בדפדפן עד סגירת הלשונית ונשלח עם הטופס | Details provided voluntarily through the contact form on the website, and how you reached the site (for example a campaign), which is kept in the browser until the tab is closed and sent with the form | מקור ההגעה לאתר: ראו שאלה 2. |
| 2.5 קטגוריות המידע | יומני פעולה ומזהים טכניים הדרושים לאבטחה ולתפעול השירות | Activity logs and technical identifiers required to secure and operate the service | |
| 3.1 מטרות השימוש | אנו משתמשים במידע כדי לספק את השירות: להשוות הזמנה, קבלת סחורה וחשבונית, להציג פערים, לנהל אישורים ובקשות זיכוי, ולשלוח התראות תפעוליות | We use the information to provide the service: matching order, goods receipt and invoice, showing discrepancies, running approvals and supplier credit requests, and sending operational alerts | |
| 3.2 מטרות השימוש | אנו משתמשים במידע גם לאבטחת המערכת, לחיוב ולתמיכה. במידע של מסעדה-לקוחה לא נעשה שימוש אחר; שיפור המוצר נעשה רק על נתונים מצרפיים, ורק בהסכמתה | We also use information to secure the system, for billing and for support. A customer restaurant's information is used for nothing else; product improvement uses only aggregate data, and only with the restaurant's consent | |
| 3.3 מטרות השימוש | הבסיס החוקי לכל מטרה (ביצוע חוזה, הסכמה, חובה חוקית) נמצא בבדיקה ויפורט כאן | The legal basis for each purpose (performance of a contract, consent, legal obligation) is under review and will be set out here | הבסיס החוקי לכל אחת מהמטרות. הפסקה אומרת שהוא עוד בבדיקה. |
| 4.1 נותני שירות (Sub-processors) | אנו נעזרים בארבעה נותני שירות בלבד. כל אחד מהם מקבל רק את המידע הדרוש לתפקידו | We use only four service providers. Each receives only the information its role requires | |
| 4.2 נותני שירות (Sub-processors) | קריאת החשבוניות ותעודות המשלוח (OCR) נעשית אצל Anthropic: תמונת המסמך נשלחת אליה לצורך הקריאה. Anthropic משמשת גם לתרגום מסך הקבלה לעובדים ולמענה של העוזר במערכת | Reading invoices and delivery notes (OCR) is done by Anthropic: the document image is sent to it to be read. Anthropic is also used to translate the receiving screen for staff and to answer questions in the in-app assistant | |
| 4.3 נותני שירות (Sub-processors) | הסכמי עיבוד המידע (DPA) מול נותני השירות נמצאים בבדיקה, ולכן מסומנים "בבדיקה" | The data processing agreements (DPAs) with these providers are under review, so they are marked "In review" | הסכמי עיבוד המידע מול ארבעת נותני השירות. רשימת הטיפול נמצאת ב-`docs/legal/VENDOR-DPA-CHECKLIST.he.md`. |
| 5.1 העברת מידע אל מחוץ לישראל | המידע מעובד מחוץ לישראל: ביפן (Supabase, Vercel) ובארה"ב (Anthropic, Resend). Vercel מגישה את האתר גם דרך רשת קצה גלובלית | Information is processed outside Israel: in Japan (Supabase, Vercel) and in the USA (Anthropic, Resend). Vercel also serves the website through a global edge network | |
| 5.2 העברת מידע אל מחוץ לישראל | ההעברה נשענת על תקנות הגנת הפרטיות (העברת מידע אל מאגרי מידע שמחוץ לגבולות המדינה), התשס"א-2001: הסכמת בעל השליטה, והתחייבות בכתב של כל נותן שירות לשמור על המידע ולא להעבירו הלאה. בסיס זה בבדיקה | The transfer relies on the Privacy Protection (Transfer of Data to Databases Abroad) Regulations, 2001: the controller's consent, and each provider's written undertaking to protect the information and not pass it on. This basis is under review | הבסיס להעברת מידע אל מחוץ לישראל. הפסקה אומרת שהוא עוד בבדיקה. ראו גם `docs/legal/CROSS-BORDER-TRANSFER.md`. |
| 6.1 כמה זמן נשמר המידע | מידע חשבון נשמר כל עוד החשבון פעיל | Account information is kept while the account is active | |
| 6.2 כמה זמן נשמר המידע | פרטים מטופס יצירת הקשר: תקופות השמירה המוצעות הן כ-30 יום מביטול ההסכמה, וכשנתיים אם לא ניתנה הסכמה לדיוור. המחיקה האוטומטית עדיין אינה פעילה; עד אז נמחק לפי בקשה | Contact-form details: the proposed retention periods are about 30 days after consent is withdrawn, and about two years if no marketing consent was given. Automatic deletion is not active yet; until it is, we delete on request | תקופות השמירה המוצעות, ומה כותבים כל עוד אין מחיקה אוטומטית. |
| 6.3 כמה זמן נשמר המידע | מידע של מסעדה-לקוחה: בסיום ההתקשרות נמסור לה, לפי בקשתה, את תמונות המסמכים ואת הנתונים בקובצי CSV תוך 14 יום, ונמחק את המידע תוך 30 יום. עותקים בגיבויים נמחקים עם תום מחזור הגיבוי | A customer restaurant's information: when the engagement ends, on request we hand over the document images and the data as CSV files within 14 days, and delete the information within 30 days. Copies in backups are deleted when the backup cycle ends | |
| 6.4 כמה זמן נשמר המידע | החובה לשמור חשבוניות ומסמכים לפי דין המס היא של המסעדה | Keeping invoices and documents as tax law requires is the restaurant's duty | |
| 7.1 הזכויות שלכם | אתם רשאים לעיין במידע עליכם ולבקש לתקן או למחוק אותו | You may review the information about you and ask to correct or delete it | |
| 7.2 הזכויות שלכם | עובד או ספק של מסעדה-לקוחה יפנה קודם למסעדה, שהיא בעלת השליטה במידע שלו. פנייה שתגיע אלינו נעביר אליה ונסייע לה לטפל בה | Staff or suppliers of a customer restaurant should contact the restaurant first, as it is the controller of their information. A request that reaches us will be passed to the restaurant, and we will help it handle the request | |
| 7.3 הזכויות שלכם | לכל בקשה אחרת כתבו ל-info@digitalefficiency.co.il | For any other request, write to info@digitalefficiency.co.il | |
| 8.1 עוגיות ואחסון בדפדפן | אנו משתמשים רק בעוגיות ובאחסון בדפדפן הנדרשים לכניסה, לאבטחה, לשפה ולעבודה במערכת. אין כרגע עוגיות אנליטיקה או פרסום | We use only the cookies and browser storage needed for sign-in, security, language and working in the system. There are currently no analytics or advertising cookies | הפסקה לא מזכירה את מקור ההגעה לאתר: ראו שאלה 2. |
| 9.1 אבטחת מידע | המידע של כל מסעדה מופרד ברמת מסד הנתונים (Row-Level Security); תמונות המסמכים נשמרות באחסון פרטי ונפתחות רק בקישורים חתומים קצרי-מועד; סיסמאות נשמרות בגיבוב argon2id; התעבורה מוצפנת (TLS); ואפשר להפעיל אימות דו-שלבי | Each restaurant's information is separated at the database level (Row-Level Security); document images are kept in private storage and opened only through short-lived signed links; passwords are stored as argon2id hashes; traffic is encrypted (TLS); and two-step verification can be turned on | |
| 9.2 אבטחת מידע | גישת תמיכה למידע של מסעדה נעשית רק דרך ממשק הניהול ונרשמת ביומן | Support access to a restaurant's information happens only through the admin console and is logged | |
| 10.1 יצירת קשר | פניות בנושא פרטיות: דיגיטל אפישנסי בע״מ · info@digitalefficiency.co.il | Privacy inquiries: Digital Efficiency Ltd. · info@digitalefficiency.co.il | |
| 10.2 יצירת קשר | אפשר לפנות גם לרשות להגנת הפרטיות | You may also contact the Privacy Protection Authority | |

### תנאי שימוש (`/terms`)

| מקום | בעברית | באנגלית | מה לבדוק |
|---|---|---|---|
| פתיח | התנאים החלים על השימוש ב-RestoMatch. השימוש בשירות מהווה הסכמה לתנאים אלה. | The terms that apply to using RestoMatch. Using the service constitutes acceptance of these terms. | |
| לפני סעיף 1 | ללקוחות בתוכנית פיילוט: הסכם הפיילוט החתום גובר על תנאים אלה | For pilot customers: the signed pilot agreement prevails over these terms | |
| 1.1 תיאור השירות | RestoMatch מספקת כלי להשוואת הזמנות, קבלות סחורה וחשבוניות עבור מסעדות ולזיהוי פערים בתהליך הרכש | RestoMatch provides a tool for restaurants to compare orders, goods receipts and invoices and to identify discrepancies in the procurement process | |
| 1.2 תיאור השירות | אנו רשאים לעדכן, להרחיב או לשנות את תכולת השירות מעת לעת, בכפוף לדין החל | We may update, expand or change the scope of the service from time to time, subject to applicable law | |
| 2.1 החשבון והאחריות עליו | המשתמש אחראי לשמירת סודיות פרטי הכניסה ולכל פעולה המתבצעת תחת חשבונו | The user is responsible for keeping sign-in credentials confidential and for every action performed under their account | |
| 2.2 החשבון והאחריות עליו | המשתמש מתחייב למסור מידע נכון ועדכני ולהשתמש בשירות בהתאם לדין ולתנאים אלה | The user undertakes to provide accurate and up-to-date information and to use the service in accordance with the law and these terms | |
| 3.1 שימוש מותר ואסור | אין לעשות בשירות שימוש לרעה, לרבות ניסיון לעקוף בקרות אבטחה, להעמיס על המערכת או לפגוע במשתמשים אחרים | The service must not be misused, including attempting to bypass security controls, overloading the system or harming other users | |
| 3.2 שימוש מותר ואסור | אין להעלות תוכן בלתי-חוקי או תוכן שאין למשתמש זכות להעלותו | Do not upload unlawful content or content the user has no right to upload | |
| 4.1 תשלומים וחיוב | תנאי החיוב, המסלולים והמחירים מפורטים בעמוד המחירים ועשויים להתעדכן בכפוף להודעה מוקדמת כנדרש בדין | Billing terms, plans and prices are set out on the pricing page and may be updated subject to prior notice as required by law | |
| 5.1 קניין רוחני | זכויות הקניין הרוחני בשירות, בקוד ובעיצוב שמורות לבעליהן; המשתמש נותר הבעלים של הנתונים שהוא מזין | Intellectual property rights in the service, the code and the design are reserved to their owners; the user remains the owner of the data they enter | |
| 6.1 הגבלת אחריות | השירות ניתן כפי שהוא; היקף האחריות, החריגים והסעדים יוגדרו כאן בכפוף להוראות הדין שאינן ניתנות להתניה | The service is provided as is; the scope of liability, exclusions and remedies will be defined here, subject to mandatory provisions of law | היקף האחריות, החריגים והסעדים. הם עוד לא נכתבו. |
| 7.1 סיום ההתקשרות | כל צד רשאי לסיים את ההתקשרות בהתאם לתנאים שיפורטו כאן; עם הסיום יחולו הוראות שמירת המידע והמחיקה הרלוונטיות | Either party may terminate the engagement in accordance with the terms to be set out here; upon termination the relevant data retention and deletion provisions will apply | התנאים לסיום ההתקשרות. הם עוד לא נכתבו. |
| 8.1 דין חל וסמכות שיפוט | על תנאים אלה יחול הדין הישראלי, וסמכות השיפוט תיקבע כאן בכפוף לבדיקה משפטית | These terms are governed by Israeli law, and jurisdiction will be determined here subject to legal review | סמכות השיפוט. היא עוד לא נקבעה. |
| 9.1 שינויים בתנאים | אנו רשאים לעדכן תנאים אלה מעת לעת; המשך השימוש לאחר עדכון מהווה הסכמה לנוסח המעודכן, בכפוף לדין | We may update these terms from time to time; continued use after an update constitutes acceptance of the updated version, subject to law | |

### מדיניות עוגיות (`/cookies`)

| מקום | בעברית | באנגלית | מה לבדוק |
|---|---|---|---|
| פתיח | אילו עוגיות ונתונים אנו שומרים בדפדפן שלכם, לאיזו מטרה ולכמה זמן. | Which cookies and data we store in your browser, for what purpose and for how long. | |
| 1.1 מהן עוגיות | עוגיות הן קבצים קטנים שהדפדפן שומר ושולח לאתר. בנוסף, האפליקציה שומרת נתונים במכשיר עצמו (localStorage, sessionStorage ו-IndexedDB) כדי שהעבודה לא תאבד | Cookies are small files your browser stores and sends to the website. In addition, the app keeps some data on the device itself (localStorage, sessionStorage and IndexedDB) so that work is not lost | |
| 2.1 העוגיות שבשימוש | כל העוגיות שלנו הן עוגיות צד ראשון. אין כרגע עוגיות אנליטיקה או פרסום; אם יתווספו, הן יופעלו רק אחרי הסכמה בבאנר | All our cookies are first-party. There are currently no analytics or advertising cookies; if any are added, they will run only after consent in the banner | הפסקה מזכירה את החלון, שכרגע לא מוצג: ראו שאלה 3. בטבלה שמתחתיה המשך של עוגיית הכניסה לא מדויק: ראו תיקון 1. |
| 3.1 נתונים שנשמרים במכשיר | הנתונים האלה נשארים במכשיר ואינם נשלחים אלינו, עד שאתם שולחים אותם בפעולה במערכת | This data stays on the device and is not sent to us until you send it through an action in the system | הטבלה שמתחתיה לא מלאה: ראו תיקון 2. |
| 4.1 ניהול ההסכמה | בבאנר ההסכמה אפשר לקבל או לדחות עוגיות לא-חיוניות, ולשנות את הבחירה בכל עת על ידי מחיקת עוגיית ההסכמה בדפדפן | In the consent banner you can accept or decline non-essential cookies, and change your choice at any time by deleting the consent cookie in your browser | הפסקה מתארת את החלון, שכרגע לא מוצג: ראו שאלה 3. |
| 4.2 ניהול ההסכמה | חסימת עוגיות חיוניות או ניקוי נתוני הדפדפן ינתקו אתכם מהחשבון, ועלולים למחוק תמונות או טיוטות שעדיין לא עלו | Blocking essential cookies or clearing browser data will sign you out, and may delete photos or drafts that have not uploaded yet | |
