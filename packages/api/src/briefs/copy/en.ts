import type { BriefCopy } from './types';

const days = (n: number) => (n === 0 ? 'today' : n === 1 ? '1 day' : `${n} days`);
const hours = (n: number) => (n === 1 ? '1 hour' : `${n} hours`);
const gaps = (n: number) => (n === 1 ? '1 gap' : `${n} gaps`);
const invoices = (n: number) => (n === 1 ? '1 invoice' : `${n} invoices`);
const dot = (...parts: Array<string | null | false>) => parts.filter(Boolean).join(' · ');
const lines = (n: number) => (n === 1 ? '1 line' : `${n} lines`);
const when = (d: number) => (d <= 1 ? 'today' : `in the last ${d} days`);

/** English copy (glossary 7.11: "credit request", "waiting 7+ days"). */
export const en: BriefCopy = {
  receiverMorning: {
    subject: (n) => (n === 1 ? 'Good morning · 1 delivery expected today' : `Good morning · ${n} deliveries expected today`),
    heading: "Today's deliveries",
    delivery: (s, t, l) => `${s} ${t ? `~${t}` : '(no time)'} (${lines(l)})`,
    lead: (n) => (n === 1 ? 'Good morning · 1 delivery expected today:' : `Good morning · ${n} deliveries expected today:`),
    cta: 'Open receiving',
  },
  evening: {
    subject: (n) => (n === 1 ? 'End of day · 1 thing is waiting for you' : `End of day · ${n} things are waiting for you`),
    heading: 'Waiting for you before tomorrow',
    newsHeading: 'End of day',
    awaiting: (n, ils, d) => dot(`Waiting for your decision: ${gaps(n)}`, ils, `oldest ${days(d)}`),
    unrouted: (n, ils) => dot(`Gaps with nobody in charge yet: ${n}`, ils),
    pendingLink: (n) => `Invoices waiting for an order link: ${n}`,
    caughtToday: (n, ils, d) => `Found ${when(d)}: ${gaps(n)} · ${ils}`,
    awaitingSubject: (n, ils) => `End of day · ${gaps(n)} waiting for your decision · ${ils}`,
    caughtSubject: (n, d) => `End of day · ${gaps(n)} found ${when(d)}`,
    dueSoonHeld: (n) => `Invoices on hold with a due date in the next 2 days or passed: ${n}`,
    openReceiptsToday: (n, d) => `Goods receipts still open from ${d <= 1 ? 'today' : `the last ${d} days`}: ${n}`,
    noReplyClaims: (n, ils) => `Credit requests waiting 7+ days: ${n} · ${ils}`,
    intake: (n, h) => `Documents waiting for review: ${n} · oldest ${hours(h)}`,
    open: 'Open',
  },
  waiting: {
    role: { owner: 'the owner', manager: 'management', bookkeeper: 'bookkeeping' },
    dayTitle: (n, ils, d) => dot(`A day without your decision: ${gaps(n)}`, ils, `oldest ${days(d)}`),
    twoDaysTitle: (role, n, ils, d) => dot(`Two days without a decision, with ${role}: ${gaps(n)}`, ils, `oldest ${days(d)}`),
    item: (s, ref, ils, d) => dot(s, ref && `invoice ${ref}`, ils, d === 0 ? 'since today' : `waiting ${days(d)}`),
    more: (n) => `and ${n === 1 ? '1 more gap' : `${n} more gaps`}`,
    decide: 'To the gap',
  },
  weekly: {
    subject: (d) => `Weekly summary · week of ${d}`,
    heading: 'This week in bookkeeping',
    toPay: (n, ils) => `To pay this week: ${invoices(n)} · ${ils}`,
    overdue: (n, ils) => `Due date passed: ${invoices(n)} · ${ils}`,
    held: (n, ils) => `On hold: ${invoices(n)} · ${ils}`,
    heldTitle: 'Why they are on hold',
    reasonDecision: (role, n, ils) => dot(`Waiting for a decision from ${role}: ${n}`, ils && `${ils} in gaps`),
    reason: {
      duplicate: (n) => `Duplicate invoice: ${n}`,
      pending_link: (n) => `Waiting for an order link: ${n}`,
      awaiting_count: (n) => `Waiting for the receiving count: ${n}`,
      awaiting_question: (n) => `Waiting for an answer about a product: ${n}`,
      awaiting_review: (n) => `Waiting for a review: ${n}`,
      missing_allocation: (n) => `Allocation number missing: ${n}`,
      note_billed_twice: (n) => `A delivery note billed twice: ${n}`,
      page_question: (n) => `A page waiting for an answer: ${n}`,
    },
    vat: (n, ils, d) => `VAT at risk: ${invoices(n)} · ${ils} · nearest date ${d}`,
    claims: (n, ils) => `Credit requests waiting 7+ days: ${n} · ${ils}`,
    eveningTitle: 'And waiting for you today',
    open: 'Open',
  },
  allocation: {
    subject: (n) => `Allocation number missing · ${invoices(n)}`,
    heading: 'Invoices whose date is close',
    item: (s, ref, ils, d, left) =>
      dot(s, ref && `invoice ${ref}`, ils, `by ${d}`, left === 0 ? 'today' : left === 1 ? '1 day left' : `${left} days left`),
    open: 'Open',
  },
  lateTruck: {
    supplierText: (s, ref, d, r) =>
      `שלום ${s}, ההזמנה ${ref ? `${ref} ` : ''}שתוכננה ל-${d} עדיין לא הגיעה. מתי צפוי המשלוח? תודה, ${r}`,
    supplierSubject: (ref, d) => `ההזמנה ${ref ?? `שתוכננה ל-${d}`}: מתי צפוי המשלוח?`,
  },
  matchAlert: {
    subject: (n, s) => (n === 1 ? `A new gap on an invoice from ${s}` : `${n} new gaps on an invoice from ${s}`),
    line: (n, ref, s) => (n === 1 ? `A new gap was found on invoice ${ref} from ${s}.` : `${n} new gaps were found on invoice ${ref} from ${s}.`),
    ils: (ils) => `Credit you can request: ${ils}`,
    cta: 'Review the invoice',
  },
  consolidatedReceived: {
    subject: (s) => (s ? `Consolidated invoice received from ${s}` : 'Consolidated invoice received'),
    notes: (n) => (n === 1 ? '1 delivery note' : `${n} delivery notes`),
    ready: 'The proposal is ready to review',
    unknownSupplier: 'Supplier not recognised · choose a supplier to see the proposal',
    cta: 'Open the invoice',
  },
};
