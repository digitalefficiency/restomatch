'use client';

import { useState } from 'react';
import { Check, Mail, MessageCircle } from 'lucide-react';
import { trpc } from '@/lib/trpc/client';
import { Button, LinkButton, StatusChip } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { leaks } from '@/lib/i18n/messages/leaks';
import { recovery } from '@/lib/i18n/messages/recovery';
import { useSharedDeferred } from '../../recovery/deferred';
import { ANSWER_DAYS } from '../../recovery/logic';
import type { LetterView } from './letter-view';
import { PrintButton } from './print-button';

/**
 * One letter's actions: print/PDF of THIS letter only, a WhatsApp / email draft the user sends from
 * their own phone or mail (nothing leaves the server), and "mark as sent", written to the credits
 * desk after 10 s unless undone, so the claims move claimed → letter_sent in one call.
 */
export function LetterActions({
  letter,
  scope,
  filled,
  onMarked,
}: {
  letter: LetterView;
  scope: string;
  /** One filled button per screen: the letter that is next carries it. */
  filled: boolean;
  /** After "mark as sent" (the credits desk opens the next supplier's letter). */
  onMarked?: () => void;
}) {
  const t = useT(leaks);
  const tr = useT(recovery);
  const locale = useLocale();
  const { supplierId, claimIds } = letter;
  const [error, setError] = useState(false);
  const transition = trpc.recovery.transition.useMutation();
  // The letter's supplier confirms THIS letter (recovery.sendLetter, all or nothing).
  const send = trpc.recovery.sendLetter.useMutation();
  // The hand-off the user opened last: recorded as the letter's channel on confirm.
  const [channel, setChannel] = useState<'whatsapp' | 'email' | 'print'>('print');
  // One queue + ONE undo bar for all the letters of the screen.
  const deferred = useSharedDeferred();
  const pending = claimIds.length > 0 && claimIds.every((id) => deferred.pendingTo(id) === 'letter_sent');
  const wa = `https://wa.me/?text=${encodeURIComponent(letter.message)}`;
  const mail = `mailto:?subject=${encodeURIComponent(letter.subject)}&body=${encodeURIComponent(letter.message)}`;

  return (
    <div className="flex flex-wrap items-center gap-2 print:hidden" data-testid="letter-actions">
      {claimIds.length > 0 ? (
        pending ? (
          <span data-testid="letter-sent-badge">
            <StatusChip
              tone="info"
              icon={<Check className="h-3.5 w-3.5" aria-hidden="true" />}
              label={t('claims.sentBadge', { date: letter.today, days: formatNumber(ANSWER_DAYS, locale) })}
            />
          </span>
        ) : (
          <Button
            variant={filled ? 'primary' : 'secondary'}
            icon={<Check className="h-4 w-4" aria-hidden="true" />}
            aria-label={t('claims.markSentAria', { supplier: letter.supplier, count: formatNumber(claimIds.length, locale) })}
            data-testid="letter-mark-sent"
            onClick={() => {
              setError(false);
              deferred.schedule({
                keys: claimIds,
                to: 'letter_sent',
                label: t('claims.undoMoved', { supplier: letter.supplier, amount: letter.totalText }),
                // Only on confirm (after the 10 s undo): the letter's claims move together, guarded.
                run: () =>
                  supplierId
                    ? send.mutateAsync({ supplierId, claimIds, channel })
                    : transition.mutateAsync({ items: claimIds.map((claimId) => ({ claimId, expectedStatus: 'claimed' as const })), to: 'letter_sent' }),
                onFailed: () => setError(true),
              });
              onMarked?.();
            }}
          >
            {t('claims.markSent')}
          </Button>
        )
      ) : (
        <span className="text-sub text-fg-secondary">{t('claims.notTracked')}</span>
      )}
      <span className="ms-auto flex flex-wrap items-center gap-1">
        <LinkButton
          href={wa}
          hard
          target="_blank"
          rel="noopener noreferrer"
          variant="ghost"
          size="sm"
          icon={<MessageCircle className="h-4 w-4" aria-hidden="true" />}
          data-testid="letter-whatsapp"
          onClick={() => setChannel('whatsapp')}
        >
          {t('claims.whatsapp')}
        </LinkButton>
        <LinkButton
          href={mail}
          hard
          variant="ghost"
          size="sm"
          icon={<Mail className="h-4 w-4" aria-hidden="true" />}
          data-testid="letter-mail"
          onClick={() => setChannel('email')}
        >
          {t('claims.mail')}
        </LinkButton>
        <PrintButton label={t('claims.printOne')} scope={scope} quiet />
      </span>
      {error ? (
        <p role="alert" className="w-full text-sub text-danger">
          {tr('actions.failed')}
        </p>
      ) : null}
    </div>
  );
}
