# INV-00 · evidence

INV-00 builds no screen. These screenshots show that the four screens of the invoices area look exactly
as they do on `main`: the list, the invoice screen (SH-24121), the approvals desk and the pay run, for
the owner, the manager and the bookkeeper, at 1440 and 390 px, in Hebrew.

- **Where:** the local lab (`docs/ux/wave2/lab.sh INV-00`, port 3494), a production build (`next build`
  then `next start`), database `rm_inv_00` seeded at DEMO_TODAY 2026-10-25 by `lab.sh INV-00 --reseed`
  on 06.12.2026 (no seed script changed on `main` since), every feature flag on. The lab server runs on
  the real clock, so October is `?month=-2` on 06.12.2026.
- **before/** · 06.12.2026, built from `main` at `45d8ad18` (a detached worktree of `origin/main`), with
  the desk of pull request 347 and the typeface of 351.
- **after/** · 06.12.2026, built from this branch at `33f3b979` (`main` at `45d8ad18` merged, the
  package, and the fixture lines of seam S11); the same database, the same invoice ids, the same stored
  sign-ins.
- **How each shot is taken.** Each role signed in once in a warm-up pass before either set, so no shot
  carries a sign-in click. The browser asks for reduced motion. Before each shot the page has loaded,
  the network is idle, the fonts are ready, two animation frames have passed, and 2.5 s more; the
  pointer is never moved. Without that wait, two runs of one build differed in 9 of 24 shots: DS3's
  shell settles the side menu after the page hydrates.
- `report.json` in each folder: per shot the HTTP status (all 200) and the horizontal overflow (all 0).

**Comparison.** Each side was taken twice.

- The two before runs are byte-identical (24 of 24).
- The two after runs differ from each other in two shots, which is noise within one build: 31 pixels of
  the side menu's pay-run icon on the manager's desk (by 2 of 255), and 43 anti-aliased corner pixels on
  the bookkeeper's list (by 1 of 255).
- `after/` is the first after run. Against before, 21 of the 24 pairs are byte-identical, and three
  differ:
  - `list-bookkeeper-he-1440.png`: the 43 corner pixels above, by 1 of 255; the second after run
    matches before byte for byte there.
  - `list-manager-he-1440.png` and `list-owner-he-1440.png`: the same 7 anti-aliased pixels at the
    rounded corner of the table's card, by 1 of 255, in both after runs.

So every shot but two has an after run identical to before, and those two differ in 7 corner pixels by
one colour level. The pair on `main` at `a33d3074` (commit `1705b43c`) showed the same kind of corner
pixels.

No screen code changed: under `apps/web/app` and `apps/web/lib/components` the branch changes only the
four desk test files of seam S11 (fixture fields), and
`git diff origin/main...HEAD -- apps/web/app apps/web/lib/components ':(exclude)**/__tests__/**'` is
empty.

`lab-calls.md` has every new read called on the same database as each of the five roles.
