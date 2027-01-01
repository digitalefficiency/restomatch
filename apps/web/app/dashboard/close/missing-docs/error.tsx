'use client';

import { useEffect } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button, LinkButton } from '@/lib/components';
import { useT } from '@/lib/i18n/client';
import { missingDocs } from '@/lib/i18n/messages/missingDocs';

export default function MissingDocsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useT(missingDocs);
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div role="alert" className="mx-auto mt-10 max-w-md rounded-card border border-line-rule bg-surface p-6 text-center">
      <h1 className="text-title-sm text-fg">{t('error.title')}</h1>
      <p className="mt-1 text-body-sm text-fg-secondary">{t('error.body')}</p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <Button onClick={reset} icon={<RotateCcw className="h-4 w-4" aria-hidden="true" />}>
          {t('error.retry')}
        </Button>
        <LinkButton href="/dashboard/close" variant="ghost">
          {t('error.back')}
        </LinkButton>
      </div>
    </div>
  );
}
