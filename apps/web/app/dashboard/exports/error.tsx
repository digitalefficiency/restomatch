'use client';

import { useEffect } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button, LinkButton } from '@/lib/components';
import { useT } from '@/lib/i18n/client';
import { accounting } from '@/lib/i18n/messages/accounting';

/** The export screen failed to load: the menu stays, with a retry and a way out. */
export default function ExportsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useT(accounting);
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div role="alert" className="mx-auto mt-10 max-w-md rounded-card border border-line-rule bg-surface p-6 text-center" data-testid="exports-error">
      <h1 className="text-title-sm text-fg">{t('error.exports')}</h1>
      <p className="mt-1 text-body-sm text-fg-secondary">{t('error.body')}</p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <Button onClick={reset} icon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}>
          {t('error.retry')}
        </Button>
        <LinkButton href="/dashboard" variant="ghost">
          {t('error.home')}
        </LinkButton>
      </div>
    </div>
  );
}
