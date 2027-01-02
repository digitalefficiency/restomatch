'use client';

import { useState } from 'react';
import { Mail } from 'lucide-react';
import { Button, cn } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatDateTime } from '@/lib/i18n/format';
import { missingDocs } from '@/lib/i18n/messages/missingDocs';
import { trpc } from '@/lib/trpc/client';

/** The month's list to one's own mailbox, once a month. What happened is said beside the button. */
export function SendReport({ month }: { month: string }) {
  const t = useT(missingDocs);
  const locale = useLocale();
  const [said, setSaid] = useState<string | null>(null);
  const send = trpc.missingDocs.sendNow.useMutation({
    onSuccess: (r) =>
      setSaid(
        r.queued
          ? r.scheduledAt
            ? t('send.scheduled', { when: formatDateTime(r.scheduledAt, locale) })
            : t('send.queued')
          : t(`send.${r.reason ?? 'failed'}`),
      ),
    onError: () => setSaid(t('send.failed')),
  });
  const done = send.isSuccess;
  return (
    <div className="flex flex-wrap items-center gap-y-2 lg:-my-0.5 lg:ms-auto">
      <p role="status" className={cn('text-body-sm text-fg-secondary', said && !done && 'me-3')} data-testid="missing-docs-sent">
        {said}
      </p>
      {done ? null : (
        <Button
          loading={send.isPending}
          onClick={() => {
            setSaid(null);
            send.mutate({ month });
          }}
          icon={<Mail className="h-4 w-4" aria-hidden="true" />}
          data-testid="missing-docs-send"
        >
          {t('send.cta')}
        </Button>
      )}
    </div>
  );
}
