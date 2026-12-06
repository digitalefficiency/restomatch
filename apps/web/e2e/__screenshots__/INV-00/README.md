# INV-00 · evidence

INV-00 builds no screen. These screenshots show that the four screens of the invoices area look exactly
as they do on `main`: the list, the invoice screen (SH-24121), the approvals desk and the pay run, for
the owner, the manager and the bookkeeper, at 1440 and 390 px, in Hebrew.

- **Where:** the local lab (`docs/ux/wave2/lab.sh INV-00`, port 3494), a production build (`next build`
  then `next start`), database `rm_inv_00` re-created and seeded at DEMO_TODAY 2026-10-25 with the merged
  code (`lab.sh INV-00 --reseed`), every feature flag on. The lab server runs on the real clock, so
  October is `?month=-2` on 06.12.2026.
- **before/** · 06.12.2026, built from `main` at `12464f82` (a detached worktree of `origin/main`).
- **after/** · 06.12.2026, built from this branch at `6aa8297c` (`main` merged, and the package); the same
  database, the same invoice ids, the same stored sign-ins.
- Each role signed in once in a warm-up pass before either set, so no shot carries the pointer of a
  sign-in click (the 28.11 set had one).
- `report.json` in each folder: per shot the HTTP status (all 200) and the horizontal overflow (all 0).

**Comparison:** all 24 pairs are byte-identical.

The first run of the after build differed from before in three shots: `list-manager-he-1440.png` and
`list-bookkeeper-he-1440.png` by 21 pixels each, in a 2-px band under the toolbar's buttons (a focus line),
and `invoice-bookkeeper-he-390.png` by one pixel. A second run of the same after build, for the manager
and the bookkeeper (16 shots), matched before byte for byte in every shot, those three included, and
differed from the first run in exactly those three: noise between two runs of one build, not a change.
`after/` holds the second run's shots for the manager and the bookkeeper and the first run's for the
owner (`run` in `after/report.json`).

`git diff origin/main...HEAD -- apps/web/app apps/web/lib/components` is empty: no screen code changed.

`lab-calls.md` has every new read called on the same database as each of the five roles.
