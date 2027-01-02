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

type Item = { productId: string | null; canonicalName: string | null; supplierNameRaw: string };

/** The supplier calls the item what the product is called here: one name is enough. */
export const hasOneName = (item: Item) => item.productId !== null && sameName(nameOf(item), item.supplierNameRaw);
const nameOf = (item: Item) => item.canonicalName ?? item.supplierNameRaw;

function ProductLink({ item, look, inline = false }: { item: Item; look: string; inline?: boolean }) {
  return (
    <Link
      href={`/dashboard/products/${item.productId}`}
      data-row-link={inline ? 'inline' : ''}
      className={cn('rounded text-primary [overflow-wrap:anywhere] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60', look)}
      lang="he"
    >
      {nameOf(item)}
    </Link>
  );
}

/**
 * Which product an item is, when the supplier calls it something else. The link stands inside a
 * line of text, so it is underlined: colour alone doesn't tell them apart.
 */
export function ItemProduct({ item }: { item: Item }) {
  const t = useT(catalogNs);
  return item.productId ? (
    <span>
      {t('card.product')}: <ProductLink item={item} look="underline underline-offset-2" inline />
    </span>
  ) : (
    <span>{t('nameEn.noProduct')}</span>
  );
}

/**
 * What an item of the price list is called (UNSLOP-06, item 18). A name that is the same at the
 * supplier and here is written once, and carries the link to the product. When the two differ, the
 * supplier's wording stands first, because the list is sorted by it, and the product under it.
 */
export function ItemName({ item }: { item: Item }) {
  if (hasOneName(item)) return <ProductLink item={item} look="hover:underline" />;
  return (
    <>
      <span className="text-ink [overflow-wrap:anywhere]" lang="he">
        {item.supplierNameRaw}
      </span>
      <span className="block text-xs font-normal text-muted [overflow-wrap:anywhere]">
        <ItemProduct item={item} />
      </span>
    </>
  );
}
