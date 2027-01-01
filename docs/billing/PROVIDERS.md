# How customers pay: provider comparison and building plan

Written 01.01.2027. Status: **proposal, waiting for the owner's decision.** No account was opened, no provider was contacted, no product code was changed.

**How the facts were read.** The providers' sites could not be opened from the work environment (its network policy blocks them). Every provider fact below was read on **01.01.2027 through a web-search service restricted to the provider's own domain**, not on the page itself. Open each link before signing anything. "לא מפורסם" means that no published price was found. "Not found" means that the search did not show it; it does not mean that the provider lacks it.

**Law and tax.** Every statement marked ⚖️ needs the accountant's (or lawyer's) confirmation.

## 1. Decision in short

- **First choice: Grow (Meshulam).** One supplier charges the card, issues the tax invoice and requests the allocation number. Its price is published, and it has saved-card charging, failure webhooks and a sandbox. The code already knows it: provider id, database enum value and a skeleton class.
- **Second choice: PayPlus.** It has a published base price and *signed* webhooks, which Grow's documentation does not show. It needs a new enum value, and the price of its invoice module is לא מפורסם.
- **Not now:** Stripe (not available to Israeli businesses) and Paddle (see §4).

## 2. What is being sold

From `packages/db/src/plans.ts` and `/pricing`. All prices exclude VAT (stated on `/pricing`).

| Plan | Per month | Per year (10 × month, `chainPricing.ts`) |
|---|---|---|
| Trial | ₪0, 30 days, no card | – |
| Basic | ₪349 | ₪3,490 |
| Pro | ₪590 | ₪5,900 |
| Chain (5 branches) | ₪1,490, then ₪298 per extra branch | ₪14,900 |

### Allocation number (חשבונית ישראל) ⚖️

- Since 01.06.2026 a tax invoice above **₪5,000 before VAT** needs an allocation number ([gov.il](https://www.gov.il/he/service/request-assignment-number-for-tax-invoice)). Without it the buyer cannot deduct the input VAT ([Chamber of Commerce](https://www.chamber.org.il/serviceslobby/finance/1429/162557/)).
- That the threshold stays ₪5,000 in early 2027 rests on one secondary source ([Bizportal](https://www.bizportal.co.il/guides/news/article/20055262)).
- For us: no monthly plan reaches it. **Annual Pro and annual Chain do**, and so does a monthly chain of 17 branches or more (1,490 + 12 × 298 = ₪5,066). So the chosen provider must support it from the first annual sale.

## 3. Comparison

Prices are before VAT unless stated. All read 01.01.2027 as described above.

### 3.1 Cost and contract

| Provider | Fixed monthly cost | Fee per charge | Minimum contract |
|---|---|---|---|
| **Grow** | ₪59 (paid yearly, ₪708) or ₪69 monthly, incl. 100 charges + 100 documents, then ₪0.5 each. Light: ₪29 with 20 + 20 ([fees](https://grow.business/fees/), [offer](https://grow.business/price-offer/)) | 0.75%; Light 1%. ⚠️ An [official PDF](https://grow.business/wp-content/uploads/2026/01/fees_basic.pdf) says 0.6%. Whether the card company's own fee is included: not found | Not found |
| **PayPlus** | From ₪79, up to 1,000 charges ([clearing](https://www.payplus.co.il/en/online-clearing)); invoice module לא מפורסם | From 1% | Not found. Billed per full calendar month; fee to unfreeze an account ([terms](https://www.payplus.co.il/en/privacy)) |
| **Cardcom** | לא מפורסם | From 1.2% ([fee page](https://www.cardcom.solutions/עמלת-סליקה-לעסקים/)) | Not found. Re-opening a terminal after 3 idle months: ₪150 ([agreement](https://secure.cardcom.solutions/Html/agreement/agreement.htm)) |
| **Tranzila** | לא מפורסם | לא מפורסם | Not found |
| **Hyp** | Clearing לא מפורסם (by quote). Invoices through EZcount from ₪21, paid yearly ([post](https://hyp.co.il/blog/easycount/)) | לא מפורסם | Not found |
| **SUMIT** | Plan price לא מפורסם; default clearing has no monthly fee ([help](https://help.sumit.co.il/he/articles/5832844-%D7%90%D7%99%D7%9A-%D7%A2%D7%95%D7%91%D7%93%D7%AA-%D7%A1%D7%9C%D7%99%D7%A7%D7%AA-%D7%94%D7%90%D7%A9%D7%A8%D7%90%D7%99-%D7%90%D7%A6%D7%9C%D7%A0%D7%95)) | 1.1% through Upay | None for the default clearing. Own terminal ₪250 and standing orders by bank ₪600, one time ([help](https://help.sumit.co.il/he/articles/5507895-%D7%90%D7%99%D7%9A-%D7%A2%D7%95%D7%91%D7%93-%D7%94%D7%9E%D7%97%D7%99%D7%A8%D7%95%D7%9F)) |
| **morning** | Best: ₪45 (paid yearly) or ₪54, 50 documents, then ₪1 ([pricing](https://www.greeninvoice.co.il/pricing/)) | Through Grow, 1.4% + ₪1.2 in Best | Not found |
| **iCount** | Advanced from ₪32; recurring module ₪30 + card storage ₪20; one-time ₪199 (one page shows ₪119) ([plans](https://www.icount.co.il/plans/), [recurring](https://www.icount.co.il/features/recurring-billing/)) | ₪0.22 per attempt; the card company's fee is separate and לא מפורסם there | No minimum term |
| **Paddle** | None | 5% + $0.50 ([pricing](https://www.paddle.com/pricing)) | Not found |

### 3.2 What it can do

| Provider | Charge a saved card every month | Who issues the invoice, allocation number | Retry after a failed charge | Webhooks and documentation | Test environment |
|---|---|---|---|---|---|
| **Grow** | Yes: [standing order](https://grow.business/recurring-payments-faq/) or [token by API](https://developers.grow.business/reference/create-transaction-with-token-4) | Grow, in our business name; allocation number [automatic once connected](https://grow.business/israel-invoice/) | Automatic retry: not found | [Yes, incl. failed recurring charges](https://developers.grow.business/docs/webhooks). Good reference site. ⚠️ No signature check found | Yes; Grow reviews the integration [before production](https://developers.grow.business/reference/live-environment) |
| **PayPlus** | Yes, card or bank | PayPlus Invoice+, incl. allocation number (docs.payplus.co.il, Shopify page) | Not found | Yes, [signed with HMAC-SHA256](https://docs.payplus.co.il/reference/validate-requests-received-from-payplus). Failure callbacks must be switched on | Yes (staging) |
| **Cardcom** | Yes, card or bank | Cardcom; [allocation number supported](https://support.cardcom.solutions/hc/he/articles/19522038057362-%D7%90%D7%99%D7%9A-%D7%9C%D7%A7%D7%91%D7%9C-%D7%9E%D7%A1%D7%A4%D7%A8-%D7%94%D7%A7%D7%A6%D7%90%D7%94) | Not found | [API](https://www.cardcom.solutions/developers) covers everything; webhook not found | Yes, [free test company](https://kb.cardcom.solutions/support/he/articles/629/%D7%A4%D7%AA%D7%99%D7%97%D7%AA-%D7%97%D7%91%D7%A8%D7%AA-%D7%91%D7%93%D7%99%D7%A7%D7%95%D7%AA-%D7%9E%D7%A1%D7%95%D7%A3-%D7%91%D7%93%D7%99%D7%A7%D7%95%D7%AA) |
| **Tranzila** | Yes, [My-Billing](https://www.tranzila.com/recurring.html), card or bank; follows a replaced card | Not found | Not found | Not found | Not found |
| **Hyp** | Yes, [by API](https://developers.hyp.co.il/enterprise/recurring-payments-and-subscriptions/horaat-keva) | [Automatic per charge](https://developers.hyp.co.il/pay/invoicing/basic-invoicing); the docs mention the ₪5,000 rule | Not found | Developer site exists; webhook not checked | Not found |
| **SUMIT** | Yes, [recurring API](https://help.sumit.co.il/he/articles/5833033-%D7%9C%D7%A1%D7%9C%D7%95%D7%A7-%D7%90%D7%A9%D7%A8%D7%90%D7%99-%D7%A2%D7%9D-api) | SUMIT, a document per charge; allocation number not found | Not found | Webhook not found | Not found |
| **morning** | Saved cards and standing orders [from Best](https://www.greeninvoice.co.il/digital-payments/); by API: not found | morning; automatic allocation number not found | Not found | [Webhooks with a secret](https://www.greeninvoice.co.il/help-center/creating-webhook/); [API](https://www.greeninvoice.co.il/api-docs/) in early access, 500 calls a month | Yes |
| **iCount** | Yes | iCount, automatic; allocation number not found | **Yes, daily until the end of the month** | [API v3](https://apiv3.icount.co.il/) with webhooks | Not found |
| **Paddle** | Yes | Paddle is the seller, so the customer gets Paddle's document, not an Israeli tax invoice | Not checked | Not checked | Not checked |

### 3.3 What one charge costs

Calculated from the published fee; fixed cost and VAT not included.

| | Grow 0.75% | PayPlus 1% | Paddle 5% + $0.50 |
|---|---|---|---|
| Basic ₪349 | ₪2.62 | ₪3.49 | ₪17.45 + $0.50 |
| Pro ₪590 | ₪4.43 | ₪5.90 | ₪29.50 + $0.50 |
| Chain ₪1,490 | ₪11.18 | ₪14.90 | ₪74.50 + $0.50 |

Ten restaurants on Pro (₪5,900 a month): Grow ₪44.25 + ₪69 = **₪113.25**; PayPlus ₪59 + ₪79 = ₪138 plus an unpublished invoice fee; Paddle ₪295 + $5.

## 4. Foreign sellers

- **Stripe:** not available for Israeli businesses. Globes reports that it is hiring an Israel manager and that payments are "not yet available in Israel" ([Globes](https://en.globes.co.il/en/article-payments-giant-stripe-to-launch-israel-operations-1001560134)); [a second site](https://founderpayouts.com/country/israel/), checked 30.10.2026, agrees. Stripe's own country list could not be opened. Look again in six months.
- **Paddle:** it can charge in shekels ([currencies](https://developer.paddle.com/concepts/sell/supported-currencies/)) but pays out only in USD, EUR, GBP, AUD or CAD. Paddle is the legal seller, so our customer, an Israeli business, gets no Israeli tax invoice and may not be able to deduct VAT ⚖️. It also costs about 6 to 7 times more than Grow per charge. Whether Paddle accepts a seller from Israel was not confirmed.

## 5. Recommendation

**Grow.** It is the only option where a published price, the charge, the tax invoice and the automatic allocation number all come from one supplier, so there is one contract and no second system to keep in step. It can charge a saved card when we ask, which lets RestoMatch decide the day, the plan change and the pause, and it reports failed charges. The code was prepared for it, so the first paid month is closer than with any other option.

**PayPlus** if Grow refuses the business, or if Grow cannot offer a way to prove that a webhook is genuine.

Weak points of Grow, and the answer to each:

| Weak point | Answer |
|---|---|
| No webhook signature found | Treat a webhook only as a hint: ask Grow's API for the charge and record only what the API confirms. Use a long secret in the webhook address as well. |
| No automatic retry found | Our own daily job retries (§7.3). |
| 0.75% on one page, 0.6% in a PDF | Get the rate in writing. |
| Not clear whether tokens also get an automatic invoice | First sandbox test (step 2 in §7.7). |

## 6. What the owner must do

1. **Decide** (§9), then ask Grow for a written offer with: the exact rate and whether it includes the card company's fee; minimum term and exit fee; API and token charging included; automatic invoice and allocation number for token charges; how to verify a webhook.
2. **Prepare documents.** Grow's pages mention an ID, business registration documents, and possibly financial reports ([terms](https://grow.business/terms/), [privacy](https://grow.business/privacy-policy/)). Expect to need bank-account proof too; that one is an assumption. Joining depends on the card companies' approval, and no time is promised.
3. **Sign** the clearing agreement and open the account. Only the owner can do this.
4. **Connect חשבונית ישראל** in Grow's settings with the business's Tax Authority access ⚖️.
5. **With the accountant** ⚖️: type of document per charge (חשבונית מס/קבלה), its text, VAT, numbering next to invoices already issued elsewhere, credit notes for refunds, and the threshold in §2.
6. **With the lawyer** ⚖️: terms for a recurring charge, consent wording for saving a card, cancelling and refunds, and adding the provider to the privacy page and subprocessor list.
7. **Put the API keys** in Vercel (Production) personally. Keys never go through chat or the repository.

## 7. Building plan

### 7.1 The rule above all others

**Nothing locks a restaurant out of its own data.** In every state, for as long as the account exists: sign in, see everything, open every invoice picture, and **export** everything. Only *new paid work* may stop.

Basic does not include the accounting export as a product feature, and that can stay so. What must work on every plan and in every state is a plain download of the restaurant's own records and pictures.

The code does not do this today. In `packages/api/src/entitlements/entitlements.ts`, an expired trial, `past_due` or `canceled` gives `active: false` with no features at all. Exports depend on the `accounting_export` feature, so they stop too, and `past_due` cuts off on the first day. **This must be fixed before the first real charge.** A restaurant without a subscription row is treated as a trial with no end, so today this can only hit an account that was given a plan or a dated trial in the admin page.

### 7.2 States

| State | New invoices read | Approve, correct, receive goods | See and export | What people see |
|---|---|---|---|---|
| Trial, 30 days, no card | Yes, up to 100 | Yes | Yes | Days left; the owner also sees "choose a plan" |
| Trial ended, first 14 days | Yes, up to the trial limit | Yes | Yes | Owner: clear notice with the date |
| Trial ended, after that | No; photos are kept and wait | Yes, on what exists | Yes | "Waiting for a plan", with one button for the owner |
| Active | Yes, by plan | Yes | Yes | Nothing |
| Charge failed, days 0 to 14 | **Yes** | Yes | Yes | Owner: notice and "replace card" |
| Charge failed, after 14 days | No; photos are kept and wait | Yes, on what exists | Yes | Owner and manager: notice |
| Paused (up to 3 months) | No | Yes, on what exists | Yes | "Paused until dd.MM.yyyy" |
| Cancelled | Until the paid period ends | Same | Yes, **12 months**, then a notice before any deletion ⚖️ | "Active until dd.MM.yyyy" |

The 14 days, 3 months and 12 months are proposals for the owner to confirm.

### 7.3 What happens when

- **Trial:** 30 days without a card, as `/pricing` already promises. E-mails on day 23, day 29 and the day it ends. **Never an automatic charge**, because no card was given.
- **Choosing a plan:** the owner picks a plan, is sent to Grow's payment page, pays the first month and ticks the consent to save the card (Grow [requires the checkbox](https://developers.grow.business/reference/live-environment)). Card details never touch our server; we keep only Grow's token, encrypted, plus the last 4 digits and expiry.
- **Every month:** our daily job charges the token on the same day of the month (day 29 to 31: last day of a shorter month). Charge id = subscription + period, so a repeated run cannot charge twice. Grow also rejects a reused request id.
- **Failed charge:** new attempts on days 1, 3, 7 and 14, each with an e-mail to the owner and a "replace card" link. A new card is charged at once.
- **Unknown result (timeout):** never try again blindly. Ask Grow what happened first.
- **Invoice:** Grow issues it with the charge; we store its number, link and allocation number and list it in settings. A charge without an invoice after one day raises an alert to us.
- **Plan change:** upgrade takes effect now, and the higher price starts with the next charge (simple, in the customer's favour). Downgrade starts at the next period.
- **Pause and cancel:** by the owner in settings, without calling anyone. Cancel stops the next charge; the paid period stays. Refunds are manual, through Grow, with a credit note ⚖️.
- **Referral month** (`chainPricing.ts`): skips one charge. No invoice for ₪0 ⚖️.

### 7.4 What each role sees

| Role | Sees | Can do |
|---|---|---|
| Owner | Plan, usage, next charge, last 4 digits, invoices, notices | Everything: choose, change, replace card, pause, cancel |
| Manager | Plan, usage, and that new reading has stopped | Nothing with money |
| Bookkeeper | Our invoices to the restaurant (download) | Download |
| Receiver, chef | Only "new invoices are waiting, talk to the owner" when reading has stopped. Never a price or a debt | – |
| Platform admin | All accounts, failed charges, missing invoices | Extend a trial, give a credit month; each action in the audit log |

In a chain, one account pays for all branches, and only the account's owner acts.

### 7.5 Tables and webhooks

| Table | Change |
|---|---|
| `subscriptions` | New: `interval` (month/year), `grace_until`, `paused_until`, `cancel_at_period_end`, `pending_plan_id`; enum value `paused` |
| `billing_payment_methods` (new) | account, provider, encrypted token, last 4, expiry, consent time and user, status |
| `billing_charges` (new) | account, subscription, period, attempt, net / VAT / total in **agorot**, status (`pending`, `succeeded`, `failed`, `unknown`, `refunded`), provider reference, error, next attempt. Unique on subscription + period + attempt, and at most one succeeded charge per period |
| `billing_documents` (new) | charge, kind, number, allocation number, link, issue date |
| `billing_events` (exists) | Store each webhook once (`idempotency_key` is already unique) |

- The app's database role stays read-only on all of these, as today, and must **not** be able to read the token column. Writes go through the owner connection in the billing job and webhook only.
- Every new table needs row security through the `restaurants.billing_account_id` link, like `subscriptions`, and a cross-tenant attack test.
- One new route, `POST /api/billing/grow/<secret>`: accept only known fields, store the event, confirm with Grow's API, then change state. It answers quickly and can safely receive the same event twice. It handles: charge succeeded, recurring charge failed, invoice ready (`invoiceNotifyUrl`).
- A nightly comparison with Grow finds charges that only one side knows about.

### 7.6 Files that need a pull request written by a person

By the immutability list in `AGENTS.md`:

- `packages/billing/*`: the Grow provider. The `BillingProvider` interface has no method for charging a token, reading a charge or reading a document, so it must grow.
- `packages/db/src/schema.ts`: the new tables, columns and enum value. The migration itself is a new file and is allowed.
- `packages/db/src/rls.ts` and `packages/db/drizzle/rls/0002_core_tenant_rls.sql`: grants and policies.
- `apps/worker/src/cron.ts`: the daily charging job.
- `packages/api/src/notifications/outbox.ts`: only if the new e-mails need a change in delivery.
- `packages/db/src/plans.ts`: only if a price or limit changes. This plan changes none.

Not on that list: `entitlements.ts`, the settings page, the admin page, the new webhook route and the new router.

### 7.7 Order of work

Sizes: S = up to a day, M = 2 to 4 days, L = about a week, for one developer including tests and review. They are estimates, not promises.

| # | Step | Size | Needs |
|---|---|---|---|
| 1 | **Access rules:** reading and exporting always open, grace period, waiting photos. Worth doing whatever provider is chosen | M | Decision 3 |
| 2 | **Sandbox proof** outside the product: first payment, token charge, failure, invoice, allocation number, webhook | S | Grow sandbox access |
| 3 | Tables, grants, row security, attack tests | M | Person's PR |
| 4 | Grow provider with fake-server tests, incl. timeout and repeated request | M | 2, person's PR |
| 5 | Webhook route and confirmation with the API | M | 3, 4 |
| 6 | Owner's settings: choose plan, replace card, pause, cancel, invoices; other roles' views; he + en | L | 3, 4 |
| 7 | Daily job: charge, retries, e-mails, nightly comparison | L | 3 to 5, person's PR |
| 8 | Admin view and alerts | S | 7 |
| 9 | Grow's production review; one real charge and refund on the owner's own card | S | Signed account |
| 10 | First paying restaurant, watched for two full charging cycles | S | 9, accountant's OK ⚖️ |

Together about 5 to 6 weeks of one developer. **Until then** the first customers can be billed by hand: a standing order and invoices made in Grow's own screens, and the plan set in our admin page (`assignPlan`). That needs step 1 and no other code.

## 8. Not verified

- Every provider page itself (see top), including Stripe's and Paddle's own country lists.
- Grow: rate conflict, card-company fee, minimum term, retries, webhook signature, automatic invoice for token charges, real approval time.
- PayPlus: invoice price, minimum contract, retries, documents.
- All tax and law statements (⚖️).
- The ready skeleton in `packages/billing` has never called Grow.

## 9. Decisions for the owner

1. Grow first and PayPlus second: yes or no?
2. Start by hand with the first customers, or wait for the automatic version? Recommended: **by hand first**.
3. The times: 30-day trial, 14 days after a trial or a failed charge, pause up to 3 months, 12 months of access after cancelling. Recommended: as written.
4. Offer annual payment at launch? It is 10 × monthly and, for Pro and Chain, always needs an allocation number. Recommended: monthly first, annual after two clean cycles.
