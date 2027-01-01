# DS3-09 · layouts, written before building and updated to what was built

Checked against the references on the base: the approvals desk (queue beside a document), the invoices
list (a row of cards that filters, 44 px rows), the invoice screen (the scan beside the table), the home page
(one large figure, quiet facts).

## מעקב זיכויים · `/dashboard/recovery`
1. Head line: the title, and at its end the letters page (quiet) and one filled button "שלחו ל-9 ספקים".
2. Figure line: "זיכויים פתוחים" as the one large number with its VAT basis, beside it the credit rate and what came back this month.
3. One row of four stage cards (name, count, amount), as on the invoices list. A press filters.
   A sum says "לפני מע״מ" only when every request in it is; with others in it, "לפי בסיס המע״מ של כל בקשה", and every line says its own. "מה קרה" is a quiet link at the end.
4. Only when a supplier is past the answer window: one line with the sum and "הכינו תזכורות".
5. Toolbar, 44 px: period, sort, export. When lines are ticked, the same 44 px hold the count, the sum and the moves.
6. Table, one 44 px row per supplier: tick, name, lines, amount, days waiting, one next action.
7. A row opens in place to its lines (one supplier at a time), each line with its own state, step and menu,
   and under them the button that records a credit that arrived.
8. Beside the table, from 1280 px: the supplier's document (letter, or what was sent and answered, or the credit form).
9. Narrower than that the same document covers the screen; Escape, the close button and Back all close it.
10. "מה קרה" keeps the funnel, the ages, the sums by supplier and the closed lines, on the same page and head.

## מכתבי בקשת זיכוי · `/dashboard/leaks/claims`
1. The way back, the title, and at its end "הדפסת כל המכתבים".
2. One line: suppliers, lines, amount.
3. Gaps that wait for a decision: one quiet line with its link, not a card with a filled button.
4. The letters, one under the other, in the width of a page. The same letter as beside the table.
5. Letters already sent: 44 px rows with the date, the days and the sum.

## סגירת חודש · `/dashboard/close`
1. Head line: the title, the month with its two arrows, and at its end "1 מתוך 7 שלבים סגורים".
2. One card. One 56 px line per step: number, name, state, count, amount in one column, its action.
3. Finished steps fold into one line that says how many; a press shows them.
4. Only the next open step has a filled button; the others are outlined.
5. A press on the step's name opens its sentence under the line. Closed on load.
6. The VAT step opens in place to its list, directly under its own line. The VAT task opens it there (`?open=vat`).
7. At 1440×900 the whole list is in the first view.

## ייצוא להנהלת חשבונות · `/dashboard/exports`
1. The title alone: the panel says what goes in and in which file types.
2. One panel in the order of the work, two columns from 1280 px: period and contents, then file type, button and rows.
3. Period: four quick ranges, two date fields, and beside the heading the range in words: 01.12.2026–31.12.2026.
4. In the file: one line per status with count and amount, and the sum with its VAT.
   The amount under review with suppliers is part of those invoices, so it says "סכום בבירור מול הספק ב-7 חשבוניות".
5. Not in the file: one line per reason with "לתיקון".
6. File type: one list of choices (CSV, the uniform file, and the accounting programs when they are on). What a file is for shows once it is chosen.
7. One filled button, "הורידו קובץ", and under it the file's first five rows.
8. What was downloaded, and what was left out of it, is said under the button.
