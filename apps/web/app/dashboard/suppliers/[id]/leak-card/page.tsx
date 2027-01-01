import { redirect } from 'next/navigation';
import { auth } from '@/auth';

export const dynamic = 'force-dynamic';

/** The printed card's old address. "הכנה לפגישה עם הספק" took its place (AU-22, owner only); everyone else gets the card on the supplier's page. */
export default async function OldLeakCardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const role = ((await auth())?.user as { role?: string } | undefined)?.role;
  redirect(role === 'owner' ? `/dashboard/suppliers/${id}/pack` : `/dashboard/suppliers/${id}?tab=leak`);
}
