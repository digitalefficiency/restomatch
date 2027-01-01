/**
 * AU-04 role briefs: the shared shapes. Every builder in this folder is PURE: it
 * takes plain data (already gathered and restaurant-scoped by the job) and returns
 * one rendered message, or `null` when there is nothing worth saying. No DB, no
 * clock, no environment. The jobs gather data and hand the result to G-06 `notify()`.
 */
export type BriefLocale = 'he' | 'en';

export interface BriefMessage {
  subject: string;
  text: string;
  html: string;
  /** The single go-link the message points to (`/dashboard/go?r=&to=`). */
  deepLink: string;
  /**
   * The tail of the dedupe key after `au:<A-id>:<restaurantId>:<recipientId>:` —
   * the IL day or the entity the message is about, so a second run the same slot
   * dedupes and a next-day run does not.
   */
  dedupeSuffix: string;
  /**
   * The AU-01 registry id (automations/registry.ts), carried as `payload.automationId`
   * and in the outbox key prefix `au:<id>:` (AU-07 KPI hook): A4 receiver brief,
   * A5 order reminder, A6 late truck, A7 evening digest, A1 match alert,
   * A9 consolidated invoice received (AU-02's catalogue number). AU-12: A17w the weekly
   * summary, A13 the allocation-number countdown (A17, the reminder, rides A7's message).
   */
  automationId: 'A1' | 'A4' | 'A5' | 'A6' | 'A7' | 'A9' | 'A13' | 'A17w';
  /**
   * The one invoice the message concerns, carried as `payload.invoiceId` (AU-07
   * joins "acted within 48 h" through it). A7: always; A6: the PO's invoice if any.
   * Absent when the message is not about a single invoice.
   */
  invoiceId?: string;
}

/** The common inputs every builder takes. */
export interface BriefContext {
  restaurantId: string;
  /** Public app base URL, no trailing slash. */
  baseUrl: string;
  locale?: BriefLocale;
}
