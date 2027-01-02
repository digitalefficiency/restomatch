import { bidiName } from '../notifications/copy';
import type { AllocationDeadlineItem } from '../vat/allocationCase';
import { briefCopy } from './copy';
import { goLink } from './links';
import { basisIls, NO_AGOROT } from './money';
import { briefHtml, briefText } from './render';
import type { BriefContext, BriefMessage } from './types';
import { dayText } from './weekly';

/**
 * AU-12 (A13) · one message with the VAT invoices that reached a step of the countdown (30, 14, 7,
 * 3 or 1 days before the date) and have no allocation number. Pure; null when there is none.
 */
export function allocationBrief(input: BriefContext & { ilDate: string; items: readonly AllocationDeadlineItem[] }): BriefMessage | null {
  if (input.items.length === 0) return null;
  const locale = input.locale ?? 'he';
  const c = briefCopy(locale).allocation;
  const lines = input.items.map((i) => ({
    text: c.item(
      i.supplierName && bidiName(i.supplierName, locale),
      i.invoiceNumber,
      i.vatAtRisk == null ? null : basisIls({ ...NO_AGOROT, vat: Math.round(i.vatAtRisk * 100) }, locale, { exact: true }),
      dayText(i.deductionDeadline),
      i.daysLeft,
    ),
    href: goLink(input.baseUrl, input.restaurantId, `/dashboard/invoices/${encodeURIComponent(i.invoiceId)}`),
    linkLabel: c.open,
  }));
  return {
    subject: c.subject(lines.length),
    text: briefText(c.heading, lines),
    html: briefHtml({ locale, preview: lines[0]!.text, heading: c.heading, lines }),
    deepLink: lines[0]!.href,
    dedupeSuffix: input.ilDate,
    automationId: 'A13',
  };
}
