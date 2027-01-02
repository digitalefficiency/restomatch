'use client';

import { useState } from 'react';
import { Mail, MessageCircle } from 'lucide-react';
import { trpc } from '@/lib/trpc/client';
import { formatIls } from '@/lib/money';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { recovery } from '@/lib/i18n/messages/recovery';
import { LinkButton } from '@/lib/components';
import { whatsappHref } from './handoff';

/**
 * Owner decision 16: an overdue reminder to a SUPPLIER is a per-supplier
 * DRAFT ("תזכורת לספק · 3 שורות · ₪451.00"). The draft only builds the
 * wa.me / mailto link to the supplier's own number or address; the user's own
 * click opens it and records that a reminder went out. Nothing is sent by the
 * server. Several suppliers stand in a row, one press each.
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

/** One supplier's reminder: its text and addresses, and the press that records it. */
function useReminder(supplierId: string, name: string, sender: { restaurant: string; signer: string }) {
  const t = useT(recovery);
  const locale = useLocale();
  const draft = trpc.recovery.reminderDraft.useQuery({ supplierId }, { staleTime: 60_000 });
  const record = trpc.recovery.recordReminder.useMutation();
  const d = draft.data;
  if (!d || d.count === 0) return null;
  const amount = formatIls(d.outstandingAgorot / 100, { locale, maximumFractionDigits: 2 });
  const count = formatNumber(d.count, locale);
  // The ONE supplier reminder text (the desk, the panel and the letters page), with a fresh link to each letter it is about.
  const body = [
    t('reminder.body', {
      supplier: name,
      restaurant: sender.restaurant,
      date: d.oldestSentAt ? formatDate(d.oldestSentAt, locale) : '—',
      count,
      amount,
      signer: sender.signer || sender.restaurant,
    }),
    // Each address alone on its line: the translator's direction marks would become part of the link.
    ...(d.replyUrls.length > 0 ? [t('reminder.link'), ...d.replyUrls] : []),
  ].join('\n');
  const subject = t('reminder.subject', { count, amount });
  return {
    amount,
    count,
    oldestDays: d.oldestDays,
    wa: whatsappHref(d.whatsapp, body),
    mail: `mailto:${encodeURIComponent(d.email ?? '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`,
    remindedAt: record.data?.remindedAt ?? d.remindedAt,
    failed: record.isError,
    press: (channel: 'whatsapp' | 'email') => () => record.mutate({ supplierId, claimIds: d.claimIds, channel }),
  };
}

/** What the press recorded, or that it did not. */
function ReminderRecord({ at, failed }: { at: string | null; failed: boolean }) {
  const t = useT(recovery);
  const locale = useLocale();
  return (
    <span role="status" data-testid="reminder-recorded" className={failed ? 'block text-sub text-warn' : 'block text-sub text-fg-secondary'}>
      {failed ? t('reminder.failed') : at ? t('reminder.recorded', { date: formatDate(at, locale) }) : null}
    </span>
  );
}

/** One supplier's reminder, as a draft to open in WhatsApp or mail. */
export function SupplierReminder({ supplierId, name, sender }: { supplierId: string; name: string; sender: { restaurant: string; signer: string } }) {
  const t = useT(recovery);
  const locale = useLocale();
  const [why, setWhy] = useState(false);
  const r = useReminder(supplierId, name, sender);
  if (!r) return null;
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2" data-testid="reminder-draft">
      <div className="text-body-sm text-fg">
        {t('reminder.line', { supplier: name, count: r.count })} · <bdi className="font-semibold tabular-nums">{r.amount}</bdi>{' '}
        <button
          type="button"
          className="touch-target text-sub font-medium text-fg-link hover:underline"
          aria-expanded={why}
          onClick={() => setWhy((v) => !v)}
        >
          {t('reminder.why')}
        </button>
        {why ? <span className="mt-1 block text-sub text-fg-secondary">{t('reminder.whyText', { days: formatNumber(r.oldestDays, locale) })}</span> : null}
        <ReminderRecord at={r.remindedAt} failed={r.failed} />
      </div>
      <span className="flex flex-wrap gap-2">
        <LinkButton
          href={r.wa}
          hard
          target="_blank"
          rel="noopener noreferrer"
          variant="secondary"
          size="sm"
          icon={<MessageCircle className="h-4 w-4" aria-hidden="true" />}
          data-testid="reminder-whatsapp"
          onClick={r.press('whatsapp')}
        >
          {t('reminder.whatsapp')}
        </LinkButton>
        <LinkButton
          href={r.mail}
          hard
          variant="secondary"
          size="sm"
          icon={<Mail className="h-4 w-4" aria-hidden="true" />}
          data-testid="reminder-mail"
          onClick={r.press('email')}
        >
          {t('reminder.mail')}
        </LinkButton>
      </span>
    </li>
  );
}

/** The same reminder as one button, beside a late letter on the letters page. */
export function SentReminder({
  supplierId,
  name,
  sender,
  label,
}: {
  supplierId: string;
  name: string;
  sender: { restaurant: string; signer: string };
  label: string;
}) {
  const r = useReminder(supplierId, name, sender);
  if (!r) return null;
  return (
    <span>
      <LinkButton href={r.wa} hard target="_blank" rel="noopener noreferrer" variant="secondary" size="sm" data-testid="sent-reminder" onClick={r.press('whatsapp')}>
        {label}
      </LinkButton>
      <ReminderRecord at={r.remindedAt} failed={r.failed} />
    </span>
  );
}
