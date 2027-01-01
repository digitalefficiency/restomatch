'use client';

import { useState } from 'react';
import { Copy, Mail, MessageCircle, RotateCcw } from 'lucide-react';
import { Button, LinkButton, Skeleton } from '@/lib/components';
import { Sheet } from '@/lib/components/overlay';
import { useT } from '@/lib/i18n/client';
import { missingDocs } from '@/lib/i18n/messages/missingDocs';

/**
 * The text for one supplier: copy it, or open it in one's own WhatsApp or mail. The server sends
 * nothing. Opening it is recorded, so the click that opens the sheet asks for the text, once.
 */
export function RequestSheet({
  name,
  draft: d,
  failed,
  onRetry,
  onClose,
}: {
  name: string;
  draft: { text: string; waHref: string | null; mailtoHref: string | null } | undefined;
  failed: boolean;
  onRetry: () => void;
  onClose: () => void;
}) {
  const t = useT(missingDocs);
  const [said, setSaid] = useState<string | null>(null);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setSaid(t('request.copied'));
    } catch {
      setSaid(t('request.copyFailed'));
    }
  }

  return (
    <Sheet open onClose={onClose} title={t('request.title', { supplier: name })} description={t('request.hint')} detent="auto">
      <div className="max-w-3xl" data-testid="missing-docs-request">
        {failed ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-body-sm text-fg">
            {t('request.failed')}
            <Button variant="secondary" size="sm" onClick={onRetry} icon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}>
              {t('request.retry')}
            </Button>
          </div>
        ) : !d ? (
          <Skeleton className="h-56 w-full" />
        ) : (
          <>
            <textarea
              readOnly
              dir="rtl"
              lang="he"
              rows={Math.min(14, d.text.split('\n').length + 1)}
              value={d.text}
              aria-label={t('request.text')}
              className="w-full resize-y rounded-control border border-line-strong bg-surface p-3 text-body-sm text-fg"
              data-testid="missing-docs-request-text"
            />
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button variant="secondary" onClick={() => void copy(d.text)} icon={<Copy className="h-4 w-4" aria-hidden="true" />}>
                {t('request.copy')}
              </Button>
              {d.waHref ? (
                <LinkButton variant="secondary" href={d.waHref} target="_blank" rel="noopener noreferrer" icon={<MessageCircle className="h-4 w-4" aria-hidden="true" />}>
                  {t('request.whatsapp')}
                </LinkButton>
              ) : null}
              {d.mailtoHref ? (
                <LinkButton variant="secondary" href={d.mailtoHref} icon={<Mail className="h-4 w-4" aria-hidden="true" />}>
                  {t('request.mail')}
                </LinkButton>
              ) : null}
            </div>
            <p role="status" className="mt-2 min-h-5 text-sub text-fg-secondary">
              {said ?? (d.waHref || d.mailtoHref ? null : t('request.noContact'))}
            </p>
          </>
        )}
      </div>
    </Sheet>
  );
}
