# INV-00 · evidence

INV-00 builds no screen. These screenshots show that the four screens of the invoices area look exactly
as they did before it: the list, the invoice screen (SH-24121), the approvals desk and the pay run, for
the owner, the manager and the bookkeeper, at 1440 and 390 px, in Hebrew.

- **Where:** the local lab (`docs/ux/wave2/lab.sh INV-00`, port 3494), a production build (`next build`
  then `next start`), database `rm_inv_00` seeded at DEMO_TODAY 2026-10-25, every feature flag on. The
  lab server runs on the real clock, so October is `?month=-1`.
- **before/** · 28.11.2026, 13:10–13:11 UTC, built from `main` at `6675f6a2`.
- **after/** · 28.11.2026, 14:48 UTC, built from this branch at `73bc2628` (the contract, the server bodies
  and their fixes); the same database, the same invoice ids.
- `report.json` in each folder: per shot the HTTP status (all 200) and the horizontal overflow (all 0).

**Comparison:** 21 of the 24 pairs are byte-identical. The three that differ are the list at 1440 for
each role (`list-<role>-he-1440.png`), and only by hover and focus state, not by content:

- In the before run the lab had no stored sign-in yet, so the script signed each role in by clicking the
  form's button on the first page it opened, which is the list at 1440. The pointer stayed there, and on
  the list that point is over the first row, so the row shows its hover tint (`DataTable`'s
  `hover:bg-surface-2`). Every later run reused the stored sign-in (the files date from 13:10–13:11) and
  clicked nothing, so no row is hovered.
- A 2-px focus line under the toolbar's buttons comes and goes between two runs of the same build (it
  differs between two after runs of the owner, taken minutes apart).
- `git diff --stat 6675f6a2 73bc2628 -- apps/web/app apps/web/lib/components` is empty: no screen code
  changed.

`lab-calls.md` has every new read called on the same database as each of the five roles.
