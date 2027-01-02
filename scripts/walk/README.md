# Counting what a job costs a person

Scripts that walk a job on the **local demo restaurant** the way a person does, and count presses,
fields, screens and waits. They measured the table in the proposal of 02.01.2027, so a change can be
measured with the same yardstick before and after. Not for merging, and never against the live site:
`lib.cjs` refuses any address that is not this machine, because the walks press real buttons.

## Before the first walk

1. Prepare a demo database and serve a production build of the branch (port 3310 by default, or set
   `RM_BASE`): `E2E_DATABASE_URL=… pnpm --filter @restomatch/db exec tsx "$PWD/apps/web/e2e/prepare-db.ts"`.
2. `DEMO_PASSWORD=… node scripts/walk/signin.cjs`. The demo password is in the repository's README; it is
   not in these files. The sessions are kept in `out/auth`, which git ignores.

## The walks

| Script                                                      | Jobs                                                                                     |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `manager.cjs`                                               | decide two small gaps; send the letters to every supplier by WhatsApp                    |
| `owner-phone.cjs`                                           | decide four gaps; from the last decision to the letters; what came back this month       |
| `bookkeeper-chef.cjs`                                       | last month's file for the accountant; the missing documents; a price that went up        |
| `pay-run.cjs`                                               | record the payment of everything that may be paid                                        |
| `receiving.cjs <phone\|tabL> <short\|all> <photo\|nophoto>` | a delivery of 11 items, at the door                                                      |
| `waits.cjs`                                                 | the waits: an order, an unread invoice, switching a branch                               |
| `repl.cjs`                                                  | a browser that stays open: `curl --data-binary @step.js http://127.0.0.1:4555`           |
| `photos.cjs`                                                | a stand-in for the photo storage, for walks that take a picture (`RM_PHOTO=<a picture>`) |

Every walk writes its steps to `out/walk/<name>.txt`: each press with its size, whether the person had to
scroll to it, the first sign that it was taken, and the time until the page was quiet. A walk changes the
data, so prepare the database again before the next measurement.

## How to count

- A press is every touch of the screen, a digit too. Taking the picture itself is not counted.
- The wait is the longest time from a press until the page is quiet (`quiet()`), less the 260 ms the
  script itself waits.
- A screen is a change of path, not of the address after `?`.

- The count depends on the data: nine suppliers are nine letters. Measure before and after on the same
  prepared database.

## Before (main of 02.01.2027)

Measured on a demo with a week of work added to the prepared one (7 letters to send, 7 invoices to pay).

| Job                                                        | Device        | Presses                                        | Screens |
| ---------------------------------------------------------- | ------------- | ---------------------------------------------- | ------- |
| Owner: decide 4 gaps                                       | phone         | 5                                              | 2       |
| Owner: from the last decision to the letters               | phone         | 2                                              | 2       |
| Owner: what came back this month                           | phone         | 2                                              | 2       |
| Manager: decide 2 small gaps                               | desk          | 3                                              | 2       |
| Manager: letters to 7 suppliers by WhatsApp                | desk          | 9 (3 suppliers marked though nothing went out) | 2       |
| Bookkeeper: an invoice that was not read                   | desk          | 2 (and then stuck)                             | 2       |
| Bookkeeper: record the payment of 7 invoices               | desk          | 10                                             | 2       |
| Bookkeeper: 8 delivery notes without an invoice            | desk          | 2 (by the small link only)                     | 2       |
| Bookkeeper: November's file for the accountant             | desk          | 3                                              | 2       |
| Receiving: 11 items, one short                             | phone, tablet | 12                                             | 2       |
| Receiving: everything came, picture at the end             | phone         | 11                                             | 2       |
| Receiving: picture first, until the first item             | phone         | 3 (and ten seconds)                            | 1       |
| Receiving: no order, 3 items and a picture                 | phone         | 21                                             | 2       |
| Kitchen: order 11 items from a supplier                    | phone         | 6                                              | 3       |
| Kitchen: a price that went up, and what it did to the dish | phone         | 1                                              | 2       |
| Chain: switch to another branch                            | desk          | 2 (the chosen month is lost)                   | 1       |
