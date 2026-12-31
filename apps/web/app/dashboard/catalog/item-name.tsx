'use client';

import Link from 'next/link';
import { cn } from '@/lib/components';
import { useT } from '@/lib/i18n/client';
import { catalog as catalogNs } from '@/lib/i18n/messages/catalog';

/** The same name to a reader: spaces and the form of a geresh or gershayim don't count, a letter does. */
export function sameName(a: string, b: string): boolean {
  const plain = (s: string) =>
    s.normalize('NFC').replace(/[׳’‘]/g, "'").replace(/[״”“]/g, '"').replace(/\s+/g, ' ').trim();
  return plain(a) === plain(b);
}

/**
 * What an item of the price list is called. The product's name carries the link to it; what the
 * supplier writes stands under it only when it is a different name (UNSLOP-06, item 18).
 */
export function ItemName({
  item,
  linkClassName,
}: {
  item: { productId: string | null; canonicalName: string | null; supplierNameRaw: string };
  linkClassName?: string;
}) {
  const t = useT(catalogNs);
  const name = item.canonicalName ?? item.supplierNameRaw;
  return (
    <>
      {item.productId ? (
        <Link
          href={`/dashboard/products/${item.productId}`}
          className={cn(
            'break-words rounded text-primary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
            linkClassName,
          )}
          lang="he"
        >
          {name}
        </Link>
      ) : (
        <span className="break-words text-ink" lang="he">
          {name}
        </span>
      )}
      {!item.productId ? (
        <span className="block text-xs font-normal text-muted">{t('nameEn.noProduct')}</span>
      ) : sameName(name, item.supplierNameRaw) ? null : (
        <span className="block break-words text-xs font-normal text-muted">
          {t('item.atSupplier')}: <bdi lang="he">{item.supplierNameRaw}</bdi>
        </span>
      )}
    </>
  );
}
