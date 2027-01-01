'use client';

import { useState } from 'react';
import { Mail, MessageCircle } from 'lucide-react';
import { trpc } from '@/lib/trpc/client';
import { formatIls } from '@/lib/money';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { recovery } from '@/lib/i18n/messages/recovery';
import { LinkButton } from '@/lib/components';

/**
 * Owner decision 16: an overdue reminder to a SUPPLIER is a per-supplier
 * DRAFT ("תזכורת לספק · 3 דרישות · ₪451.00"). The draft only builds the
 * wa.me / mailto link; the user's own click opens it. Nothing is sent
 * automatically and the server stamps nothing (recovery.reminderDraft reads).
 */
export function ReminderDrafts({
  suppliers,
  sender,
}: {
  suppliers: Array<{ supplierId: string; name: string }>;
  sender: { restaurant: string; signer: string };
}) {
  const t = useT(recovery);
  if (suppliers.length === 0) return null;
  return (
    <section
      id="reminder-drafts"
      data-testid="reminder-drafts"
      aria-labelledby="reminder-drafts-title"
      className="mt-3 scroll-mt-24 rounded-card border border-line-rule bg-surface px-4 py-3"
    >
      <h2 id="reminder-drafts-title" className="text-title-sm text-fg">
        {t('reminder.title')}
      </h2>
      <p className="text-sub text-fg-secondary">{t('reminder.hint')}</p>
      <ul className="mt-1 divide-y divide-line-rule">
        {suppliers.map((s) => (
          <SupplierReminder key={s.supplierId} supplierId={s.supplierId} name={s.name} sender={sender} />
        ))}
      </ul>
    </section>
  );
}

/** One supplier's reminder, as a draft to open in WhatsApp or mail. */
export function SupplierReminder({ supplierId, name, sender }: { supplierId: string; name: string; sender: { restaurant: string; signer: string } }) {
  const t = useT(recovery);
  const locale = useLocale();
  const [why, setWhy] = useState(false);
  const draft = trpc.recovery.reminderDraft.useQuery({ supplierId }, { staleTime: 60_000 });
  const d = draft.data;
  if (!d || d.count === 0) return null;
  const amount = formatIls(d.outstandingAgorot / 100, { locale, maximumFractionDigits: 2 });
  const count = formatNumber(d.count, locale);
  // The ONE supplier reminder text (same as the letters page's reminder draft).
  const body = t('reminder.body', {
    supplier: name,
    restaurant: sender.restaurant,
    date: d.oldestSentAt ? formatDate(d.oldestSentAt, locale) : '—',
    count,
    amount,
    signer: sender.signer || sender.restaurant,
  });
  const subject = t('reminder.subject', { count, amount });
  const phone = d.whatsapp?.replace(/[^\d]/g, '') ?? '';
  const wa = `https://wa.me/${phone}?text=${encodeURIComponent(body)}`;
  const mail = `mailto:${encodeURIComponent(d.email ?? '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="reminder-draft">
      <p className="text-body-sm text-fg">
        {t('reminder.line', { supplier: name, count })} · <bdi className="font-semibold tabular-nums">{amount}</bdi>{' '}
        <button
          type="button"
          className="touch-target text-sub font-medium text-fg-link hover:underline"
          aria-expanded={why}
          onClick={() => setWhy((v) => !v)}
        >
          {t('reminder.why')}
        </button>
        {why ? <span className="mt-1 block text-sub text-fg-secondary">{t('reminder.whyText', { days: formatNumber(d.oldestDays, locale) })}</span> : null}
      </p>
      <span className="flex flex-wrap gap-2">
        <LinkButton
          href={wa}
          hard
          target="_blank"
          rel="noopener noreferrer"
          variant="secondary"
          size="sm"
          icon={<MessageCircle className="h-4 w-4" aria-hidden="true" />}
          data-testid="reminder-whatsapp"
        >
          {t('reminder.whatsapp')}
        </LinkButton>
        <LinkButton href={mail} hard variant="secondary" size="sm" icon={<Mail className="h-4 w-4" aria-hidden="true" />} data-testid="reminder-mail">
          {t('reminder.mail')}
        </LinkButton>
      </span>
    </li>
  );
}
