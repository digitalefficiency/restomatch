# Audit-gate exceptions (`pnpm audit`)

The CI supply-chain gate runs `pnpm audit --prod --audit-level=high` and **fails
the build on any high/critical advisory** in the production dependency tree
(`.github/workflows/ci.yml` → `audit` job).

To keep the gate meaningful (fail on _new_ high/critical) while not blocking on a
backlog of pre-existing transitive advisories, the advisories below are
explicitly baselined in `package.json` → `pnpm.auditConfig.ignoreGhsas`. This is
an **itemized, dated allow-list — not a blanket suppression**. Any advisory not
listed here will still fail CI.

- **Baselined on:** 2026-06-27; last checked that every entry is still needed on 2026-12-31 (last section)
- **Review by:** 2027-03-31 (90 days) — re-run `pnpm audit --prod` and prune any
  entry whose dependency has since been patched/bumped; investigate anything new.

> Removing an entry that is already patched is a no-op (ignoring an absent GHSA
> does nothing), so this list is safe to prune aggressively at review time.

## Deployed surface (apps/web, apps/worker, packages/\*) — priority remediations

| GHSA | Package | Sev | Notes / remediation path |
|------|---------|-----|--------------------------|
| GHSA-267c-6grr-h53f | next | high | Next.js 15.3.9. Track Next patch release; several of these are SSRF/cache/redirect classes mitigated by our middleware + RLS. |
| GHSA-26hh-7cqf-hhc6 | next | high | as above |
| GHSA-36qx-fr4f-26g5 | next | high | as above |
| GHSA-8h8q-6873-q5fj | next | high | as above |
| GHSA-c4j6-fc7j-m34r | next | high | as above |
| GHSA-mg66-mrh9-m8jx | next | high | as above |
| GHSA-q4gf-8mx6-v5v3 | next | high | as above |
| GHSA-p6gq-j5cr-w38f | nodemailer | high | Bump nodemailer (apps/web). Pre-existing peer pin (@auth/core wants nodemailer 7). Resolve alongside Epic B auth work. |
| GHSA-rcmh-qjqh-p98v | nodemailer | high | as above |
| GHSA-gpj5-g38j-94v9 | drizzle-orm | high | packages/api. Track drizzle-orm patched release; bump when the ORM major lands a fix compatible with our schema. |

## apps/mobile (Expo / React Native dev tooling — NOT in the deployed prod surface)

Production is web + worker; the Expo app's CLI/build tooling dominates this list.
Lower priority, tracked for hygiene.

| GHSA | Package | Sev |
|------|---------|-----|
| GHSA-w7jw-789q-3m8p | shell-quote | critical |
| GHSA-2v35-w6hq-6mfw | @xmldom/xmldom | high |
| GHSA-f6ww-3ggp-fr8h | @xmldom/xmldom | high |
| GHSA-j759-j44w-7fr8 | @xmldom/xmldom | high |
| GHSA-wh4c-j3r5-mjhp | @xmldom/xmldom | high |
| GHSA-x6wf-f3px-wcqx | @xmldom/xmldom | high |
| GHSA-34x7-hfp2-rc4v | tar | high |
| GHSA-83g3-92jg-28cx | tar | high |
| GHSA-8qq5-rm4j-mr97 | tar | high |
| GHSA-9ppj-qmqm-q256 | tar | high |
| GHSA-qffp-2rhf-9h96 | tar | high |
| GHSA-r6q2-hw4h-h46w | tar | high |
| GHSA-96hv-2xvq-fx4p | ws | high |
| GHSA-hmw2-7cc7-3qxx | form-data | high |
| GHSA-vxpw-j846-p89q | undici | high |

## How to refresh this baseline

```sh
pnpm audit --prod --json | node -e 'let r="";process.stdin.on("data",d=>r+=d);process.stdin.on("end",()=>{const a=JSON.parse(r).advisories||{};for(const v of Object.values(a))if(["high","critical"].includes(v.severity))console.log(v.severity,v.github_advisory_id,v.module_name);})'
```

Compare the output against `pnpm.auditConfig.ignoreGhsas`; add genuinely-accepted
new entries here with a reason, remove patched ones.

`pnpm audit --json` leaves ignored advisories out. To see which entries are still needed, run it
in a copy of the repository whose `package.json` has no `auditConfig`.


## 2026-09-08 — `apps/mobile` transitive advisories (dormant app, baselined)

`apps/mobile` (Expo) is not built, not deployed and has no working auth transport
(plan v2, gap P-mobile; decision pending: revive or remove from the workspace).
`pnpm audit --prod` still walks its dependency tree, so the weekly drift sweep now
reports 26 high/critical advisories whose ONLY paths are
`apps__mobile>expo-router>…` / `apps__mobile>expo>…`. They cannot reach a running
RestoMatch process. Baselined here rather than fixed so the gate keeps failing on
advisories that DO reach web/worker.

**Review trigger:** the moment `apps/mobile` is revived, drop these ignores and
upgrade Expo; if the app is removed from `pnpm-workspace.yaml`, delete them.

| GHSA | Package | Severity | Patched |
|---|---|---|---|
| GHSA-23hp-3jrh-7fpw | `tar` | critical | >=7.5.19 |
| GHSA-28wg-ghj8-5hjv | `nanoid` | high | >=3.3.16 |
| GHSA-2v37-7h3g-55p8 | `nanoid` | high | >=3.3.18 |
| GHSA-395f-4hp3-45gv | `shell-quote` | high | >=1.9.0 |
| GHSA-3jxr-9vmj-r5cp | `brace-expansion` | high | >=1.1.16 |
| GHSA-3jxr-9vmj-r5cp | `brace-expansion` | high | >=2.1.2 |
| GHSA-4c8g-83qw-93j6 | `fast-uri` | high | >=3.1.3 |
| GHSA-52cp-r559-cp3m | `js-yaml` | high | >=3.15.0 |
| GHSA-52cp-r559-cp3m | `js-yaml` | high | >=4.3.0 |
| GHSA-5p2g-fcmc-qvqq | `image-size` | high | <0.0.0 |
| GHSA-5p4m-2wfm-xmqj | `js-yaml` | high | >=3.15.1 |
| GHSA-5p4m-2wfm-xmqj | `js-yaml` | high | >=4.3.1 |
| GHSA-73wf-gq98-2v4g | `browserslist` | high | >=4.28.7 |
| GHSA-7p8r-x3mc-p8w7 | `fast-uri` | high | >=3.1.5 |
| GHSA-8x88-c5mf-7j5w | `tar` | high | >=7.5.18 |
| GHSA-c83g-rgw3-j3cx | `browserslist` | high | >=4.28.7 |
| GHSA-f65p-4m7j-42xc | `fast-uri` | high | >=3.1.6 |
| GHSA-fph4-wmhf-6fwf | `fast-uri` | high | >=3.1.6 |
| GHSA-jqff-g426-hqxp | `fast-uri` | high | >=3.1.6 |
| GHSA-mh99-v99m-4gvg | `brace-expansion` | high | >=1.1.17 |
| GHSA-mh99-v99m-4gvg | `brace-expansion` | high | >=2.1.3 |
| GHSA-r292-9mhp-454m | `tar` | high | >=7.5.21 |
| GHSA-rgw5-rvv9-x895 | `brace-expansion` | high | >=1.1.18 |
| GHSA-rgw5-rvv9-x895 | `brace-expansion` | high | >=2.1.4 |
| GHSA-v2hh-gcrm-f6hx | `fast-uri` | high | >=3.1.4 |
| GHSA-w3rx-r6r6-pgpr | `image-size` | high | <0.0.0 |

**Not baselined (must be fixed, tracked in plan v2 Wave 0 / Session 2 "dependency
security bumps"):** `next` 15.3.9 → ≥15.5.21 (GHSA-m99w-x7hq-7vfj,
GHSA-89xv-2m56-2m9x, GHSA-p9j2-gv94-2wf4), `next-auth` 5.0.0-beta.25 → ≥beta.32 and
`@auth/core` → ≥0.41.3 (GHSA-7rqj-j65f-68wh critical, GHSA-8fpg-xm3f-6cx3 critical,
GHSA-xmf8-cvqr-rfgj), `sharp` → ≥0.35.0 (GHSA-f88m-g3jw-g9cj), `postcss` → ≥8.5.18
(GHSA-6g55-p6wh-862q, GHSA-r28c-9q8g-f849). The audit job stays red until that PR lands.

## 2026-10-18 refresh (client-ready sprint)

New high advisories published after the 2026-09-08 freeze turned the gate red. Fixed rather than
ignored wherever a patched release exists:

| Package | Fix | Path |
|---|---|---|
| nodemailer | `apps/web` → `^10.1.2` (GHSA-v53p-9fqp-m79j, GHSA-r7g4-qg5f-qqm2, GHSA-2x7j-588g-ccc2). `@auth/core`'s optional peer range says `^7 \|\| ^8`; the provider only calls `createTransport`, which v10 keeps, and RestoMatch overrides `sendVerificationRequest` anyway (Resend / dev log). Magic-link login re-verified end-to-end. | apps/web |
| sharp | override `^0.35.5` (GHSA-wq5f-xc86-pv6w) | apps/web › next |
| @xmldom/xmldom, brace-expansion, compression, fast-uri, js-yaml, source-map-js, undici | semver-scoped `pnpm.overrides` to the patched release **within the same major** | apps/mobile › expo / react-native tooling |

Newly **baselined** (no patched release exists; Expo CLI dev tooling only, never shipped in the
web/worker runtime):

| GHSA | Package | Sev | Why acceptable |
|---|---|---|---|
| GHSA-vfj7-8cjw-p6xm | braces ≤3.0.3 | high | `apps/mobile › expo › @expo/cli › fast-glob › micromatch` — glob expansion of developer-controlled patterns at build time. |
| GHSA-86w9-cpqp-85rv | node-forge ≤1.4.0 | high | `apps/mobile › expo › @expo/cli` — local dev-server certificate tooling; no signature verification of untrusted input in production. |

Result: `pnpm audit --prod --audit-level=high` → 0 unignored high/critical (117 → 35 total findings).

## 2026-10-24 refresh (post-demo)

Two new advisories turned the gate red on every branch:

| Package | Fix |
|---|---|
| next | **Fixed**: `apps/web` `next` + `eslint-config-next` 15.5.25 → **15.5.28** (GHSA-2464-fhr4-w9xw **critical**: unauthenticated RCE in the Image Optimization API with SVG; GHSA-p3m5-59mp-jv5r high: Server Actions DoS). Production ran the vulnerable version until this lands. |

Newly **baselined** (no patched release in the major we use):

| GHSA | Package | Sev | Why acceptable, and until when |
|---|---|---|---|
| GHSA-mrhx-c7xc-m3w5 | zod <4.6.6 (we use ^3.24.1; the only fix is zod ≥4.6.6) | high | Memory exhaustion while validating *oversized constrained collections*. On `main` the only unauthenticated tRPC procedures are `leads.*` and `plans.*`, whose inputs contain no arrays/records/sets/maps; every other input needs a session, and Vercel caps request bodies at 4.5 MB. **Expires with the zod 4 migration** (tracked follow-up). Any new public endpoint that validates a collection must cap the raw body size before zod parses it, or this exception no longer holds. **Wave-1 public zod inputs (checked at the wave-1 integration):** `growth.pricing` (public tRPC query; `{cycle, branches}` scalars only, no collections); `/api/ingest/whatsapp/[token]` and `/api/ingest/email` (zod parses the payload's arrays only *after* the raw body is read with a hard cap — `INGEST_LIMITS.whatsappBodyBytes` 256 KB / `emailBodyBytes` 20 MB, `packages/api/src/ingest/http.ts` `readBody` → 413 — and after the X-Hub-Signature-256 / Standard-Webhooks HMAC check; every array in `packages/ingest/src/payloads.ts` is also `.max()`-bounded). The public leak check (`/api/leak-check/*`) does not use zod (body capped at `MAX_BODY_BYTES` 4.4 MB). |


## 2026-10-31 refresh (pre-pilot)

Six new high advisories, all reached only through the frozen `apps/mobile` Expo tree (owner decision 2026-10-25: the old mobile app is frozen; it is not deployed), turned the gate red on every branch:

| Package | Fix |
|---|---|
| node-forge ≤1.4.0 (via `expo` → `@expo/cli`): GHSA-7wch-p9px-956x, GHSA-jc66-7q78-782g, GHSA-8hrf-8g6f-7xwp, GHSA-hqq3-7jhf-c5jx, GHSA-5x38-2vff-x55p | **Fixed**: `pnpm.overrides` `node-forge@<1.4.1` → `^1.4.1` (resolves 1.4.2, a patch release). |

Newly **baselined**:

| GHSA | Package | Sev | Why acceptable, and until when |
|---|---|---|---|
| GHSA-qr28-fpjm-wq7f | decode-uri-component ≤0.5.0 (via `expo-router` → `query-string@7`) | high | The only fix is 0.5.1, which is ESM-only, while its consumer `query-string@7` is CommonJS. Forcing it would risk breaking the Expo router at runtime for no deployed benefit. Reached only through the frozen `apps/mobile` app, which is not in the deployed surface. **Expires** when `apps/mobile` is removed or unfrozen (then upgrade `expo-router`). |


## 2026-12-05 refresh

Fourteen new high/critical advisories turned the gate red on `main` (4eb2c8a5) and on every branch. All of them are reached only through the frozen `apps/mobile` Expo tree (`expo` → `@expo/cli`, `react-native` → `metro` / `@react-native/dev-middleware`, `react-devtools-core`), which is not deployed. Nothing in `apps/web`, `apps/worker` or `packages/*` depends on these packages.

| Package | Fix |
|---|---|
| ws 6.x / 7.x / 8.x (GHSA-37g9-w4hg-h9qr, via `@expo/cli`, `metro`, `react-native`, `react-devtools-core`) | **Fixed**: `pnpm.overrides` `ws@>=6.0.0 <6.2.7` → `^6.2.7`, `ws@>=7.0.0 <7.5.14` → `^7.5.14`, `ws@>=8.0.0 <8.23.0` → `8.23.0`. Patch releases within each major. 8.x is pinned to 8.23.0 (published 2026-11-12) rather than 8.23.1 (2026-11-27), so as not to pull in a release under two weeks old. |

Newly **baselined**:

| GHSA | Package | Sev | Why acceptable, and until when |
|---|---|---|---|
| GHSA-ghv9-86vm-4v8m | cross-spawn 6.0.x / 7.0.x (via `@expo/cli` → `@expo/spawn-async`, and `internal-ip` → `default-gateway` → `execa`) | critical | Command injection when spawning on **Windows** from the Expo dev CLI. CI and production run Linux, and the mobile app is frozen. Every fix (6.0.7, 6.0.8, 7.1.0, 7.1.1) was published on 2026-11-28, under two weeks before this refresh, so it is not adopted yet. **Expires 2026-12-19**: then replace these three entries with overrides `cross-spawn@<6.0.8` → `^6.0.8` and `cross-spawn@>=7.0.0 <7.1.1` → `^7.1.1`. |
| GHSA-m6qr-m48x-3xhh | cross-spawn (as above) | high | as above |
| GHSA-w3gc-668g-rf8f | cross-spawn (as above) | high | as above |
| GHSA-7c32-79xj-j3jp, GHSA-9239-v992-p74f, GHSA-9hmx-4f52-v64x, GHSA-ffhw-4r4q-5cwv, GHSA-gvrf-jx37-rjv5, GHSA-hqgx-p3r3-2cfg, GHSA-mhqm-9wj8-w7r4, GHSA-mpg7-vg3p-wc3m, GHSA-qv2w-fc3h-pm27, GHSA-wpwg-r92p-fjjh, GHSA-xm6h-2993-3ch9 | tar <8.0.0 (via `@expo/cli`) | high | Archive-extraction issues in the Expo dev CLI, which extracts only templates it downloads itself. The only fix is tar 8, a major version that `@expo/cli@0.22` does not declare, and forcing it could break the frozen CLI for no deployed benefit. **Expires** when `apps/mobile` is removed or unfrozen (then upgrade `expo`). |

## 2026-12-31 refresh

Seventeen new high advisories in six packages turned the gate red on `main` (25424f0a) and on every branch. Fifteen are reached only through the frozen `apps/mobile` Expo tree. Two are in the deployed `packages/api`: `papaparse`, which reads the CSV files that customers upload, and `unzipper`, under `exceljs`.

| Package | Fix |
|---|---|
| papaparse 5.5.3 (`packages/api`, **deployed**): GHSA-2m3w-6mh6-8j3w, quadratic time on quoted fields | **Fixed**: `packages/api` → `^5.7.2` (published 2026-12-14). Since 5.5.5, papaparse gives a file to the separator that cuts its first lines most evenly. A comma file with one short, long or blank line and a `;` or `\|` in every product name would then be cut at the wrong character. Our three CSV readers keep the former rule (`packages/api/src/lib/csvDelimiter.ts`), so every file is cut as before. `scripts/baseline-scan.ts` also stopped using papaparse's header mode, which since 5.6.1 misses headers that stand below a blank line. |
| js-yaml 3.15.2 / 4.3.2: GHSA-2xrw-5p2q-h55j | **Fixed**: `pnpm.overrides` → `^3.15.3` and `^4.3.3` (2026-12-06). |
| ws 6.x / 7.x / 8.x: GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr | **Fixed**: `pnpm.overrides` → `6.2.8`, `7.5.15`, `8.23.3`. Pinned, because the next patch releases are under two weeks old (see below). |
| node-forge 1.4.2: GHSA-4f2g-8g52-xpr2, GHSA-6pgf-8pq2-6hv6, GHSA-fmgx-xj44-xhxr, GHSA-hvfg-x766-5wj9 | **Fixed**: `pnpm.overrides` → `1.4.5` (2026-12-14), pinned for the same reason. It is the best release over two weeks old: 6 open high advisories, against 8 in 1.4.2 and 13 in 1.4.3 and 1.4.4. Two of the 6 do not affect 1.4.2 (marked below). |
| cross-spawn 6.0.x / 7.0.x: GHSA-ghv9-86vm-4v8m (critical), GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f | **Fixed**: the three entries that expired on 2026-12-19 are replaced by the overrides named in their rows, `^6.0.8` and `^7.1.1` (they resolve to 6.0.10 and 7.1.2, both of 2026-11-29). |
| shell-quote 1.8.3: GHSA-w7jw-789q-3m8p (critical), GHSA-395f-4hp3-45gv | **Fixed**: accepted in June and September, but a fix in the same major is out. `pnpm.overrides` → `1.12.0` (2026-10-02), pinned because 1.12.1 is under two weeks old. |
| form-data 3.0.4: GHSA-hmw2-7cc7-3qxx | **Fixed**, as above: `^3.0.5` (it resolves to 3.0.6, of 2026-12-08). |
| nanoid 3.3.12 (under `@react-navigation`): GHSA-28wg-ghj8-5hjv, GHSA-2v37-7h3g-55p8 | **Fixed**, as above: `^3.3.18`, the version that `postcss` already uses. |

Newly **baselined**:

| GHSA | Package | Sev | Why acceptable, and until when |
|---|---|---|---|
| GHSA-2756-j7rr-9464 | unzipper 0.10.14 (`packages/api` → `exceljs@4.4.0`, **deployed**) | high | An archive can write files outside the target folder through `Extract` and `Open.*.extract`. `exceljs` never calls them: it uses `Parse` only, in its streaming reader, and the app does not use that reader (`xlsx.load` and `xlsx.writeBuffer` go through `jszip`). The fix, 0.12.5, is outside the `^0.10.11` that `exceljs` 4.4.0, its latest release, declares. Tried as an override, and not forced: with it the streaming reader fails on an uncompressed workbook, and on workbooks cut off in the middle it waits forever more often (36 or 37 of 56, against 10 with 0.10.14). **Expires 2027-03-31**, or earlier: when `exceljs` accepts unzipper ≥0.12.5, or before any code uses `ExcelJS.stream.xlsx.WorkbookReader` or `unzipper` itself. |
| GHSA-25qv-j4h4-x525, GHSA-8862-65x6-997w | ws 6.2.8 / 7.5.15 / 8.23.3 (via `@expo/cli`, `metro`, `react-native`, `react-devtools-core`) | high | A WebSocket peer can block the process. Only the Metro / Expo dev server on a developer's machine uses it. The fixes were published on 2026-12-18. **Expires 2027-01-01** (17:28 UTC, when they are two weeks old): then change the three overrides to `ws@>=6.0.0 <6.2.9` → `6.2.9`, `ws@>=7.0.0 <7.5.16` → `7.5.16`, `ws@>=8.0.0 <8.23.4` → `8.23.4`, and remove these two entries. |
| GHSA-7v6x-962f-pq9p, GHSA-q5xr-2c22-5qfr, GHSA-wh4r-fjr5-fj52, GHSA-6jp5-wpxx-g65c, GHSA-9qhm-wq3j-j774 (from 1.4.3 on), GHSA-54mv-5qqw-jjmg (1.4.5 only) | node-forge 1.4.5 (via `@expo/cli`, and `@react-native/dev-middleware` → `selfsigned`) | high | Checks of certificates, chains and TLS peers that come from someone else. The Expo dev tools use node-forge for their own code-signing and dev-server certificates, on a developer's machine. The fixes, 1.4.6 and 1.5.0, were published on 2026-12-27. **Expires 2027-01-10** (18:29 UTC, when 1.5.0 is two weeks old): then change the override to `node-forge@<1.5.0` → `1.5.0`, which fixes all six, and remove these entries. |
| GHSA-343g-5v7x-x325, GHSA-5qxq-cgm8-6j7r | tar <8.0.0 (via `@expo/cli`) | high | As the eleven `tar` rows of 2026-12-05: the only fix is tar 8, a major version that `@expo/cli@0.22` does not declare. **Expires** when `apps/mobile` is removed or unfrozen (then upgrade `expo`). |

**Renewed.** The rows of 2026-06-27 were due for review on 2026-09-27. Seven of them are still needed. Two of 2026-09-08 get a date too, because a fix in the same major is out:

| GHSA | Package | Sev | Why acceptable, and until when |
|---|---|---|---|
| GHSA-gpj5-g38j-94v9 | drizzle-orm 0.38.4 (**deployed**) | high | SQL injection through identifier and alias names that come from a user. Checked on 2026-12-31: outside tests, `sql.identifier()` is called only in `packages/api/src/lifecycle/machines.ts`, with names fixed in the code, and every `.as()` and `alias()` gets a literal. The fix, 0.45.2, is a breaking 0.x release. **Expires 2027-03-31**, or before any code builds an identifier or alias from input. |
| GHSA-34x7-hfp2-rc4v, GHSA-83g3-92jg-28cx, GHSA-8qq5-rm4j-mr97, GHSA-9ppj-qmqm-q256, GHSA-qffp-2rhf-9h96, GHSA-r6q2-hw4h-h46w | tar 6.2.1 (via `@expo/cli`) | high | As the other `tar` rows: fixed only from 7.5 on, a major version that `@expo/cli@0.22` does not declare. **Expires 2027-03-31**, or when `apps/mobile` is removed or unfrozen. |
| GHSA-73wf-gq98-2v4g, GHSA-c83g-rgw3-j3cx | browserslist 4.28.2 | high | Runs only while building. One needs an endless stream of different queries, the other an untrusted `browserslist-stats.json`; we have neither. The audit reaches it only through `apps/mobile`. A fix in the same major exists (4.28.7), but the same copy serves `autoprefixer`, which writes the CSS of the deployed web app, and it brings new browser data along. **Expires 2027-03-31**: before then, update it in a change of its own that compares the built CSS. |

**Pruned.** Twenty-nine entries whose package is already patched. An audit without the ignore list no longer reports any of them: next (7), @xmldom/xmldom (5), fast-uri (6), brace-expansion (3), nodemailer (2), js-yaml (GHSA-52cp-r559-cp3m, GHSA-5p4m-2wfm-xmqj), ws (GHSA-96hv-2xvq-fx4p), undici (GHSA-vxpw-j846-p89q), braces (GHSA-vfj7-8cjw-p6xm), node-forge (GHSA-86w9-cpqp-85rv). Their rows above stay as history.

Result: `pnpm audit --prod --audit-level=high` exits 0. The ignore list went from 64 entries to 38. An audit without the list reports exactly these 38.
