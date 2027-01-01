'use client';

import { MessageCircle } from 'lucide-react';
import { LinkButton } from '@/lib/components/Button';
import { useLocale, useT } from '@/lib/i18n/client';
import { showcase } from '@/lib/i18n/messages/showcase';
import { formatIls } from '@/lib/money';
import { contactChannels, whatsappHref } from '@/lib/contact';
import { SAMPLE_CAUGHT_BEFORE_PAYMENT_ILS, SAMPLE_UNDECIDED_ILS } from '../../(marketing)/_components/sampleMonth';

/** The sample month's "caught before payment" (W3-06: the one figure set, `(marketing)/_components/sampleMonth.ts`). */
export const SAMPLE_CAUGHT_THIS_MONTH_ILS = SAMPLE_CAUGHT_BEFORE_PAYMENT_ILS;

export type EndCardKind = 'receiver' | 'dashboard' | 'invoices';

/**
 * Every demo ends at its "aha" with a way forward (W1-12 · mkt-18): one line
 * naming the ₪ the screen just caught, one filled "בדיקת דליפה חינם" (the lead form) and, when a number is configured, "שלחו חשבונית בוואטסאפ".
 */
export function ShowcaseEndCard({
  kind,
  amountIls,
}: {
  kind: EndCardKind;
  amountIls: number | null;
}) {
  const t = useT(showcase);
  const locale = useLocale();
  const wa = contactChannels().whatsapp;
  const line =
    amountIls && amountIls > 0
      ? t(`endCard.${kind}`, {
          amount: formatIls(amountIls, { locale }),
          // The sample month: of what was caught before payment, this much still waits for a decision.
          pending: formatIls(SAMPLE_UNDECIDED_ILS, { locale }),
        })
      : t('endCard.receiverClean');

  return (
    <section
      aria-labelledby={`end-card-${kind}`}
      data-testid="showcase-end-card"
      className="mt-10 rounded-card border border-line-rule bg-surface p-5 shadow-e1 sm:p-6"
    >
      <p className="text-body-sm text-fg-secondary">{t('endCard.eyebrow')}</p>
      <h2 id={`end-card-${kind}`} className="mt-1 max-w-3xl text-title-md text-fg">
        {line}
      </h2>
      <p className="mt-1.5 max-w-3xl text-body text-fg-secondary">{t('endCard.body')}</p>
      <div className="mt-5 flex flex-col gap-3 sm:flex-row">
        <LinkButton href="/#lead" size="lg">
          {t('endCard.ctaPilot')}
        </LinkButton>
        {wa ? (
          <LinkButton
            href={whatsappHref(wa.digits, t('endCard.whatsappText'))}
            target="_blank"
            rel="noopener noreferrer"
            variant="secondary"
            size="lg"
            icon={<MessageCircle className="h-4 w-4" aria-hidden="true" />}
          >
            {t('endCard.ctaWhatsapp')}
          </LinkButton>
        ) : null}
      </div>
    </section>
  );
}
