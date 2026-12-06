# INV-00 · every new read, called on the seeded demo as each role

Run on 28.11.2026 against the lab database `rm_inv_00` (seeded at DEMO_TODAY 2026-10-25, main restaurant "כפר הזיתים", business id 514778123), on the RLS app role `restomatch_app`, through `appRouter.createCaller` with each demo member's own session, server code at `73bc2628`. Read-only. October is `monthOffset: -1` (the lab clock is 28.11.2026).

**Re-run on 06.12.2026 after merging `main` at `12464f82`** (#190 multi-page documents and the state `included`, #369 the decision table, #359, #384/#390): the lab database re-created and reseeded with the merged code (`lab.sh INV-00 --reseed`), server code at `12146849`, October is `monthOffset: -2` on that clock. Every read below returned the same result for every role as on 28.11 (compared field by field, ids aside; `invoices.holding` compared by invoice): the tables below hold for the merged tree. The demo has no multi-page document, so no row is `included` there; the suites cover that case. The lab case of `invoice-holding.test.ts` (`describe.skipIf(!LAB_DATABASE_URL)`) ran green against this database on `e025bc22` and again on `14d5bfa3` (06.12), with main's own lab cases of `invoices-register.test.ts`. **Again on 06.12.2026, on `ebc7977c` and on `33f3b979`** (this branch with `main` merged at `a33d3074`, then at `45d8ad18`; the same database): every read returned the same result for every role (ids aside), and the lab case of `invoice-holding.test.ts` ran green on both.

## Who may read what

| Read | owner | manager | bookkeeper | receiver | chef |
| --- | --- | --- | --- | --- | --- |
| invoices.list(monthOffset -1) | ok | ok | ok | FORBIDDEN | FORBIDDEN |
| invoices.counts(-1) | ok | ok | ok | FORBIDDEN | FORBIDDEN |
| invoices.holding(5 ids) | ok | ok | ok | FORBIDDEN | FORBIDDEN |
| invoices.detail(SH-24121) | ok | ok | ok | ok, every new field null | FORBIDDEN |
| invoices.history(SH-24121) | ok | ok | ok | FORBIDDEN | FORBIDDEN |
| invoices.detail(HK-24108) | ok | ok | ok | ok, every new field null | FORBIDDEN |
| invoices.history(HK-24108) | ok | ok | ok | FORBIDDEN | FORBIDDEN |
| invoices.detail(MF-24108) | ok | ok | ok | ok, every new field null | FORBIDDEN |
| invoices.history(MF-24108) | ok | ok | ok | FORBIDDEN | FORBIDDEN |
| invoices.detail(ST-24108) | ok | ok | ok | ok, every new field null | FORBIDDEN |
| invoices.history(ST-24108) | ok | ok | ok | FORBIDDEN | FORBIDDEN |
| invoices.detail(BR-R-24123) | ok | ok | ok | ok, every new field null | FORBIDDEN |
| invoices.history(BR-R-24123) | ok | ok | ok | FORBIDDEN | FORBIDDEN |
| approvals.myQueue(all) | ok | ok | ok | FORBIDDEN | FORBIDDEN |
| approvals.queueSummary | ok | ok | ok | FORBIDDEN | FORBIDDEN |
| approvals.decided(today) | ok | ok | ok | FORBIDDEN | FORBIDDEN |
| approvals.decided(week) | ok | ok | ok | FORBIDDEN | FORBIDDEN |

## The four open invoices (owner's view; manager and bookkeeper differ only in `mine` / `canAct`)

| Invoice | place | with | severity | since (UTC) | reason | open ₪ (agorot, by basis) | pay by |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ST-24108 | r-owner | owner | block | 2026-10-21T08:50:00.000Z | severity-block → price_rise, 0.1 | {'excl': 10480, 'incl': 0, 'vat': 0} | 2026-11-20 (explicit) |
| MF-24108 | r-manager | manager | warn | 2026-10-20T08:20:00.000Z | cumulative-medium → medium, band 5000–30000 | {'excl': 5250, 'incl': 0, 'vat': 0} | 2026-11-19 (explicit) |
| HK-24108 | r-manager | manager | warn | 2026-10-19T06:50:00.000Z | cumulative-medium → medium, band 5000–30000 | {'excl': 10000, 'incl': 0, 'vat': 0} | 2026-11-18 (explicit) |
| SH-24121 | r-owner | owner | block | 2026-10-15T04:50:00.000Z | severity-block → billed_over_received | {'excl': 3870, 'incl': 0, 'vat': 0} | 2026-11-14 (explicit) |

- **owner**: places r-owner=2, r-manager=2, wait=2, ok=8, paid=23 (Σ 37 = 37 rows); open = 4 gaps, owner 2 / 14350 agorot (mine) (may decide); manager 2 / 15250 agorot (may decide); mine/canAct per invoice: [('ST-24108', True, True), ('MF-24108', False, True), ('HK-24108', False, True), ('SH-24121', True, True)]
- **manager**: places r-owner=2, r-manager=2, wait=2, ok=8, paid=23 (Σ 37 = 37 rows); open = 4 gaps, owner 2 / 14350 agorot; manager 2 / 15250 agorot (mine) (may decide); mine/canAct per invoice: [('ST-24108', False, False), ('MF-24108', True, True), ('HK-24108', True, True), ('SH-24121', False, False)]
- **bookkeeper**: places r-owner=2, r-manager=2, wait=2, ok=8, paid=23 (Σ 37 = 37 rows); open = 4 gaps, owner 2 / 14350 agorot; manager 2 / 15250 agorot; mine/canAct per invoice: [('ST-24108', False, False), ('MF-24108', False, False), ('HK-24108', False, False), ('SH-24121', False, False)]

`approvals.queueSummary` (owner): invoices {'count': 4, 'totalInclVatAgorot': 1014893}, timeZone Asia/Jerusalem; byRouting equals `invoices.list.open.byRouting` for every role.

Payment block on the four: `held`, reasons `["decision"]`, `onlyOpenGap: true`; BR-R-24123 (consolidated): `held`, `["pending_link"]`. History of each of the four, newest first: routed · system → owner (billed_over_received) → checked · system gaps=1 → invoice_read · system → goods_received · receiver → order_sent.

`approvals.decided` today/week on the lab clock: 0 (the seed writes no person decision with an audit row in those periods).
