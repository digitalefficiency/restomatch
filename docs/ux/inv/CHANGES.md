# INV · corrections after the sessions started

Newest first. When an entry names your package, refresh your copy of the handoff (`README.md`, "Where this
folder lives") and read the sections it points to. Your contract is still your section of `WORKPLAN.md`.

## 31.12.2026 · the parts are merged into one branch

**Why.** The area was ten open pull requests, stacked on each other, and the owner merges each by hand. All the
parts are now merged on this folder's branch, `claude/admiring-faraday-3oxulo` (pull request 398), in this order:
405 and 406, 396, `INV-00` (397), `INV-01` (401), `INV-03` (403), `INV-04` (399), `INV-05` (411), `AU-02` (413)
and `INV-02` (branch `claude/inv-02-invoices-list`). Each keeps its own commits. When 398 merges with a merge commit, GitHub marks the ones based on `main` (396, 397, 405) as merged;
the stacked ones (399, 401, 403, 406, 411, 413 and `INV-02`'s own) are closed by hand with a link to 398. No session takes `main` in by itself
any more.

- **One conflict,** in `packages/api/src/routers/approvals.ts`: 396 reads the queue inside `withJitOff`, and
  `INV-00` reads each row's gap facts right after it. Both stay.
- **Changed on the merged branch,** outside the packages' own branches: the queue's row (`SPEC.md` §5.2, proposal 21
  of the Unslop audit, approved on 31.12.2026); the last retired role word on the invoice screen, with its spec; and
  the percentage's base in the hints of the settings screen.
- **`INV-02`, `INV-05` and `AU-02` were opened and finished on 31.12.2026.** `INV-06` is not opened. "Not opened"
  in the entry below was true on 06.12.2026.
- **`AU-02` is not a package of this folder.** It touches the same screens (the page of a document that waits for its
  supplier), so it is merged and tested with them.
- **Left to the Unslop package 09** (`docs/ux/unslop/WORKPLAN.md` on `claude/unslop-audit`): the false "חסר" beside an
  allocation number that is not needed, and the words of the consolidated panel.

## 06.12.2026 · first correction

**What happened.** `INV-00` and `INV-01` started on 28.11.2026 and stopped the same day: the account's weekly
usage limit ran out. Both resumed on 06.12.2026, and `INV-04` was opened that day. Meanwhile `main` moved 163
commits, to `12464f82`: 385, 383 and 386 merged on 28.11.2026, after this folder's pin, and on 06.12.2026
the owner merged pull requests 258, 363, 370, 384, 388, 356, 359, 389, 369, 393, 390, 392 and 190. Then came
394, 344 (this folder), 346 and 345 (the clean finish) and 395 (`c284adfc`), and then 349 (DS3-02, the
shell) and 348 (DS3-03, the owner's home), and at last 347 (DS3-04, the desk), 350 (DS3-05) and 351 (DS3-07),
with 353 (DS3-06) before them: the whole first DS3 batch is on `main`, **at `45d8ad18`** when this entry was
pushed. This folder still cites `main` at
`de5cfcf7` and is not re-pinned: a sentence corrected today says "at `12464f82`", or "at `a33d3074`" where it
was read after the shell merged, and "Lines that moved", at the end of this entry, lists the files of each
package.

**The rules of this correction** (the lead's decisions; each replaces what the folder said on 28.11.2026).

- **Bases.** The clean finish is on `main`. `INV-01`, `INV-02` and `INV-03` start from `main` and merge only
  `claude/inv-00-server-reads`; nothing is merged from `claude/ds3-01-components` any more. Their pull
  requests are stacked on `INV-00`'s (397): the base is `claude/inv-00-server-reads`, and it becomes `main`
  when 397 merges. A stacked pull request shows its own files alone once `INV-00`'s branch holds the `main`
  the package merged. Every branch takes `main` in through its own session, and no `INV` session resolves a
  conflict in a file that is not its own. (`WORKPLAN.md`, S10, with the three checks a session runs on
  `INV-00`'s branch.)
- **The desk is on `main`.** The DS3-04 session merged `main` into `claude/ds3-04-approvals-desk` and resolved
  its conflicts itself (`f6e39ef6`), and the owner merged pull request 347. So `INV-04` is stacked like the
  three screen packages: it starts from `main`, merges only `claude/inv-00-server-reads`, and its base is
  `claude/inv-00-server-reads` until 397 merges. Its slice 0 confirms one clean merge and resolves nothing.
  (S10, "The desk is on `main`".)
- **The shell and the home are on `main`** (pull requests 349 and 348). The side menu is a 64 px rail from
  a 1024 px window to 1279 px, and the 248 px panel from 1280 px unless the person chose the rail. So the
  frame around every screen changed, and a "before" picture taken earlier no longer matches `main`: take it
  again on your merged base. (`SPEC.md` §4.1 has the invoice screen's numbers.)
- **The tenth invoice state, `included`** (pull request 190: a page "checked together" into another invoice
  of the same document, its carrier; the feature `multiPage` is a strict opt-in, off in the demo and for
  the pilot). Its ₪ is its carrier's and it has no match run, so no gap of any kind. The list draws no row
  for it in any view and never counts or sums it; `[` and `]` never stop on it; the rule lives in
  `apps/web/lib/invoices/places.ts`. The pay run keeps `main`'s row for it, at the end of its last group,
  with `main`'s sentence and button, in no ₪ sum and in neither the payable nor the held count (the server
  still counts the row in `totals.invoices` and in its due bucket's `count`: never take a count from the
  number of rows). The invoice screen shows the state word and one link to the carrier. Its `place` is
  `null`. The word, "נכלל בחשבונית אחרת", is frozen. (`SPEC.md` §2.2, §3.4, §4.2, §6.3; `WORKPLAN.md`,
  `INV-00`, "The contract".)
- **A page open in the inbox** (also 190). While a page of an invoice waits there, the server refuses a
  claim and a pay-as-billed on its gaps; passing a gap on stays possible. No screen of the batch sends a
  person to decide such a gap: a "להחלטה" that would open one becomes `main`'s link "להחלטה על העמוד", the
  list's opening button skips the invoice, and the desk shows the bar's `blocked` form. The message group
  `pageQuestion` and the three keys `card.pageQuestion*` are frozen. (`SPEC.md` §2.7; `WORKPLAN.md`, S3, S7.)
- **The order.** One session after another, as the week's usage allows. `INV-02` and `INV-03` open after
  `INV-01` has resumed, one at a time. `INV-05` as written. `INV-06` is not opened. (`WORKPLAN.md`, "The
  waves".)
- **The home's pay-run total is fixed on `main`** (pull requests 384 and 390): the home's row, the menu's
  badge and the chain's strip show the payable figure of the page they open. Nothing is left for the batch.
  (`WORKPLAN.md`, "Not in this batch", "Settled on `main`".)
- **The no-order rule** (pull request 359) fires at or above its amount, compared in agorot. Its stored name
  reads "חשבונית של ₪X ומעלה ללא PO" and is never printed. (`SPEC.md` §2.2.)
- **Names.** Where this folder and `INV-00`'s pushed contract differ in a name, the contract wins. Two names
  of today, as `INV-00` has them at `14d5bfa3`: **`pageQuestionOpen`** (a boolean on every `invoices.list`
  row, on every `invoices.holding` entry beside `holding`, and on `invoices.detail`) and
  **`invoices.detail.includedIn`** (`{ invoiceId, number } | null`). `Holding.pageQuestion` and
  `Payment.includedIn`, shipped at `6358b300`, no longer exist. The queue row's and the decided row's
  `pageQuestion`, which are `main`'s, keep their name.

**`INV-00`** (running; draft pull request 397, base `main`).
- **One more seam, S11** (`WORKPLAN.md`, `INV-00`, "Seams"). Pull request 347 put the desk's tests on `main`,
  and their fixtures lack your new required fields, so `main` with your branch fails the web type check in
  four files of `INV-04` (reported by `INV-01`: `desk-state`, `desk-text`, `evidence-render`, `s3a-inputs`
  under `apps/web/app/dashboard/approvals/__tests__/`). Take `INV-04`'s commit `a22c1287`, which adds exactly
  those fields, when you merge `main`; nothing else in those files.
- What `main` brought into your files and your reads: `claimed` and `pageQuestion` on the queue row,
  `pageHeld` in the summary and a refusal in `decide()` (S1); the state `included`, with `tab: 'included'`
  on a list row that `counts` and `totals` leave out; two more hold kinds, `page_question` and
  `included_in`; the no-order rule's boundary; the cap split of pull request 369.
- The contract as it stands at `14d5bfa3`: `place` is `PlaceId | null`; `pageQuestionOpen` on a list row,
  on a `holding` entry and on `invoices.detail`; `invoices.detail.includedIn`, and `payment.reasons` of ten
  kinds; `allocationMissing` false for an included or a paid invoice; `approvals.decided` rows with
  `ruleName: null` (`bc78778f`); `main`'s `claimed` and `pageQuestion` on a
  decided row; and your additions of 28.11.2026 (`routing`, `since`, `claimBasis`, `timeZone`, `open`,
  `allocationRequestedAt`).
- Done at `14d5bfa3`: in `apps/web/lib/invoices/places.ts` no view holds an `included` row, the whole month
  included, and `walk` never stops on one.
- Keep your branch merged with `main` (`a33d3074` today, and whenever it moves): three pull requests are
  stacked on yours, and each shows every commit of `main` that your branch lacks (S10, the third check).
- One acceptance line changed, by the lead's decision on the contradiction you found: against the pay run,
  the role is equal, and the days are equal except in two named cases where the holding's rule wins
  (`INV-00`, "Acceptance"; `KNOWN-ISSUES.md`, "The pay run").
- Read again: `WORKPLAN.md`, S1, S4 and S10; `INV-00`, "Not yours", "The contract", slices 0 to 2,
  "Acceptance"; `SPEC.md` §2.2 and §2.3; `KNOWN-ISSUES.md`, "Limits of the data" and "Not determined".

**`INV-01`** (resumed).
- You merge only `claude/inv-00-server-reads`. Your pull request is stacked on `INV-00`'s (397): its base
  is `claude/inv-00-server-reads`, and it becomes `main` when 397 merges. Run the third check of S10 before
  you open it.
- The frame's worked numbers changed with the shell (`SPEC.md` §4.1; slice 2, acceptance 1): at a 1024 px
  window the content box is 896 px, not 712 px, and the document stops at 428 px. Measure your frame again
  at 1024 and at 1280 on the merged base, with the rail and with the panel. The shell yields `[` on your
  route: keep it so and test it (acceptance 12).
- Your "before" pictures of 28.11.2026 no longer match `main` (395 changed class names in 84 files under
  `apps/web/app/dashboard`; 349 brought the new shell): take them again on your merged base.
- The page-question note of pull request 190 stays, with its read, its test id `invoice-page-question`
  (`dq-page-question` is the desk's) and its three frozen keys. You place it: first in the data pane at a
  desk, under the header on a phone. While it shows it holds the one filled button, and
  `gap-actions.tsx` renders a quiet link to the page in place of "להחלטה" (test id `gap-page-question`); a
  slot with no queue row reads `invoices.detail.pageQuestionOpen`. That is a change to the component you
  pushed at `7d95023b`.
- An `included` invoice: the state word, one link to its carrier (`invoices.detail.includedIn`, to
  `/dashboard/invoices/<includedIn.invoiceId>`), no gap card, no stepping.
- The payment block words ten reasons; the two new ones are short strings of your own in `screen.ts`.
- A PDF's page count still does not reach the page; the request to make is now concrete. A local file's
  address needs its scheme. `dock-price-notes.tsx` reads `aboveUsual`; the VAT note has a null guard.
- Read again: `WORKPLAN.md`, S3, S4, S7 and S10; `INV-01`, "Upstream and base", "Seeing a document
  locally", slices 1, 2, 4, 7, 8, 9 and 12, acceptance 1, 12, 13 and 16; `SPEC.md` §2.2, §2.3, §2.7, §4.1,
  §4.2, §4.3, §4.6 and §4.9; `KNOWN-ISSUES.md`, "The invoice screen".

**`INV-02`** (not opened).
- You merge only `claude/inv-00-server-reads`, and your pull request is stacked on `INV-00`'s (397): its
  base is `claude/inv-00-server-reads`, and it becomes `main` when 397 merges.
- No row for an `included` invoice in any view; `place` can be `null`; the rule is `places.ts`'s (in it
  since `14d5bfa3`), never a filter of yours. You keep the member `included` of `InvoiceStateKey` and its
  line of `STATE_TONE` (S5).
- The opening "להחלטה" comes from `firstToDecide`, which skips a row whose `pageQuestionOpen` is true; in
  that row's summary "להחלטה" becomes the link to the page. When it finds no gap although gaps wait at the
  viewer's role, the sentence stays as counted and the button is the secondary "למסך האישורים" (slice 3; a
  default, `SPEC.md` §8, point 24).
- Pull request 348 is merged: it changed one line of the reserved `pilot-unread-invoices.spec.ts` (`:48`),
  and what the spec reads on your screen is where it was.
- Read again: `WORKPLAN.md`, S3, S4 and S10; `INV-02`, "Upstream and base", "The state `included`", slice 3,
  acceptance 3 and 8, "Open pull requests to watch"; `SPEC.md` §3.2, §3.3, §3.4 and §3.8;
  `KNOWN-ISSUES.md`, "The invoices list".

**`INV-03`** (not opened).
- You merge only `claude/inv-00-server-reads`, and your pull request is stacked on `INV-00`'s (397): its
  base is `claude/inv-00-server-reads`, and it becomes `main` when 397 merges.
- `payRun.list` has ten hold reasons in a new order. An invoice included in another is listed and is in no
  ₪ sum and in neither the payable nor the held count, while the server counts it in `totals.invoices` and
  in its bucket's `count`: never take a count from the number of rows. An invoice with a page open in the
  inbox sits in the last group, and its link to the inbox is a secondary button.
- Every day count on your screen is the holding's, from `invoices.holding`, never `payRun.list`'s. Two
  cases where the two differ although the invoice has one routing and no pass-on are named in
  `KNOWN-ISSUES.md`, "The pay run".
- The home's "to pay" figure equals this page's: print `totals.payableIls` on the bare page and under
  `?m=`, and keep the branch strip in its `Suspense` with `monthOffset`. `W1-05.spec.ts` compares the two
  at `:352-360` on `main` since 348 merged.
- Pull request 380 is still open and still merges with `main` (`a33d3074`) without a conflict.
  `W3-01.spec.ts` runs axe on this page with the branch strip (since pull request 385). The settings screen
  with the personal density is on `main` since 349 merged: read the default through the store.
- Read again: `WORKPLAN.md`, S10; `INV-03`, "Upstream and base", "Not yours", "`payRun.list` on `main` since
  06.12.2026", slice 2, "Kept", acceptance 1, 2, 9 and 14; `SPEC.md` §6.2, §6.3, §6.6 and §8, point 10;
  `KNOWN-ISSUES.md`, "The pay run".

**`INV-04`** (opened on 06.12.2026).
- Slice 0 confirms the desk's merge and resolves nothing. The desk's branch is at `f6e39ef6` and holds
  `main` at `a33d3074`, the shell and the home with it. The DS3-04 session keeps taking `main` into it, also
  now that you have pushed: you merge the desk's branch again and resolve a conflict only in a file of your
  own boundary (S10).
- Three of your seam specs changed on `main` with 349 and 348: `W1-04.spec.ts` (+10 −5), `W1-05.spec.ts`
  (+66 −58) and `demo-path.spec.ts` (+11 −5). The pay-run lines of `W1-05.spec.ts`, which are nobody's, are
  `:352-360` on `main` and `:354-362` on the desk's branch.
- Two things from `main` are on the desk and stay in every form you build, the read-only variant and the
  exported decision included: the bar's `blocked` form for a row with `pageQuestion`, and the label of a
  row with `claimed`, "אשרו · כבר בבקשת זיכוי", with no ₪. The label is `main`'s and names its effect: keep it.
- `queueSummary.pageHeld` ignores the filters and `?invoice=`: never print it beside filtered counts.
- The no-order rule counts its boundary. `W3-01.spec.ts` runs axe on the desk with the branch strip (since
  pull request 385).
- The settings screen is on `main` since 349 merged, without the sentence about the percent's base: the
  follow-up pull request is now the path, after your key is on `main` (`WORKPLAN.md`, "Needs a human
  change").
- Read again: `WORKPLAN.md`, S1, S9 and S10; `INV-04`, "Upstream and base", "Seams", slice 0, "Kept", "Open
  pull requests to watch"; `SPEC.md` §2.7, §5.5 and §5.6; `KNOWN-ISSUES.md`, "Approvals by role".

**`INV-05`** (not opened).
- Your key goes at the end of each list: after `'orderQuestions'` in `FEATURE_KEYS`, after `'multiPage'` in
  `PILOT_FEATURE_KEYS`.
- A row with `claimed` shows the export's own label. For a gap whose row has `pageQuestion` you do not
  take the mount: `INV-01`'s link to the page stays. A refusal that arrives later shows the export's
  `blocked` state, with no second filled button.
- Read again: `WORKPLAN.md`, S7 and S9; `INV-05`, "Seams", slices 1 and 7, "Open pull requests to watch";
  `SPEC.md` §2.7.

**`INV-06`** (not opened): the reserved `apps/web/lib/supabase/server.ts` gained a bare-path branch and a
test, and where `multiPage` is on a file can be a PDF of up to 20 pages (`WORKPLAN.md`, `INV-06`, "Open pull
requests to watch").

**Owner decisions** (built as defaults; the owner may still turn each: `SPEC.md` §8, points 23 to 25).
1. An invoice included in another has no row on the list; on the pay run it stands at the end of the last
   group, in no ₪ sum and in neither the payable nor the held count; on the invoice screen it shows its
   state word and a link to its carrier.
2. While a page of an invoice is open in the inbox, no screen sends a person to decide its gaps. On the
   invoice screen `main`'s note is the first block of the data pane and holds the one filled button. On the
   pay run the row sits in the last group and its link is secondary, where `main` draws it filled. On the
   list, when every gap the viewer may decide sits on such an invoice, the sentence stays as counted and
   the button is the secondary "למסך האישורים".
3. The tenth state word is masculine ("נכלל בחשבונית אחרת") where the other nine and the pay run's reason are
   feminine. It is frozen; a change is the owner's word.
4. Not built, and stated in `KNOWN-ISSUES.md`: on a carrier, `invoices.detail` returns only the carrier's own
   lines; `invoices.history` has no event for "checked together".

**For the owner, from `INV-00`'s pull request 397** (both outside every boundary of this batch).
- `vatAtRisk()` still lists a page that is included in another invoice, so `vat.invoiceCase` and the home's
  missing-allocation task can say "missing" where the pay run does not (`packages/api/src/vat/`).
- `main` has two definitions of "included": the state's (the carrier exists) and the pay run's (the carrier
  exists and is not included itself). A page in a chain is `included` by its state and held for an open
  page by the pay run (`packages/charts/src/included.ts:17-23`, `routers/payRun.ts:294-297` at `12464f82`).

**Lines that moved** between `de5cfcf7` and `12464f82` (`git diff de5cfcf7 12464f82 -- <path>` shows each).
Confirm a cited line in your own checkout before you rely on it; the names beside the lines did not change.
- `INV-00`: `packages/api/src/routers/approvals.ts` (+63 −72), `routers/invoices.ts` (+9 −5). Reserved:
  `routers/payRun.ts` (+227 −74), `invoices/state.ts` (+14 −4), `approvals/engine.ts` (+5 −3),
  `approvals/awaiting.ts` (+15 −11), `lib/claims.ts` (+80 −35), `match/buildMatchInput.ts` (+69 −17),
  `match/consolidated.ts` (+8 −1), `lifecycle/predicates.ts` (+3).
- `INV-01`: `[invoiceId]/page.tsx` (+19 −2), `messages/invoices/he.ts` and `en.ts` (+6 each). Reserved:
  `[invoiceId]/dock-price-notes.tsx` (+2 −1). Nobody's: `apps/web/lib/supabase/server.ts` (+7).
- `INV-02`: `(register)/columns.tsx` (+9 −3), `(register)/page.tsx` (+1), `(register)/register-client.tsx`
  (+1 −1), `(register)/__tests__/register-columns.test.ts` (+11 −1). Seam: `messages/invoices/he.ts` and
  `en.ts` (+6 each). Reserved: `apps/web/app/dashboard/close/page.tsx` (+10 −2).
- `INV-03`: `pay-run/page.tsx` (+36 −2), `messages/payRun/he.ts` and `en.ts` (+8 each). Reserved:
  `routers/payRun.ts` (+227 −74), new `packages/api/src/payRun/jit.ts`.
- `INV-04`: `approvals/vocab.ts` (+8 −3), `approvals/__tests__/vocab.test.ts` (+22, at its end),
  `approvals/list.tsx` (+14 −3, `main`'s old desk), `messages/approvals/he.ts` and `en.ts` (+4 each). On the
  desk's branch, read the files as `f6e39ef6` has them, not as `a6be4080` had them.
- `INV-05`: its seams `packages/api/src/lib/features.ts` (+2) and `packages/db/scripts/pilot-setup.ts` (+2).
- `INV-06`: reserved `apps/web/lib/supabase/server.ts` (+7) and its new test; seams `apps/web/package.json`
  (+1) and `pnpm-lock.yaml` (+21 −15).
- Between `12464f82` and `c284adfc`: pull request 395 (calmer typography outside the DS3 files: no weight
  above 600) changed a class name in place, moving no line, in `[invoiceId]/cockpit.tsx`,
  `[invoiceId]/correction-client.tsx`, `pay-run/page.tsx`, `pay-run/selection.tsx`, `pay-run/error.tsx`,
  `lab/desk/**` and `lib/components/desk/Peek.tsx`. Pull request 345 changed, of this batch's lists, only
  `apps/web/lib/components/table/**` (reserved for `INV-02`).
- Between `c284adfc` and `a33d3074` (pull requests 349 and 348;
  `git diff c284adfc a33d3074 -- <path>`). No file under `apps/web/app/dashboard/invoices/` or
  `apps/web/app/dashboard/approvals/` changed. Seams of `INV-04`: `apps/web/e2e/W1-04.spec.ts` (+10 −5),
  `W1-05.spec.ts` (+66 −58), `demo-path.spec.ts` (+11 −5). Reserved: `pilot-unread-invoices.spec.ts`
  (+1 −1, line 48, in place; `INV-02`), `apps/web/lib/components/palette/**` (nine files; `INV-03`),
  `apps/web/app/dashboard/settings/**` (rebuilt: `form.tsx` and `rules-panel.tsx` are deleted; `INV-04`),
  `packages/api/src/routers/settings.ts` (+390 −2; `INV-05`). Nobody's, and cited in this folder:
  `apps/web/lib/hotkeys.ts` (+68 −15), `apps/web/app/dashboard/layout.tsx` (+119 −103),
  `apps/web/app/dashboard/nav.tsx` (13 lines now: the menu is `apps/web/lib/nav/shell/**`), and the new
  `apps/web/test/stripTags.ts`.
- Unchanged between `de5cfcf7` and `a33d3074`, so every line the folder cites there holds:
  `apps/web/lib/copy/**`, `apps/web/e2e/ia/**`, `apps/web/lib/components/invoice/**`,
  `[invoiceId]/allocation-field.tsx`, `hold-reasons.ts`, the specs `W2-02`, `W2-03`, `W2-04`, `W1-07`,
  `W2-16`, `IA-01`, `AU-08-cockpit` and `pilot/pilot-journey`, `packages/api/src/vat/**`, `lib/roles.ts`,
  `lib/dueDate.ts`, `docs/ux/wave2/lab.sh`, `AGENTS.md` and `STATE.md`; and every file that was in
  `apps/web/test/` on 28.11.2026.
