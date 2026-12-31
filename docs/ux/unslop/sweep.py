#!/usr/bin/env python3
"""The last sweep of item 22 (UNSLOP-09): Hebrew texts that still use a retired word, address one person, count one
thing in the plural, or write a date in another form.

    python3 -I docs/ux/unslop/sweep.py <root of a checkout> [words] [person] [one] [dates]

Without names it runs all four. A hit is a place to look, not proof. Comments, tests, the lab, the legal texts and
what stays on purpose (see STAYS) are left out. It reads files and writes nothing.
"""
import pathlib
import re
import signal
import sys

L = '\u05d0-\u05ea'


def word(*forms: str) -> re.Pattern[str]:
    return re.compile(rf"(?<![{L}])(?:{'|'.join(forms)})(?![{L}])")


WORDS = [
    ('פענוח', re.compile(rf'פענ[{L}]+|מפענח[{L}]*|לפענח')),
    ('OCR', re.compile(r'\bOCR\b')),
    ('הצלבה', re.compile(rf'הצלב[{L}]+|מוצלב[{L}]*|להצליב')),
    ('הפרש', word(rf'[הובלמש]{{0,3}}הפרש[{L}]*')),
    ('ממצא', word(rf'[הובלמש]{{0,2}}ממצא[{L}]*')),
    ('מחיר חציוני', re.compile(rf'חציו[{L}]+')),
    ('הכל', word('[ושב]?הכל')),
    ('role', re.compile(rf'מנהל/ת|חשב/ת|(?<![{L}])(?:החשב|[הל]?שף|[הול]?מקבלי? ה?סחורה)(?![{L}])')),
]
PERSON = [
    ('you', word('שלך', 'לך', 'אליך', 'אותך', 'ממך', 'איתך', 'אתה', 'עליך', 'בשבילך', 'עבורך', 'עצמך')),
    ('you did', word(*[f'ש?{v}' for v in (
        'בחרת', 'אישרת', 'סימנת', 'ביקשת', 'שלחת', 'קיבלת', 'שילמת', 'ספרת', 'כתבת', 'פתחת', 'עשית', 'ראית', 'שמרת',
        'החלטת', 'צילמת', 'הזנת', 'שינית', 'מחקת', 'דחית')])),
    ('do', word('בחר', 'פתח', 'לחץ', 'עצור', 'הזן', 'הקלד', 'סמן', 'צלם', 'סרוק', 'בדוק', 'חזור', 'הוסף', 'מחק', 'ערוך',
                'נסה', 'אשר', 'דחה', 'ראה', 'הגדר', 'הורד', 'סנן', 'בטל', 'העתק', 'הדפס', 'ספור', 'קבל', 'צפה')),
    ('you will', word('תוכל', 'תרצה', 'תצטרך', 'תבחר', 'תשלם', 'תקבל', 'תאשר', 'תמצא')),
    ('one man speaks', word('אני מאשר', 'אני רוצה', 'אני צריך', 'אני מבין', 'אני יודע')),
]
# "{count} חשבוניות" prints "1 חשבוניות". A plural ({count, plural, one {…} other {…}}) does not match.
ONE = [('one', re.compile(rf'\{{(?!name|supplier|product|month|unit|date|amount|percent|pct|from|to|min|max|threshold)'
                          rf'\w+\}} [{L}]{{2,}}(?:ים|ות)(?![{L}])'))]
DATES = [
    ('date style', re.compile(r'dateStyle|toLocaleDateString\(|toLocaleString\(')),
    ('short date', re.compile(r"\bmonth: *'numeric'|\bday: *'numeric', *month: *'short'")),
    ('no options', re.compile(r'formatDate\((?:[^(),]|\([^()]*\))+, *(?:locale|loc|l|props\.locale)\)')),
]
STAYS = re.compile('|'.join([
    r'__tests__|\.test\.|\.spec\.|node_modules|/lab/|/legal\.|overlays/',
    r'lib/i18n/glossary\.ts',              # the list of retired words itself
    r'api/src/approvals/engine\.ts',       # immutable; its rule names are translated on screen by id
    r'api/src/ask/(grounding|offline|opsOffline)\.ts|api/src/agent/(index|router)\.ts',  # words that people type
    r'notifications/send/waTemplates\.ts',  # the wording that Meta approves
]))


def texts(path: pathlib.Path):
    """(line number, line without its comment), for every line outside a block comment."""
    block = False
    for n, line in enumerate(path.read_text(encoding='utf-8').split('\n'), 1):
        t = line.strip()
        if block:
            block = '*/' not in t
        elif t.startswith(('/*', '{/*')):
            block = '*/' not in t
        elif not t.startswith(('//', '*')):
            yield n, re.sub(r'(?<!:)//.*$', '', line)


def main() -> None:
    signal.signal(signal.SIGPIPE, signal.SIG_DFL)  # quiet when piped into head
    root = pathlib.Path(sys.argv[1])
    asked = sys.argv[2:] or ['words', 'person', 'one', 'dates']
    checks = {'words': WORDS, 'person': PERSON, 'one': ONE, 'dates': DATES}
    files = [f for d in ('apps/web/app', 'apps/web/lib', 'packages/api/src', 'apps/worker/src')
             for f in sorted((root / d).rglob('*.ts*')) if not STAYS.search(str(f.relative_to(root)))]
    for kind in asked:
        hits = []
        for f in files:
            where = str(f.relative_to(root))
            if kind == 'one' and not ('i18n/messages' in where and '/en' not in where):
                continue
            for n, line in texts(f):
                if kind != 'dates' and not re.search(f'[{L}]', line):
                    continue
                hit = next((name for name, p in checks[kind] if p.search(line)), None)
                if hit:
                    hits.append(f"{where.replace('apps/web/lib/i18n/messages/', 'messages/')}:{n}  [{hit}]  {line.strip()[:150]}")
        print(f'== {kind}: {len(hits)}', *hits, '', sep='\n')


if __name__ == '__main__':
    main()
