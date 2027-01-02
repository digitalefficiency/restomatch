# The pictures of the public site: how they are made

Real screens of the product, with the public site's own sample month (`sampleMonth.ts`). Everything here runs on a local
database and a local server. Nothing touches the production site, and nothing is sent.

| File | What it does |
| --- | --- |
| `seed-sample-month.ts` | Turns the demo restaurant into the sample month: 42 invoices of December 2026, 35 of them checked, 13 with a gap. It uses the product's own engine and stops if one total is not the site's: 150,000 purchases, 2,250 leak, 1,530 not paid yet, 720 paid. |
| `sample-db.sh` | Makes the database: a copy of a migrated one, the demo data, then the script above, with the clock on 30.12.2026. |
| `sample-server.sh` | Starts a finished build on that database, with the same clock. |
| `cuts.cjs` | Cuts the approvals desk and the monthly report, at the widths the site shows them. |
| `count-cut.cjs`, `fresh-count.sh` | Counts three lines as arrived and one short, as a receiver on a phone, and cuts the list. The second one forgets a started count between two pictures. |

## Steps

From the root of a checkout of `main` after `pnpm install` and the build of `apps/web`:

```bash
T=docs/ux/unslop/page/sample                    # from the branch claude/unslop-audit
cp $T/seed-sample-month.ts apps/worker/scripts/
# once: a local database rm_template, then
DATABASE_URL=postgres://postgres:postgres@localhost:5432/rm_template pnpm --filter @restomatch/db migrate
DATABASE_URL=postgres://postgres:postgres@localhost:5432/rm_template pnpm --filter @restomatch/db provision-rls --print-app-url

TEMPLATE=rm_template $T/sample-db.sh rm_sample
APP_DB_URL=<the printed address, with /rm_sample at its end> $T/sample-server.sh rm_sample 4481 &

export BASE=http://localhost:4481 CHROMIUM=/opt/pw-browsers/chromium   # CHROMIUM only where the project's own browser is missing
mkdir -p out; for l in he en; do CLOCK=2026-12-30T10:05:00Z node $T/cuts.cjs $l out; done
ORDER=<id of the open order of HaSharon Produce>
for l in en he; do $T/fresh-count.sh rm_sample $ORDER; ORDER=$ORDER CLOCK=2026-12-30T08:05:00Z node $T/count-cut.cjs $l out/count-$l.png 5; done
```

It needs Postgres 16, `faketime`, and Playwright with its browser. `seed-sample-month.ts` is not part of the product: do not
commit it under `apps/`.

## Which picture where

Tried in the browser on 2 January 2027 on a build of `b0950b4d` with #444 (`../../img/05-home-still-he.jpg`,
`../../img/05-features-pictures-he.jpg`). The real ones are taken again when the
design packages are in `main` (`WORKPLAN.md`, point 2).

| Picture | Place | Cut |
| --- | --- | --- |
| A gap on an invoice: ordered 24, received 17.9, billed 24, 805.20 ₪ | the home page, instead of the film | desktop `gap-518`: the title, the item, who decides, the table and the sum. Phone `table-358`: the table and the sum alone, because the three lines above break into six there |
| Counting goods on the phone, in English | the features page, "קבלת סחורה גם באנגלית", and the drawn phone on the home page | `count-en`, 390 px wide, shown at 320 |
| The approvals queue | the features page, "אישורים לפני תשלום", instead of the four drawn rows | `queue-335` |
| The monthly report, by kind of gap, total 2,250 ₪ | the features page, "מחירים שעלו ומשלוחים חסרים", instead of the squares | `report-476`. On a phone the product itself cuts the amounts off (see `WORKPLAN.md`, found on 2 January) |

- Under each one: "דוגמה, מספרים להמחשה", in English "Example, illustrative figures". The home page's caption today is
  "דוגמה · מסעדה בדויה, מספרים להמחשה"; the approved words replace it.
- The four drawn rows of "אישורים לפני תשלום" (`landing/he.ts`, `r1` to `o4`) also say who decides and from which amount. The
  sentence above them does not. The demo's approvals page (#444) says it in full. So the owner sees this card with its picture
  before the rows go.
- The site draws the frame of a picture (1 px line, its own corners). The cuts of the report are taken one pixel inside the
  product's own line, otherwise the corners look bitten.
- No picture shows 1.5% or a name of a person. The invoice's date, 28.12.2026, is on the desktop cut of the home page only.
- The label "1 waiting" floats over the head of the counting screen (see `WORKPLAN.md`), so the cut starts under it.
- Each picture needs a text for screen readers in both languages. The owner sees those with the pictures.
