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
 * What an item of the price list is called (UNSLOP-06, item 18). A name that is the same at the
 * supplier and here is written once, and carries the link to the product. When the two differ, the
 * supplier's wording stands first, because the list is sorted by it, and the product under it.
 * That link stands inside a line of text, so it is underlined: colour alone doesn't tell them apart.
 * `touch`: on a phone's card the link is 44 px to the finger and only its own text to the eye.
 */
export function ItemName({
  item,
  touch = false,
}: {
  item: { productId: string | null; canonicalName: string | null; supplierNameRaw: string };
  touch?: boolean;
}) {
  const t = useT(catalogNs);
  const name = item.canonicalName ?? item.supplierNameRaw;
  const link = (look: string, tall: string) => (
    <Link
      href={`/dashboard/products/${item.productId}`}
      className={cn(
        'break-words rounded text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
        look,
        touch && `relative inline-block max-w-full ${tall}`,
      )}
      lang="he"
    >
      {name}
    </Link>
  );
  if (item.productId && sameName(name, item.supplierNameRaw)) return link('hover:underline', '-my-2.5 py-2.5');
  return (
    <>
      <span className="break-words text-ink" lang="he">
        {item.supplierNameRaw}
      </span>
      <span className="block break-words text-xs font-normal text-muted">
        {item.productId ? (
          <>
            {t('card.product')}: {link('underline underline-offset-2', '-my-3.5 py-3.5')}
          </>
        ) : (
          t('nameEn.noProduct')
        )}
      </span>
    </>
  );
}
