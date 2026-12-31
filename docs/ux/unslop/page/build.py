"""Write the owner's private before/after page from the texts below and the pictures that pictures.py made.

Usage, from the repository root:  python3 docs/ux/unslop/page/build.py <folder>
The result is <folder>/index.html with img/ and fonts/ beside it.
"""
import datetime, html, json, os, shutil, sys, zoneinfo
OUT, HERE = sys.argv[1], os.path.dirname(os.path.abspath(__file__))
Z = json.load(open(os.path.join(OUT, 'shots.json')))
GH = 'https://github.com/digitalefficiency/restomatch'
e = lambda t: html.escape(t, quote=False)
q = lambda t: html.escape(t, quote=True)
NOW = datetime.datetime.now(zoneinfo.ZoneInfo('Asia/Jerusalem')).strftime('%d.%m.%Y, %H:%M')

# number: (short name, section that shows it or None, state in words)
ITEMS = {1: ('הדמו ייראה כמו המוצר', 'demo', 'חוץ מעמוד האישורים'), 2: ('המסך הראשון של דף הבית, בלי קישוטים', 'site', ''),
 3: ('כותרות פשוטות במקום תוויות וסיסמאות', 'site', ''), 4: ('שם אחד לכל כפתור', 'site', ''),
 5: ('צילומים של המוצר במקום ציורים', 'site', 'חסרים צילומים וסרטונים'), 6: ('עמוד המחירים בלי חזרות', 'site', ''),
 7: ('מילים רגילות במקום מילים טכניות', 'site', ''), 8: ('בלי חלון עוגיות', 'cookies', ''),
 9: ('אזהרת טיוטה אחת בעמודים המשפטיים', 'cookies', ''), 10: ('המיילים ייראו כמו המוצר', 'mail', ''),
 11: ('מסך הדליפה: קודם המספר', 'leak', ''), 12: ('רשימת ההזמנות: קודם ההזמנות', 'orders', ''),
 13: ('עמוד ההזמנה: תשובת הספק למעלה', 'orders', ''), 14: ('עמוד הספק: כל סכום פעם אחת, ועם שם', None, 'בבנייה'),
 15: ('הדוח החודשי בלי פס אדום ובלי סכומים צבועים', 'leak', ''), 16: ('כותרת העמוד כמו השם בתפריט', 'finish', ''),
 17: ('בלי קווים, פסים ואריחים מהעיצוב הקודם', 'finish', ''), 18: ('תגיות וכפתורים רק במקום שצריך', None, 'בבנייה'),
 19: ('האוטומציות ברשימה אחת', 'mail', ''), 20: ('קבלת סחורה בטלפון: לכל לשונית תוכן משלה', 'field', ''),
 21: ('אזור החשבוניות החדש: שלושה תיקונים לפני שהוא נכנס', None, 'אחרון'), 22: ('תאריכים, סכומים ומילים כתובים בדרך אחת', None, 'אחרון'),
 23: ('"שאלו את RestoMatch" בטלפון: שלוש שאלות במקום עשר', 'field', ''), 24: ('לשונית ריקה אומרת מה ריק', 'orders', '')}

# seen while building, not in the report, not built: (what, one or two plain sentences)
FOUND = [
 ('מעבר בין סניפים לפעמים לא נתפס', 'כשמחליפים סניף מיד אחרי שהעמוד נפתח, לפעמים נשארים בסניף הקודם. בגרסה של היום זה קרה פעם אחת מתוך 46. התיקון הוא בקוד הכניסה למערכת.'),
 ('בדיקת הדפדפן ב-GitHub ירוקה גם כשבדיקות נכשלות', '61 בדיקות נכשלות כבר בגרסה של היום, והסימן נשאר ירוק. צריך להחליט מתי כישלון עוצר מיזוג.'),
 ('המחיר שספק מציע פתוח גם לתפקיד "קבלת סחורה"', 'אף מסך לא מציג אותו לתפקיד הזה, אבל פנייה ישירה לשרת מחזירה אותו.'),
 ('הזמנה שהספק שינה נשארת ב"דורש טיפול" גם אחרי שטיפלתם בה', 'היא יורדת משם רק כשהסחורה מגיעה או כשההזמנה מתבטלת. אפשר להוסיף כפתור "טופל".'),
 ('הזמנה שלא נשלחה לא נספרת ב"דורש טיפול"', 'כשההודעה לספק נכשלת, ההזמנה מסומנת ברשימה בתגית "לא נשלחה", אבל לא נכנסת ללשונית.'),
 ('בטלפון, הלשוניות של "עלות מנה" עולות זו על זו', 'תיקון קטן, בקובץ אחד.'),
 ('"מה מאחורי מספר הדליפה": כפתור ירוק מלא בכל חשבונית', 'הכלל שקבעתם הוא כפתור מלא אחד במסך.'),
 ('בתחתית הדוח החודשי ב-PDF כתוב "מוקד הבקרה של הכסף"', 'זו סיסמה, לא מידע.'),
 ('שלושה מסכים ריקים נגמרים באימוג׳י', 'בסקירת הרשת, במתכונים ובשמות המוצרים.'),
 ('בדמו, חלונות החשבונית לא מוכרזים לקורא מסך', 'לחיצה אחת על Esc סוגרת שני חלונות יחד.'),
 ('באנגלית נשארו תוויות באותיות גדולות ומרווחות', 'ב-34 מקומות. בעברית לא רואים את זה.')]

# every picture carries its own explanation: (key, title, devices, lines)
PARTS = [
 dict(id='leak', nav='דליפה', t='הדליפה והדוח החודשי', n='סעיפים 11 ו-15', pr=410, dir='claude/unslop-04-leaks-report', no='04', s=[
  ('leak', 'מסך הדליפה', 'dp', ['המסך נפתח במספר עצמו: כרטיס אחד במקום ארבעה, ושורת פקדים אחת במקום 18 כפתורים ושדות.',
    'ליד כל ספק כתוב בשקלים בכמה הדליפה עלתה או ירדה.', 'נקודה אדומה ליד הכותרת במקום פס אדום.']),
  ('monthly', 'הדוח החודשי', 'd', ['"דליפה בדצמבר" במקום "המספר". שורת העלייה בצבע הטקסט, ורק החץ אדום.',
    'ירוק נשאר לכסף שחזר או נתפס לפני התשלום. כסף שרק ביקשתם מהספק כתוב בצבע הטקסט.', 'המספרים עצמם לא השתנו.']),
  ('proof', 'הלשונית "הוכחה"', 'd', ['"5 החשבוניות עם הפער הגדול ביותר" במקום "5 הממצאים הגדולים".', '"לא נספר עדיין" במקום "לא נספר — ממתין בשקט".'])]),
 dict(id='orders', nav='הזמנות', t='הזמנות', n='סעיפים 12, 13 ו-24', pr=414, dir='claude/unslop-05-orders', no='05', s=[
  ('orders', 'רשימת ההזמנות', 'dp', ['12 הזמנות על מסך מחשב במקום 7, ושלוש בטלפון במקום אחת.',
    'שורה אחת של לשוניות עם מספרים. שאר הסינונים נמצאים בכפתור "סינון".',
    'תגית כתומה רק לחריג: הזמנה שלא נשלחה, איחור או שינוי של הספק.', '"דורש טיפול" סופר עכשיו גם הזמנות שהספק שינה.']),
  ('order', 'הזמנה שהספק שינה', 'dp', ['מה שהספק שינה עבר מתחתית העמוד אל מתחת לכותרת, משפט אחד לכל שינוי.',
    'מספר ההזמנה, התאריכים ומצב המשלוח כתובים פעם אחת.']),
  ('drafts', 'הלשונית "טיוטות" כשהיא ריקה', 'dp', ['"אין טיוטות" במקום "אין הזמנות", כי הזמנות דווקא יש.', 'בלי כפתור "הזמנה חדשה" שני. הראשון נשאר למעלה.'])]),
 dict(id='finish', nav='כותרות וקווים', t='אותה כותרת ואותו כרטיס בכל המסכים', n='סעיפים 16 ו-17', pr=416, dir='claude/unslop-07-shared-finish', no='07', s=[
  ('chain', 'סקירת רשת', 'dp', ['הכותרת היא השם שבתפריט, "סקירת רשת", ובאותו גודל כמו בשאר המסכים.',
    'בלי הפס האדום, הקו הירוק והריבועים הצבעוניים סביב האייקונים.', 'סכומים בצבע הטקסט. נקודה אדומה מסמנת מה דולף.']),
  ('food', 'עלות מנה', 'd', ['"2 מנות מעל העלות הרצויה": נקודה אדומה ליד המילים, והמספר בצבע הטקסט.']),
  ('error', 'עמוד שגיאה', 'dp', ['אותו כרטיס פשוט, בלי קו אדום ובלי ריבוע ורוד.']),
  ('signin', 'כניסה עם סיסמה שגויה, בטלפון', 'p', ['ההודעה נשארת אדומה, בלי פס בצד.'])]),
 dict(id='field', nav='קבלת סחורה', t='קבלת סחורה ושאלות, בטלפון', n='סעיפים 20 ו-23', pr=None, dir='claude/unslop-08-receiving-ask', no='08',
  note='בראש התמונות עוד כתוב "מקבל סחורה". אחרי שהחבילות יחוברו יהיה כתוב שם "קבלת סחורה".', s=[
  ('today', 'הלשונית "היום"', 'p', ['רק מה שעוד צריך לקבל. מה שכבר התקבל עבר ללשונית "קבלות".', 'הנקודה שמסמנת משלוחים שמחכים עברה ל"היום".',
    'בתמונה רואים את החלק התחתון של המסך.']),
  ('receipts', 'הלשונית "קבלות"', 'p', ['רק מה שכבר התקבל היום. קודם הופיעה כאן אותה רשימה כמו ב"היום".', 'לחיצה על שורה פותחת את הקבלה שנסגרה.',
    'אצל הבעלים והניהול אין שינוי.']),
  ('offline', '"היום" כשאין אינטרנט', 'p', ['הרשימה נשמרת בטלפון ונפתחת גם בלי חיבור. קודם הופיע כאן רק מסך "אין חיבור".']),
  ('ask', '"שאלו את RestoMatch"', 'p', ['שלוש שאלות במקום עשר. השאר נפתחות ב"עוד שאלות".', 'שדה השאלה נשאר בתחתית המסך גם כשגוללים.'])]),
 dict(id='mail', nav='מיילים ואוטומציות', t='מיילים, אוטומציות ושמות התפקידים', n='סעיפים 10 ו-19', pr=408, dir='claude/unslop-03-mail-automations', no='03', s=[
  ('mail-gap', 'מייל: דרושה החלטה על חשבונית', 'm', ['אותה מסגרת בכל המיילים: כפתור ירוק, סכומים בצבע הטקסט, בלי תיבה ורודה ובלי פס.', 'מי מקבל כל מייל ומתי לא השתנה.']),
  ('mail-daily', 'מייל: סיכום יומי', 'm', ['"סיכום יומי" הוא השם היחיד: בנושא, במייל ובהגדרות.']),
  ('auto', 'אוטומציות, בטלפון', 'p', ['רשימה אחת במקום 20 כרטיסים: משפט אחד על כל אוטומציה, ומתי ולמי היא נשלחת.',
    'התפקידים נקראים לפי תחום: ניהול, הנהלת חשבונות, קבלת סחורה ומטבח.'])]),
 dict(id='demo', nav='הדמו', t='הדמו', n='סעיף 1', pr=409, dir='claude/unslop-02-demo', no='02', s=[
  ('demo-home', 'מסך הבית של הדמו', 'dp', ['אותו מסך בית כמו במוצר, עם אותן מילים.', 'מפת החום והעדכונים בזמן אמת ירדו.', 'מספרים שלא התאימו בין מסכי הדמו תוקנו.']),
  ('demo-index', 'עמוד הפתיחה', 'dp', ['ארבעה מסכים, בשמות שלהם במוצר. "מעקב אספקות" ירד עד שיהיה מסך כזה.', 'בלי מספור ובלי תוויות מעל הכותרות.']),
  ('demo-invoices', 'חשבוניות', 'dp', ['רשימה אחת במקום כרטיסים, וסכומים בצבע הטקסט.', 'עמוד האישורים של הדמו עוד לא עודכן. זה ייעשה אחרי שאזור החשבוניות החדש ייכנס.'])]),
 dict(id='site', nav='האתר', t='האתר', n='סעיפים 2 עד 7', pr=407, dir='claude/unslop-01-site', no='01', s=[
  ('site-home', 'דף הבית', 'dp', ['בלי רשת, הילה ותגית, והכותרת כולה בצבע אחד.', 'כפתור מלא אחד על המסך, ושם אחד לכל כפתור בכל העמודים.',
    'לכל חלק כותרת אחת שאומרת במה מדובר: "איך זה עובד" במקום "שלושה צעדים. אפס הקלדות."',
    'עוד חסרים ארבעה צילומים של המוצר וסרטונים חדשים. הם ייעשו אחרי שאזור החשבוניות החדש ייכנס, וכל סרטון יחכה לאישור שלכם.']),
  ('site-pricing', 'מחירים', 'dp', ['מה שיש בכל המסלולים כתוב פעם אחת, מעל הכרטיסים. בטלפון הוא כתוב בכל כרטיס.', '"+ מע״מ" בשורת המחיר, וכל הכפתורים באותו גובה.', 'מילים רגילות: "חיבור לספקים" במקום "אינטגרציות לספקים".']),
  ('site-product', 'יכולות', 'dp', ['"ארבע דוגמאות לפערים בחשבוניות" במקום "הדליפה לא צועקת. היא מסתתרת בניירת."', 'סכומים בצבע הטקסט במקום באדום.']),
  ('site-about', 'אודות', 'dp', ['שלושת הכרטיסים הכלליים ירדו, ובמקומם הזמנה אחת לבדיקה.'])]),
 dict(id='cookies', nav='עוגיות', t='עוגיות ועמודים משפטיים', n='סעיפים 8 ו-9', pr=415, dir='claude/unslop-10-legal', no='10',
  note='החלק הזה נשאר בבקשת מיזוג נפרדת, ומחכה לאישור משפטי. בתמונות שלו שאר האתר עוד בעיצוב הקודם.', s=[
  ('cookie', 'דף הבית בביקור ראשון', 'dp', ['בלי חלון עוגיות, כל עוד האתר שומר רק עוגיות חיוניות והעדפות תצוגה.', '"הגדרות עוגיות" בתחתית העמוד נשאר.']),
  ('privacy', 'מדיניות פרטיות', 'dp', ['אזהרת טיוטה אחת בראש כל עמוד משפטי, במקום תגית ליד כל משפט.', 'הנוסח המשפטי לא השתנה.']),
  ('login', 'כניסה, בטלפון', 'p', ['בלי פס העוגיות מעל הכניסה.'])]),
]
SIDE, DEV = {'b': 'לפני', 'a': 'אחרי'}, {'d': 'מחשב', 'p': 'טלפון', 'm': 'מייל'}
eager = True

def shot(key, title, dev, side):
    global eager
    z = Z[f'{key}-{dev}']['ba'.index(side)]
    f = f'{key}-{dev}-{side}'
    lazy = '' if eager else ' loading="lazy"'
    # a page that ends before the frame does keeps its own shape, or the frame would cut its sides
    tall = max(x['h'] / x['w'] for x in Z[f'{key}-{dev}'])
    frame = {'d': 5 / 8, 'p': 844 / 390, 'm': 0}[dev]
    css = [f'aspect-ratio:{1 / tall:.4f}'] if tall < frame else []
    if z['h'] / z['w'] < min(tall, frame) - .01: css.append('object-fit:contain')   # the shorter one of a pair keeps its width
    if css: lazy += f' style="{";".join(css)}"'
    return (f'<div class="shot" data-d="{dev}" data-s="{side}"><b>{SIDE[side]}</b><button type="button" data-big '
            f'aria-label="הגדלה: {q(title)}, {SIDE[side]}"><img src="img/{f}.webp" width="{z["w"]}" height="{z["h"]}" alt="{q(title)}, {DEV[dev]}, {SIDE[side]}"{lazy}></button></div>')

def seg(name, opts, on, label):
    return (f'<div class="seg {name}" role="group" aria-label="{label}">' +
            ''.join(f'<button type="button" data-{name}-to="{k}" aria-pressed="{"true" if k == on else "false"}">{t}</button>' for k, t in opts) + '</div>')

WHICH = seg('side', [('b', 'לפני'), ('a', 'אחרי')], 'a', 'איזו גרסה לראות')

def figure(key, title, devs, lines):
    global eager
    body = ''.join(shot(key, title, d, s) for d in devs for s in 'ba')
    eager = False
    return (f'<figure data-has="{devs}" data-dev="{devs[0]}" data-side="a"><div class="head"><h3>{e(title)}</h3>{WHICH}'
            + (seg('dev', [('d', 'מחשב'), ('p', 'טלפון')], 'd', 'איזה מסך לראות') if devs == 'dp' else '')
            + f'</div><div class="stage">{body}</div><figcaption><ul>' + ''.join(f'<li>{e(x)}</li>' for x in lines) + '</ul></figcaption></figure>')

def part(p):
    pics = f'{GH}/tree/{p["dir"]}/apps/web/e2e/__screenshots__/UNSLOP-{p["no"]}'
    links = f'<a href="{pics}">כל התמונות, גם באנגלית</a>' + (f'<a href="{GH}/pull/{p["pr"]}">בקשת המיזוג, #{p["pr"]}</a>' if p['pr'] else '')
    note = f'<p class="note">{e(p["note"])}</p>' if p.get('note') else ''
    return (f'<section id="{p["id"]}" aria-labelledby="{p["id"]}-t"><div class="title"><h2 id="{p["id"]}-t">{e(p["t"])}</h2><p>{p["n"]}</p><p class="links">{links}</p></div>{note}'
            + ''.join(figure(*s) for s in p['s']) + '</section>')

def row(n):
    name, sec, state = ITEMS[n]
    go = f'<a href="#{sec}" aria-label="לתמונות של סעיף {n}">לתמונות</a>' if sec else f'<span class="wait">{state}</span>'
    return f'<li><b>{n}</b><span>{e(name)}{f"<small>{state}</small>" if sec and state else ""}</span>{go}</li>'

ready = sum(1 for v in ITEMS.values() if v[1])
CSS, JS = (open(os.path.join(HERE, f), encoding='utf-8').read() for f in ('style.css', 'script.js'))
page = f'''<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<title>RestoMatch לפני ואחרי</title>
<meta name="claude:search" content="עמוד תמונות שמראה מסכים של RestoMatch לפני ואחרי השינויים בעיצוב ובניסוח. לכל מסך יש זוג תמונות והסבר קצר על מה השתנה. אפשר לעבור בין מחשב לטלפון, ללחוץ על תמונה כדי להגדיל, ולעבור בין לפני לאחרי באותו מקום. בתחתית יש רשימה של 24 הסעיפים ומצב כל אחד. רקע בהיר. נקרא גם גלריית לפני ואחרי או סקירת עיצוב.">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
{CSS}</style>
</head>
<body>
<header class="wrap">
<h1>לפני ואחרי</h1>
<div><p>השינויים שאישרתם במראה ובמילים של RestoMatch. בכל זוג רואים אותו מסך, עם אותם נתוני דוגמה. שום דבר מזה עוד לא באתר או במוצר.</p>
<p class="soft">{ready} מתוך 24 הסעיפים כבר כאן. עודכן ב-{NOW}.</p></div>
</header>
<nav aria-label="חלקי העמוד"><div class="wrap">{''.join(f'<a href="#{p["id"]}">{p["nav"]}</a>' for p in PARTS)}<a href="#all">כל 24 הסעיפים</a><a href="#found">נמצא בדרך</a></div></nav>
<main class="wrap">
{chr(10).join(part(p) for p in PARTS)}
<section id="all" aria-labelledby="all-t"><div class="title"><h2 id="all-t">כל 24 הסעיפים</h2></div>
<p class="note">מה שעוד בבנייה ייכנס לעמוד הזה כשיהיה מוכן. סעיפים 21 ו-22 נעשים אחרונים, כי הם עוברים על כל המסכים. שם הכול גם מתחבר לבקשת מיזוג אחת, חוץ מהעוגיות והעמודים המשפטיים.</p>
<ol>{''.join(row(n) for n in sorted(ITEMS))}</ol></section>
<section id="found" aria-labelledby="found-t"><div class="title"><h2 id="found-t">נמצא בדרך</h2></div>
<p class="note">הדברים האלה לא היו בדוח, ולכן לא נבנו. אפשר לאשר כל אחד מהם בנפרד.</p>
<ul class="found">{''.join(f'<li><b>{e(a)}</b>{e(b)}</li>' for a, b in FOUND)}</ul></section>
</main>
<dialog id="big" aria-labelledby="bigt"><div class="bar"><h2 id="bigt"></h2>{WHICH}<button type="button" id="close">סגירה</button></div><div class="pan" tabindex="0"><img id="bigi" alt=""></div></dialog>
<script>
{JS}</script>
</body>
</html>
'''
open(os.path.join(OUT, 'index.html'), 'w', encoding='utf-8').write(page)
os.makedirs(os.path.join(OUT, 'fonts'), exist_ok=True)
for f in ('hebrew', 'latin'):
    shutil.copy(os.path.join(HERE, f'../../../../apps/web/public/fonts/google-sans/google-sans-{f}-wght-normal.woff2'), os.path.join(OUT, 'fonts'))
print(len(page) // 1024, 'KB', NOW, f'{ready} of {len(ITEMS)}')
