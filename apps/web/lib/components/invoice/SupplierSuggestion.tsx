'use client';

import { useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useLocale, useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';
import { Button } from '../Button';
import { cn } from '../cn';
import { Select } from '../Input';
import { useToast } from '../Toast';

export interface SuggestedSupplier {
  supplierId: string;
  /** The ח״פ printed on the document (9 digits). */
  printed: string;
  name: string;
  nameEn: string | null;
  /** The invoice that already has this number at this supplier: linking would be refused. */
  duplicateOf: { invoiceId: string; invoiceNumber: string } | null;
}

const ROLES = ['owner', 'manager', 'bookkeeper'] as const;

/** `intake.supplierAlreadySet`: the supplier it has now and the role that linked it (when known). */
function alreadySetBy(err: unknown): { supplier: string; role: (typeof ROLES)[number] } | null {
  const data = (err as { data?: { appCode?: unknown; appParams?: { supplier?: unknown; role?: unknown } } } | null)?.data;
  const role = ROLES.find((r) => r === data?.appParams?.role);
  const supplier = data?.appParams?.supplier;
  return data?.appCode === 'intake.supplierAlreadySet' && role && typeof supplier === 'string' ? { supplier, role } : null;
}

/**
 * AU-02 (A8) · "whose invoice is this?" on a read invoice that has no supplier: the supplier with
 * the printed ח״פ and one button that links it (`ingest.setInvoiceSupplier`). The product never
 * links by itself. Neutral: a suggestion is not a problem and not a success. Finance roles only:
 * the server gives nobody else the suggestion, and refuses the press.
 */
export function SupplierSuggestion({
  invoiceId,
  suggestion,
  manual = false,
  onLinked,
  className,
}: {
  invoiceId: string;
  suggestion: SuggestedSupplier | null;
  /** Offer the restaurant's supplier list too (the invoice screen). */
  manual?: boolean;
  /** Reload what the caller shows: linked, or found linked by someone else. */
  onLinked: () => void | Promise<unknown>;
  className?: string;
}) {
  const t = useT(invoices);
  const locale = useLocale();
  const toast = useToast();
  const id = useId();
  const [picking, setPicking] = useState(suggestion === null);
  const [picked, setPicked] = useState('');
  /** What a refused press found, for the supplier it was pressed for. */
  const [refused, setRefused] = useState<{ supplierId: string; invoiceId: string } | null>(null);
  const suppliers = trpc.suppliers.list.useQuery(undefined, { enabled: manual && picking });
  const link = trpc.ingest.setInvoiceSupplier.useMutation();
  /** One key per supplier pressed: a retry after a lost answer replays, it never links twice. */
  const keys = useRef(new Map<string, string>());
  if (!suggestion && !manual) return null;

  const nameOf = (s: { name: string; nameEn?: string | null }) => (locale === 'en' && s.nameEn ? s.nameEn : s.name);
  const chosen = picking ? picked : (suggestion?.supplierId ?? '');
  const duplicateId =
    refused && refused.supplierId === chosen
      ? refused.invoiceId
      : !picking || chosen === suggestion?.supplierId
        ? (suggestion?.duplicateOf?.invoiceId ?? null)
        : null;

  async function press() {
    if (!chosen) return;
    const key = keys.current.get(chosen) ?? crypto.randomUUID();
    keys.current.set(chosen, key);
    try {
      const r = await link.mutateAsync({ invoiceId, supplierId: chosen, expectedSupplierId: null, clientMutationId: key });
      if (!r.linked) {
        // A new press after the number is fixed is a new question, not a replay of this answer.
        keys.current.delete(chosen);
        setRefused({ supplierId: chosen, invoiceId: r.duplicateOf.invoiceId });
        return;
      }
      toast.success(t(r.matching ? 'supplierSuggestion.toast.matching' : 'supplierSuggestion.toast.linked'));
      await onLinked();
    } catch (err) {
      const by = alreadySetBy(err);
      toast.error(
        by
          ? t('supplierSuggestion.alreadySet', { supplier: by.supplier, role: t(`supplierSuggestion.roles.${by.role}`) })
          : localizeServerError(err, locale),
      );
      if ((err as { data?: { code?: string } } | null)?.data?.code === 'CONFLICT') await onLinked();
    }
  }

  return (
    <div
      role="group"
      aria-labelledby={`${id}-title`}
      data-testid="supplier-suggestion"
      className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control bg-surface-2 px-3 py-2.5', className)}
    >
      <div className="min-w-0 flex-1 basis-52">
        <p id={`${id}-title`} className="text-sm font-semibold text-ink">
          {suggestion ? t('supplierSuggestion.title', { name: nameOf(suggestion) }) : t('supplierSuggestion.unknown')}
        </p>
        {suggestion ? <p className="text-sub text-muted">{t('supplierSuggestion.basis', { number: suggestion.printed })}</p> : null}
        {duplicateId ? (
          <p role="status" className="mt-1 text-sub text-ink" data-testid="supplier-suggestion-duplicate">
            {t('supplierSuggestion.duplicate')}
          </p>
        ) : null}
      </div>
      {picking && manual ? (
        <Select
          aria-label={t('supplierSuggestion.pick')}
          className="min-h-11 w-full sm:w-52"
          value={picked}
          onChange={(e) => setPicked(e.target.value)}
          data-testid="supplier-suggestion-select"
        >
          <option value="">{t('supplierSuggestion.pick')}</option>
          {(suppliers.data ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {nameOf(s)}
            </option>
          ))}
        </Select>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {duplicateId ? (
          <Link
            href={`/dashboard/invoices/${duplicateId}`}
            className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline-offset-4 hover:underline"
            data-testid="supplier-suggestion-existing"
          >
            {t('supplierSuggestion.existingCta')}
          </Link>
        ) : (
          <Button
            size="sm"
            variant="secondary"
            className="min-h-11"
            disabled={!chosen || link.isPending}
            onClick={() => void press()}
            data-testid="supplier-suggestion-link"
          >
            {t('supplierSuggestion.linkCta')}
          </Button>
        )}
        {manual && suggestion && !picking ? (
          <Button size="sm" variant="ghost" className="min-h-11" onClick={() => setPicking(true)} data-testid="supplier-suggestion-other">
            {t('supplierSuggestion.otherCta')}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
