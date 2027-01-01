# INV-02 · the invoices list, before and after

| Set | Build | Taken |
|---|---|---|
| `before/` | `main`'s list: this branch at `e665cbd8` (INV-00's reads merged, no screen file changed) | 31.12.2026, 08:06 UTC |
| `after/` | this branch at `5300cc6a`; it holds INV-00 `e665cbd8` and `main` `25424f0a` | 31.12.2026, 22:16 UTC (01.01.2027 in Israel) |
| `round-2/` | this branch at `22c3eb95`, on #398 at `c2a7a164`; its last two pictures at `3cd64935` | 01.01.2027, 02:30 and 03:24 UTC |

Where: the local lab (`docs/ux/wave2/lab.sh INV-02`), a production build (`next build`, `next start`), the demo restaurant seeded at
DEMO_TODAY 2026-10-25, every feature on. The server is on the real clock: the demo's October is `?month=-2` in the first set and
`?month=-3` in the second, and every wait counts to that day ("78 ימים" where the mock-up says "10 ימים"). The lab runs no worker, so
the shell's "העיבוד מתעכב." stands in both sets.

How each picture is taken: reduced motion; the page loaded, the network idle, the fonts ready, two animation frames and 2.5 s more. A
desk picture is the window, a phone picture the whole page (with the sheet open: the window). Two pixels to one. On a whole-page phone
picture the shell's bottom bar stands where it stands on the first screen, over the rows.

Files: `list-<role>-<lang>-<width>[-summary].png`, and `report.json` in each folder, from the same load.

## Status · axe · sideways overflow · console errors

| Picture | Before | After |
|---|---|---|
| `list-owner-he-1440` | 200 · the menu's link · 0 px · 0 | 200 · the menu's link · 0 px · 0 |
| `list-owner-he-390` | 200 · 0 · 0 px · 0 | 200 · 0 · 0 px · 0 |
| `list-manager-he-1440` | 200 · the menu's link · 0 px · 0 | 200 · the menu's link · 0 px · 0 |
| `list-manager-he-390` | 200 · 0 · 0 px · 0 | 200 · 0 · 0 px · 0 |
| `list-bookkeeper-he-1440` | 200 · the menu's link · 0 px · 0 | 200 · the menu's link · 0 px · 0 |
| `list-bookkeeper-he-390` | 200 · 0 · 0 px · 0 | 200 · 0 · 0 px · 0 |
| `list-owner-en-1440` | 200 · 0 · 0 px · 0 | 200 · 0 · 0 px · 0 |
| `list-owner-en-390` | 200 · 0 · 0 px · 0 | 200 · 0 · 0 px · 0 |
| `list-owner-he-1280` | 200 · the menu's link · 0 px · 0 | 200 · the menu's link · 0 px · 0 |
| `list-owner-he-1024` | 200 · 0 · 0 px · 0 | 200 · 0 · 0 px · 0 |
| `list-owner-he-1440-summary` | 200 · the menu's link · 0 px · 0 | 200 · the menu's link · 0 px · 0 |
| `list-owner-he-1024-summary` | 200 · 0 · 0 px · 0 | 200 · 0 · 0 px · 0 |
| `list-owner-he-390-summary` | 200 · 0 · 0 px · 0 | 200 · 0 · 0 px · 0 |
| `list-receiver-he-1440` | 403 · 0 · 0 px · the 403 itself | 403 · 0 · 0 px · the 403 itself |
| `list-chef-he-1440` | 403 · 0 · 0 px · the 403 itself | 403 · 0 · 0 px · the 403 itself |

"The menu's link" is the one axe finding, on every Hebrew desk picture with the side menu open: "תנאים" under the name "תנאי שימוש".
It is on `main` too, and #405 repairs it.

## What the after set shows, on the demo's figures

- **The sentence:** "פערים של 143.50 ₪ לפני מע״מ מחכים לכם, ועוד 152.50 ₪ אצל הניהול." for the owner; "אין פער שמחכה לכם, ופערים של
  296.00 ₪ לפני מע״מ אצל אחרים." for the bookkeeper, with the button "למסך האישורים".
- **The cards:** 3,621.50 + 6,527.43 + 3,603.32 + 5,901.02 + 32,259.83 = 51,913.10 ₪, the month's sum in the last card and in the foot.
- **The rows:** the four open gaps first, the viewer's own before the others; with whom, for how long and why in the row itself.
- **The summary of SH-24121:** 9.5 ק״ג billed, 6.5 received, 3 × 12.90 ₪ = 38.70 ₪ before VAT, and one way on.
- **The bookkeeper's rows** are dense, with ₪ in the heads and not on every line.

## The second round (`round-2/`)

Questions A, C, G and H of the pull request, built as recommended and not answered yet. The `after/` set is the first round's and was not taken again:
its sentences of "none" do not name their month, and its late dates have no word. The first four were taken like the other sets, on a production
build of the same lab. No console error, nothing scrolls sideways; axe was not run on them.

- **`list-owner-alone-he-1440`:** a restaurant with an owner alone. The rules sent five of its six open gaps to the management, which nobody is
  here; all six are the owner's: one sentence, one card "אצלכם", no "אצל הניהול" (G). "באיחור" stands beside the dates that have passed (C).
- **`invoice-owner-alone-he-1440`:** one of the five on its own screen: whose the gap is (G), and the same word beside the date (C).
- **`list-bookkeeper-he-1440`:** the sentence names its month (H).
- **`list-owner-he-390-summary`:** the same word on a phone, in the rows and in the summary (C). Back now closes this summary (A).

Two more, for what was added to the same round. They too are of a production build, but on the browser suite's database: the same demo, seeded
for the real day, so that its gaps are December's and the present month is one day old.

- **`list-new-month-owner-he-1440`:** the first day of a month. No open gap in it, and one quiet line under the sentence leads to December, where
  three gaps wait for the owner. The menu's 389 ₪ counts the management's four as well.
- **`approvals-vat-row-owner-he-1440`:** the approvals queue. The second line of the VAT row wraps, and the invoice's number is whole:
  "המע״מ עצמו," and under it "מחלבות הגליל · GD-24107".
