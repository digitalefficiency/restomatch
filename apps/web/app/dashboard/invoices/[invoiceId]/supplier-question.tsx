'use client';

import { useRouter } from 'next/navigation';
import { SupplierSuggestion, type SuggestedSupplier } from '@/lib/components/invoice/SupplierSuggestion';

/** AU-02: the supplier question on the invoice screen; the answer reloads the screen's own reads. */
export function SupplierQuestion({ invoiceId, suggestion }: { invoiceId: string; suggestion: SuggestedSupplier | null }) {
  const router = useRouter();
  return (
    <SupplierSuggestion invoiceId={invoiceId} suggestion={suggestion} manual onLinked={() => router.refresh()} />
  );
}
