Two small repairs that the owner approved on 02.01.2027, with these words. **Draft: a person decides.** No migration, no protected file, no new library or setting, and no money rule changes.

## What changes

| | Today | After |
|---|---|---|
| Monthly report on a phone, the table "לפי סוג פער" | It asks for at least 420 px and a phone of 390 px has 356 for it, so the column "סכום" stands outside the box, the total with it | It fits whole from 320 px up, in Hebrew and in English. On paper and on a wide screen it is the same as before |
| The title of the owner's home | <div dir="rtl">מה מחכה לך היום</div> | <div dir="rtl">מה מחכה לכם היום</div> |
| The name of the list of what waits: on every home, in the bell and its label for a screen reader, in the search | <div dir="rtl">מחכה לך</div> | <div dir="rtl">מחכה לכם</div> |

English does not change. The demo's home takes its words from the product, so it changes with it. The evening mail already says "מה מחכה לכם לפני מחר".

The table before and after, in both languages: [06-month-table-phone.jpg](https://github.com/digitalefficiency/restomatch/blob/claude/unslop-audit/docs/ux/unslop/img/06-month-table-phone.jpg).

## How it was checked

- **The table:** a new browser test measures it at 320, 360 and 390 px in both languages. Without the repair it fails (at 320 px all five sums stand outside the box), with it it passes. By hand also with all twelve kinds of gap and a total above a million: still whole at 320 px. Only with large text on top of that are 5 to 8 px missing, and there the box scrolls as before.
- **Paper and wide screens:** every cell of the table has the same place and size as with the old minimum, at 1440 px and at two widths of paper.
- **The name:** a unit test holds it in all four places, and the exception that allowed the old words is gone. Looked at in the browser for the owner, management and bookkeeping at 1440, 390 and 320 px, and in the demo: nowhere the old name, everything on one line.
- **The suites**, on `main` with #447 and #450 merged in by hand: type check, lint, the whole web unit suite (5,860 passed, 1 skipped), and 32 browser test files on a finished build (486 passed). Three more tests need a development server, and pass on one: `W1-05.spec.ts:374` and `DS3-08.spec.ts:167`, because a finished build does not let a part of a page fail on purpose, and `W1-04.spec.ts:448`, because a finished build opens the page before the test looks for the progress bar (the same on `main`).

## Left alone, on purpose

- **The table of the suppliers on the same page** is also cut on a phone. Taking its minimum away is not enough: at 390 px it then fits in Hebrew and is 25 px too wide in English, at 320 px it is 69 and 95 px too wide. It needs another form, and that belongs to package 6 of the design round. `reports/monthly/page.tsx` is reserved for that package, which opens only after this request is in.
- Comments in the code still call the list by its old name, so that the open design branches meet no needless conflict. The design documents too: `docs/ux/ds3/CHANGES.md` now says which name holds.

Trial merges with every open design branch, with #444 and with #415: no conflict.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01T7Gh3B1P1pcez94Hke64Gc
