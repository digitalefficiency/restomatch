'use client';

import { useState } from 'react';
import { Button, Card, Field, Input, useToast } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { bankTransfers as ns } from '@/lib/i18n/messages/bankTransfers';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';

/** AU-19 · the two codes of the restaurant's Masav agreement, which the bank file starts with. */
export function MasavCodesForm({ initial, canEdit }: { initial: { instituteCode: string; senderCode: string } | null; canEdit: boolean }) {
  const t = useT(ns);
  const locale = useLocale();
  const toast = useToast();
  const [v, setV] = useState({ instituteCode: initial?.instituteCode ?? '', senderCode: initial?.senderCode ?? '' });
  const save = trpc.bankTransfers.setCodes.useMutation({
    onSuccess: () => toast.success(t('codes.saved')),
    onError: (e) => toast.error(localizeServerError(e, locale)),
  });
  const field = (k: keyof typeof v, digits: number) => (
    <Input
      value={v[k]}
      onChange={(e) => setV((x) => ({ ...x, [k]: e.target.value.trim() }))}
      disabled={!canEdit}
      inputMode="numeric"
      pattern={`\\d{${digits}}`}
      maxLength={digits}
      placeholder={canEdit ? undefined : t('codes.none')}
      dir="ltr"
      required
    />
  );
  return (
    <Card elevated padding="lg" className="mt-6" data-testid="masav-codes">
      <h3 className="text-base font-semibold text-ink">{t('codes.title')}</h3>
      <p className="mb-4 text-body-sm text-muted">{canEdit ? t('codes.hint') : t('codes.readOnly')}</p>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!save.isPending) save.mutate(v);
        }}
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label={t('codes.institute')}>{field('instituteCode', 8)}</Field>
          <Field label={t('codes.sender')}>{field('senderCode', 5)}</Field>
        </div>
        {canEdit ? (
          <Button type="submit" variant="primary" loading={save.isPending}>
            {t('codes.save')}
          </Button>
        ) : null}
      </form>
    </Card>
  );
}
