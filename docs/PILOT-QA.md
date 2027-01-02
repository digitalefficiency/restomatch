# Pilot QA — one journey, three stages

One suite walks a **brand-new, empty restaurant** from first login to a claims letter and asserts
the owner decisions. It runs in three places, each with its own approval:

| Stage | Where | Who runs it | Approval | Writes? |
|---|---|---|---|---|
| **A** — lab | local production build, local Postgres | anyone (agents included) | none — local only | local DB only |
| **B** — `PILOT_PROBE=public` | production | anyone, after a promote | none — GETs only, no login | no |
| **B** — `PILOT_PROBE=readonly` | production | **Rom only** | Rom (logs in as the QA users) | no (login only) |
| **C** — `PILOT_PROBE=write` | production's **QA tenant** | **Rom only** | Rom, per run | yes, QA tenant only |

`OPERATING.md` binds all of it: no agent logs in to production, and nothing in this suite runs
against the pilot customer's tenant or the demo tenant. Files: `scripts/pilot-lab.sh`,
`apps/web/e2e/pilot/` (separate config — not part of the shared e2e suite or of blocking CI).

## What the journey asserts (owner decisions)

- No "1.5%" and no "יעד" (target) on any screen it visits.
- The receiver sees no ₪; the chef sees ₪ only on the orders screens (receiver on a Pixel 7
  phone context; office roles at 1440 px).
- Chef and orders: `CHEF_CAN_CREATE_ORDERS = true` in `apps/web/e2e/pilot/support.ts` (owner
  decision, 31.10). The chef creates orders freely, with no manager approval, and sees prices and
  totals on the orders screens only. Everywhere else the chef sees no ₪. Step 7b runs on main:
  W1-11 (#207) opened chef order writes in train A (4c887688).
- ₪ amounts are never left-aligned in RTL. Each worker signs in with their own email and password.
- Terminology: מרכזת / פער / בקשת זיכוי / קבלת סחורה (`TERMINOLOGY` in `support.ts`; בקשת זיכוי replaced דרישת זיכוי, owner 7.11).
- No cookie banner shows on a fresh visit (nothing needs consent, UNSLOP-10), and the test cookie
  `rm_consent_force=1` brings it up; `/accessibility` and `/privacy` return 200.
- Isolation: one branch (no switcher entries beyond the tenant itself), no demo supplier name on
  any visited screen, and a demo PO id is not-found or forbidden.

Since train B (3d64808d), every step runs on main: `MERGED_ON_MAIN` lists `w1-11` (#207), `w1-06`
(#210) and `s2` (#216). A step that waits on an unmerged PR is `test.fixme`, with the PR named in
`WAITS` (`pilot-journey.spec.ts`); to run it on a lab built from that branch, name it in
`PILOT_ON_TREE` (comma list) for `scripts/pilot-lab.sh`, and add it to `MERGED_ON_MAIN` once it merges.
- 5b (6 MB photo upload): W1-06's image shrink (#210).
  - In the lab, it proves the shrink: a 6.95 MB phone JPEG goes out as a 1.75 MB request, under
    Vercel's 4.5 MB body limit, and the server does not refuse it on size. The lab's scan storage
    is a placeholder, so the upload itself stops there.
  - In Stage C, it also expects the upload to succeed and the calm "automatic reading is off"
    notice (no OCR key for a non-demo tenant).
- 7b (the chef places an order and sees ₪ on the orders screens): W1-11 (#207).
- 11, 8 and 9: S2's manual invoice lines (#216). Without OCR keys, a fresh tenant gets no
  invoice lines. Step 11 runs first because it makes the findings for 8 and 9.
  - 11: the owner enters three lines by hand on an OCR-failed invoice. Each line is picked from the
    order line when the invoice knows its order; otherwise it's typed with the exact catalogue name.
    - In the lab, `lab.ts failed-invoice` writes that invoice row, as production does after a photo
      when there's no OCR key.
    - In Stage C, it is the invoice from 5b's upload.
    - Expected result: oil at 1,300 against 1,250 ordered is one 50.00 ₪ price gap (not "item not
      ordered"), and the never-ordered onions are a blocking finding.
  - 8 follows the owner's routing decision (31.10): small gaps (₪50–300 / 2–5%) go to the manager;
    larger ones and every blocking gap go to the owner.
    - The manager sees the onions under "ממתין לאחרים" for the owner, and has the ₪50 oil gap in
      their own queue.
    - On the oil gap, the manager rejects it with a written note, undoes that within 10 s, then
      approves it.
  - 9: the claims letter carries the supplier and the approved ₪50.

## Stage A — local lab

Needs Postgres 16 + pgvector on localhost. pilot-setup v2 (`packages/db/scripts/pilot-setup.ts`
with `--plan-hash`, #172) is on main since train A.

```bash
service postgresql start
scripts/pilot-lab.sh                 # fresh DB → build → serve → cron → journey → stop
scripts/pilot-lab.sh up              # same, but keep serving on :3400 (Ctrl-C stops it)
PILOT_LAB_SKIP_BUILD=1 scripts/pilot-lab.sh   # reuse apps/web/.next built from THIS tree
```

What it does:
1. Drops and recreates `restomatch_pilotlab`, then migrate → provision-rls → check-rls.
2. Seeds the demo tenant next door (isolation evidence only).
3. Runs pilot-setup v2 with a config made from `packages/db/scripts/pilot.qa.example.json` (five
   roles, no suppliers or products): `--dry-run`, then `--apply --plan-hash … --confirm …`.
4. Sets lab passwords. `e2e/pilot/lab.ts` refuses any `DATABASE_URL` that isn't
   localhost/127.0.0.1.
5. Runs `next build` and `next start` with the CI placeholder env (as `scripts/verify.sh`
   layer 2: `RESEND_API_KEY` / `EMAIL_FROM` / `SUPABASE_SERVICE_ROLE_KEY` placeholders, no
   `ANTHROPIC_API_KEY`).
6. Emulates the cron with GET `/api/cron/jobs` every 60 s, using a lab `CRON_SECRET`.

Output, under `apps/web/test-results/pilot/`:
- `report/index.html` — the HTML report, with a screenshot per step;
- `report.json`;
- `artifacts/` — traces and failure screenshots;
- `lab/` — DB, pilot-setup, build, server and cron logs.

Env knobs: `PILOT_LAB_PG_BASE`, `PILOT_LAB_DB`, `PILOT_LAB_PORT` (3400), `PILOT_LAB_PASSWORD`.

## Stage B — production probe (read only)

`apps/web/e2e/pilot/run-prod.sh` is copy-paste only: no secret ever goes on a command line. It
reads each value from the environment, or prompts for it (passwords hidden). `EXPECTED_SHA` is the
commit that was just promoted; healthz must report it. Run from the repo root after `pnpm install`.
The first time on a machine, run `pnpm --filter @restomatch/web exec playwright install chromium`.

```bash
# public: GETs only, no login. Anyone may run it after a promote.
apps/web/e2e/pilot/run-prod.sh public <EXPECTED_SHA>

# readonly: Rom only, after each promote and Sun 8.11 05:30.
# Prompts for the QA users (owner, manager, receiver; chef and bookkeeper optional) unless
# PILOT_<ROLE>_EMAIL / PILOT_<ROLE>_PASSWORD are already exported.
apps/web/e2e/pilot/run-prod.sh readonly <EXPECTED_SHA>
```

- **public** checks:
  - `/api/healthz` is ok and `commit` = `EXPECTED_SHA`;
  - `/api/healthz?jobs=1` is ok. Until a `jobs` section exists (ops backlog), this is a liveness
    check and the report notes it.
  - `/login`, `/accessibility` and `/privacy` return 200;
  - the cookie banner shows when the test cookie `rm_consent_force=1` switches it on.
- **readonly** adds, per role with credentials:
  - login lands on `/dashboard`;
  - the session's tenant is "RestoMatch QA (פנימי)" (and `PILOT_TENANT_CONFIRM`, if exported) — on
    any other tenant the run stops;
  - no target copy;
  - no ₪ for receiver and chef;
  - one branch.

The default base URL is production (https://restomatchrrr.vercel.app). `PILOT_BASE_URL`
overrides it, for example to point at a lab.

## Stage C — the journey on production's QA tenant (Rom only)

```bash
apps/web/e2e/pilot/run-prod.sh write
```

The runner prompts for the QA users and for `PILOT_TENANT_CONFIRM` (the QA restaurant id). Before
anything runs, you must type the tenant name "RestoMatch QA (פנימי)".

Guards:
- After **every** login, the session's restaurant id must equal `PILOT_TENANT_CONFIRM` and the shell
  must show "RestoMatch QA (פנימי)". The first mismatch stops the run, and no further login is
  attempted.
- Supplier names carry a run tag (`QA-<MMDDhhmm>`), so each run's rows are its own.
- Lab-only steps are skipped: the brand-new-tenant empty state, and back-dating a PO to make it
  late.
- Roles without credentials (chef, bookkeeper) skip their steps.

What Stage C writes, on the QA tenant only:
- two suppliers, a 3-line catalog, two record-only orders (channel "ללא שליחה" — nothing is sent
  to a supplier), and one closed receipt;
- a CSV export download.

## Running the probe here (agents)

This container's egress blocks `*.vercel.app`, so even `PILOT_PROBE=public` can't reach
production from an agent session. Rom (or any machine with normal egress) runs it.
