import { notFound } from 'next/navigation';
import { TRPCError } from '@trpc/server';
import { auth } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { PackView } from './pack-view';
import { monthsParam } from './model';

export const dynamic = 'force-dynamic';

/**
 * AU-22 · "הכנה לפגישה עם הספק" (owner only). It stands in a route group of its own, so the
 * supplier page's header, figures and tabs are not above it: one head row, one filled button.
 */
export default async function SupplierPackPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ m?: string | string[] }> }) {
  const [{ id }, { m }, session] = await Promise.all([params, searchParams, auth()]);
  if ((session?.user as { role?: string } | undefined)?.role !== 'owner') notFound();
  const caller = await createServerCaller();
  let pack;
  try {
    pack = await caller.supplierPack.get({ supplierId: id, months: monthsParam(m) });
  } catch (err) {
    if (err instanceof TRPCError && ['NOT_FOUND', 'BAD_REQUEST', 'FORBIDDEN'].includes(err.code)) notFound();
    throw err;
  }
  return <PackView key={pack.months} pack={pack} />;
}
