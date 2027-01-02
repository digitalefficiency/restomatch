'use client';

import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { BANKS, bankName, bankWarnings, readBankDetails } from '@restomatch/api/bank';
import { Button, Card, Field, Input, useToast } from '@/lib/components';
import { StatusDot } from '@/lib/components/feedback';
import { formatDate } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { bankTransfers as ns } from '@/lib/i18n/messages/bankTransfers';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';

type Bank = Extract<inferRouterOutputs<AppRouter>['supplierBank']['get'], { enabled: true }>;
type Account = NonNullable<Bank['account']>;

/**
 * AU-19 · a supplier's bank details. The server never answers with the number, only its last digits; the
 * owner types it here and it leaves this form once, for the server. Management and bookkeeping read.
 */
export function SupplierBank({ supplierId, initial }: { supplierId: string; initial: { enabled: false } | Bank }) {
  const t = useT(ns);
  const [editing, setEditing] = useState(false);
  if (!initial.enabled) return null;
  const { account, canEdit, key } = initial;
  return (
    <section id="bank" className="scroll-mt-24" aria-labelledby="bank-title" data-testid="supplier-bank">
      <Card elevated>
        <h3 id="bank-title" className="mb-2 text-base font-semibold text-ink">
          {t('details.title')}
        </h3>
        {account?.waits ? <ChangeWaits supplierId={supplierId} account={account} canEdit={canEdit} /> : null}
        {account ? <Details account={account} /> : <p className="text-sm text-muted">{t('details.none')}</p>}
        {!canEdit ? (
          <p className="mt-2 text-sub text-muted">{t('details.ownerOnly')}</p>
        ) : key !== 'ok' ? (
          <p className="mt-3 flex items-center gap-1.5 text-body-sm text-ink" data-testid="bank-key">
            <StatusDot tone="warn" />
            {t(`details.key.${key}`)}
          </p>
        ) : editing ? (
          <BankForm supplierId={supplierId} account={account} onDone={() => setEditing(false)} />
        ) : (
          <Button type="button" variant="secondary" size="sm" className="mt-3" onClick={() => setEditing(true)} data-testid="bank-edit">
            {account ? t('details.change') : t('details.add')}
          </Button>
        )}
      </Card>
    </section>
  );
}

function Details({ account }: { account: Account }) {
  const t = useT(ns);
  const locale = useLocale();
  const row = (label: string, value: React.ReactNode) => (
    <div className="grid grid-cols-1 gap-1 py-2 sm:grid-cols-3">
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="text-sm text-ink sm:col-span-2">{value}</dd>
    </div>
  );
  const name = bankName(account.bankCode, locale);
  return (
    <>
      <dl className="divide-y divide-line">
        {row(t('details.bank'), name ? `${name} (${account.bankCode})` : account.bankCode)}
        {row(
          t('details.branch'),
          <bdi dir="ltr" className="num">
            {account.branchCode}
          </bdi>,
        )}
        {row(t('details.account'), t('details.accountEnds', { last4: account.last4 }))}
        {account.holderName ? row(t('details.holder'), <bdi>{account.holderName}</bdi>) : null}
      </dl>
      {account.before && account.confirmedOn ? <p className="mt-1 text-sub text-muted">{t('details.confirmedOn', { date: formatDate(account.confirmedOn, locale) })}</p> : null}
    </>
  );
}

/** The stop after a change: the owner lifts it with a second, separate act, after a phone call. */
function ChangeWaits({ supplierId, account, canEdit }: { supplierId: string; account: Account; canEdit: boolean }) {
  const t = useT(ns);
  const locale = useLocale();
  const toast = useToast();
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const confirm = trpc.supplierBank.confirmChange.useMutation({
    onSuccess: () => toast.success(t('change.confirmed')),
    onError: (e) => toast.error(localizeServerError(e, locale)),
    onSettled: () => router.refresh(),
  });
  const b = account.before;
  return (
    <div className="mb-3 space-y-2 rounded-control border border-warn bg-warn/5 p-3 text-body-sm text-ink" data-testid="bank-change-waits">
      <p className="flex items-center gap-1.5 font-medium">
        <StatusDot tone="warn" />
        {t('change.title')}
      </p>
      <p className="text-sub text-muted">
        {t('change.since', { date: formatDate(account.since, locale) })}
        {b ? (
          <>
            {' · '}
            {t('change.before', { bank: bankName(b.bankCode, locale) ?? b.bankCode, branch: b.branchCode, last4: b.last4 })}
          </>
        ) : null}
      </p>
      {canEdit ? (
        <>
          <p>{t('change.how')}</p>
          <label className="touch-target flex items-center gap-2">
            <input type="checkbox" className="h-5 w-5 accent-primary" checked={checked} onChange={(e) => setChecked(e.target.checked)} data-testid="bank-checked" />
            {t('change.checked')}
          </label>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!checked}
            loading={confirm.isPending}
            onClick={() => confirm.mutate({ supplierId, accountId: account.accountId, checkedByPhone: true })}
            data-testid="bank-confirm"
          >
            {t('change.confirm')}
          </Button>
        </>
      ) : (
        <p>{t('change.waitsOwner')}</p>
      )}
    </div>
  );
}

function BankForm({ supplierId, account, onDone }: { supplierId: string; account: Account | null; onDone: () => void }) {
  const t = useT(ns);
  const locale = useLocale();
  const toast = useToast();
  const router = useRouter();
  const utils = trpc.useUtils();
  const listId = useId();
  const [v, setV] = useState({ bankCode: account?.bankCode ?? '', branchCode: account?.branchCode ?? '', account: '', holderName: account?.holderName ?? '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setError(null);
    setV((x) => ({ ...x, [k]: e.target.value }));
  };
  const read = readBankDetails(v);
  const warnings = read ? bankWarnings(read) : [];
  const typedBank = bankName(v.bankCode.trim().padStart(2, '0'), locale);

  const submit = async () => {
    if (!read) return setError(t('details.notValid'));
    setBusy(true);
    try {
      // Not through a mutation hook: its cache would keep the typed number.
      const done = await utils.client.supplierBank.set.mutate({ supplierId, ...v });
      toast.success(t(done.changed ? 'details.saved' : 'details.unchanged'));
      onDone();
      router.refresh();
    } catch (e) {
      setError(localizeServerError(e, locale));
      setBusy(false);
    }
  };

  return (
    <form
      // `ph-no-capture`: product analytics never read what is typed here.
      className="ph-no-capture mt-4 space-y-4 border-t border-line pt-4"
      autoComplete="off"
      noValidate
      data-testid="bank-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void submit();
      }}
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label={t('details.bank')} hint={typedBank ?? t('details.bankHint')}>
          <Input value={v.bankCode} onChange={set('bankCode')} inputMode="numeric" list={listId} dir="ltr" maxLength={4} autoComplete="off" required data-testid="bank-code" />
        </Field>
        <Field label={t('details.branch')}>
          <Input value={v.branchCode} onChange={set('branchCode')} inputMode="numeric" dir="ltr" maxLength={6} autoComplete="off" required data-testid="bank-branch" />
        </Field>
        <Field label={t('details.account')}>
          <Input value={v.account} onChange={set('account')} inputMode="numeric" dir="ltr" maxLength={30} autoComplete="off" required data-testid="bank-account" />
        </Field>
        <Field label={t('details.holder')} hint={t('details.holderHint')}>
          <Input value={v.holderName} onChange={set('holderName')} dir="auto" maxLength={120} autoComplete="off" data-testid="bank-holder" />
        </Field>
      </div>
      <datalist id={listId}>
        {Object.entries(BANKS)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([code, name]) => (
            <option key={code} value={code}>
              {name[locale]}
            </option>
          ))}
      </datalist>
      {warnings.length > 0 ? (
        <ul className="space-y-1 text-body-sm text-ink" data-testid="bank-warnings">
          {warnings.map((w) => (
            <li key={w} className="flex items-center gap-1.5">
              <StatusDot tone="warn" />
              {t(`details.warn.${w}`)}
            </li>
          ))}
        </ul>
      ) : null}
      {account ? <p className="text-sub text-muted">{t('details.changeNote')}</p> : null}
      {error ? (
        <p role="alert" className="text-body-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" loading={busy} data-testid="bank-save">
          {t('details.save')}
        </Button>
        <Button type="button" variant="tertiary" onClick={onDone}>
          {t('details.cancel')}
        </Button>
      </div>
    </form>
  );
}
