'use client';

import { RotateCcw } from 'lucide-react';
import { useT } from '@/lib/i18n/client';
import { recovery } from '@/lib/i18n/messages/recovery';
import { Button, LinkButton } from '@/lib/components';

/** In-shell failure of the ₪-back tracker: a calm "not available · try again", the shell stays. */
export default function RecoveryError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useT(recovery);
  return (
    <div role="alert" className="mx-auto mt-10 max-w-md rounded-card border border-line-rule bg-surface p-6 text-center" data-testid="recovery-error">
      <h1 className="text-title-sm text-fg">{t('tracker.errorTitle')}</h1>
      <p className="mt-1 text-body-sm text-fg-secondary">{t('tracker.errorBody')}</p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <Button onClick={reset} icon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}>
          {t('tracker.errorRetry')}
        </Button>
        <LinkButton href="/dashboard" variant="ghost">
          {t('tracker.errorBack')}
        </LinkButton>
      </div>
    </div>
  );
}
