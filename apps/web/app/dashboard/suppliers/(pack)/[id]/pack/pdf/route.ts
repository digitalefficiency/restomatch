import { TRPCError } from '@trpc/server';
import { createServerCaller } from '@/lib/trpc/server';
import { monthsParam, sectionsParam } from '../model';

/**
 * GET /dashboard/suppliers/<id>/pack/pdf?m=3|6|12&s=prices,agreed,record: the copy that may be
 * shared. Who may have it, and of which supplier, is decided by supplierPack.pdf.
 */
export const dynamic = 'force-dynamic';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const q = new URL(req.url).searchParams;
  const sections = sectionsParam(q.get('s'));
  if (sections.length === 0) return new Response('no sections', { status: 400 });
  try {
    const caller = await createServerCaller();
    const pdf = await caller.supplierPack.pdf({ supplierId: id, months: monthsParam(q.get('m')), sections });
    return new Response(Buffer.from(pdf.base64, 'base64'), {
      headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${pdf.filename}"`, 'cache-control': 'private, no-store' },
    });
  } catch (err) {
    if (err instanceof TRPCError) return new Response(null, { status: err.code === 'UNAUTHORIZED' ? 401 : err.code === 'BAD_REQUEST' ? 400 : 404 });
    throw err;
  }
}
