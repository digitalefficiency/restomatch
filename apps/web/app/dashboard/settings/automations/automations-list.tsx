'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmDialog, cn, useToast } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { automations as ns } from '@/lib/i18n/messages/automations';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';
import { AutomationRowBody, audienceText, itemText, type AutomationRowView } from './rows';

export function AutomationsList({ rows, canEdit }: { rows: AutomationRowView[]; canEdit: boolean }) {
  const t = useT(ns);
  const locale = useLocale();
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState<AutomationRowView | null>(null);
  const save = trpc.automations.setEnabled.useMutation({
    onSuccess: (out) => {
      toast.success(out.killed ? t('confirm.killedNote') : t('confirm.saved'));
      setPending(null);
      router.refresh();
    },
    onError: (err) => {
      toast.error(localizeServerError(err, locale));
      setPending(null);
    },
  });

  const turningOn = pending ? !pending.on : false;
  const name = pending ? itemText(t, pending.key, 'name') : '';

  return (
    <>
      {!canEdit ? <p className="mb-4 text-sm text-muted">{t('page.readOnly')}</p> : null}
      <ul className="divide-y divide-line-rule rounded-card border border-line-rule bg-surface px-4 shadow-e1">
        {rows.map((row) => {
          const switchable = canEdit && row.controllable && !row.killed && !row.blockedBy;
          return (
            <AutomationRowBody
              key={row.key}
              row={row}
              control={
                canEdit && row.controllable && row.controlKey ? (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={row.on}
                    aria-label={t('row.switchLabel', {
                      name: itemText(t, row.key, 'name'),
                      state: row.on ? t('row.on') : t('row.off'),
                    })}
                    disabled={!switchable || save.isPending}
                    onClick={() => setPending(row)}
                    // The button is the 44 px touch area; the track inside it is the 44 × 26 switch (SPEC §5).
                    // -my-2.5 keeps that height out of the row's own.
                    className="group -my-2.5 inline-flex min-h-11 w-11 items-center rounded-control focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed"
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'inline-flex h-[1.625rem] w-11 items-center rounded-pill p-[3px] transition-colors duration-short ease-standard forced-colors:border forced-colors:border-[color:ButtonText]',
                        !switchable ? 'bg-line' : row.on ? 'bg-action group-hover:bg-action-hover' : 'bg-line-strong',
                      )}
                    >
                      <span
                        className={cn(
                          'size-5 rounded-full bg-surface shadow-e1 transition-transform duration-short ease-standard forced-colors:border forced-colors:border-[color:ButtonText]',
                          row.on && 'ltr:translate-x-[1.125rem] rtl:-translate-x-[1.125rem]',
                        )}
                      />
                    </span>
                  </button>
                ) : undefined
              }
            />
          );
        })}
      </ul>
      <ConfirmDialog
        open={pending !== null}
        danger={false}
        loading={save.isPending}
        title={turningOn ? t('confirm.onTitle', { name }) : t('confirm.offTitle', { name })}
        body={
          pending
            ? turningOn
              ? t('confirm.onBody', {
                  audience: audienceText(t, pending.audience, locale),
                  when: itemText(t, pending.key, 'when'),
                })
              : t('confirm.offBody', { audience: audienceText(t, pending.audience, locale) })
            : null
        }
        confirmLabel={turningOn ? t('confirm.on') : t('confirm.off')}
        cancelLabel={t('confirm.cancel')}
        onClose={() => setPending(null)}
        onConfirm={() => {
          if (!pending?.controlKey) return;
          save.mutate({ key: pending.controlKey, on: turningOn, clientMutationId: crypto.randomUUID() });
        }}
      />
    </>
  );
}
