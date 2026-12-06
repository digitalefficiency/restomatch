# INV · corrections after the sessions started

Newest first. When an entry names your package, refresh your copy of the handoff (`README.md`, "Where this
folder lives") and read the sections it points to. Your contract is still your section of `WORKPLAN.md`.

## 06.12.2026 · first correction

**What happened.** `INV-00` and `INV-01` started on 28.11.2026 and stopped the same day: the account's weekly
usage limit ran out. Both resumed on 06.12.2026, and `INV-04` was opened that day. Meanwhile `main` moved 163
commits, to `12464f82`: the owner merged pull requests 258, 363, 370, 384, 388, 356, 359, 389, 369, 393, 390,
392 and 190; then 394, 344 (this folder), 346 and 345 (the clean finish) and 395, so `main` is at `c284adfc`.
This folder still cites `main` at `de5cfcf7` and is not re-pinned: a sentence corrected today says "at
`12464f82`", and "Lines that moved", at the end of this entry, lists the files of each package.

**The rules of this correction** (the lead's decisions; each replaces what the folder said on 28.11.2026).

- **Bases.** The clean finish is on `main`. `INV-01`, `INV-02` and `INV-03` start from `main`, merge only
  `claude/inv-00-server-reads` and open their pull request against `main`; nothing is merged from
  `claude/ds3-01-components` any more. Every branch takes `main` in through its own session, and no `INV`
  session resolves a conflict in a file that is not its own. (`WORKPLAN.md`, S10, with the two checks a
  session runs before it merges `INV-00`'s branch.)
- **The desk.** The DS3-04 session merged `main` into `claude/ds3-04-approvals-desk` and resolved its
  conflicts itself (`50130d59`); that branch also carries DS3-02's shell (pull request 349, still open).
  `INV-04`'s slice 0 confirms the merge and resolves nothing. (S10, "What the desk holds after its merge".)
- **The tenth invoice state, `included`** (pull request 190: a page "checked together" into another invoice
  of the same document, its carrier; the feature `multiPage` is a strict opt-in, off in the demo and for
  the pilot). Its ₪ is its carrier's and it has no match run, so no gap of any kind. The list draws no row
  for it in any view and never counts or sums it; `[` and `]` never stop on it; the rule lives in
  `apps/web/lib/invoices/places.ts`. The pay run keeps `main`'s row for it, at the end of its last group,
  with `main`'s sentence and button, in no sum and no count. The invoice screen shows the state word and
  one link to the carrier. Its `place` is `null`. The word, "נכלל בחשבונית אחרת", is frozen. (`SPEC.md` §2.2,
  §3.4, §4.2, §6.3; `WORKPLAN.md`, `INV-00`, "The contract".)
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
  of today: `holding.pageQuestion` and `payment.includedIn`.
- **Three lines of `check-partition.cjs` are known.** `packages.json` gives `INV-01`, `INV-02` and `INV-03`
  the base `main`; the script was not edited and prints `FAIL [base]` for the three. Any other `FAIL` line
  is real, and `--changed INV-0N` works as before. (`WORKPLAN.md`, "The mechanical check".)

**`INV-00`** (running; draft pull request 397, base `main`).
- What `main` brought into your files and your reads: `claimed` and `pageQuestion` on the queue row,
  `pageHeld` in the summary and a refusal in `decide()` (S1); the state `included`, with `tab: 'included'`
  on a list row that `counts` and `totals` leave out; two more hold kinds, `page_question` and
  `included_in`; the no-order rule's boundary; the cap split of pull request 369.
- The contract as it stands, with what you shipped on 06.12.2026: `place` is `PlaceId | null`;
  `holding.pageQuestion`; `payment.includedIn` and `payment.reasons` of ten kinds; `allocationMissing` false
  for an included invoice; `main`'s `claimed` and `pageQuestion` on a decided row; and your additions of
  28.11.2026 (`routing`, `since`, `claimBasis`, `timeZone`, `open`, `allocationRequestedAt`).
- Still to do: in `apps/web/lib/invoices/places.ts` no view holds an `included` row, the whole month
  included, and `walk` never stops on one. At `6358b300` the whole month still shows it, last.
- Read again: `WORKPLAN.md`, S1, S4 and S10; `INV-00`, "Not yours", "The contract", slices 0 to 2,
  "Acceptance"; `SPEC.md` §2.2 and §2.3; `KNOWN-ISSUES.md`, "Limits of the data" and "Not determined".

**`INV-01`** (resumed).
- Your base is `main`, you merge only `claude/inv-00-server-reads`, and your pull request goes to `main`.
- The page-question note of pull request 190 stays, with its read, its test id `invoice-page-question`
  (`dq-page-question` is the desk's) and its three frozen keys. You place it: first in the data pane at a
  desk, under the header on a phone. While it shows it holds the one filled button, and
  `gap-actions.tsx` renders a quiet link to the page in place of "להחלטה" (test id `gap-page-question`).
  That is a change to the component you pushed at `7d95023b`.
- An `included` invoice: the state word, one link to its carrier (`payment.includedIn`), no gap card, no
  stepping.
- The payment block words ten reasons; the two new ones are short strings of your own in `screen.ts`.
- A PDF's page count still does not reach the page; the request to make is now concrete. A local file's
  address needs its scheme. `dock-price-notes.tsx` reads `aboveUsual`; the VAT note has a null guard.
- Read again: `WORKPLAN.md`, S3, S4, S7 and S10; `INV-01`, "Upstream and base", "Seeing a document
  locally", slices 1, 4, 7, 8, 9 and 12, acceptance 12, 13 and 16; `SPEC.md` §2.2, §2.3, §2.7, §4.2, §4.6
  and §4.9; `KNOWN-ISSUES.md`, "The invoice screen".

**`INV-02`** (not opened).
- Your base is `main`, and you merge only `claude/inv-00-server-reads`.
- No row for an `included` invoice in any view; `place` can be `null`; the rule is `places.ts`'s, never a
  filter of yours. You keep the member `included` of `InvoiceStateKey` and its line of `STATE_TONE` (S5).
- The opening "להחלטה" comes from `firstToDecide`, which skips an invoice with a page open in the inbox; in
  that row's summary "להחלטה" becomes the link to the page.
- Read again: `WORKPLAN.md`, S3, S4 and S10; `INV-02`, "Upstream and base", "The state `included`", slice 3,
  acceptance 3 and 8, "Open pull requests to watch"; `SPEC.md` §3.2, §3.4 and §3.8; `KNOWN-ISSUES.md`, "The
  invoices list".

**`INV-03`** (not opened).
- Your base is `main`, and you merge only `claude/inv-00-server-reads`.
- `payRun.list` has ten hold reasons in a new order. An invoice included in another is listed and is in no
  sum and neither count: never take a count from the number of rows. An invoice with a page open in the
  inbox sits in the last group, and its link to the inbox is a secondary button.
- The home's "to pay" figure equals this page's: print `totals.payableIls` on the bare page and under
  `?m=`, and keep the branch strip in its `Suspense` with `monthOffset`.
- Pull request 380 is still open and still merges with `main` without a conflict. `W3-01.spec.ts` now runs
  axe on this page with the branch strip.
- Read again: `WORKPLAN.md`, S10; `INV-03`, "Upstream and base", "Not yours", "`payRun.list` on `main` since
  06.12.2026", slice 2, "Kept", acceptance 1, 2, 9 and 14; `SPEC.md` §6.2, §6.3, §6.6 and §8, point 10;
  `KNOWN-ISSUES.md`, "The pay run".

**`INV-04`** (opened on 06.12.2026).
- Slice 0 confirms the desk's merge and resolves nothing. Your base also carries DS3-02's shell.
- Two things from `main` are on the desk and stay in every form you build, the read-only variant and the
  exported decision included: the bar's `blocked` form for a row with `pageQuestion`, and the label of a
  row with `claimed`, "אשרו · כבר בבקשת זיכוי", with no ₪. The label is `main`'s and names its effect: keep it.
- `queueSummary.pageHeld` ignores the filters and `?invoice=`: never print it beside filtered counts.
- The no-order rule counts its boundary. `W3-01.spec.ts` now runs axe on the desk with the branch strip.
- Read again: `WORKPLAN.md`, S1, S9 and S10; `INV-04`, "Upstream and base", slice 0, "Kept", "Open pull
  requests to watch"; `SPEC.md` §2.7, §5.5 and §5.6; `KNOWN-ISSUES.md`, "Approvals by role".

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
   group, unsummed; on the invoice screen it shows its state word and a link to its carrier.
2. While a page of an invoice is open in the inbox, no screen sends a person to decide its gaps. On the
   invoice screen `main`'s note is the first block of the data pane and holds the one filled button. On the
   pay run the row sits in the last group and its link is secondary, where `main` draws it filled.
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
  desk's branch, read the files as `50130d59` has them, not as `a6be4080` had them.
- `INV-05`: its seams `packages/api/src/lib/features.ts` (+2) and `packages/db/scripts/pilot-setup.ts` (+2).
- `INV-06`: reserved `apps/web/lib/supabase/server.ts` (+7) and its new test; seams `apps/web/package.json`
  (+1) and `pnpm-lock.yaml` (+21 −15).
- After `12464f82`: pull request 395 (calmer typography outside the DS3 files: no weight above 600) changed
  a class name in place, moving no line, in `[invoiceId]/cockpit.tsx`, `[invoiceId]/correction-client.tsx`,
  `pay-run/page.tsx`, `pay-run/selection.tsx`, `pay-run/error.tsx`, `lab/desk/**` and
  `lib/components/desk/Peek.tsx`. Pull request 345 changed, of this batch's lists, only
  `apps/web/lib/components/table/**` (reserved for `INV-02`).
- Unchanged between `de5cfcf7` and `c284adfc`, so every line the folder cites there holds:
  `apps/web/lib/copy/**`, `apps/web/e2e/ia/**`, `apps/web/test/**`, `apps/web/lib/components/invoice/**`,
  `[invoiceId]/allocation-field.tsx`, `hold-reasons.ts`, the specs `W2-02`, `W2-03`, `W2-04`, `W1-04`,
  `W1-05`, `W1-07`, `W2-16`, `IA-01`, `AU-08-cockpit`, `demo-path`, `pilot-unread-invoices` and
  `pilot/pilot-journey`, `packages/api/src/vat/**`, `lib/roles.ts`, `lib/dueDate.ts`,
  `docs/ux/wave2/lab.sh`, `AGENTS.md` and `STATE.md`.
