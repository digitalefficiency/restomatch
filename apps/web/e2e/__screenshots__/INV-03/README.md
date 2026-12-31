# INV-03 · the pay run — before and after

Both sets are production builds (`next build && next start`) served by the lab (`docs/ux/wave2/lab.sh`) on the
seeded demo restaurant "כפר הזיתים" (`DEMO_TODAY` 25.10.2026; the server runs on the real clock, so every due
date reads "באיחור" and the waits are 46–52 days, where the reference, drawn on the demo day, reads 4–10).
Screens are taken at the full height of the page (the viewport grown to the document), one file per role,
width and language.

| Set | Build | Taken |
| --- | --- | --- |
| `before/` | main's pay run: `195a2535` (main `45d8ad18` with INV-00 `6a2a2322` merged; the pay-run files are main's) | 06.12.2026, about 12:17 UTC |
| `after/` | this branch at `a61537c3` (main `25424f0a` and INV-00 `e665cbd8` merged; the lab re-created, migrated and reseeded at `f5b97f26`, rebuilt at `a61537c3`) | 31.12.2026, about 07:03 UTC |

Files: `payrun-<owner|manager|bookkeeper>-he-<1440|390>.png`, the owner in English at both widths
(`payrun-owner-en-*.png`), the owner at 1280 and 1024 (`payrun-owner-he-1280.png`, `-1024.png`), and the
receiver's and the chef's 403 (`payrun-<receiver|chef>-he-1440.png`).

What the after set shows, on the demo's figures (the reference's): "ניתן לשלם" 8 · ₪5,901.02 and "בהשהיה" 7 ·
₪21,115.45, both "כולל מע״מ"; "פערים של ₪296.00 לפני מע״מ מחזיקים חשבוניות של ₪10,148.93 כולל מע״מ."; the
groups ₪3,621.50 + ₪6,527.43 + ₪3,603.32 + ₪7,363.20 = ₪21,115.45; "להחלטה" filled for the owner (own group)
and the manager (own group), secondary on the owner's view of the manager's group, and "לקריאה בלבד" for the
bookkeeper, whose desk table carries "סכום, ₪ כולל מע״מ" once in its head. No horizontal scroll at 1440,
1280, 1024 or 390.

Since the set of 06.12, the head is the reference's: the title, the quiet chip "כל מה שפתוח" (main's month
filter opens from it) and the export; main's back link "אישורים" went (the shell's breadcrumb, the menu and the
phone's bar lead back), so every page is 44 px shorter at a desk and 62–72 px on a phone. The allocation line
wraps before "₪1,123.20", which stays on one line with "מע״מ" / "VAT". The other fixes (a row's link in every
group, the export's credit columns, unknown totals) draw nothing on the demo's figures; the unit tests and
`INV-03.spec.ts` cover them. For the 31.12 set the lab's sign-ins were renewed and its worker heartbeat
refreshed (the lab runs no worker; without it the shell shows its "processing delayed" banner).
