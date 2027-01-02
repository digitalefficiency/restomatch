import { waPhoneE164, validEmail } from '../recovery/chase';
import type { ReportLocale } from '../reports/money';
import { dayText, perUnit, priceText } from './text';

/**
 * AU-22 · the reply to a price rise, as a DRAFT (pure). The owner copies it, or opens it in
 * their own mail or WhatsApp. Nothing here sends, queues or stamps.
 */
export interface PriceReplyInput {
  supplier: { name: string; nameEn: string | null; contactWhatsapp: string | null; contactEmail: string | null };
  product: { name: string; nameEn: string | null; unit: string | null };
  from: number;
  to: number;
  /** The agreed price in force today, in the same unit. */
  agreed: { price: number; validTo: string | null } | null;
  restaurant: string;
  locale: ReportLocale;
}

export function priceReply(i: PriceReplyInput): { subject: string; text: string; waHref: string | null; mailtoHref: string | null } {
  const en = i.locale === 'en';
  const supplier = (en && i.supplier.nameEn) || i.supplier.name;
  const product = (en && i.product.nameEn) || i.product.name;
  const per = perUnit(i.product.unit, i.locale);
  const price = (v: number) => priceText(v, i.locale);
  const withUnit = (v: number) => [price(v), per].filter(Boolean).join(' ');
  // An agreed price that is not below the new one is no argument.
  const agreed = i.agreed && i.agreed.price < i.to ? i.agreed : null;
  const until = agreed?.validTo ? dayText(agreed.validTo) : null;
  const subject = en ? `The price of ${product}` : `המחיר של ${product}`;
  const text = en
    ? [
        `Hi ${supplier}, the price of ${product} rose from ${price(i.from)} to ${withUnit(i.to)}, before VAT.`,
        agreed ? `The price we agreed on is ${withUnit(agreed.price)}${until ? `, until ${until}` : ''}.` : null,
        `Could you tell us what changed? Thanks, ${i.restaurant}`,
      ]
    : [
        `שלום ${supplier}, המחיר של ${product} עלה מ-${price(i.from)} ל-${withUnit(i.to)}, לפני מע״מ.`,
        agreed ? `המחיר שסוכם בינינו הוא ${withUnit(agreed.price)}${until ? `, עד ${until}` : ''}.` : null,
        `נשמח להסבר על השינוי. תודה, ${i.restaurant}`,
      ];
  const body = text.filter(Boolean).join(' ');
  const phone = waPhoneE164(i.supplier.contactWhatsapp);
  const email = validEmail(i.supplier.contactEmail);
  return {
    subject,
    text: body,
    waHref: phone ? `https://wa.me/${phone}?text=${encodeURIComponent(body)}` : null,
    mailtoHref: email ? `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}` : null,
  };
}
