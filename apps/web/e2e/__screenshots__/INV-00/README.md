# INV-00 · evidence

INV-00 builds no screen. These screenshots show that the four screens of the invoices area look exactly
as they do on `main`: the list, the invoice screen (SH-24121), the approvals desk and the pay run, for
the owner, the manager and the bookkeeper, at 1440 and 390 px, in Hebrew.

- **Where:** the local lab (`docs/ux/wave2/lab.sh INV-00`, port 3494), a production build (`next build`
  then `next start`), database `rm_inv_00` seeded at DEMO_TODAY 2026-10-25 by `lab.sh INV-00 --reseed`
  on 06.12.2026 (no seed script changed on `main` since), every feature flag on. The lab server runs on
  the real clock, so October is `?month=-2` on 06.12.2026.
- **before/** · 06.12.2026, built from `main` at `a33d3074` (a detached worktree of `origin/main`).
- **after/** · 06.12.2026, built from this branch at `ebc7977c` (`main` at `a33d3074` merged, and the
  package); the same database, the same invoice ids, the same stored sign-ins.
- **How each shot is taken.** Each role signed in once in a warm-up pass before either set, so no shot
  carries a sign-in click. The browser asks for reduced motion. Before each shot the page has loaded,
  the network is idle, the fonts are ready, two animation frames have passed, and 2.5 s more; the
  pointer is never moved. Without that wait, two runs of one build differed in 9 of 24 shots: DS3's
  shell settles the side menu after the page hydrates.
- `report.json` in each folder: per shot the HTTP status (all 200) and the horizontal overflow (all 0).

**Comparison.** Each side was taken twice, and the two runs of each side are byte-identical to each other
(24 of 24). Before against after, 22 of the 24 pairs are byte-identical. The other two differ only in
anti-aliased pixels at rounded corners (the export button and the table's card), each by one level of one
colour channel (the largest difference is 1 of 255):

- `list-bookkeeper-he-1440.png`: 25 pixels.
- `list-owner-he-1440.png`: 7 pixels.

The shapes are the same, only rasterised a hair apart. Two runs of the `main` build alone, taken without
the wait, differed in exactly the same 25 pixels of `list-bookkeeper-he-1440.png`.

`git diff origin/main...HEAD -- apps/web/app apps/web/lib/components` is empty: no screen code changed.

`lab-calls.md` has every new read called on the same database as each of the five roles.
