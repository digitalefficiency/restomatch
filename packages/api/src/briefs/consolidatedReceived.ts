import { bidiName } from '../notifications/copy';
import { briefCopy } from './copy';
import { goLink } from './links';
import { briefHtml } from './render';
import type { BriefContext, BriefMessage } from './types';

export interface ConsolidatedReceivedInput extends BriefContext {
  invoiceId: string;
  /** null = the read did not know whose it is: the proposal needs a supplier first. */
  supplierName: string | null;
  deliveryNotes: number;
  /** The billed period, 'YYYY-MM-DD'; a missing end drops the period from the text. */
  periodStart: string | null;
  periodEnd: string | null;
}

/** 'YYYY-MM-DD' → 'dd.MM.yyyy'; anything else is not a date we print. */
function day(iso: string | null): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  return m ? `${m[3]}.${m[2]}.${m[1]}` : null;
}

/** AU-02 (A9) · a חשבונית מרכזת was read. Neutral news with a link: no ₪, nothing was matched. */
export function consolidatedReceivedBrief(input: ConsolidatedReceivedInput): BriefMessage {
  const locale = input.locale ?? 'he';
  const c = briefCopy(locale).consolidatedReceived;
  const deepLink = goLink(input.baseUrl, input.restaurantId, `/dashboard/invoices/${encodeURIComponent(input.invoiceId)}`);
  const from = day(input.periodStart);
  const to = day(input.periodEnd);
  const subject = c.subject(input.supplierName && bidiName(input.supplierName, locale));
  const line = [
    subject,
    input.deliveryNotes > 0 ? c.notes(input.deliveryNotes) : null,
    from && to ? `${from}–${to}` : null,
    input.supplierName ? c.ready : c.unknownSupplier,
  ]
    .filter(Boolean)
    .join(' · ');
  return {
    subject,
    text: `${line}\n\n${c.cta}: ${deepLink}`,
    html: briefHtml({ locale, preview: line, heading: subject, lines: [{ text: line }], cta: { label: c.cta, url: deepLink } }),
    deepLink,
    dedupeSuffix: input.invoiceId,
    automationId: 'A9',
    invoiceId: input.invoiceId,
  };
}
