# Moving the servers from Asia to Frankfurt

Written 01.01.2027. Status: **plan, waiting for the owner's decision.** Nothing was moved and the live system was not touched. The data steps were rehearsed on local databases only (§9).

👤 = only the owner can do it. 🤖 = a developer or an agent can do it with the owner's go-ahead.

## 1. Decision in short

- **Move both parts together, in one evening, before more customers join.** It costs about one hour of closing and about $10 for the month in which both databases run.
- **Never move only one part.** Today both sit in Tokyo, next to each other. With the product in Frankfurt and the database in Tokyo (or the reverse), the dashboard would take about **25 seconds** to open (§3).
- The gain: every click gets roughly 0.2 seconds shorter for a user in Israel, and the data sits in the EU, which simplifies the privacy papers ⚖️ (lawyer to confirm).

### ⚠️ Correction: it is Tokyo, not Sydney

**Checked on 01.01.2027:** the live project is in `ap-northeast-1`, **Tokyo**. The coordinating session read it from the Supabase project list; this matches `STATE.md` line 13, `docs/legal/SUBPROCESSORS.md` and `docs/PILOT-CHECKLIST.md`. The request and the old text of `docs/HANDOFF.md` said Sydney, which was the *previous* project; `HANDOFF.md` is corrected. `apps/worker/fly.toml` still says Sydney, but no separate worker runs in production, and the patch in this runbook changes it on the day of the move.

## 2. What the official documentation says

Read 01.01.2027. Supabase and Vercel pages were read through their documentation search, not in a browser.

| Question | Answer | Source |
|---|---|---|
| Can a project change region? | No | [Supabase regions](https://supabase.com/docs/guides/platform/regions) |
| Does "Restore to a new project" help? | **No.** It is official and easy, but the new project stays in the same region | [Clone project](https://supabase.com/docs/guides/platform/clone-project) |
| What is the official way? | New project in the new region, then dump and restore with the CLI, then copy the files | [Backup and restore](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore), [change region](https://supabase.com/kb/troubleshooting/change-project-region-eWJo5Z) |
| What is not carried? | Files in Storage, API keys, project settings, integrations, and passwords of own login roles | Same guide |
| How to copy files? | S3-compatible tool such as rclone, or the script in the guide | [Download objects](https://supabase.com/docs/guides/storage/management/download-objects) |
| Vercel region | `regions` in `vercel.json`, takes effect with a new deployment; `fra1` = `eu-central-1` | [Region](https://vercel.com/docs/functions/configuring-functions/region), [list](https://vercel.com/docs/regions) |
| Going back | Instant Rollback returns the old deployment **with its old variables** | [Instant Rollback](https://vercel.com/docs/instant-rollback) |
| Can we use "Pause project" to close? | **No.** A paused project blocks every new deployment, and un-pausing brings back the old one | [Managing projects](https://vercel.com/docs/projects/managing-projects) |

**What we do differently from the official guide, and why.** The guide dumps roles, schema and data. Our roles, tables and row security already live in git (`supabase/migrations`, 64 files), so the new project gets them from there, clean, and only the **data** is copied. The load itself is the guide's method: one transaction, with `session_replication_role = replica`.

## 3. Measurements

### How

The production build ran locally on demo data (3 restaurants, 603 invoices), signed in as an owner. A small proxy between the product and Postgres counted the round trips and added a fixed delay. Page time grew in a straight line with the delay, so the slope gives the trips that wait **one after another**. Median of 3 loads per setting (0, 20 and 60 ms). The build was commit `a7b870cf` (the branch of pull request 422), not `main`, so the counts on `main` may differ. The live system was not touched.

### Database round trips per page

| Page | Trips in total | One after another | If only one side moves (× 228 ms) |
|---|---|---|---|
| `/dashboard` | 265 | 109 | 24.9 s |
| `/dashboard/approvals` | 333 | 99 | 22.6 s |
| `/dashboard/approvals/[id]` | 189 | 36 | 8.3 s |
| `/dashboard/invoices` | 149 | 34 | 7.8 s |
| `/dashboard/invoices/[id]` | 281 | 95 | 21.7 s |
| `/dashboard/receiving` | 127 | 30 | 6.9 s |
| `/dashboard/orders` | 127 | 30 | 6.9 s |
| `/dashboard/suppliers` | 243 | 143 | 32.5 s |
| `/dashboard/leaks` | 179 | 46 | 10.5 s |
| `/dashboard/recovery` | 171 | 41 | 9.2 s |
| `/dashboard/reports/monthly` | 196 | 97 | 22.0 s |
| `/dashboard/settings` | 117 | 30 | 6.9 s |

This counts the page itself. In a browser, the 1 or 2 follow-up calls and the pre-loading of linked pages bring it to 350 to 664 trips.

### What the distance costs

| | Now (both in Tokyo) | After (both in Frankfurt) |
|---|---|---|
| User in Israel ↔ server, each request | 263 to 274 ms | 58 to 103 ms |
| Server ↔ database, each trip | Same region: about 1 ms (assumed) | Same |
| `/dashboard`: waiting for the database | about 0.1 s | about 0.1 s |
| Page + 2 follow-up calls, network only | about 0.8 s | 0.2 to 0.3 s |

Network times come from third-party sites between cloud regions, not from a phone in a restaurant: [economize](https://www.economize.cloud/resources/aws/latency/ap-northeast-1-vs-eu-central-1/) (Tokyo to Frankfurt 228 ms) and [bluegoat](https://latency.bluegoat.net/) (249 ms).

**Side finding.** 100 or more trips in a row is a lot even next door. Reducing them on `/dashboard/suppliers`, `/dashboard` and `/dashboard/approvals` is worth a separate task and does not need the move. The list for `/dashboard` follows.

### The 109 trips of `/dashboard`, by function

One traced load as the owner, same build (`a7b870cf`), with a delay of 40 ms per trip. Trips that run beside this chain are not listed. Line by line the chain adds up to 108; the last one is time the queries themselves took.

"Together" means: can it run at the same time as the other rows? Inside one transaction nothing can, because one connection answers one query at a time. "Yes, on its own connection" means the function needs nothing from the others, but must leave the shared transaction.

| # | Function | Trips | Together? |
|---|---|---|---|
| 1 | `auth()`: session check in `user_credentials` | 2 | No, everything waits for it |
| 2 | `onboarding.myMemberships` | 6 | No, the page needs the role first |
| 3 | Waiting for a free connection (10 per pool, all busy) | 6 | Not a query. With `DB_POOL_MAX=30` the chain was 103 |
| 4 | `tasks.mine`: open the transaction, set restaurant and user | 5 | No |
| 5 | `approvals.queueSummary` | 33 | Yes, on its own connection |
| 6 | `invoices.needsLines` | 7 | Yes, on its own connection |
| 7 | `isFeatureOn('recovery')` | 2 | Yes, or drop it: row 8 checks again |
| 8 | `recovery.list` | 11 | Yes, on its own connection |
| 9 | `isFeatureOn('vatAtRisk')` | 2 | Yes, or drop it: row 10 checks again |
| 10 | `owner.vatAtRisk` | 13 | Yes, on its own connection |
| 11 | `computePayRunPayable` (in `withJitOff`) | 20 | Yes, on its own connection |
| 12 | `tasks.mine`: commit | 1 | No |
| | **Total** | **108** | |

Rows 4 to 12 are one transaction, `collectTasks` in `packages/api/src/tasks/collect.ts`: **94 trips**. It runs its sources one by one on purpose ("one tenant transaction, one connection").

Inside the three largest:

| Function | Trips | Made of |
|---|---|---|
| `approvals.queueSummary` | 33 | savepoint and settings 5 · `awaitingDecision` for "mine" 8 and for "all" 8 · count of held rows with JIT off 6 · `heldRolesOf` 2 · `openInvoicesOf` 2 · `areaTimeZoneOf` 2 |
| `computePayRunPayable` | 20 | savepoint and JIT 4 · feature check 2 · unpaid invoices 2 · `computeInvoicesLeak` 6 · `vatAtRisk` 6 |
| `owner.vatAtRisk` | 13 | savepoint and settings 5 · feature check 2 · `vatAtRisk` 6 |

What repeats inside those 94 trips (the groups overlap, so do not add them up):

- **Every query with parameters costs two trips.** With `prepare: false` (`packages/db/src/client.ts`) the driver first asks for the parameter types and then runs the query. That is 42 queries, so 42 extra trips. Check what the Supabase pooler allows before changing it.
- **Restaurant and user are set again** in each of the 4 nested calls, to the same values: 16 trips. This is the tenant boundary, so any change needs a security review.
- **Restaurant settings are read 5 times** for feature checks: 10 trips.
- **`computeInvoicesLeak` runs 3 times** (18 trips) and **`vatAtRisk` twice** (12 trips).

Running the sources side by side needs about 5 connections per page, and the pool is already full (row 3). So remove repeats first.

## 4. Before the day

### One week before

1. 👤 **Supabase:** confirm the plan. Create a new project: region **Central EU (Frankfurt), `eu-central-1`**, same Postgres major version (17) and at least the same compute size. Save the database password in the password manager. Leave the **Data API on**: the picture viewer uses it.
2. 👤 **Cost:** a second small project adds about $10 a month on Pro ([pricing](https://supabase.com/pricing)). If the organisation is on Free, move to Pro first: Free has no daily backups.
3. 🤖 **Tables, roles, row security, bucket.** From the commit that is live now:
   ```bash
   supabase link --project-ref <NEW_REF>
   supabase db push --dry-run     # lists the 64 files
   supabase db push
   ```
   This creates all tables, the `restomatch_app` role (without login), every row-security policy, the append-only audit log, the private `invoice-scans` bucket with its limits, and its 4 policies. It is the same content that `provision-rls.ts` / `ensureRlsAppRole` applies on a plain Postgres, so **do not run `provision-rls` here**.
4. 👤 **Give the app role its password**, in the SQL editor of the **new** project. At least 24 characters, no spaces, quotes or backslashes (`openssl rand -hex 32`):
   ```sql
   alter role restomatch_app with login password '<APP_ROLE_PASSWORD>';
   ```
5. 🤖 **Mark the new project as the target**, so that the load script can never run on the old one:
   ```sql
   create schema move_target;
   ```
6. 🤖 **Check** (§6, checks A and B). There is no check called "DB READY" in this repository. Its equivalent is `pnpm db:doctor` plus the guards that the product runs at start (`assertWebEnv`, `assertAppRoleNoBypass`, `assertRlsEnabled`).
7. 👤 **Storage keys:** in both projects, Storage → Configuration → S3: switch on, create a key pair, and set up two rclone remotes, `old` and `new`, **on the owner's computer**.

### Two or three days before

8. 🤖👤 **Full rehearsal** into the new project, with the product open: steps 4, 5 and 7 of §5, then the checks. Time each step; that gives the real closing time. The load empties the new project first, so it can be repeated.
   - The dump holds personal data. Keep it only on an encrypted disk and delete it afterwards.
   - **Do not start the product against the rehearsal copy**: waiting e-mails and jobs would be sent twice.
9. 🤖 **First copy of the pictures**, so that only new ones remain for the day:
   ```bash
   rclone copy old:invoice-scans new:invoice-scans --checksum --progress
   ```
10. 👤 **Tell the restaurants:** date, hour, "about an hour; photos taken before or after are safe". Choose an evening after closing time, not on a delivery morning and not at month end.
11. 🤖 Prepare the pull request with the patch in §8. **It must stay a draft until step 8 of the day.**

### Variables in Vercel (names only)

**Change** in Production (and in Preview, if previews use this database):

`DATABASE_URL` · `DATABASE_URL_APP` · `DATABASE_URL_DIRECT` · `APP_ROLE_PASSWORD` · `SUPABASE_URL` · `NEXT_PUBLIC_SUPABASE_URL` · `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` · `SUPABASE_SERVICE_ROLE_KEY` or `SUPABASE_SECRET_KEY` · and, only if they exist today: `QUEUE_DATABASE_URL` · `INVOICE_SCAN_URL_PREFIX`

- Use the transaction pooler (port 6543) for the first two, as today. The user name contains the project: `restomatch_app.<NEW_REF>`.
- Write the **old** values in the password manager before the day.
- If the Supabase integration in Vercel fills `POSTGRES_*`, disconnect it from the old project. The product does not need them (`docs/ENV-PRODUCTION.md`).

**Must stay exactly the same:**

- `AUTH_SECRET` / `NEXTAUTH_SECRET`: otherwise everybody is signed out.
- **`AUTH_ENC_KEY`: otherwise every two-step sign-in breaks for good.** Check that a copy exists outside Vercel.
- `AUTH_URL` / `NEXTAUTH_URL`, `APP_URL`, `APP_BASE_URL`, `CRON_SECRET`, `TRUSTED_PROXY_HOPS`, `CLAIM_PORTAL_SECRET`, `ANTHROPIC_API_KEY`, `RESEND_API_KEY`, `EMAIL_FROM` / `RESEND_FROM`.
- All of `INGEST_*`, `WHATSAPP_*`, `VAPID_*`, `OCR_*`, `LEAK_CHECK_*`, `SENTRY_*`, `POSTHOG_*`, `RETENTION_*`, `NEXT_PUBLIC_CONTACT_*`, `NEXT_PUBLIC_A11Y_*`, and the rest of `docs/ENV-PRODUCTION.md`.

## 5. The day: order of the switch

**Closing time: announce 60 minutes; about 30 to 45 are expected.** This is an estimate until the rehearsal replaces it. The data itself is small; most of the time is building, pictures and checking.

| # | Who | Step | Expected |
|---|---|---|---|
| 0 | 👤 | No merges to `main` from now until the end. Take a full dump of the old project (`docs/BACKUPS-STAGING.md` §2) | 5 min, still open |
| 1 | 👤 | **Close the doors.** Vercel → Firewall → new custom rule: *IP address is not* `<your own address>` → **Deny** → publish. Then Settings → Cron Jobs → **Disable** | 3 min |
| 2 | 🤖 | **Let the work finish** (below) | 2 to 5 min |
| 3 | 🤖 | **Freeze the old database** (below) | 1 min |
| 4 | 🤖 | **Copy the data** (below) | 2 min |
| 5 | 🤖 | **Copy the last pictures:** the rclone command of step 9 again, then `rclone check old:invoice-scans new:invoice-scans` → 0 differences | 2 to 10 min |
| 6 | 🤖 | **Check** C and D (§6). Any difference: stop, go back (§7) | 3 min |
| 7 | 🤖 | **Replace the old address inside the data** (below) | 1 min |
| 8 | 👤 | Change the variables (§4), **then** merge the pull request with the patch (§8). Vercel builds and publishes in Frankfurt | 5 to 10 min |
| 9 | 👤 | **Try it** (§6, check E). Only your own address gets in | 5 min |
| 10 | 👤 | **Open:** enable Cron Jobs, wait for check F, remove the firewall rule | 3 min |

The firewall belongs to the project, not to a deployment, so the doors stay closed while the new version goes live. Cron jobs are switched off separately because the old version would otherwise keep working in the background.

### Step 2: let the work finish

A document still waiting to be read keeps a temporary link to the **old** project, and that link dies with the move. On the old project:

```sql
select status, count(*) from job_queue group by 1;                 -- nothing waiting or running
select count(*) from invoices where status::text = 'ocr_pending';  -- 0
```

If something waits, run the jobs by enabling Cron for two more minutes. Do not go on before both are empty: a document left waiting may need a new photo after the move.

### Step 3: freeze the old database

```sql
alter database postgres set default_transaction_read_only = on;
select pg_terminate_backend(pid) from pg_stat_activity
 where datname = current_database() and pid <> pg_backend_pid() and usename in ('postgres', 'restomatch_app');
```

Prove it: from a **new** connection with `DATABASE_URL_APP`, `show default_transaction_read_only;` → `on`. The old data now stays exactly as it was, which is also what makes going back safe.

### Step 4: copy the data

`pg_dump` must be version 17 or newer. Use direct or session connections (port 5432), not 6543. Nothing is read from `auth`: RestoMatch keeps its users in its own tables, so passwords, two-step sign-in and sessions come along.

```bash
pg_dump --data-only --schema=public --no-owner "$OLD_DIRECT" -f data.sql
psql "$NEW_DIRECT" -X -v ON_ERROR_STOP=1 -1 -f load.sql
psql "$NEW_DIRECT" -c "reindex index products_embedding_idx" -c "analyze"
```

`load.sql`, in the same folder:

```sql
-- Replaces everything in the NEW project's public schema with data.sql.
-- Refuses to run where the marker schema is missing (so never on the old project).
do $$ begin
  if to_regnamespace('move_target') is null then
    raise exception 'not the move target: schema move_target is missing';
  end if;
end $$;
set session_replication_role = replica;
select 'truncate ' || string_agg(format('%I.%I', schemaname, tablename), ', ') || ' cascade'
from pg_tables where schemaname = 'public' \gexec
\i data.sql
```

It is one transaction: it either loads everything or changes nothing. The index is rebuilt because Postgres warns that it was created on empty tables.

### Step 7: replace the old address inside the data

`invoices.raw_image_url` can hold a full link with the old project's address. The viewer does not mind, but recognising a document that is sent twice, and reading it again, do. First find every place that still names the old project:

```sql
-- find-ref.sql · run: psql "$NEW_DIRECT" -X -At -v ref=<OLD_REF> -f find-ref.sql
select format('select %L, count(*) from %I.%I where %I::text like %L having count(*) > 0;',
              c.table_name || '.' || c.column_name, c.table_schema, c.table_name, c.column_name,
              '%' || :'ref' || '%')
from information_schema.columns c
join information_schema.tables t using (table_schema, table_name)
where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
  and c.data_type in ('text', 'jsonb', 'json', 'character varying', 'ARRAY') \gexec
```

Then fix the link columns and run it again:

```sql
update invoices set raw_image_url = replace(raw_image_url, 'https://<OLD_REF>.supabase.co', 'https://<NEW_REF>.supabase.co')
 where raw_image_url like 'https://<OLD_REF>.supabase.co%';
update invoices set raw_pdf_url = replace(raw_pdf_url, 'https://<OLD_REF>.supabase.co', 'https://<NEW_REF>.supabase.co')
 where raw_pdf_url like 'https://<OLD_REF>.supabase.co%';
```

Hits in old log or finished-job rows may stay. Any other column: look before changing.

## 6. How to check that nothing is missing

**A. Structure** (new project, after step 3 of §4)

```sql
select count(*) from supabase_migrations.schema_migrations;  -- the same as in the old project
select count(*) from pg_policies where schemaname = 'storage' and policyname like 'invoice_scans%';  -- 4
select public, file_size_limit from storage.buckets where id = 'invoice-scans';  -- false | 11534336
```

`DATABASE_URL="$NEW_DIRECT" pnpm db:doctor` → **0 FAIL**. After the load, compare the WARN lines with those of the old project: a warning about the data itself moves along with the data.

**B. Restaurants cannot see each other**

```bash
psql "$DATABASE_URL_APP" -Atc "select current_user, rolbypassrls from pg_roles where rolname = current_user"  # restomatch_app|f
psql "$DATABASE_URL_APP" -Atc "select count(*) from invoices"   # 0: without a chosen restaurant, nothing is visible
```

**C. Every table, every row.** This compares the number of rows **and a fingerprint of their content**:

```sql
-- parity.sql
select format('select %L, count(*), coalesce(sum((''x''||substr(md5(t::text),1,15))::bit(60)::bigint)::text,''0'') from %I.%I t;',
              n.nspname || '.' || c.relname, n.nspname, c.relname)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1 \gexec
```
```bash
psql "$OLD_DIRECT" -X -At -F' ' -f parity.sql > old.txt
psql "$NEW_DIRECT" -X -At -F' ' -f parity.sql > new.txt
diff old.txt new.txt && echo SAME
```

Run it **before** step 7, because step 7 changes links on purpose.

**D. Every picture.** On both projects, the result must be identical:

```sql
select bucket_id, count(*), sum((metadata->>'size')::bigint) from storage.objects group by 1;
```

**E. By hand, on the real address**

1. Sign in with an existing user, including two-step sign-in.
2. Open an **old** invoice **and its picture**.
3. Photograph a new invoice on a test restaurant: it is stored, read and shown.
4. Dashboard totals equal a screenshot taken before closing.
5. An export downloads.
6. `/api/healthz` shows the new commit. In Vercel → the deployment → Functions, the region is `fra1`.

**F. Background work:** `/api/healthz?jobs=1` shows `"jobs":"ok"` within about 3 minutes of enabling Cron.

## 7. How to go back

**Before opening (up to and including step 9): complete and free of loss.** Nobody has written anything new.

1. 👤 Vercel → Deployments → the last Tokyo deployment → **Instant Rollback**. It returns with its old variables and region.
2. 🤖 On the old project: `alter database postgres reset default_transaction_read_only;` (in a session that first ran `set session characteristics as transaction read write;`), then close its connections as in step 3.
3. 👤 Put the old values back in the variables, **and revert the region pull request**. Otherwise the next ordinary deployment goes to Frankfurt again.
4. 👤 Enable Cron Jobs, then remove the firewall rule.

**After opening:** there is new data in Frankfurt, so a plain rollback would **lose it**. Repair forward. If going back is truly needed, close the doors and make the same move in the other direction: freeze Frankfurt, create `move_target` in the old project, copy data and pictures, check, switch.

**Decide within the first hour.** After that, going back is a second move.

## 8. The code change

> ### ⛔ Merge only on the day of the move, at step 8 of §5. Never before.
> Merged early, it puts the product in Frankfurt while the database stays in Tokyo, and pages take 7 to 33 seconds (§3).

It is kept here as a patch because the preparing session may push to one branch only. It was applied and tested on 01.01.2027: `apps/web/app/api/cron/jobs` 9 of 9 tests pass, and it was then taken back out. Save it as `region.patch` and run `git apply region.patch` on a new branch from `main`.

```diff
diff --git a/apps/web/app/api/cron/jobs/__tests__/route.test.ts b/apps/web/app/api/cron/jobs/__tests__/route.test.ts
index e59bdb36..9ad0e02c 100644
--- a/apps/web/app/api/cron/jobs/__tests__/route.test.ts
+++ b/apps/web/app/api/cron/jobs/__tests__/route.test.ts
@@ -127,12 +127,12 @@ describe('/api/cron/jobs deployment config', () => {
     expect(route.maxDuration).toBe(300);
   });
 
-  it('vercel.json calls it every minute, next to the heartbeat cron, in hnd1', () => {
+  it('vercel.json calls it every minute, next to the heartbeat cron, in fra1', () => {
     const cfg = JSON.parse(readFileSync(new URL('../../../../../vercel.json', import.meta.url), 'utf8')) as {
       regions: string[];
       crons: Array<{ path: string; schedule: string }>;
     };
-    expect(cfg.regions).toEqual(['hnd1']);
+    expect(cfg.regions).toEqual(['fra1']);
     expect(cfg.crons).toEqual(
       expect.arrayContaining([
         { path: '/api/cron/jobs', schedule: '* * * * *' },
diff --git a/apps/web/vercel.json b/apps/web/vercel.json
index 224775a8..960ff2bc 100644
--- a/apps/web/vercel.json
+++ b/apps/web/vercel.json
@@ -1,6 +1,6 @@
 {
   "$schema": "https://openapi.vercel.sh/vercel.json",
-  "regions": ["hnd1"],
+  "regions": ["fra1"],
   "crons": [
     {
       "path": "/api/cron/worker-heartbeat",
diff --git a/apps/worker/fly.toml b/apps/worker/fly.toml
index 9ba9ed10..cf1ed6c1 100644
--- a/apps/worker/fly.toml
+++ b/apps/worker/fly.toml
@@ -12,9 +12,8 @@
 # Runbook (first deploy, secrets, day 2): docs/WORKER-DEPLOY.md
 
 app = "restomatch-worker"
-# Colocate with the database. Today Supabase is ap-southeast-2 (Sydney) → "syd".
-# After the EU move (docs/HANDOFF.md §4) switch to "fra" (Frankfurt).
-primary_region = "syd"
+# Colocate with the database: Supabase is in eu-central-1 (Frankfurt) → "fra".
+primary_region = "fra"
 
 # Graceful shutdown: the worker traps SIGTERM, stops taking jobs, lets in-flight
 # jobs finish (graceful drain), drains its Postgres pools, then exits.
```

## 9. After the move

**Same evening**

- 👤 Supabase → Integrations → GitHub: disconnect the old project, connect the new one: production branch `main`, automatic branching **off**. **Until this is done, merges send new table changes to the wrong project**, so the "no merges" rule holds until then.
- 👤 New project: confirm daily backups, and point-in-time recovery if the old one had it.
- 🤖 `drop schema move_target;` on the new project. Delete `data.sql` and the full dump, except one encrypted copy.
- 👤 Delete the S3 keys in both projects.
- 🤖 Look in the e-mail and WhatsApp providers' logs for messages refused during the closing, and resend them.

**Same week**

- 🤖 Add the new project to `PRODUCTION_DB_MARKERS` in `packages/db/src/seedGuard.ts`. It protects real data from the demo loader, and today it names only the Sydney project, **not even the live one in Tokyo**. That is worth fixing now, regardless of the move.
- 🤖 `.mcp.json` still names the oldest project.
- 🤖 Documents that name Tokyo, Sydney or Japan: `STATE.md`, `docs/HANDOFF.md`, `docs/PILOT-CHECKLIST.md`, `docs/WORKER-DEPLOY.md`, `docs/SUPABASE-GITHUB-DEPLOY.md`, `docs/ops/ROTATION-2026-11.he.md`, `docs/client-ready/PILOT-PROPOSAL.md` and `pilot-proposal.html`.
- 👤 ⚖️ **Legal texts, with the lawyer:** `docs/legal/` (`SUBPROCESSORS.md`, `DPA.he.md`, `CROSS-BORDER-TRANSFER.md`, `INTERIM-NDA-DPA.he.md`, `VENDOR-DPA-CHECKLIST.he.md`) and the public privacy page (`apps/web/lib/i18n/messages/marketing/legal.he.ts` and `legal.en.ts`). Until they change, the public page names the wrong country. Ask whether customers who signed must be told in advance.

**After 30 days** 👤 Delete the Tokyo project. This cannot be undone, and it also ends the double cost. Keep it frozen until then.

## 10. What was rehearsed and what was not

**Rehearsed locally on 01.01.2027** (Postgres 16, demo data, 74 tables, 17,334 rows):

- Schema from git, then dump and load: every table identical in rows and content. Loading twice in a row also works.
- The load refuses to run without the marker schema, and the comparison does report a difference (an empty copy was caught).
- `db:doctor` after the load: 0 FAIL, and 1 WARN that comes from the demo data itself. The app role sees 0 invoices without a chosen restaurant.
- Freezing blocks writes and still allows the dump.
- Finding and replacing the old address.

**Not verified:**

- Anything on the real Supabase: `supabase db push` of the 64 files on an empty project, the freeze and the closing of connections through its pooler, `session_replication_role` there (the official guide uses it), and the rclone copy. The rehearsal in §4 covers all of these.
- The real region, plan, amount of data and number of pictures. The live system was not opened.
- What a visitor sees while the firewall rule is active, and whether the e-mail and WhatsApp providers send again after a refusal.
- That the owner's Vercel plan allows the firewall rule.
- Real response times for users in Israel.

## 11. Decisions for the owner

1. Move to Frankfurt: yes or no? Recommended: **yes**.
2. When? Recommended: an evening after closing time, at least a week after the decision, **before the next restaurant joins**.
3. Who sits at the computer? Steps marked 👤 need the owner for about an hour and a half.
