import { and, eq, invoices, sql, type Database } from '@restomatch/db';
import { objectRefMatchValues } from '../documents/objectRef';
import { deterministicScanId } from '../routers/scans';

/**
 * AU-10 · the identity of a file somebody uploads: its bytes. The browser derives the upload id
 * from the sha256 of the file it was given (`apps/web/app/dashboard/inbox/uploadId.ts`, the same
 * rule; one vector is tested on both sides), so the same file is always the same stored object.
 */
export function uploadIdOfSha(sha256: string): string {
  const h = sha256.toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export const SHA256 = /^[0-9a-f]{64}$/;
const EXTENSIONS = ['pdf', 'jpg', 'png', 'webp'] as const;

export function looseScanId(restaurantId: string, sha256: string): string {
  return deterministicScanId(restaurantId, uploadIdOfSha(sha256));
}

/** The invoice this file was already uploaded as, by anyone in this restaurant, or null. */
export async function looseInvoiceOf(db: Database, restaurantId: string, sha256: string): Promise<string | null> {
  const values = EXTENSIONS.flatMap((ext) => objectRefMatchValues(restaurantId, `${restaurantId}/${looseScanId(restaurantId, sha256)}.${ext}`));
  const [row] = await db
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.restaurantId, restaurantId),
        sql`split_part(${invoices.rawImageUrl}, '?', 1) in (${sql.join([...new Set(values)].map((v) => sql`${v}`), sql`, `)})`,
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

/** One file at a time per restaurant, whichever way it comes in. Held until the transaction ends. */
export async function lockFile(db: Database, restaurantId: string, sha256: string): Promise<void> {
  await db.execute(sql`select pg_advisory_xact_lock(hashtext(${`intake-file:${restaurantId}:${sha256}`}))`);
}
