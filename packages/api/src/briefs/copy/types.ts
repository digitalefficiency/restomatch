/** Why an invoice is held, as `payRun.list` says it (without the decision, which names its role). */
export type WeeklyHoldKind =
  | 'duplicate'
  | 'pending_link'
  | 'awaiting_count'
  | 'awaiting_question'
  | 'awaiting_review'
  | 'missing_allocation'
  | 'note_billed_twice'
  | 'page_question';

/** One locale's copy for the AU-04 briefs. Plain strings and functions; no ₪ formatting here. */
export interface BriefCopy {
  receiverMorning: {
    subject: (count: number) => string;
    heading: string;
    /** "תנובה ~08:00 (12 שורות)" — `time` null = no expected time. */
    delivery: (supplier: string, time: string | null, lines: number) => string;
    lead: (count: number) => string;
    cta: string;
  };
  evening: {
    subject: (lines: number) => string;
    heading: string;
    /** The heading when nothing waits for this person, and the message only tells what was found. */
    newsHeading: string;
    /** `ils` null = no ₪ to name (review-only rows): the amount is left out, never "₪0". */
    awaiting: (count: number, ils: string | null, oldestDays: number) => string;
    /** Gaps with no routed role: nobody's own list shows them. */
    unrouted: (count: number, ils: string | null) => string;
    pendingLink: (count: number) => string;
    /** `days` = how many days the message covers (`eveningDays`): 2 on a Saturday night. */
    caughtToday: (count: number, ils: string, days: number) => string;
    /** The subject when gaps with ₪ wait for this person: the ₪ is read without opening the message. */
    awaitingSubject: (count: number, ils: string) => string;
    /** The subject when the only news is what was found (nothing waits). */
    caughtSubject: (count: number, days: number) => string;
    dueSoonHeld: (count: number) => string;
    openReceiptsToday: (count: number, days: number) => string;
    noReplyClaims: (count: number, ils: string) => string;
    intake: (count: number, oldestHours: number) => string;
    open: string;
  };
  /** AU-12 (A17): gaps nobody decided for a day, and the owner's notice after two. */
  waiting: {
    role: Record<'owner' | 'manager' | 'bookkeeper', string>;
    dayTitle: (count: number, ils: string | null, oldestDays: number) => string;
    twoDaysTitle: (role: string, count: number, ils: string | null, oldestDays: number) => string;
    item: (supplier: string | null, invoiceRef: string | null, ils: string | null, days: number) => string;
    more: (count: number) => string;
    decide: string;
  };
  /** AU-12 (A17w): the bookkeeper's week. */
  weekly: {
    subject: (weekStart: string) => string;
    heading: string;
    toPay: (count: number, ils: string) => string;
    overdue: (count: number, ils: string) => string;
    held: (count: number, ils: string) => string;
    heldTitle: string;
    /** Whose decision, how many invoices, and the ₪ in the gaps (null = none to name). */
    reasonDecision: (role: string, count: number, ils: string | null) => string;
    reason: Record<WeeklyHoldKind, (count: number) => string>;
    vat: (count: number, ils: string, nearest: string) => string;
    claims: (count: number, ils: string) => string;
    eveningTitle: string;
    open: string;
  };
  /** AU-12 (A13): VAT invoices with no allocation number, close to their date. */
  allocation: {
    subject: (count: number) => string;
    heading: string;
    item: (supplier: string | null, invoiceRef: string | null, ils: string | null, deadline: string, daysLeft: number) => string;
    open: string;
  };
  lateTruck: {
    /** The supplier draft (dd.MM). Partner wording: a question, never a demand. Hebrew always. No `poRef`: the supplier was never given one. */
    supplierText: (supplier: string, poRef: string | null, plannedDate: string, restaurant: string) => string;
    supplierSubject: (poRef: string | null, plannedDate: string) => string;
  };
  matchAlert: {
    subject: (count: number, supplier: string) => string;
    line: (count: number, invoiceRef: string, supplier: string) => string;
    ils: (ils: string) => string;
    cta: string;
  };
  /** AU-02 (A9): neutral news, no ₪. */
  consolidatedReceived: {
    subject: (supplier: string | null) => string;
    notes: (count: number) => string;
    ready: string;
    unknownSupplier: string;
    cta: string;
  };
}
