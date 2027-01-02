'use client';

import { useId, useState, type MouseEvent } from 'react';
import { Check, Mail, MessageCircle } from 'lucide-react';
import { trpc } from '@/lib/trpc/client';
import { Button, Field, Input, LinkButton, StatusChip } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { leaks } from '@/lib/i18n/messages/leaks';
import { recovery } from '@/lib/i18n/messages/recovery';
import { useSharedDeferred } from '../../recovery/deferred';
import { typedPhone, whatsappHref } from '../../recovery/handoff';
import { useSharedLetterSend } from '../../recovery/letter-send';
import { ANSWER_DAYS } from '../../recovery/logic';
import type { LetterView } from './letter-view';
import { PrintButton } from './print-button';

/**
 * One letter's actions. The press on WhatsApp or mail opens the supplier's own chat or address on the
 * person's device and records the letter as sent with that channel (nothing leaves the server; the
 * way back is in <LetterNotices>). "Mark as sent" is the quiet way for a letter that went on paper:
 * written after 10 s unless undone.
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
  /** After the letter is recorded (the credits desk opens the next supplier's letter). */
  onMarked?: () => void;
}) {
  const t = useT(leaks);
  const tr = useT(recovery);
  const locale = useLocale();
  const { supplierId, claimIds, handoff } = letter;
  const [error, setError] = useState(false);
  const [typed, setTyped] = useState('');
  const [badPhone, setBadPhone] = useState(false);
  const phoneId = useId();
  const transition = trpc.recovery.transition.useMutation();
  // The letter's supplier confirms THIS letter (recovery.sendLetter, all or nothing).
  const send = trpc.recovery.sendLetter.useMutation();
  const sends = useSharedLetterSend();
  // One queue + ONE undo bar for all the letters of the screen.
  const deferred = useSharedDeferred();
  const marking = claimIds.length > 0 && claimIds.every((id) => deferred.pendingTo(id) === 'letter_sent');
  const pending = marking || sends.isUsed(handoff?.letterId);

  const askPhone = handoff != null && handoff.whatsapp == null && sends.canAddPhone && claimIds.length > 0;
  const phone = handoff?.whatsapp ?? (askPhone ? typedPhone(typed) : null);
  // Real links with the text already in them: the browser opens them from the tap itself, with no wait in between.
  const wa = whatsappHref(phone, letter.message);
  const mail = `mailto:${encodeURIComponent(handoff?.email ?? '')}?subject=${encodeURIComponent(letter.subject)}&body=${encodeURIComponent(letter.message)}`;

  const onSend = (channel: 'whatsapp' | 'email') => (e: MouseEvent) => {
    // A request that is not followed here (no supplier, no claim) only opens.
    if (!supplierId || !handoff || claimIds.length === 0) return;
    if (channel === 'whatsapp' && askPhone && typed.trim() && !phone) {
      e.preventDefault();
      setBadPhone(true);
      return;
    }
    const recorded = sends.press({
      supplierId,
      supplier: letter.supplier,
      claimIds,
      channel,
      token: handoff.token,
      letterId: handoff.letterId,
      fingerprint: handoff.fingerprint,
      text: letter.message,
      ...(channel === 'whatsapp' && askPhone && phone ? { phone } : {}),
    });
    if (recorded) onMarked?.();
    else e.preventDefault();
  };

  return (
    <div className="space-y-2 print:hidden" data-testid="letter-actions">
      {askPhone && !pending ? (
        <Field
          label={tr('sent.phone')}
          htmlFor={phoneId}
          hint={tr('sent.phoneHint')}
          error={badPhone ? tr('sent.phoneBad') : undefined}
          className="max-w-xs"
        >
          <Input
            id={phoneId}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            dir="ltr"
            value={typed}
            data-testid="letter-phone"
            onChange={(e) => {
              setTyped(e.target.value);
              setBadPhone(false);
            }}
          />
        </Field>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {claimIds.length === 0 ? <span className="text-sub text-fg-secondary">{t('claims.notTracked')}</span> : null}
        {pending ? (
          <span data-testid="letter-sent-badge">
            <StatusChip
              tone="info"
              icon={<Check className="h-3.5 w-3.5" aria-hidden="true" />}
              label={t('claims.sentBadge', { date: letter.today, days: formatNumber(ANSWER_DAYS, locale) })}
            />
          </span>
        ) : (
          <>
            <LinkButton
              href={wa}
              hard
              target="_blank"
              rel="noopener noreferrer"
              variant={filled && claimIds.length > 0 ? 'primary' : 'secondary'}
              icon={<MessageCircle className="h-4 w-4" aria-hidden="true" />}
              data-testid="letter-whatsapp"
              onClick={onSend('whatsapp')}
            >
              {t('claims.whatsapp')}
            </LinkButton>
            <LinkButton
              href={mail}
              hard
              variant="ghost"
              icon={<Mail className="h-4 w-4" aria-hidden="true" />}
              data-testid="letter-mail"
              onClick={onSend('email')}
            >
              {t('claims.mail')}
            </LinkButton>
          </>
        )}
        <span className="ms-auto flex flex-wrap items-center gap-1">
          {claimIds.length > 0 && !pending ? (
            <Button
              variant="ghost"
              size="sm"
              aria-label={t('claims.markSentAria', { supplier: letter.supplier, count: formatNumber(claimIds.length, locale) })}
              data-testid="letter-mark-sent"
              onClick={() => {
                setError(false);
                deferred.schedule({
                  keys: claimIds,
                  to: 'letter_sent',
                  label: t('claims.undoMoved', { supplier: letter.supplier, amount: letter.totalText }),
                  // Only on confirm (after the 10 s undo): the letter's claims move together, guarded.
                  // A letter on paper carries no link, so no token goes with it.
                  run: () =>
                    supplierId
                      ? send.mutateAsync({ supplierId, claimIds, channel: 'print', letterId: handoff?.letterId, fingerprint: handoff?.fingerprint })
                      : transition.mutateAsync({ items: claimIds.map((claimId) => ({ claimId, expectedStatus: 'claimed' as const })), to: 'letter_sent' }),
                  onFailed: () => setError(true),
                });
                onMarked?.();
              }}
            >
              {t('claims.markSent')}
            </Button>
          ) : null}
          <PrintButton label={t('claims.printOne')} scope={scope} quiet />
        </span>
      </div>
      {handoff?.token && !pending ? (
        <p className="text-sub text-fg-tertiary" data-testid="letter-link-hint">
          {tr('sent.linkHint')}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="w-full text-sub text-danger">
          {tr('actions.failed')}
        </p>
      ) : null}
    </div>
  );
}
