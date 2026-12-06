# INV · open pull requests inside each boundary

As of 06.12.2026, about 11:45 UTC, with `main` at `a33d3074`. Three readings stand behind this file, matched
against the write boundaries, the reserved lists and the named seams of `WORKPLAN.md` (`packages.json`):

- **The list of open pull requests** of the repository at 09:45 UTC (the GitHub REST API), and what the
  owner merged after it: 394, 344, 346, 345 and 395, and then 349 and 348 (read from `main`'s own history;
  the list on GitHub was not read again). `INV-00` opened draft 397 at about 10:50 UTC.
- **The branches themselves, with git.** For every pull request whose branch was already fetched in the
  lead's checkout, its files were listed from the commit where it left its base
  (`git diff --numstat $(git merge-base <base> <head>) <head>`) and its merge with `main` was tried, at
  `c284adfc` and again at `a33d3074` once 349 and 348 were merged
  (`git merge-tree --write-tree --name-only a33d3074 <head>`). The head and its date stand beside each.
  Nothing was fetched for this file: a head can be older than the pull request is today.
- **"Not re-read"** marks a pull request whose branch was not among the fetched refs. What is said of it is
  the reading of 28.11.2026 (the changed-file lists of that morning), carried over.

Use the file to know whom you may meet. Check again before you start and before you finish, because this list
ages quickly:

```bash
gh api "repos/{owner}/{repo}/pulls/<number>/files" --paginate --jq '.[] | "\(.status)\t+\(.additions)\t-\(.deletions)\t\(.filename)"'
```

## Merged since 28.11.2026, and what each left inside a boundary

All on 06.12.2026, except 385, 383 and 386, which merged on 28.11.2026 after this folder's pin. A session
that starts from current `main` has them; `CHANGES.md` says what each package
does about them. Line counts are each merge against its first parent.

| # | What it is | What it left inside a boundary, a reserved list or a seam |
| --- | --- | --- |
| 385 | The branch strip's active row (a contrast fix) | Nobody's: `apps/web/e2e/W3-01.spec.ts` (+49 −1: the test that runs axe on the desk and on the pay run with the branch strip). |
| 383 | A lazy tenant guard at start-up | `INV-06`, seams: one dependency line in `apps/web/package.json`, and `pnpm-lock.yaml` (+3). |
| 386 | The outbox honours a notice's expiry | Nothing. |
| 258 | The server-side ₪ strip for receiver and chef | Nothing. (`routers/catalog.ts`, `orders.ts`, `recovery.ts`.) |
| 363 | No % for the receiver on dock prices | `INV-01`, reserved: `[invoiceId]/dock-price-notes.tsx` (+2 −1) now reads the server's `aboveUsual`. |
| 370 | The chef gets no invoice image link in pending invoices | Nothing. |
| 384 | The home's pay-run row equals the page it opens | Reserved for `INV-00` and `INV-03`: `routers/payRun.ts` (+28 −2), a comment in `invoices/state.ts` (+6 −2). The home's total is fixed. |
| 388 | The audit gate | `INV-06`, seam: `pnpm-lock.yaml` (+18 −15). |
| 356 | A notifications settings page and push | Reserved for `INV-04`: `settings/notifications/**` (new). One dependency line in `apps/web/package.json` (`INV-06`'s seam). |
| 359 | The no-order rule at "₪5,000 ומעלה" | Immutable: `approvals/engine.ts` (+5 −3). The rule fires at or above its amount. |
| 389 | Honest `null` types for the staff ₪ strip | `INV-01`: one line of `[invoiceId]/page.tsx` (a null guard on the VAT note). `INV-02`, reserved: `close/page.tsx` (+10 −2). |
| 369 | Every ₪ screen reads the decision table | `INV-00`: `routers/approvals.ts` (+27 −71: `claimsByRow` returns `{ amounts, claimed }`; `claimed` on the queue row). `INV-04`: `approvals/vocab.ts` (+8 −3), `__tests__/vocab.test.ts` (+22), two lines of `main`'s `approvals/list.tsx`, `decision.approveClaimed` in `messages/approvals`. Reserved: `approvals/awaiting.ts`, `lib/claims.ts`, `invoices/state.ts`, `match/consolidated.ts`, `routers/payRun.ts` (+36 −35). |
| 393 | One test's assertion | Nothing. |
| 390 | Follow-ups of 384: the payable badge, one read per branch | `INV-03`: `pay-run/page.tsx` (+10 −2: the branch strip in its own `Suspense`, with `monthOffset`). Reserved: `routers/payRun.ts` (+114 −37), new `payRun/jit.ts`. |
| 392 | A follow-up of 356 | Nothing. |
| 190 | Multi-page documents on every intake path | `INV-00`: `routers/approvals.ts` (+36 −1: `pageQuestion`, a refusal in `decide()`, `pageHeld`), `routers/invoices.ts` (+9 −5: the tenth state, `included`). `INV-01`: `[invoiceId]/page.tsx` (+18 −1: the page-question note), `messages/invoices/he.ts` and `en.ts` (+6 each: the group `pageQuestion`, the word `state.included`). `INV-02`: `(register)/columns.tsx` (+9 −3), `page.tsx` (+1), `register-client.tsx` (+1 −1), the columns test (+11 −1). `INV-03`: `pay-run/page.tsx` (+26), `messages/payRun` (+8 each: two hold reasons). `INV-04`: `main`'s `approvals/list.tsx` (+12 −1), `messages/approvals` (+3 each). `INV-05`, seams: `lib/features.ts` and `pilot-setup.ts` (+2 each: the key `multiPage`). Reserved: `routers/payRun.ts` (+56 −7), `invoices/state.ts`, `match/buildMatchInput.ts`, `lifecycle/predicates.ts`, `apps/web/lib/supabase/server.ts` (+7) and its new test. New and in no boundary: `packages/api/src/documents/**`. |
| 394 | A cron prune in the job queue | Nothing. |
| 344 | This folder, as it was on the morning of 06.12.2026 | Documents only. The folder is still read from its branch (`README.md`, "Where this folder lives"). |
| 346 | DS3-00, the tokens of the clean finish | Nothing inside a boundary. |
| 345 | DS3-01, the shared components | `INV-02`, reserved: `apps/web/lib/components/table/**` (six files). The preferences store and the components are on `main`. |
| 395 | Calmer typography outside the DS3 files (no weight above 600) | A class name, in place, in `[invoiceId]/cockpit.tsx` and `correction-client.tsx` (`INV-01`), `pay-run/page.tsx`, `selection.tsx` and `error.tsx` (`INV-03`), `lab/desk/**` and `lib/components/desk/Peek.tsx` (`INV-04`). |
| 349 | DS3-02, the shell. It carried DS3-06's settings screen: the head read for 353 (`04dcd181`) is inside it | Nobody's, and cited in this folder: `apps/web/lib/hotkeys.ts` (+68 −15: `[` moves the side menu's rail and yields on `/dashboard/invoices/…`), `apps/web/app/dashboard/layout.tsx` (+119 −103), `apps/web/app/dashboard/nav.tsx` (13 lines now; the menu is the new `apps/web/lib/nav/shell/**`). The side menu is a 64 px rail from 1024 to 1279 px (`SPEC.md` §4.1). Reserved: `apps/web/lib/components/palette/**` (nine files; `INV-03`), `apps/web/app/dashboard/settings/**` (31 files, `form.tsx` and `rules-panel.tsx` deleted; `INV-04`), `packages/api/src/routers/settings.ts` (+390 −2; `INV-05`). Seams of `INV-04`: `apps/web/e2e/W1-04.spec.ts` (+10 −5), `demo-path.spec.ts` (+2 −1). |
| 348 | DS3-03, the owner's home | Seams of `INV-04`: `apps/web/e2e/W1-05.spec.ts` (+66 −58), `demo-path.spec.ts` (+9 −4). Reserved for `INV-02`: `apps/web/e2e/pilot-unread-invoices.spec.ts` (+1 −1, line 48). New and nobody's: `apps/web/test/stripTags.ts`. |

Merged before 28.11.2026 and named in this folder: 371, 306, 264, 360, 355, 367, 341, 364 and 381.
Closed without a merge on 05.12.2026: **120** (the consolidated pool and the note parser).

## The bases of this batch

- **`main`** holds the clean finish (346, 345), the shell (349) and the home (348). `INV-01`, `INV-02` and
  `INV-03` start from it and merge only `claude/inv-00-server-reads`.
- **397**: `INV-00`'s own draft, base `main`. Head `14d5bfa3` (11:01 UTC), which holds `main` up to
  `12464f82` and merges with `a33d3074` without a conflict. It is the base of `INV-01`, `INV-02` and
  `INV-03`: their pull requests are stacked on it, and each shows every commit of `main` that this branch
  lacks (`WORKPLAN.md`, S10, the third check). When it merges, their base becomes `main`.
- **347**: DS3-04, the approvals desk; it targets `main` since 06.12.2026. Head `f6e39ef6`, which holds
  `main` at `a33d3074`; it merges with `claude/inv-00-server-reads` without a conflict. It is `INV-04`'s
  base, and the DS3-04 session keeps taking `main` into it.

## The open pull requests named below

| # | Base | Head as read (its date) | What it is |
| --- | --- | --- | --- |
| 181, 187 | `main` | `135acfbf` (31.10), `87c705f1` (07.11) | People's proposals on the money format (immutable files) |
| 194 | `claude/ux-w2-10a-hpr-attack-setup` | not re-read | `ux(W2-10a)`: claims at decision time. An old stack, 449 files on 28.11 |
| 198 | `claude/ux-g-05-write-kernel` | `ebed6644` (31.10) | `ux(G-05)`: `invoices/state.ts`. An old stacked draft; the same content is on `main` |
| 201, 204, 212 | `main` | `3f44f910`, `f8f30925`, `bed20c5b` (all 11.11) | Old drafts of the copy system (W2-13a, W2-16, W2-13) |
| 237 | `main` | not re-read | A person's schema proposal (batch 0): `packages/db/src/schema.ts`, `__tests__/fixtures.ts` |
| 241, 252 | old stacks | not re-read | People's schema proposals (H-03, H-04). About 1,590 files each from an old base |
| 251 | `main` | `68626397` (11.11) | W2-08, the task spine. An old draft |
| 263, 362 | old stacks | not re-read | People's proposals on the month close (H-07, H-07b) |
| 299 | `main` | `deb3416f` (08.11) | A person's proposal on `cross-tenant.attack.test.ts` (immutable) |
| 347 | `main` | `f6e39ef6` (06.12) | DS3-04, the approvals desk. Draft; see "The bases" |
| 350 | `main` | `8bb5e37e` (21.11) | DS3-05, the delivery check on a phone. Draft; merges with `main` without a conflict |
| 351 | `main` | `3b17d1dd` (21.11) | DS3-07, the typeface. Draft |
| 353 | `main` | `04dcd181` (21.11) | DS3-06, settings and the preferences store. The head as read is inside `main` since 349 merged; whether the pull request is still open was not read again |
| 373 | `main` | `cab9ecce` (21.11) | `feat(G-04 Q5)`: "נבדק" on consolidated review items. Draft; one conflict with `main` |
| 374 | `main` | `a0315264` (21.11) | G-14 Q1: an undecided gap is "to decide", never "אפשר לבקש". Draft; needs the owner's sign-off; seven conflicts with `main` |
| 380 | `main` | `4858d662` (28.11) | A person's proposal (W2-03 / G-15b): the owner's pay-approval gate in `payRun.markPaid`. Draft, 7 files; merges with `main` without a conflict |
| 391 | `main` | not re-read | dependabot, 40 updates in one directory |
| 397 | `main` | `14d5bfa3` (06.12) | `INV-00`. Draft; see "The bases" |

The pull requests 350, 351 and 353 were stacked on `claude/ds3-01-components` and target `main` since 345
merged. 349 and 348, which were stacked there too, merged on 06.12.2026 and are in the table of merged pull
requests above.

**The old stacks (194, 241, 252, 263, 362).** Their bases are older than the screens of this area, so their
lists show whole folders as "added" although the files are on `main`. They are people's pull requests and are
never a base. They were not re-read on 06.12.2026; what follows about them is the reading of 28.11.2026. They
need no action, unless one of them is revived and rebased while you work.

## INV-00

In the boundary:
- **347**: `packages/api/src/routers/approvals.ts` (+9 −1 against `main`: four select fields of `myQueue` and
  the spread that nulls `unitPriceExpected`). The DS3-04 session resolved it against `main` on 06.12.2026,
  and the desk's branch merges with yours without a conflict. What you do: `WORKPLAN.md`, S1.
- **198**: `packages/api/src/invoices/index.ts` (+1). An old stacked draft; the same content is on `main`.
- **194, 263, 241, 252, 362** (not re-read): `routers/invoices.ts`, `routers/approvals.ts`,
  `invoices/index.ts`. Old stacks.

Reserved files of yours, changed by others (you read them, never edit them):
- **374**: `lib/claims.ts` (+23 −1), `match/consolidated.ts` (+10 −2), `routers/payRun.ts` (+3 −1). As read
  it conflicts with `main` in all three, so it will change before it lands. It moves how an invoice's cap is
  split: take the open ₪ from `awaitingDecisionDetail`, never from a sum of your own.
- **373**: `match/consolidated.ts` (+59 −2).
- **380**: `routers/payRun.ts` (+32 −1, in `markPaid`), `approvals/payApproval.ts` (+63 −3).
- **212**: `match/persist.ts` (+87 −18). An old draft.
- **237** (not re-read; a person's): adds `discrepancies.escalated_from_role` and edits
  `__tests__/fixtures.ts`. Keep the pass-on read behind one function, and your test helpers in
  `invoice-area.fixtures.ts`.

No seam file of yours is in an open pull request.

**The coverage fragment.** No branch read on 06.12.2026 adds a `coverage/IA-*.ts` file but yours.

## INV-01

In the boundary: nothing in a branch that was re-read. **194, 263, 241, 252, 362** (not re-read) list the
folder `[invoiceId]/`, `apps/web/lib/components/invoice/**`, `apps/web/e2e/W2-02.spec.ts` and
`messages/invoices/he.ts` and `en.ts` from old bases.

On a seam file:
- **204**: `apps/web/lib/copy/budget.allow.ts` (listed as added; it is on `main`). An old draft. Nothing to do.

Reserved files inside your folders, changed by others (never edit them):
- `[invoiceId]/consolidated-panel.tsx` and its test: **373** (+19 −3; +42 −7) and **374** (+15 −3; +42).
  Both conflict with `main` in the test file as read.
- `[invoiceId]/review-button.tsx`: **373** adds it (+57).

No file in common, and it changes what you build:
- The merged **349** (the shell): `apps/web/lib/hotkeys.ts` yields `[` on this route, and the side menu is
  a 64 px rail from 1024 to 1279 px, which changes the frame's numbers (`SPEC.md` §4.1). The preferences
  store is on `main` since 345, and the settings screen (**353**'s) since 349; read the store through
  `usePrefs()` and `singleKeysEnabled()`.
- **397** (`INV-00`): the names you read. Merge it before each slice that reads a new one.

## INV-02

In the boundary: nothing in a branch that was re-read. **194, 263** (not re-read) list `hold-reasons.ts` and
its test as added and still carry the page this folder replaced
(`apps/web/app/dashboard/invoices/page.tsx`): merged as they are, the route would have two pages. Say so in
your pull request; do not fix it. **241, 252, 362** (not re-read) list every file of `(register)/`.

On a seam file:
- **204**: `apps/web/lib/copy/screens.ts`, `apps/web/lib/copy/budget.allow.ts`. An old draft.
- **194, 263, 241, 252, 362** (not re-read): `messages/invoices/he.ts` and `en.ts`; in three of them also
  `apps/web/e2e/W2-02.spec.ts`, `apps/web/e2e/ia/screens.ts` and `budget.allow.ts`.

Reserved files of yours, changed by others:
- `apps/web/e2e/pilot-unread-invoices.spec.ts`: the merged **348** changed one line of it (+1 −1, line
  48). Your screen keeps what the spec reads.
- `apps/web/lib/components/desk/**`: **347** (ten files; the desk's own).

No file in common, and it changes what you build:
- **373, 374**: the consolidated panel and its wording. Your sentence for a consolidated invoice has to agree
  with what is on `main` when you ship.
- The merged **341**, **306** and **264**: an allocation number can be "already asked for". The card's line
  "צריך לבקש מהספק" must not contradict it.
- **397** (`INV-00`): `place` can be `null`, and a row carries `pageQuestionOpen`.

## INV-03

In the boundary:
- **380** (a person's proposal: the owner's pay-approval gate in `payRun.markPaid`; 7 files, three of them
  yours): `apps/web/app/dashboard/approvals/pay-run/selection.tsx` (+9 −2: one import, and the function
  `errText` at `:100-101`), `apps/web/lib/i18n/messages/payRun/he.ts` and `en.ts` (+1 each: the key
  `batch.ownerOnly`). Checked on 06.12.2026: it merges with `main` at `12464f82`, at `c284adfc` and at
  `a33d3074` without a conflict, and its three files apply unchanged (`main` changed two class names in `selection.tsx` and
  added its eight message lines in other groups). Only a person merges it. What you do: read it before you
  start, and keep your own edits to those three files small and away from those hunks. No control of yours
  records a payment.
- **194, 263, 241, 252, 362** (not re-read): `pay-run/page.tsx`, `selection.tsx`, `error.tsx`,
  `export-button.tsx`, `messages/payRun`, `apps/web/e2e/W2-03.spec.ts`. Old stacks.

On a seam file:
- **204**: `apps/web/lib/copy/screens.ts`, `apps/web/lib/copy/budget.allow.ts`. An old draft.

The router you read and never edit (`packages/api/src/routers/payRun.ts`): **380** (+32 −1) and **374**
(+3 −1; it conflicts with `main` as read). Reserved too: `apps/web/lib/components/palette/**`, which the
merged **349** changed (nine files).

No file in common, and it changes what you build:
- **374**: the figure in "פער של ₪X" can move again. Print what the server returns.
- The personal density setting (**353**'s, on `main` since 349 merged) meets "dense rows for the
  bookkeeper". Read the default through the store.
- The merged **348** (+66 −58) and **347** (+3 −1): `apps/web/e2e/W1-05.spec.ts`, which reads your screen
  at `:352-360` on `main` and at `:354-362` on the desk's branch (the home's "to pay" figure must appear
  in the page's text). The file is `INV-04`'s seam, for the desk's
  assertions only, and not yours to change.
- `apps/web/e2e/W3-01.spec.ts` (on `main`, nobody's) runs axe on your page with the branch strip.

## INV-04

In the boundary:
- **347** (DS3-04, at `f6e39ef6`): the whole desk. It is your base. Build on its head and edit nothing
  through its branch. Since 06.12.2026 it holds `main` (at `a33d3074`, the shell and the home with it) and
  `main`'s `claimed` label and page-question block (`WORKPLAN.md`, S10).
- **194, 263, 241, 252, 362** (not re-read): `messages/approvals`, and in three of them files of the desk as
  it was before DS3-04. Old stacks.

On a seam file (in each: only the assertions that read the desk's head, groups or rows are yours):
- `apps/web/e2e/W1-05.spec.ts`: **347** (+3 −1), and the merged **348** (+66 −58).
- `apps/web/e2e/demo-path.spec.ts`: **350** (+34 −1), **347** (+3 −2), and the merged **348** (+9 −4) and
  **349** (+2 −1).
- `apps/web/e2e/W1-04.spec.ts`: the merged **349** (+10 −5).
- `apps/web/lib/copy/screens.ts`, `apps/web/lib/copy/budget.allow.ts`: **204**. An old draft.
- The edits of 347, 348 and 349 are on your base (`f6e39ef6`); those of 350 are not.

Reserved for you, changed by others: `apps/web/app/dashboard/settings/**` (the merged **349**, which carried
**353**'s settings screen), `approvals/pay-run/selection.tsx` (**380**; the file is `INV-03`'s).

No file in common, and it changes what you build:
- **374**: an undecided gap is "to decide", never "אפשר לבקש".
- **212**: `approvals/__tests__/vocab.test.ts:136` pins the decision words to the server's copy. Do not
  rename `decision.*`.
- The settings folder (DS3-06's, on `main` since 349 merged), where the sentence about the percentage's
  base belongs: it is not there, and one follow-up pull request adds it from your key (`README.md`,
  "Needs a human change"); your card states the base inside this area.
- **397** (`INV-00`): `reason`, `passedOn`, `byRouting`, `decided`, and `main`'s `claimed` and `pageQuestion`
  on a decided row.

## INV-05

In the boundary: nothing. Its folder and its message file are new.

On a seam file:
- `packages/api/src/lib/features.ts` and `packages/db/scripts/pilot-setup.ts` (the switch-off key
  `decideOnInvoice`): **350** (+4 and +2: DS3-05's key). What you do: one key in each list, on its own line
  at the end; whoever lands second keeps both lines. 194 and 263 (not re-read) edit both files from old
  bases.
- `apps/web/app/dashboard/invoices/[invoiceId]/gap-actions.tsx` and `apps/web/e2e/INV-01.spec.ts`: created
  by `INV-01` (the first is on its branch since 06.12.2026); in no other pull request.
- `apps/web/e2e/W2-02.spec.ts`, `apps/web/e2e/ia/screens.ts`: 241, 252, 362 (not re-read).

Reserved for you (`packages/api/src/routers/**`), changed by others: **380** and **374** (`payRun.ts`),
**374** (`receiving.ts`), **373** (a new `routers/consolidated.ts`), the merged **349** (`settings.ts`, +390
−2), and
**397** and **347** (`approvals.ts`, `invoices.ts`). You call the four decision procedures as they are.

No file in common, and it changes what you build:
- **347** and **397**: the decision you mount and the queue row you hand it (`claimed`, `pageQuestion`).
- The allocation field (on `main`, pull request 341) sits near the payment block of the screen you mount
  into.

## INV-06

In the boundary: nothing. Its folders are new.

On a seam file:
- `apps/web/package.json` and `pnpm-lock.yaml`: **391** (dependabot; not re-read) and **204** (+1 in
  `package.json`; an old draft). What you do: whoever lands second runs the install again and commits the
  lockfile it produces.
- `apps/web/lib/components/invoice/InvoiceScanViewer.tsx`: 241, 252, 362 (not re-read; listed as added).

## Open, with no file in any boundary, reserved list or seam of this batch

Re-read on 06.12.2026: 351, 299, 251, 201, 187 and 181. Not re-read: 254, 236, 235, 202, 197 and 31, which
had no file inside the batch on 28.11.2026 or no file list. One more draft is open since 06.12.2026: the
docs-only pull request that carries this correction.
