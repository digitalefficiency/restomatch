'use client';

import { useId, useState } from 'react';
import { Button, Input } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { deliveryNote } from '@/lib/i18n/messages/deliveryNote';
import { receiving } from '@/lib/i18n/messages/receiving';
import { useOnline } from '@/lib/net/online';
import { trpc } from '@/lib/trpc/client';
import { receivingErrorText } from './_errors';

/**
 * "מספר תעודת משלוח" on a receipt: the number that lets a month invoice be checked. One quiet row; the
 * field opens on a press. Receiving staff while the receipt is counted, the owner and management always;
 * anyone else sees the number. No ₪.
 */
export function DeliveryNoteField({ receiptId, number, canEdit, onSaved }: { receiptId: string; number: string | null; canEdit: boolean; onSaved: (number: string | null) => void }) {
  const t = useT(deliveryNote);
  const tr = useT(receiving);
  const locale = useLocale();
  const online = useOnline();
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);
  const save = trpc.deliveryNote.set.useMutation();

  async function submit() {
    if (draft === null || save.isPending) return;
    if (!online) return setSaid({ text: t('receipt.offline'), failed: true });
    try {
      const out = await save.mutateAsync({ receiptId, number: draft.trim() || null });
      onSaved(out.number);
      setDraft(null);
      setSaid({ text: t(out.number ? 'receipt.saved' : 'receipt.removed'), failed: false });
    } catch (err) {
      setSaid({ text: receivingErrorText(err, tr, locale), failed: true });
    }
  }

  if (!number && !canEdit) return null;
  return (
    <div className="mb-4 rounded-card border border-line bg-surface px-4 py-2" data-testid="delivery-note-field">
      {draft === null ? (
        <div className="flex min-h-12 items-center justify-between gap-x-2">
          <p className="min-w-0 flex-1 text-body text-ink">
            <span className="text-muted">{t('receipt.label')}</span>{' '}
            <bdi className="block font-semibold tabular-nums" data-testid="delivery-note-number">
              {number ? t('receipt.short', { number }) : t('receipt.none')}
            </bdi>
          </p>
          {canEdit ? (
            <Button
              type="button"
              variant="ghost"
              size="lg"
              className="min-h-12 shrink-0 px-2 text-primary"
              data-testid="delivery-note-edit"
              onClick={() => {
                setSaid(null);
                setDraft(number ?? '');
              }}
            >
              {t(number ? 'receipt.edit' : 'receipt.add')}
            </Button>
          ) : null}
        </div>
      ) : (
        <form
          className="py-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label htmlFor={id} className="mb-1 block text-body text-ink">
            {t('receipt.label')}
          </label>
          <Input
            id={id}
            autoFocus
            dir="ltr"
            inputMode="numeric"
            autoComplete="off"
            enterKeyHint="done"
            maxLength={64}
            value={draft}
            aria-invalid={said?.failed || undefined}
            aria-describedby={said ? `${id}-said` : undefined}
            onChange={(e) => {
              setSaid(null);
              setDraft(e.target.value);
            }}
            className="min-h-12 text-body tabular-nums"
            data-testid="delivery-note-input"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <Button type="submit" variant="secondary" size="lg" className="min-h-12 flex-1" loading={save.isPending} data-testid="delivery-note-save">
              {t('receipt.save')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="lg"
              className="min-h-12"
              disabled={save.isPending}
              onClick={() => {
                setSaid(null);
                setDraft(null);
              }}
            >
              {t('receipt.cancel')}
            </Button>
          </div>
        </form>
      )}
      <p id={`${id}-said`} role={said?.failed ? 'alert' : 'status'} className={said ? 'pb-2 text-body-sm text-ink' : 'sr-only'} data-testid="delivery-note-said">
        {said?.text}
      </p>
    </div>
  );
}
