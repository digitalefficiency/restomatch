'use client';

import { Search } from 'lucide-react';
import { cn } from '@/lib/components/cn';
import { useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { templateParts, type LookFor as LookForFacts } from './screen-model';

/**
 * "חפשו במסמך: עגבניות שרי, מק״ט 10129." (decision 7, step one; SPEC §4.4): the item in bold, the SKU
 * isolated left to right; the item alone for a line with no SKU. Under the viewer at a desk and at the
 * foot of the whole-screen dialog (`line`), and in the phone's caption after the kind of file, with no
 * full stop (`caption`). Nothing here speaks of a mark or of a place on the document.
 */
export function LookFor({
  facts,
  variant,
  kind,
  className,
  testId,
}: {
  facts: LookForFacts;
  variant: 'line' | 'caption';
  /** The kind of file ("תמונה", "PDF"), before the caption. */
  kind?: string;
  className?: string;
  testId?: string;
}) {
  const t = useT(invoices);
  const tpl =
    variant === 'caption'
      ? facts.sku
        ? t('screen.lookFor.captionWithSku', { kind: '{kind}', item: '{item}', sku: '{sku}' })
        : t('screen.lookFor.captionItemOnly', { kind: '{kind}', item: '{item}' })
      : facts.sku
        ? t('screen.lookFor.withSku', { item: '{item}', sku: '{sku}' })
        : t('screen.lookFor.itemOnly', { item: '{item}' });
  return (
    <p data-testid={testId ?? (variant === 'caption' ? 'look-for-caption' : 'look-for')} className={cn('flex items-start gap-2 text-sub text-muted', className)}>
      {variant === 'line' ? <Search className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> : null}
      <span className="min-w-0">
        {templateParts(tpl).map((p, i) =>
          'text' in p ? (
            <span key={i}>{p.text}</span>
          ) : p.slot === 'item' ? (
            <b key={i} className="font-semibold text-ink">
              {facts.item}
            </b>
          ) : p.slot === 'sku' ? (
            <bdi key={i} dir="ltr">
              {facts.sku}
            </bdi>
          ) : p.slot === 'kind' ? (
            <span key={i}>{kind}</span>
          ) : null,
        )}
      </span>
    </p>
  );
}
