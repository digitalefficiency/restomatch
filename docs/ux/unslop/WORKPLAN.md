# UNSLOP · work plan

One package, one session, one branch, one draft pull request. `AUDIT.he.md` beside this file is the
contract: it holds the exact words, sizes and pictures of each of the 24 proposals. This file says who
builds what, in which files, and what to watch. `packages.json` is the same partition for a machine.

## Where it stands

**2 January 2027, 15:50 UTC. `main` is `b0950b4d`.** It holds every package except `UNSLOP-10` since 1 January (#422), and
since today the joined request #435 and #433, #436, #440, #441, #412, #442, #443. Compared line by line, on `d0c8d387`, with
what the owner approved: of the 10,251 different lines that #420 added, 143 in 41 files read differently, and a later package
changed each of them on purpose (leak screens, monthly report, credit desk, exports, messages). Nothing approved was lost. The
live site follows when the owner uploads. New work starts from `main`.

What is left, in this order:

1. **The demo's approvals page (the rest of item 1): built, in #444** (draft, `641e5aca`, from `d0c8d387`). It shows the product's
   rows of today (`approvals/who-decides.ts`), not those of the picture in the report: since 1 January an invoice without an order
   is two rows, and a consolidated invoice has its own. All eight decisions are kept, by role. Checked on a finished build of
   `814df978`: 1440, 1024, 768, 390 and 320 px in both languages, the dates on every demo page, the type check, the whole web unit
   suite (5,832 passed, 1 skipped) and the nine browser test files that open the demo (248 passed, one failed:
   `a11y.spec.ts:303`, which fails by chance on `main` too, 5 of 12 runs there and 6 of 12 here, because it measures the menu's
   badges while they fade in). The commit after it changes the opening words of one sentence, in both languages. It joins #415
   and the five design branches without a conflict. On the new `main` (`b0950b4d`) it installs, passes the type check, builds
   and passes its browser tests (`UNSLOP-02` 17, `W1-12` 20, `smoke` 73). Pictures: `img/01-demo-approvals-{1440,390}-he.jpg`.
   GitHub's browser job ended on 2 January, 15:37 UTC (job 165057541944, compared by name): 1,224 passed and 1 failed,
   `DS3-06.spec.ts:534`, which fails on `main` too. Three passed on the second try: `DS3-04.spec.ts:813`, `DS3-04.spec.ts:874` and
   `W1-03.spec.ts:131`, all on dashboard screens that #444 does not change. Every other check is green. **Left: the merge**, which the
   coordinating session arranges, and after it the private page of before and after.
2. **Two small repairs: built and checked, in `page/small-repairs.patch`. They wait for #447 and #450.** The owner approved them on
   2 January, 14:37 UTC, in the chat of the coordinating session, with their exact words (read there, in the transcript):
   - the table "לפי סוג פער" of the monthly report fits a phone whole from 320 px up, in both languages
     (`img/06-month-table-phone.jpg`). One class goes, and a browser test in `W3-08.spec.ts` measures it. On a build without the
     repair that test fails: all five sums are outside. On paper and on a wide screen every cell stays where it was;
   - "מה מחכה לך היום" is "מה מחכה לכם היום", and "מחכה לך" is "מחכה לכם": five texts, on the home, in the bell and in the search.
     The demo's home takes its words from the product. English does not change.

   Checked on `main` + #447 (`55626fbd`) + #450 (`528ef983`): type check, lint, the web unit suite (5,860 passed, 1 skipped) and 32
   browser test files on a finished build (486 passed; the three that need a development server, `W1-05.spec.ts:374`,
   `DS3-08.spec.ts:167` and `W1-04.spec.ts:448`, pass on one). Trial merges with every open design branch, #444 and #415: no conflict. **When #447 and #450
   are in `main`:** a new branch from `main`, `git am docs/ux/unslop/page/small-repairs.patch`, the tests again, one draft request (its
   text is ready in `page/small-repairs-request.md`; write the new results into it), and one line to the coordinating session when it
   is green. The request says that `reports/monthly/page.tsx` is reserved for package 6, which opens only after it. **The new branch
   is allowed:** this session may push only to `claude/unslop-audit`, and on 2 January, 15:43 UTC, the owner said yes here to one
   new branch and one request with these two repairs, and nothing else. Its name: `claude/unslop-11-small-repairs`. **Not in it:**
   the table of the suppliers on the same page. Without its least width it fits at 390 px in Hebrew and is 25 px too wide in English,
   and at 320 px it is 69 and 95 px too wide, so it needs another form (package 6).
3. **The four product pictures (item 5), a still picture on the home page, and the videos (item 2): after the five design
   branches** `claude/ui-1-small-repairs`, `claude/ui-2-dates-fields`, `claude/ui-3-tables-touch`, `claude/ui-4-tabs-page-head`
   and `claude/ui-5-loading-dishes-empty`, **and after packages 12, 13 and 6 of the same round.** They change the decision bar, the
   tabs, the page heads and the number cards (1 to 5), the steps around the counting screen (12), the approvals desk and the queue
   on a phone (13) and the monthly report (6), so a picture taken before them would be old at once. The coordinating session
   writes one line when 1 to 5, 12 and 13 are in `main`, and a second one after 6. The pictures go in together, so they wait for
   the second line, and the film stays until then. Each video needs the owner's approval, and so does every changed text.
   - **The still picture is new.** On 2 January, 13:40 UTC, the owner approved it in the chat of the coordinating session: the
     home page shows a still picture of a real screen instead of the film, until there is a new film.
   - **The 60-second film behind "צפו ב-60 שניות" goes too.** Looked at frame by frame on 2 January, in both languages: sums in
     red, gold and orange, digits that spin up to the number and count once more near the end, a red line on the edge of cards,
     and the screens of November, with a menu on top. Its ₪ stands on the left, as it should; in the two Hebrew loops it is on the
     right inside the screen. The share, 1.5%, is in the film as it is in the site's own sample month, and it stays in all four
     public places: it is labelled as an example, never a target (the head of `landing/he.ts`). The rule of `docs/ux/ds3` is for
     the product's own screens.
   - **Rehearsed on 2 January**, on a build of `b0950b4d` with #444 and on a local database that holds the site's sample month as
     a real month in the product: 150,000 purchases, 2,250 leak, 35 invoices checked, 13 with a gap. The pictures fit their places
     in both languages: `img/05-home-still-he.jpg`, `img/05-features-pictures-he.jpg` (changed in the browser only). The tools, the
     steps and the table "which picture where" are in `page/sample/README.md`. The real pictures are taken again when the
     second line arrives, and the owner sees them before they go in.
   - **Where:** `apps/web/lib/heroMedia.ts` (every file is pinned by its SHA-256 in `APPROVED_MEDIA_FILES`; `promoVideo: null`
     already hides the button and shows the link to the demo on every width; `available: false` shows the moving drawing
     `HeroMatch`, so the still picture needs a branch of its own), `apps/web/app/page.tsx` (two preloads, the button, the film),
     `(marketing)/_components/{HeroVideo,PromoVideoButton}.tsx`; the tests `w3-06-promo-film.test.ts`, `w3-06b-hero.test.ts`,
     `lib/__tests__/heroMedia.test.ts`, and in the browser `W3-06b.spec.ts` and `demo-path.spec.ts`.
4. **A reading round over the newest texts**, after the same five: the money screens, the letters, the month close and the
   exports of #435, and the sentences of #442 about goods that did not come. Proposals only, and the owner sees them first.
5. **`UNSLOP-10` (#415): after counsel's answer.** Then merge `main` into it and apply `with-invoices-cookies.patch`. Tried on
   `d0c8d387`: no conflict, the patch applies, and the new case in `consent-clearance.spec.ts` gets the switch of #415 from
   the file's `beforeEach`.
6. **The price list and five sentences on the public site:** the session that coordinates all batches has asked the owner.
   Nobody changes those lines before the answer.
7. **The list "Found on the way"**, each line only with a yes of its own.

**Taps that are not caught: repaired in `main` since 2 January, 12:53 UTC** (#443, together with Next 15.5.31). The owner approved
it in the chat of the coordinating session. Counted here again on two finished builds, the supplier's page, the settings and the
credits: 9 of 120 taps lost without the repair, 0 of 120 with it. `lost-taps.patch` stays as a record; nobody builds it a second
time.

**The browser job of `08cc7569`** (job 164553419652, compared by name): 1,100 passed and 3 failed. The old `main` had 627 and 61.
None of the three comes from this batch:

- `DS3-06.spec.ts:534` (the first screen of the settings "rules" has 156 words, the limit is 149) and `W1-01.spec.ts:358`
  (the picture of the internal lab page has another height) were on the old `main`'s list too;
- `DS3-04.spec.ts:514`, the test that was `:508` before: the browser did not register the hover over the message, in both
  attempts. On a finished build of the same commit it passes 8 of 8.

Three more passed on the second try: `W1-01.spec.ts:277` (the server refused the connection), `W3-01.spec.ts:100` (the page
took more than 60 seconds) and `W1-05.spec.ts:432` (a contrast measured once on the receipt; 12 of 12 on the finished build).

## The approval

The owner answered the report on 31.12.2026, in the audit session, in two messages:

> לבצע את חמש ההצעות החשובות ביותר

> לך לפי הדוח ותבצע את הכל
> תפתח סקשנים בהתאם

The second is wider than the first, so **all 24 proposals are approved as written**. Three things are not:

- the table "הסקיל היה משנה, אבל כבר הוחלט אחרת" and the list "טוב, ושיישאר" stay as they are today;
- nobody merges, deploys, sends an e-mail or a WhatsApp message, spends money, or touches the production
  site or its database (`AGENTS.md`);
- three things the report itself puts on hold: a new video needs the same approval as the current ones
  (item 2), the legal pages and the cookie window need counsel (items 8 and 9), and the demo's approvals page
  comes after the invoices area (item 1).

## The packages

| Package | What | Items | Wave | Branch |
| --- | --- | --- | --- | --- |
| `UNSLOP-01` | The public site: first screen, headings, buttons, pricing, plain words | 2, 3, 4, 5, 6, 7 | 1 | `claude/unslop-01-site` |
| `UNSLOP-02` | The demo looks like the product | 1, and 4 inside the demo | 1 | `claude/unslop-02-demo` |
| `UNSLOP-03` | E-mails, automations, and the role names | 10, 19 | 1 | `claude/unslop-03-mail-automations` |
| `UNSLOP-04` | The leak screen, the monthly report, the colour of asked-for money | 11, 15 | 1 | `claude/unslop-04-leaks-report` |
| `UNSLOP-05` | Orders: the list, one order, what an empty tab says | 12, 13, 24 | 1 | `claude/unslop-05-orders` |
| `UNSLOP-06` | Suppliers, the catalogue, contracts, the team | 14, 18 | 2 | `claude/unslop-06-suppliers-catalog` |
| `UNSLOP-07` | The shared finish: page titles, lines, stripes, tiles | 16, 17 | 2 | `claude/unslop-07-shared-finish` |
| `UNSLOP-08` | Receiving on the phone, and "ask RestoMatch" | 20, 23 | 2 | `claude/unslop-08-receiving-ask` |
| `UNSLOP-10` | No cookie window, one draft warning on the legal pages | 8, 9 | 2 | `claude/unslop-10-legal` |
| `UNSLOP-09` | One way to write dates, amounts and words; the invoice leftovers | 21, 22 | 3 | `claude/unslop-09-words` |

Every package starts from `main` and its pull request is based on `main`, except `UNSLOP-06`: it starts from
`claude/fix-price-import` (#406) and is based on it, because both change the catalogue and contracts.

**Why waves.** All sessions of the account share one weekly allowance, which renews on 02.01.2027 at 06:00
UTC. It ran out once, on 28.11.2026, with two sessions open. The first wave holds the five proposals the owner
chose first, together with the proposals that live in the same files. The second wave opens when sessions of the
first finish, and at the latest when the allowance renews.

The owner then asked for the next sessions at once and at max effort, on 31.12.2026:

> תפתח את הסשנים הבאים ב-max effort

So `UNSLOP-06`, `07`, `08` and `10` were opened that day, at max effort. `UNSLOP-09` still opens last, at the same
effort, because it corrects what the others leave. Max effort means more care in one session, not more agents.

**One pull request to merge.** `UNSLOP-09` merges the branches of `UNSLOP-01` to `UNSLOP-08` into its own and builds
its items on top, so its pull request carries nine packages and gets one full run of the checks. The other pull requests
stay open as drafts, for reading; when the joint one is merged, GitHub marks them as merged too. `UNSLOP-10` stays on
its own, because counsel has to approve it first. `UNSLOP-06` brings #405 and #406 with it, so the two tests that are
red on `main` are fixed in the joint pull request. `UNSLOP-08` brings #400 (the two sign-out tests). GitHub marks these
three as merged too, once their last commits are inside; if one of them got a newer commit, merge it in again first.

**The owner's private page.** The pictures of all packages, before and after, on one page that only the owner can open:
artifact `29062b55-fea5-426a-860a-c18585b3d23b`, https://claude.ai/artifact/64pTLpuH7wnRgXzSckAzLr. When a package is
finished or retakes a picture, run `page/pictures.py <folder>` and `page/build.py <folder>` (they read the pushed
branches), look at the page, and republish it. The texts are in `page/build.py`.

**After the invoices area is on `main`** (it is, since 1 January 2027; what of this is left is in "Where it stands"):
- the new videos of item 2 and the four product pictures of item 5, which show those screens;
- the demo's approvals page of item 1, which reuses the words of the card "מי מחליט על מה" (#399);
- the queue row of item 21, in `apps/web/app/dashboard/approvals/`: the `INV-04` session took it into its own
  next push. Nobody in this batch builds it.

## Rules for every package

1. **Read first:** `AGENTS.md`, `CLAUDE.md`, the top of `STATE.md`, your items in `AUDIT.he.md` with their
   pictures, the two closing tables of the report, your section below, and `docs/ux/ds3/SPEC.md` for the look.
   Where the report and the code differ, look at the running screen and say so in the pull request.
2. **Build what is written, no more.** The words in the report are final. English says the same thing in the
   same commit. Never remove information or a function that the report does not name.
3. **Stay in your files.** `packages.json` lists what you own. A file another package owns, or one under
   `nobody`, is not yours: ask the lead. A file nobody owns may be changed when an item needs it; name it in the
   pull request. The immutability list of `AGENTS.md` is never edited: write the proposal into the pull request.
4. **Items that cover the whole product are done by the owner of each file.** Apply these inside your own
   files, and only there: the date, amount and word rules of item 22; "no line, stripe or coloured tile" of
   item 17; "the page title is the name in the menu, 24 px" of item 16.
5. **Reuse the product's components and tokens.** No new colour, size or component when one exists. No
   hard-coded colour outside the tokens. All ₪ through `formatIls()` or the shared money component.
6. **Tests follow the approved change.** A test that pins the old words or look is updated and named in the
   pull request. Never skip, delete or loosen a test to get green. The copy guard's allow list only shrinks.
7. **Look at it like a person.** Run `bash docs/ux/wave2/lab.sh UNSLOP-NN` with the demo restaurant. Photograph
   every changed screen before and after, at 1440 and 390 px, in Hebrew and in English, with long text and with
   an empty state, and open each picture yourself. Compare with the proposal's picture where there is one.
   Check that nothing scrolls sideways and that keyboard focus is visible.
8. **One review.** Before the push, one independent reviewer agent reads the change against the report. No other
   agents and no workflows: the allowance is shared.
9. **One push.** Every push to a pull request starts checks that run for almost three hours. Work locally, run
   the type check, the lint, the unit tests and the browser tests of your screens, and push when they are green.
   Then open one **draft** pull request against `main`, titled `ux(UNSLOP-NN): …`, and follow its checks.
   Two checks are red on `main` for reasons that are not yours: the package audit (fixed by #405) and one unit
   test on the last days of a month (fixed by #406). That unit test also hides the rest: the job runs the packages one
   after another and stops at the first failure, so on a branch without #406 the web unit tests never start on GitHub
   (seven logs read on 31.12.2026). For them only the local run counts, so give its numbers in the pull request.
   **The browser check is always green.** Its step is allowed to fail (`continue-on-error` in `ci.yml`), and on `main`
   61 browser tests do fail (run of 28.12.2026, listed in `e2e-main-failures.txt`). Read the log of the job, not its
   colour: `e2e_compare.py` in this folder names the tests that a run breaks and `main` does not. The lead does this for
   the pull requests of `UNSLOP-01` to `08` and `10`, so nobody waits for that job.
   **Save the work before that.** Commit after every finished item and push the branch while it has no pull
   request: checks run only on pull requests and on `main`, so such a push starts none of them. The allowance can
   run out in the middle of the work, and a container that stands idle can be removed with everything in it.
10. **At most two automatic repairs** after a failed check. On the third failure stop and report.
11. **Report** to the lead session, `session_01T7Gh3B1P1pcez94Hke64Gc`, with `send_message`, once when the pull
    request is open, and at once if something blocks you: the link, the items done, the items not done and why.
    A question only the owner can answer goes to the lead too, so that it is asked once.

The body of the pull request: What · Items of the report · Write boundary · Before and after · Tests · Decisions
touched · Needs a person · Not done.

Read this folder from a checkout of `main`:

```bash
git fetch origin claude/unslop-audit && git worktree add ../unslop-handoff origin/claude/unslop-audit
```

Check your own commits against the partition (writes nothing):

```bash
git fetch origin claude/admiring-faraday-3oxulo
git show origin/claude/admiring-faraday-3oxulo:docs/ux/inv/check-partition.cjs > /tmp/check-partition.cjs
node /tmp/check-partition.cjs . --manifest ../unslop-handoff/docs/ux/unslop/packages.json --changed UNSLOP-NN
```

---

## UNSLOP-01 · The public site

- Order of work: item 2 first, then 3, 4 and 7 (the words), then 6, then 5.
- **Item 2:** the title stays word for word. The videos stay the current files: they are pinned by content in
  `APPROVED_MEDIA_FILES` (`apps/web/lib/heroMedia.ts`), and new ones are a later package. The outlined button in
  the top bar applies to every page of the site.
- **Item 4:** the demo's own texts belong to `UNSLOP-02`. The name "התחילו פיילוט חינם" was set in
  `docs/ux/IMPLEMENTATION-PLAN.md:297`; on the site it stays only on the trial card of the pricing page.
- **Items 6 and 7, corrected on 31.12.2026:** the paid feature is the supplier rating, not the supplier page, which has
  no plan limit. Write "דוחות מתקדמים ודירוג ספקים" / "Advanced reports and supplier scorecards". Whether "בקרוב"
  stands beside "התראות בוואטסאפ" is the owner's answer; without one, that line stays as it is on `main`.
- **Item 22 in your files:** the receiver is an area, not a person: `landing/he.ts` 169, 200 and 228.
- **Item 5:** everything except the four pictures. The drawings they will replace stay until then; do not leave
  an empty place. No tile around an icon, no red line, amounts in ink, the two results of the calculator in one
  white card.
- **Item 6:** the terms of the trial are frozen until after the pilot (`docs/ux/wave3/W3-06.md:21`). One repeat
  goes; no term changes.
- The numbers of the sample month (1.5%, ₪2,250) are a decision and stay. They come from
  `(marketing)/_components/sampleMonth.ts`.

## UNSLOP-02 · The demo

- Leave `/showcase/approvals` as it is; its new version waits for #399 and will be a second step of this
  session. Its name in the demo's menu is still "אישורים".
- In that second step the list "החלטות אחרונות" shows **roles, not people's names**, and the product's words for
  a decision, "נוסף לבקשת הזיכוי" and "שולם כפי שחויב", not "אושר" and "נדחה". The proposal's picture shows names;
  the owner's decision of 28.11 (`docs/ux/inv/README.md`, decision 4, on the invoices branch) is roles.
- "מעקב אספקות" leaves the menu and the opening page. Its address leads to the demo's opening page, so that an
  old link does not break.
- The titles "מה מחכה לך היום" and "מחכה לך" are approved in the singular.
- Every number on the demo comes from its data, never typed by hand (`showcase/__tests__/numbers.test.ts`).
- The line above the button at the end, and the button "בדיקת דליפה חינם", are in item 4. The button in the
  demo's top bar is outlined, as on the site, so that one filled button is left on a screen.

## UNSLOP-03 · E-mails, automations, role names

- Never send a mail. Render the templates to files with sample data and photograph them at 600 and 390 px.
- The daily summary has one name, "סיכום יומי", in the subject, in the mail and in the settings.
- `packages/api/src/notifications/outbox.ts` and `apps/worker/src/cron.ts` are immutable.
- You own the role names in `apps/web/lib/roles.ts`: בעלים, ניהול, הנהלת חשבונות, קבלת סחורה, מטבח. About 18
  files print them: open those screens and check that the longer names fit.
- **Item 19:** the labels "מה זה עושה", "מתי" and "מי מקבל" come from `docs/ux/automation/AU-01.md:101`. Their
  content stays, the labels go. The switch is drawn at 44×26, and its touch area on a phone stays 44 px high.
- Pull requests 201 and 212 (11.11.2026) also change the mail templates. Do not merge them; name the overlap.

## UNSLOP-04 · The leak screen and the monthly report

- The small chips of item 11 come from `docs/ux/wave2/W2-09.md:153`. Their numbers move to the list.
- Nothing disappears: every filter is in "סינון"; export, saved views and full screen are in "⋯".
- The parts under `apps/web/lib/components/views/` serve other screens too. Check each one that uses them.
- **The colour rule** (items 15 and 17): in `packages/ui-tokens/src/semantic.ts`, `claimed` (asked for, not back
  yet) becomes ink. Green is only for money that came back (`docs/ux/ds3/SPEC.md:48`). Three tests pin the old
  rule: `ds3-clean.test.ts`, `ds-foundation.test.ts`, `ds3-kit.test.ts`. `caught`, `credited` and `returned` do
  not change. `AGENTS.md:104-108` still says that claimed money is green: write the new sentence into the pull
  request for a person to add.
- **A change against last month** keeps the rule of the shared kit (`lib/components/money/Delta.tsx`), of the home
  card (`hero/LeakHero.tsx`) and of the proposal's picture: a rise is in ink with a red arrow, a fall is green.
  "Green only for money that came back" in item 15 is about amounts by their state, such as asked-for money.
- No change to the leak SQL (`packages/charts/**`) or to what counts as a leak. The numbers stay the same.
- Moving the "הוכחה" tab into the report was decided on 07.11, and it is not part of this package.

## UNSLOP-05 · Orders

- On a 1440×900 screen 12 orders should be visible (8 today), and on a phone four (one and a half today).
- **"דורש טיפול" also counts an order the supplier changed** (`packages/api/src/orders/views.ts`). The number
  beside the tab, the list and every other place that prints this count must agree. Server change: the
  tenant-security gate applies, with a test for the new case.
- **Item 13, why an order sent by hand reads "לא נשלחה לספק":** nothing is queued for it, so
  `orders.sendStatus` returns `none` (`sendStateOf`, `packages/api/src/routers/orders.ts:513`). The badge then shows
  "recorded" and `SendStatusNote` prints the wrong sentence; before the answer arrives the page guesses `queued`
  (`detail-client.tsx:93`). The list knows better because it reads `sentManually` (`routers/orders.ts:602`). Passing
  `sentManually` to the badge alone does not fix the page.
- The order code stays in every row (decided).
- `messages/supplierConfirm` also feeds the page the supplier sees. Change only the strings of the order page.
- The incoming-invoices screen is yours for item 24 and for its title, "חשבוניות נכנסות" (item 16). The right
  alignment of the WhatsApp paste example (item 22) is yours too.
- `packages/api/src/orders/importPo.ts` belongs to pull request 380.
- **The owner's answer of 31.12.2026, given in this package's own session: yes to a "טופל" mark.** Built in `9048cde5` to
  `4ee45576` (#414): "סימון כטופל" on the order page takes the order out of "דורש טיפול", count and list together, says who
  and when, and can be undone. Owners, managers and chefs may mark. The lead read it as the independent review that it had
  not had, with its tests and pictures: the roles, the tenant isolation, the row lock (every member procedure runs in one
  transaction) and the log's index are right. One correction, which UNSLOP-09 makes when it joins these commits, because its
  pull request is the one that is merged: `packages/api/src/audit.ts` says that new code never writes to `audit_log`
  directly. So the two names, `order.supplier_changes_handled` and `order.supplier_changes_reopened`, join `AuditAction`
  under "Orders (W2-06)", and `setChangesHandled` writes through `recordAudit`, which gets an optional `at`: the time
  under the lock (`clock_timestamp()`) has to stay, or two quick taps could be stored in the wrong order.

## UNSLOP-06 · Suppliers, the catalogue, contracts, the team

- Pull request 406 changes the two import screens and the words of the catalogue and of contracts. Your branch
  starts from `claude/fix-price-import` and your pull request is based on it. That session may push once more: fetch
  and merge it again before your own push. If #406 is on `main` by then, base the pull request on `main`.
- The role names come with `UNSLOP-03` (`apps/web/lib/roles.ts`). On your branch the team screen still shows the old
  ones: do not change them, and say so beside the picture.
- "הזמנה חדשה" stays the primary button of the supplier page when nothing waits for a decision
  (`docs/ux/wave2/W2-11.md:128`).
- The titles "קטלוג", "חוזים ומחירים" and "כרטסת ספקים" of item 16 are yours.
- `messages/team/he.ts`: `UNSLOP-03` changes the role name quoted in `invite.subtitle`, because it names an option
  of the role select. The rest of the file, `managerNote` included, is yours.

## UNSLOP-07 · The shared finish

- Fix the source first: the fading line, the red line and the glows in `globals.css` and in `Card`, `FlowAccent`,
  `FlowBar`, `KpiCard` and `StatCard`; the title size in `Heading`. Then the screens you own.
- `FlowAccent` and `FlowBar` keep their exports while another branch still uses them.
- `globals.css` between `@tokens:start` and its end is generated: never edit that block by hand.
- The cover of the monthly report keeps its own type (decided). The rows of the home page stay as they are.
- The titles "חיבורים", "סקירת רשת" and "ייצוא להנהלת חשבונות" of item 16 are yours.

## UNSLOP-08 · Receiving on the phone, and "ask RestoMatch"

- Both tabs stay (approved). Only their content changes. Nothing changes for the owner and the manager.
- "היום" must open without a connection, as "קבלות" does today (`apps/web/lib/pwa/fieldSnapshot.ts`). Its address,
  `/dashboard`, is also the home of the owner, with amounts, and today nothing outside `/dashboard/receiving` is ever
  stored on the phone. Store it for a receiver only, keep the clean-up when someone signs out or another person signs
  in, and prove both with a test.
- `apps/web/e2e/W1-05.spec.ts` is also changed in #399 and on the branch of `INV-05`. Touch only the receiver's
  lines and name the overlap.
- Receivers never see ₪. A new or changed string that receivers see needs all four overlay languages.
- `messages/overview` is yours: its share of the plural address of item 22 is lines 132, 160, 161 and 163 of
  `he.ts`. Lines 13 and 118 are approved titles and stay.

## UNSLOP-09 · Dates, amounts and words

- Opens last, after the other nine branches are pushed. Start from `main`, then merge `claude/unslop-01-site` to
  `claude/unslop-08-receiving-ask` into your branch, one after the other, with merge commits. Do not merge
  `claude/unslop-10-legal`. If a merge conflicts, keep what both sides meant, and ask the lead when that is not clear.
- Your own commits touch only your files and your seams. For the boundary check, give the script the paths of your own
  commits: `git log --no-merges --name-only --format= HEAD --not origin/main $(git branch -r --list
  'origin/claude/unslop-0[1-8]-*') | node … --changed UNSLOP-09 --stdin`.
- **The joint pull request is #420**, open as a draft since 1 January, 00:05 UTC, first at `9e4c5d83`. Its last push is
  `452b742b` (03:34 UTC): the same, with the repaired offline tests of UNSLOP-08 (`87960f55`) and the repair of the one test
  that fails on the 2nd of a month. Only tests changed.
- Your pull request is the one the owner merges. Its text lists the packages it carries, one line and a link each.
  Before you open it: the type check, lint, all unit tests with a test database, and `apps/web/e2e/UNSLOP-*.spec.ts` of
  every package, in parts.
- The texts that still address one person, under `apps/web/lib/i18n/messages/` on `main@25424f0a` (the owner of
  each file changes its own): `ask/he.ts` 82, 83, 84, 92, 93; `dockPrice/he.ts` 3; `settings/he.ts` 136, 141, 143;
  `chain/he.ts` 9, 202, 204; `accounting/he.ts` 65; `inventory/he.ts` 46; `nav/shell.ts` 38; `nav/he.ts` 157 (154
  and 156 stay); `onboarding/he.ts` 8; `reports/he.ts` 45, 47; `suppliers/he.ts` 243; `recovery/he.ts` 23, 297;
  `landing/he.ts` 230; `showcase/he.ts` 43, 125. The approvals texts are changed in #399.
- Server texts that address one person, yours too: `packages/api/src/briefs/copy/he.ts` 21 and 23,
  `packages/api/src/notifications/send/digest.ts` 74, `packages/api/src/agent/copy/he.ts` 18 and 28. Line 22 of the
  first file, "מה מחכה לך לפני מחר", follows the owner's answer about the title "מה מחכה לך היום". The texts in
  `notifications/send/waTemplates.ts` stay: that wording is what Meta approves.
- `automations/he.ts` 89, 94 and 95 still say "למקבל הסחורה": write "לקבלת הסחורה". The same in `receiverLangs/he.ts:11`
  ("שפות למקבלי סחורה") and in `orders/he.ts` 366, where "שף" is a role.
- **Item 21:** the false "חסר" comes from `numberState` (`packages/api/src/routers/vat.ts:101`), which only asks
  whether a number is stored, not whether one is needed. That router, its test and `apps/web/lib/vat/**` are yours;
  the VAT calculation in `packages/api/src/vat/**` does not change.
- The new invoice screen (#398, #411) writes "מספר הקצאה לא נדרש בסכום הזה." itself, right above this field:
  `screen-model.ts:533`. Once both are in, the sentence stands there twice, and `copy-budget.test.ts` fails, because
  two keys hold the same text. The remedy is ready and tested: `docs/ux/unslop/with-invoices.patch` on this branch, for
  `git apply`. Whoever comes second applies it: you, if the invoice area is on `main` before you open your pull request,
  otherwise the invoice area. Name it in your pull request under overlaps.
- The allocation number field and the consolidated invoice are yours. Pull requests 373 and 374
  also change the consolidated panel: name the overlap.
- **The last sweep of item 22.** The other sessions are finished when you open, and waking one costs three hours of
  checks. So for item 22 only, you may also change single lines in the files of UNSLOP-01 to UNSLOP-08 and in files
  nobody owns: a date that does not go through `formatDay`, a retired word, an old role name, a text that addresses
  one person, "הכל", a count that can say "1 חשבוניות", and the test line or the picture that pins one of these. No
  layout, no file under `nobody`, no immutable file. The boundary script will call these files outside the boundary:
  list each one in your pull request.
- **Find them with the script**, after your own merge: `python3 -I ../unslop-handoff/docs/ux/unslop/sweep.py .`, or one
  part of it: `words`, `person`, `one`, `dates`. With everything pushed by 16:00 on 31.12.2026 merged together it found
  54, 41, 158 and 44 lines. A hit is a place to look. What was decided about them:
  - **Dates.** `formatDate` without options writes 2.12.2026: let it write like `formatDay` (02.12.2026), and
    `formatDateTime` like "02.12.2026 · 10:00". That settles most of the list. The rest ask for a short form themselves:
    `lib/components/views/labels.ts:15`, `reports/monthly/page.tsx:75`, `inventory/inventory-ui.ts:10`, the supplier's
    pages `app/s/[token]/page.tsx:99` and `app/s/c/[token]/page.tsx` 62 and 75, and the date of the daily summary mail
    (`apps/worker/src/lib/notifyHelpers.ts:50`). `e2e/UNSLOP-04.spec.ts` pins "1.1.2020 – 31.1.2020". The delivery day in the
    order steps (`orders/new/wizard.tsx` 882 and 883) is a delivery, so as a line of text it reads "ה׳ 31.12.2026"; the
    small day buttons may keep the short form. The consolidated panel is yours and still writes "12 בדצמ׳". A comparison
    such as "מול 1–30 בנוב׳" stays on the owner home, and a month alone stays too.
  - **Words.** `consolidated/he.ts` (nine lines), `recovery/he.ts`, `inventory/he.ts`, `supplierConfirm/he.ts:28`,
    `marketing/he.ts:111` and `:251`. The inbox buttons `ingest/he.ts` 12 and 34 become "שלחו {count} לקריאה" and "אשרו
    ושלחו לקריאה", the words of the message that follows them. UNSLOP-05 left them because `e2e/W2-02.spec.ts:273` pins
    "פענחו": change that line with them. "הפרשי מע״מ" becomes "פערי מע״מ" in the two mails (`endOfDayReport.ts:137`, `matchInvoice.ts:581`, your
    seams). The column "אמינות OCR" of the invoices CSV (`packages/api/src/routers/exports.ts:80`) becomes "אמינות
    הקריאה". The mail to the system's operator (`worker-heartbeat`) and "חציון" in the `admin` screens are not in the
    report: leave them.
  - **One person.** Beside the list above: `recovery/he.ts` 20 and 309, `dockPrice/he.ts:7`, `inventory/he.ts:44`,
    `ingest/he.ts` 66 and 67 ("אני מאשר: …" on a tick box becomes "אישור: …"), `leaks/he.ts:205` ("הדפס / שמור כ-PDF"
    becomes "הדפסה או PDF", as the recovery sheet says), `agent/tools/owner.ts` 196 and 198, `agent/copy/he.ts` 14 and
    16, and in the demo "בדוק מול הסכם" in two files that must stay equal (`showcase/_lib/mockText.ts:17` and
    `showcase/dashboard/suppliers/[supplierId]/_mock.ts:618`).
  - **One of a thing.** The month close still says "1 פריטים", the report's own example: `accounting/he.ts:61` and
    `en.ts:60`, shown by `close/page.tsx:171`. UNSLOP-06, 07 and 08 wrote "חשבונית אחת" for every count in their files.
    Do the same in yours (`inventory`, `recovery`, `vat`, `nav`, `scans`, `dockPrice`, two lines in `auth`), and in
    `leaks`, `orders`, `ingest`, `supplierConfirm`, `leakCheck` and `showcase`. Hebrew and English together. A plural
    reads a count that its caller already formatted (`translate.ts`, UNSLOP-08), so the callers do not change. A limit
    that is never one ("לפחות {min} תווים", "עד {n} סניפים") stays. `approvals`, `invoices` and `payRun` belong to the
    invoice area, and it also changes `catalog`, `contracts` and `settings`: leave those three as they are.
  - **What stays:** the titles "מה מחכה לך היום" and "מחכה לך" (also in `nav/he.ts` and `palette/copy.ts`) until the owner
    answers, the consent line of `marketing/he.ts:52`, the words that people type to the WhatsApp assistant, "OCR" in the
    search words of `settings/he.ts:273`, and "החציון" where a text explains what the usual price is.
  - Left from UNSLOP-01, which pushes no more: `marketing/he.ts:150` "דוחות מתקדמים ודירוג ספקים" and `marketing/en.ts:148`
    "Advanced reports and supplier scorecards" (the report's words after its correction of 31.12: the paid part is the
    scorecard, not the page). In `landing/he.ts` the receiver is no longer one man: line 169 "בקבלת הסחורה מצלמים אותה
    בטלפון. זהו."; the first sentence of line 200 "בקבלת הסחורה בודקים מה הגיע ומצלמים את החשבונית."; line 228 "מי
    שמקבלים אצלנו סחורה לא קוראים עברית. זה יעבוד?". The WhatsApp line of the same price list (`marketing/he.ts:149`,
    `en.ts:147`) waits for the owner: the lead writes to you if it changes, and without that it stays.
- **Left from UNSLOP-05** (item 24): in the inbox, the tabs "ממתין לבדיקה" and "שגיאות" still show the text of a
  restaurant that received nothing yet (`inbox/inbox-client.tsx:246`). Give each its own short line, as the orders list
  does: "אין מסמכים שממתינים לבדיקה", "אין שגיאות". #413, of the invoice area, changes the same screen: name the
  overlap. `apps/web/scripts/e2e-ingest-pwa.ts:138`, a script that people run by
  hand, still looks for the inbox under its old name.
- **What is left of items 15 and 17**, also single lines: the amber percentage in `leaks/report/page.tsx:470`, the tile
  around the icon in `(marketing)/_components/LeadForm.tsx:100`, and in your own files `inventory/control-room.tsx` 63
  and 321, `inventory/count/count-screen.tsx:907`, `inventory/inventory-home.tsx:67` and the side line in
  `recovery/claim-peek.tsx:76`. After the merge, delete what UNSLOP-07 kept only for the other branches, if nothing uses
  it any more: `FlowAccent`, `FlowBar`, the `flow` prop of `Card`, and the last rule about `flow-stream` in
  `globals.css` (`showcase/approvals/page.tsx` still names it, and belongs to the second step of UNSLOP-02).
- **What is left of item 16** (page titles at 24 px under the menu's name), single lines again. Three titles are still
  20 px by hand: `orders/new/wizard.tsx:915` and `inventory/count/count-screen.tsx` 460 and 910. Give them the class of
  the shared title, `text-title-lg`. The notification settings show two page titles: `settings/notifications/page.tsx:24`
  goes from level 1 to level 2, together with the check in `e2e/W3-03.spec.ts` that expects `level: 1` for "התראות".
  "אינטגרציות" becomes "חיבורים" in `messages/components/he.ts:26` and `messages/admin/he.ts:111`, both yours. The error
  pages keep their small titles.
- **Role names, after #408:** "נכנסתם כ־{role} ב־{branch}." (`common/he.ts:102`) reads badly with the name of an
  area. Write "התפקיד שלכם ב־{branch}: {role}." Old names are still written out in `recovery/he.ts` 190 and 246 and
  in `admin/he.ts` 235 and 236.
- **Your pull request's text:** something on the way to GitHub rewrites some links and breaks them (#408, #409, #410 and
  #414). Links with a commit hash or `?raw=true` mostly broke, and in #415 long picture links broke with the branch name
  in them too. A link to the folder arrived whole every time. So: one link to each folder of pictures, the names of the
  pictures as plain text, and read the text back from GitHub after you open the pull request.
- **Browser tests:** one dev server grows to 5 to 7 GB, and two of them side by side end with the machine killing one.
  The fast way is one finished build: `next build` once, then `next start` with the environment of `playwright.config.ts`,
  and for every spec file a fresh copy of one seeded database (`create database … template …`). Three lanes take 7 GB,
  and all 86 files took 31 minutes instead of many hours. Each lane needs its own copy of the checkout, because the
  signed-in state is a relative path. Only the start command of the configuration changes, in a local file:

  ```ts
  // apps/web/built.config.ts, never committed. BUILT_WEB is the apps/web that holds the finished build.
  import base from './playwright.config';
  import { PORT } from './e2e/env';
  export default { ...base, webServer: { ...base.webServer, command: `node node_modules/next/dist/bin/next start -p ${PORT}`, cwd: process.env.BUILT_WEB } };
  ```

  Two limits. `W1-05.spec.ts:367` needs a switch that only a dev server has. And while a finished build streams a page
  in, the same text can stand in the document twice for a moment: a test that looks right after `goto` looks inside
  `#main-content`.
  A failure that says "strict mode violation … resolved to 2 elements" is this one. Every whole run met it about three
  times, each time in other tests, on `main` as well (three in its 77 files). Run the test alone before you look further.

  And one trap: `W2-16.spec.ts` keeps a sign-in for each role in `test-results/.auth/w2-16-*.json`. Delete these files
  before a run on a new database, or it measures the sign-in page and reports that five screens grew to 27 words.

**The browser check of the joint pull request.** Green says nothing here (rule 9). When the job ends, compare its log:

```bash
gh api repos/digitalefficiency/restomatch/actions/jobs/<job id>/logs > /tmp/run.log
python3 ../unslop-handoff/docs/ux/unslop/e2e_compare.py /tmp/run.log
```

What the packages' own jobs showed, each against the 61 of `main`:

- #407: nothing new.
- #409: `W3-05.spec.ts:86`, chance. "magic link for … did not appear" with `magic-link rate limit` in the server's lines
  near it: the tests signed in as the same person too often in a short time.
- #408: `IA-01.spec.ts:112` (owner) and `DS3-04.spec.ts:508`, a slow machine. The first one measures 20 screens inside
  90 seconds and passes or fails by a few of them on every branch. The second one passed in 8 s on #409 and passes on
  the joined packages.
- #410: `DS3-00.spec.ts:196`, ours, and corrected there in `7c0ff662`: the test wanted green for money that was only
  asked for, and item 15 made it ink. Merge the branch again instead of changing the line yourself. The job of
  `7c0ff662`: 60 failed, all of them on `main`'s list, nothing new.
- #414: nothing of ours in the job of `4ee45576`, its last push. 63 failed, 60 of them on `main`'s list. The other three are
  `W1-05.spec.ts:220` and `:284`, which fail on `main` too since January began, and `IA-01.spec.ts:112` (owner), which ran
  out of its 90 seconds in both attempts.
- #417: 24 failed, 21 of them on `main`'s list. The package stands on #406, so its new names are `DS3-04.spec.ts:508`
  and `W1-03.spec.ts:231`, a slow machine (both pass on the joined packages), and `W3-01.spec.ts:100`, which ran at 22:23
  UTC: it is January then, the network table of the new month is empty, and the test fails the same way on `main`.
- #416: `W3-03.spec.ts:104`, chance. The test cuts the browser off the network and expects the "no connection" page, but
  in both attempts the page's request still reached the server (two `GET /dashboard?source=pwa` in the server's lines,
  one where it passes). No file of that kind changed, and the same code passes 10 of 10 here.
- #418 at `c5817e96`: 62 failed, 54 of them on `main`'s list. Four are ours and the fault is in the tests, not in the
  product: `UNSLOP-08.spec.ts:383` and `:494`, `W3-03.spec.ts:207` and `:226`. **GitHub's browser is Chromium 148**
  (Playwright 1.60's own), the one in our containers is 159, where all four pass. In 148 the simulated "offline" ends for
  the service worker after the first page change: the server's lines show the second page's request arriving after the cut.
  Two older tests of `W3-03` are on `main`'s list for the same reason. `:494` measured in the middle of a smooth scroll.
  Session 08 repaired the two files in `87960f55`, and with them `W3-03.spec.ts:249` and `:299`, which are red on `main`.
  The other four are not ours: `DS3-02.spec.ts:555` and
  `W1-05.spec.ts:284` fail on `main` in January too, `DS3-03.spec.ts:257` meets a month in which nothing was spent yet (no
  percentage line), and `W2-11.spec.ts:72` meets its table twice while the page streams in
  (UNSLOP-08 counted it with the content held back behind the frame: 2 of 140 loads on `main`, 2 of 70 on its branch).
- #417 at `b886a165`, its last push: 22 failed, 19 of them on `main`'s list, nothing of ours. The other three are
  `DS3-03.spec.ts:257` and `W1-05.spec.ts:284` (January) and `W1-03.spec.ts:231`, explained at #420.
- **#420 at `9e4c5d83`: 835 passed and 20 failed; on `main` it was 627 and 61.** 13 of the 20 are on `main`'s list. The other
  seven: the four of #418 above, `DS3-03.spec.ts:257` and `W1-05.spec.ts:284` (January), and `W1-03.spec.ts:231`. The last
  one never ran on `main`, because an older failure stops that file there and #405 repairs it. UNSLOP-09 measured it on
  finished builds of both, with the content of the approvals page held back: when it comes more than three seconds after
  the grey frame, the focus stays on the page area instead of the title, on both alike. GitHub's development server needs
  six to seven seconds for that page.
- **#420 at `452b742b`, its last push: 841 passed and 14 failed**, as expected, and every other check green. 11 of the 14 are on
  `main`'s list, the other three are `DS3-03.spec.ts:257`, `W1-05.spec.ts:284` (January) and `W1-03.spec.ts:231` from above.
  The six repaired offline tests pass. Five tests passed on the second try, none of them because of our change: the browser
  closed before the test began, the development server restarted for memory, `DS3-00.spec.ts:224` counts before the page
  stands, and `W1-04.spec.ts:251` and `:361` met a late answer that puts the old login cookie back. That last one is a fault
  of today's product, and #398 repairs it. **The request is marked ready for review since 06:05 UTC. It reaches `main` inside the joint request with the invoice area, see "To tell the lead of the invoice area".**

The other way round as well: of the 627 tests that pass on `main`, none is missing from these jobs without a reason. A few
have a new name because an item changed them (`W1-12` in #409, `W1-08` in #410, `W3-03` and `W1-06` in #418), twelve of
`DS3-03` do not run once its line 257 has failed, and the rest are the ones above.

**What the lead ran on the joined version**, 31.12.2026: `1a885b9b` of UNSLOP-09 with `7c0ff662` (04), `1a87e3a9` (08)
and #400, without package 10.
- Type check of the web and the API. Unit tests: web 3,392, API 4,238, worker 470 passed, none failed.
- The production build, `next start` and `verify-prod.sh`: 36 of 36.
- `check-soft-nav.mjs` on that build, in Hebrew and in English. On `main` too it stops at its first step, because the home
  has no period select any more, and its step "month offset" expects an address that the page redirects. UNSLOP-08
  corrects both. Without these two, every step passes 6 of 6 except the tabs of the supplier page, below.
- The tabs of the supplier page: 4 of 60 taps on "קטלוג" were lost in the production build, and 5 of 60 on a build of
  `main`, so this is older than our work. The page stands under `suppliers/loading.tsx`, the arrangement that hung the
  taps on the receiving page. Without that file none of 60 was lost, and every other step passed too. The cause was found
  later: "Taps that are not caught" in the last part.
- The browser suite up to `IA-01`: 3 failed that are on the list of 61, and `DS3-07.spec.ts:62` (he) once, the generated
  id of the closed "install the app" sheet in a dev server. No pass lost.
- Again on `42d5a7a7` of UNSLOP-09 with `e994e9c9` (08): type check, web 3,400, API 4,238, worker 470 and the other
  packages 858 passed, none failed. The browser suite goes on there from `IA-01`.
- **Local browser runs are much faster with the query compiler of Postgres off** (`alter system set jit = off; select
  pg_reload_conf();`). The approvals page answers in 0.25 s instead of 8 s: the count in `computeQueueSummary` compiles
  411 functions on every call, for 0 rows. #398 repairs it in the product (`withJitOff`), so nothing to do here.
- Together with the invoice area, twice. At 19:30 UTC with #398, #411, INV-02, #412, #413 and package 10: type check, web
  5,489 passed and one failed (`with-invoices.patch` corrects it), API 4,511 and worker 479 passed. At 20:46 UTC
  `6e0e48c4` of UNSLOP-09 with #398 at `17764322`, which holds #411, INV-02 and #413 by now, #412, package 10 and both
  patches below: type check, web 5,509 and worker 479 passed, none failed; API 4,520 passed (20 skipped).
- A third time at 22:40 UTC, with #398 at `e5c3eb33` and `e94cd5f0` of UNSLOP-09: type checks clean, web 5,567, API 4,526,
  worker 479 and the other packages 858 passed. Two failed: `close.test.ts:155`, which fails on `main` too in the last two
  hours of a month, and the cookie list test of #415, which met a new file of #398 (`with-invoices-cookies.patch`).
- **The last time, on the last push of both**, 00:16 UTC on 1 January: #398 at `999ab58e`, `9e4c5d83` of UNSLOP-09, package 10
  at `b43434b7` and #412, with the three patches. Type checks clean, and every unit test passes: web 5,568, API 4,527 (20
  skipped), worker 479 and the other packages 858, none failed.
- **Both together in the browser**, 03:35 to 04:11 UTC on 1 January: `452b742b` of UNSLOP-09 with `c2a7a164` of #398 and the
  two patches for the second merge, on a finished build. 97 files, 1,162 passed and 13 failed; `main` fails 60 here. Nine of
  the 13 fail on `main` in the same place, and `DS3-03.spec.ts:521` since January began. `W2-15.spec.ts:52` puts its probe
  into a page that is still streaming in, which only a finished build does (it passes on GitHub). The last two are taps that
  were not caught, `DS3-06.spec.ts:102` (settings) and `INV-04.spec.ts:457` ("ניקוי הסינון" of the approvals page). Neither
  comes from joining: see "Taps that are not caught" in the last part. So nothing clashes between the two requests.

**The whole browser suite, on `main` and on the joined version**, both on a finished build in the night of 31.12.2026 to
01.01.2027 (22:00 UTC is midnight in Israel):

| | files | passed | failed | skipped or not run |
| --- | --- | --- | --- | --- |
| `main`, `25424f0a` | 77 | 631 | 60 | 102 |
| joined, `6d681f45` of UNSLOP-09 with every package except 10 | 86 | 859 | 14 | 35 |
| the final joined version, `1e583664`, with January's data | 86 | 852 | 21 | 35 |

- Twelve of the 14 fail on `main` too, in the same run. `DS3-03.spec.ts:521` fails on `main` as well since January began
  (the owner has fewer tasks then), and `UNSLOP-09.spec.ts:332` was a race in the test, repaired in `6a68392d`.
- Of the 21 on the final version, 15 fail on `main` in January as well. The six others say "resolved to 2 elements" or
  measured before the page stood (`W2-04.spec.ts:149` and `:195`, `DS3-04.spec.ts:859`, `:945` on a phone and `:995`,
  `pilot-unread-invoices.spec.ts:73`): the doubled page of a finished build, on pages that #398 rewrites. Repeated on both
  versions at the same time: `W2-04` 48 of 48 on each, `DS3-04.spec.ts:859` failed 6 of 8 on `main` and 7 of 8 on ours,
  and the whole `DS3-04` file failed two tests on each. So it is no difference between the versions. The run was at
  `e94cd5f0`, with the order tests of `1e583664`; five more "copy budget" failures came from old saved sign-ins, and the
  whole file passes (22) without them.
- `check-soft-nav.mjs` on the final version: 21 of 24 steps passed. The supplier tabs lost one tap of 6 in Hebrew, as on
  `main`. "leaks explorer group-by" failed in both languages, because nothing is checked yet on the first of a month and the
  page shows no list; on December it passes 6 of 6 in both, and the step starts there from now on.
- The last head with a change in the product is `9e4c5d83`: `1e583664`, the last test of package 06 (`b886a165`) and that one line of the navigation
  check. Every package's last commit is in it. UNSLOP-09 saw all six of the others fail on `main` too when it repeated
  them there, `pilot-unread-invoices.spec.ts:73` in 10 of 15 tries (4 of 15 on ours).
- Nothing that passes on `main` is lost. Six tests have a new name because an item changed them: `DS3-00` "lab money
  states", `W1-06` "CLS on the deliveries list", two of `W3-03`, `W1-08` "explorer: bars total" and `W1-12` "deliveries
  ends in an end card".
- The list of 61 is from 28.12.2026, near the end of a month. The 60 of this run are in `e2e-main-failures-january.txt`,
  and 9 of them are not on the first list. `e2e_compare.py` prints a name of that kind as new, with a note.

A new name on that list is ours until the log shows otherwise: correct it, or say in the pull request why it is not. The
unit of proof for the owner is "nothing new fails", with both numbers.

## UNSLOP-10 · The cookie window and the legal pages

- The legal wording does not change. The sentences that carried the tag "[לאימות עו״ד]" move to one list for
  counsel under `docs/legal/`, with the page and the place of each.
- This changes the decision of 07.11 (`docs/ux/wave2/H-02.md:48,54`): the tags go now, the one draft warning
  stays until counsel approves. The report says so, and the owner approved it.
- Adding measurement must bring the window back by itself: keep the code and a test for that.
- **Preference cookies do not bring it back.** The site has four of them (`rm_locale`, `rm_nav_rail`, `rm_density`,
  `rm_text`), and the window of today never controlled them. The rule is the one of `docs/ux/wave2/H-02.md` (points 5
  and 6 of what to build): only a third category, `nonEssential`, shows the window. Counsel gets the question in the
  pull request and in the list, with the campaign tags that `rm.attribution` keeps in `sessionStorage`.
- The tests of the window keep every check, and only switch it on with the test cookie that H-02 planned
  (`rm_consent_force=1`): `W1-12.spec.ts` (one line, a seam), `W1-01.spec.ts` and the two tests in `e2e/pilot/`.
  INV-04 (#399) and INV-05 (#401) change another part of `pilot-journey.spec.ts`: name the overlap.
- The pull request asks for counsel's approval before anyone merges it.
- **Result of its browser job on GitHub** (#415, `84c99732`): 62 failed, 60 of them on `main`'s list, nothing else lost.
  The two others are `W2-16.spec.ts`, "copy budget" of `leaks` (168 words on the first screen, limit 160) and `pay-run`
  (91, limit 83). The pages did not grow: 247 and 128 words, as on `main`. The strip of the cookie window no longer
  pushes them down, so more of the same page fits the first screen. Repaired in `ffc93e7a`: `W2-16.spec.ts` switches the
  window on with the test cookie `rm_consent_force=1`, as the other tests do, and no recorded number changes.
  Without the window the joint version shows 71 words on `leaks` (limit 160) and 91 on the pay run (limit 83), and 74
  there with #398 on top (limit 81). So once both are in `main`, no number is needed: take the cookie out of
  `W2-16.spec.ts` with the push that follows counsel's answer.

## To tell the lead of the invoice area when #398 is ready

- **Done on 1 January 2027.** #422 joined #398, #419 and #421 of the invoice area with #420 and is in `main`, with both
  patches below in it. Only the third one, for #415, is still to be used.
- Two small things for whoever joins the two. Both are ready and tried on the last push of both, `c2a7a164` of #398 and
  `452b742b` of UNSLOP-09:
  1. **One conflict**, in `apps/web/lib/components/notifications/NavBadgesProvider.tsx`: #398 holds the answer in a store,
     and UNSLOP-08 shows a receiver's waiting deliveries on "היום". Take the invoice area's version of the file whole and
     put the second change on top of it.
  2. **One sentence twice**, "מספר הקצאה לא נדרש בסכום הזה.", and `copy-budget.test.ts` fails on it (see UNSLOP-09, item
     21). No conflict announces this one.

  ```bash
  # in the middle of the merge; <invoices> is origin/claude/admiring-faraday-3oxulo, or main once #398 is in it
  git checkout <invoices> -- apps/web/lib/components/notifications/NavBadgesProvider.tsx
  git show origin/claude/unslop-audit:docs/ux/unslop/with-invoices-badges.patch | git apply --index
  git show origin/claude/unslop-audit:docs/ux/unslop/with-invoices.patch | git apply --index
  ```
- **A third one, only for #415** (cookies and legal pages), once #398 is on `main`. Its test reads the code for every place
  that writes a cookie, and `lib/sessionRenewal.ts` of #398 puts back the cookie lines that an answer already had. That is no
  new cookie, but the test cannot know it. The patch names this one place and still catches a real write there:

  ```bash
  # on claude/unslop-10-legal, after merging main into it
  git show origin/claude/unslop-audit:docs/ux/unslop/with-invoices-cookies.patch | git apply --index
  ```
- **Words that item 22 retired and that stand in files of that area** are in #398 since `999ab58e`: nine
  lines with the test that pins one of them (`with-invoices-words.patch`). Nobody has to apply that patch any more.
- **Not every pull request closes by itself.** GitHub closes one only when its own base branch receives the commits. On
  1 January the rest was closed by hand: #399, #401, #403, #406, #411, #417, #419 and #421. Everything in them is in `main`.

## Found on the way, and not in the report

Nobody builds these without a new yes from the owner. The lead puts them in the closing report.

Not in this list any more, because they are repaired and in `main` since 1 January: eight sentences on the money screens
that said something untrue (#422), the monthly report that compared one day with a whole month (#422), and a change of branch
that was sometimes lost (#398). Since 2 January also these five, each looked at on a finished build of `d0c8d387`: the text of
the cookie row under the side menu, the five tabs of "עלות מנה" that were printed over each other on a phone, the settings menu that
marked "תצוגה" on the page "התראות", the filled green button on every invoice of `leaks/breakdown`, and "מוקד הבקרה של הכסף" at the
foot of the monthly PDF. The taps that are not caught: see "Where it stands". Also gone: the label "⟳ 1 ממתין" that stayed on
the counting screen although everything was saved. #450 repairs it. Looked at on the sample month with that repair: with a connection
the label does not appear at all, without one it says "2 ממתינים", and when the connection returns it goes away at once.

- In English the gap's card on the invoice page names the item in Hebrew (`gap-card.tsx:81`), and so do the other lines of "The
  invoice line" on the approvals desk. The catalogue has the English names, and the list of the desk shows them. `invoices.detail`
  (`packages/api/src/routers/invoices.ts:809`) sends one name only.
- On a phone the line that says with whom a gap is ("אצלכם יומיים, כי…") leaves its icon alone on a row above it (approvals desk).
  Already in the work of package 13 of the coordinating session.
- English counts without a plural: "Ordered 9 bunch", "20 unit" (the counting screen).
- The demo's invoice windows (detail, comparison, scan) are not announced as dialogs, do not hold the keyboard focus,
  and one Esc closes two of them (#409).
- `MetricTile` aligns its figure to the right in English too. #409 corrects it inside the demo only.
- In the receiving steps the small line above the title repeats it: "בדיקת משלוח" twice.
- English says "gap" in about 190 places and "discrepancy" in about 60, and the new invoice area says "gap". The
  glossary still says "Discrepancy". The smallest correction is the glossary.
- `apps/web/lib/components/LeakHeatmap.tsx` and `owner.leakDrivers` (`packages/api/src/routers/owner.ts`, with
  `owner-drivers.test.ts`) have no screen left after #410.
- One check in `apps/worker/src/__tests__/approvalAlert.db.test.ts` looks for a gold line that no longer exists, so it
  can never fail. The new test of #408 covers the behaviour.
- An order whose message failed now says "לא נשלחה" in amber in the orders list (item 12), but "דורש טיפול" does not
  count it: the tab counts drafts, late orders and orders the supplier changed (`packages/api/src/orders/views.ts`).
- The English privacy page says "Digital Efficiency Ltd.." with two full stops (clause 1.1). The legal wording does not
  change here, so it goes to counsel with the list of `docs/legal/SITE-PAGES-REVIEW.he.md`.
- When the supplier's answers are switched off after an answer came in, the order still counts under "דורש טיפול", but
  its page can no longer show the answer (#414).
- The delivery notes of a consolidated invoice carry a green "כלולה" on every row, the normal state. Item 21 names only
  "תקין" of the products table, and that one is gone.
- `supplierConfirm.responses` (`packages/api/src/routers/supplierConfirm.ts:29`) gives every member of the restaurant,
  the receiver role included, the agreed price and the price that the supplier proposes. The product hides prices from
  that role everywhere else. No screen shows it, it stays inside one restaurant, and it is older than this work.
- The demo walk-through (`apps/web/e2e/run-demo-path.sh`, not in CI) stops on `main` at "approvals match the hero": the
  home rounds to 448 ₪ and the approvals carry 447.96 ₪.
- Signing out has no working browser test. Since the new menu of 14.11 the sign-out form exists only while "עוד" or the
  account menu is open, and `W1-06.spec.ts:764` (a photo that waits to be sent) and `W2-05.spec.ts:281` (signing out
  erases the copy of the day on the phone) submit it without opening anything. Both time out on `main`. #400 repairs
  them, an open draft since 06.12; `UNSLOP-08` takes its lines, so #400 can be closed after the joint merge.
- On a phone a "·" is left alone at the end of a row where the next fact moved to a new line: under the title of the
  exports (`exports/summary.tsx`), before "צפייה בלבד" on the receiver's home (`home/receipt-view.tsx`), and on the
  contract cards after the supplier's name. The same on `main`.
- English only: the small labels over figures and some table headings are printed in spaced capitals ("DISHES ABOVE
  TARGET"): 65 lines of code on `main`, 34 after the join (`uppercase`). Hebrew has no capitals, so the report did not
  see it.
- On the bookkeeper's home a button breaks into two lines, on a computer and on a phone, because the column of the amount
  sets its width: "לבקשה מהספק" in Hebrew, "Open pay run" and "Ask the supplier" in English. The same on `main`.
- 61 browser tests failed on the old `main` behind a green check, and 3 on `08cc7569` (see rule 9). A person should decide
  when the check may block.
- **Taps that are not caught: one cause, and one line repairs all of them.** In a production build a tap that stays on the same
  page and changes only its address (a tab, a filter, a month) is sometimes lost. The browser asks, the answer is there after
  0.2 seconds, and the page never shows it. After a lost tap another view of the same page opened only 3 times of 8, and
  another screen from the menu 8 of 8, so leaving the page and coming back helps. Counted on finished builds, the same page
  at the same time with and without the corrected line:

  | | today's `main` | both requests | both, with the line corrected |
  | --- | --- | --- | --- |
  | "מעקב ₪ חוזר" (`/dashboard/recovery`) | 12 of 24 lost | 41 of 64 | 0 of 64 |
  | the page of a supplier | 3 of 24 | 11 of 64 | 0 of 64 |
  | the menu of the settings | 4 of 24 | 4 of 32 | 0 of 32 |
  | "ניקוי הסינון", approvals opened on one invoice (new in #398) | | 5 of 20 on #398 alone | 0 of 20 |
  | the receipts under "קבלות" | 3 of 24 | 0 of 24 | 0 of 64 |

  The cause is a known error of React (its pull request 36134). When the data arrives in the middle of a render,
  `pingSuspendedRoot` drops that message and nothing draws the page again. The React inside Next 15.5.28 has it, and so has
  15.5.31, the newest of that line; Next 16.3.0 is the first version with the correction. A `loading.tsx` above the page only
  makes it more frequent, so moving such a file, as this plan said before, would have been half a repair. `next dev` does not
  show the fault, and GitHub's browser job runs on `next dev`, so no check there can see it.

  `lost-taps.patch` beside this file holds the repair: React's own correction as a patch of the library (`patches/`), its
  entry in `package.json`, a test that it stays, and one line in the worker's `Dockerfile`, which fetches the libraries before
  it has the sources and would stop without that folder. It applies on `main`:

  ```bash
  git show origin/claude/unslop-audit:docs/ux/unslop/lost-taps.patch | git apply --index && pnpm install
  ```

  Tried in full on 1 January. Both requests together with the corrected line: 1,163 browser tests passed and 12 failed,
  nothing new, and the two lost taps of the run before pass. (`DS3-00.spec.ts:224` failed this time. It counts before a
  finished build shows the page, and alone it fails 12 of 16 without the line and 13 of 16 with it.) Then the patch itself on
  `452b742b`, installed and built as it would be delivered: no tap lost of 80 on the supplier and recovery pages, the
  settings test 24 of 24, and `check-soft-nav.mjs` passes all its 24 steps for the first time (21 before). The
  worker's installation works with the one line in its `Dockerfile` and stops without it.

  Counted again on 2 January on `08cc7569`, the `main` that holds all packages and the invoice area. Two finished builds at
  the same time, one as it is and one with the patch:

  | | as it is | with the patch |
  | --- | --- | --- |
  | "מעקב זיכויים" (`/dashboard/recovery`) | 21 of 40 lost, in 15 of them the second tap too | 0 of 40 |
  | the same with 100 ms and with 300 ms to the server | 9 of 24, 11 of 24 | 0 of 24, 0 of 24 |
  | the page of a supplier | 11 of 40 | 0 of 40 |
  | "ניקוי הסינון", approvals opened on one invoice | 6 of 16 | 0 of 16 |

  The other pages with such links (invoices, receipts, the monthly report, contracts, the inbox, the leak breakdown, the
  settings) lost none of 68 this time, on either build. The patch installs with a frozen lockfile, the guard test passes and
  so does the build.

  The owner said yes on 2 January, and the repair is in `main` (#443), renamed for Next 15.5.31. An update of Next inside 15.5 stops at `pnpm install` until the patch is renamed; 16.3.0 or
  newer no longer needs it.
- A receiver who works on a computer reads "קבלת סחורה" in the side menu, the browser tab and the breadcrumb, and "קבלות"
  as the title of that page. On the phone the bar and the title agree. The name in the menu would have to follow the role.
- Item 20 needs people: a real iPhone (the question field with the keyboard open, and "היום" in airplane mode), and native
  readers of Arabic, Russian, Thai and Tigrinya for the new sentences of the receiver (#418).
- In a dev server React sometimes warns that the closed sheets of the shell ("install the app", the outbox) got another
  generated id on the server. #398 gives them fixed ids (`ccbdee7e`). The tests of 06, 07 and 09 let only that one through.
- In a month without a checked invoice the owner's home says "—" for the leak and the manager's home says "0 ₪". The same
  on `main`. "—" is the right one: nothing was checked yet.
- `packages/api/src/__tests__/close.test.ts:155` takes the month from UTC and the product takes it from Israel, so the test
  fails in the last two hours of every month (three in summer), on `main` too. A pull request opened in those hours shows a
  red unit check for that alone. The last push of #398 corrects the test (it counts the month in Israel), so nobody else
  repairs it.
- **The CSV file of the supplier list writes the next delivery one day early** for a supplier with fixed delivery days, on
  `main` too. The day begins at midnight in Israel, which is 22:00 UTC of the day before, and the file cuts the date from the
  UTC text (`suppliers/vendor-columns.tsx:65`, `vendor-table.tsx:77` on `main`). The screen is right. One line repairs it.
- The price list sells "התראות בוואטסאפ" (`marketing/he.ts:149`), while the monthly report tells every customer "ספק הוואטסאפ
  במצב בדיקה: שום הודעה לא יוצאת עד ההפעלה" (`reports/he.ts:95`). One of the two is wrong, and the owner knows which.
- **One unit test fails on the 2nd of every month**, on every branch and on `main`: `consolidated.attack.test.ts:190` (found by
  UNSLOP-06). Its own data gives note 9001 a later date than 9002 then; on the 1st the order is chance. #420 takes the repair,
  two dates in `beforeAll`. With the clock of node and Postgres on 2 January, every other unit test of the joined packages passes.
  Run on the real 2 January on `main` (`08cc7569`): this file passes, and so do the type checks and all other unit tests (web
  5,693, API 4,763, worker 481, database 200). When suites run side by side on one Postgres server, `ingest.attack.test.ts`
  fails 30 times with "password authentication failed for user restomatch_app": another suite gives that role a new password
  meanwhile. Alone it passes 38 of 38, and GitHub gives each job a server of its own.
- After a tap in the menu, a page whose content comes more than three seconds after its frame keeps the focus on the page area:
  a screen reader does not hear the new title (`useRouteFocus.ts`, `W1-03.spec.ts:231`). The same on `main`.
- From UNSLOP-09, on `main` too: a name in the other script directly before a date flips in English (`needsIsolation` in
  `translate.ts`); on a phone the printable credit sheet and the operator's metrics page are wider than the screen; arrows
  on "התחלת קבלה" and "התחלת ספירה"; wide letter spacing in the Hebrew table headers of the network page; English invoice
  screens write dates with dots; a hyphen before a name ("הזמינו מ-חקלאי העמק"); `recovery/en.ts` says "claims" beside the
  menu's "Credit requests"; 14 dead lines in the copy guard's list; a space before the full stop in the credit letter
  (`leaks/claims/page.tsx:231`); no gap between the product table of a consolidated invoice and the strip under it.
- `recovery.report.whatsappNote` ("… (stub) …") is a text that no screen shows any more.
- Contract import, last check: one new product is marked "חדשים", the plural (#417).
- English contract cards write the unit in Hebrew, "per ק״ג" (#417).
- English catalogue on a phone: the hint in the search field is cut (#417).
- Supplier management: the greyed card of an inactive supplier is under the contrast rule (#417).
- "⋯" is drawn by two components: `catalog/row-menu.tsx` (catalogue and team) and the shared `RowActions`, whose list a
  table that scrolls sideways would cut off (#417).
- Three empty states end with an emoji: 👏 on the network page, 🎉 in the recipes ("אף מנה לא שינתה עלות החודש") and in
  the product names.
