'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Button, Input, LinkButton, Money, useToast } from '@/lib/components';
import { StatusDot } from '@/lib/components/feedback';
import { formatDate } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { bankTransfers as ns } from '@/lib/i18n/messages/bankTransfers';
import { payRun as payRunNs } from '@/lib/i18n/messages/payRun';
import { countInvoicesText } from '@/lib/invoices/words';
import { formatIls } from '@/lib/money';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';
import { displayName } from '../../vocab';
import { showPaidNotes } from '../comes-off';
import type { TransfersData } from './transfers';

type Row = TransfersData['rows'][number];
type FileRow = TransfersData['files'][number];

/** The bytes the server answered, as a download. The page keeps nothing of them. */
function save(contentBase64: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(contentBase64), (c) => c.charCodeAt(0))], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** One file of the list. Making it marks nothing and sends nothing. */
export function BankFile({ data, leaveOut, reading, file, isOwner, nameOf }: { data: TransfersData; leaveOut: string[]; reading: boolean; file: NonNullable<TransfersData['file']>; isOwner: boolean; nameOf: (r: Row) => string }) {
  const t = useT(ns);
  const locale = useLocale();
  const toast = useToast();
  const router = useRouter();
  const utils = trpc.useUtils();
  const [payOn, setPayOn] = useState(data.today);
  const [again, setAgain] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFile = data.rows.filter((r) => r.notInFile === null);
  const out = data.rows.filter((r) => r.notInFile !== null);
  const ready = file.hasCodes && file.keyOk && inFile.length > 0;

  const build = async () => {
    setBusy(true);
    try {
      // Not through a mutation hook: its cache would keep the file's content.
      const f = await utils.client.bankTransfers.buildFile.mutate({
        items: inFile.flatMap((r) => r.invoices.map((i) => ({ invoiceId: i.invoiceId, expectedAgorot: i.payAgorot }))),
        payOn,
        leaveOut,
        again,
      });
      save(f.contentBase64, f.fileName);
      toast.success(t('file.built'));
      setAgain(false);
    } catch (e) {
      toast.error(localizeServerError(e, locale));
    } finally {
      setBusy(false);
      router.refresh();
    }
  };

  return (
    <section aria-labelledby="bank-file-title" data-testid="bank-file" className="rounded-card border border-line-rule bg-surface p-4 shadow-e1 print:hidden">
      <h2 id="bank-file-title" className="text-title-sm text-fg">
        {t('file.title')}
      </h2>
      <p className="mb-3 text-sub text-fg-secondary">{t('file.note')}</p>
      {!file.hasCodes ? (
        <div className="flex flex-wrap items-center gap-3 text-body-sm text-fg" data-testid="bank-file-no-code">
          <p>{t('file.noCode')}</p>
          {isOwner ? (
            <LinkButton href="/dashboard/settings/automations#masav-codes" variant="secondary" size="sm">
              {t('file.setCode')}
            </LinkButton>
          ) : null}
        </div>
      ) : !file.keyOk ? (
        <p className="text-body-sm text-fg">{t('file.noKey')}</p>
      ) : (
        <>
          <p className="text-body-sm text-fg" data-testid="bank-file-sum">
            {t('file.inIt', { count: file.count })} · <Money agorot={file.totalAgorot} context="line" locale={locale} /> <span className="text-caption text-fg-secondary">{t('list.incl')}</span>
          </p>
          {out.length > 0 ? (
            <div className="mt-3" data-testid="bank-file-out">
              <h3 className="text-body-sm font-medium text-fg">{t('file.notIn')}</h3>
              <ul className="mt-1 space-y-1 text-row-sub text-fg-secondary">
                {out.map((r) => (
                  <li key={r.supplierId} data-row="">
                    <bdi className="font-medium text-fg">{nameOf(r)}</bdi> · {t(!isOwner && r.notInFile === 'detailsUnreadable' ? 'file.unreadable' : `file.reason.${r.notInFile!}`)}
                  </li>
                ))}
              </ul>
              {isOwner ? null : <p className="mt-1 text-row-sub text-fg-secondary">{t('file.ownerUpdates')}</p>}
            </div>
          ) : null}
          {ready ? (
            <form
              className="mt-4 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!busy) void build();
              }}
            >
              <label className="grid max-w-xs gap-1.5 text-body-sm font-medium text-fg">
                {t('file.payOn')}
                <Input type="date" required min={data.today} max={file.lastDay} value={payOn} onChange={(e) => setPayOn(e.target.value)} data-testid="bank-file-day" />
              </label>
              {file.again.length > 0 ? (
                <div className="space-y-1 text-body-sm text-fg" data-testid="bank-file-again">
                  <p className="flex items-center gap-1.5">
                    <StatusDot tone="warn" />
                    {t('file.again', { numbers: file.again.slice(0, 5).join(', ') + (file.again.length > 5 ? ` +${file.again.length - 5}` : '') })}
                  </p>
                  <label className="touch-target inline-flex items-center gap-2">
                    <input type="checkbox" className="h-5 w-5 accent-primary" checked={again} onChange={(e) => setAgain(e.target.checked)} />
                    {t('file.againOk')}
                  </label>
                </div>
              ) : null}
              <Button type="submit" variant="secondary" loading={busy} disabled={reading || (file.again.length > 0 && !again)} data-testid="bank-file-build">
                {t('file.build')}
              </Button>
            </form>
          ) : null}
        </>
      )}
    </section>
  );
}

/** The waiting files and those finished lately: after the bank, a person marks exactly the invoices of one. */
export function PreparedFiles({ files, today, markPaidEnabled }: { files: FileRow[]; today: string; markPaidEnabled: boolean }) {
  const t = useT(ns);
  const locale = useLocale();
  const [open, setOpen] = useState<FileRow | null>(null);
  const toast = useToast();
  const router = useRouter();
  const aside = trpc.bankTransfers.setAside.useMutation();
  const back = trpc.bankTransfers.undoSetAside.useMutation();
  const press = async (fileId: string, undo: boolean) => {
    try {
      await (undo ? back : aside).mutateAsync({ fileId });
      if (undo) toast.success(t('files.backAgain'));
      else toast.success(t('files.wasNotUploaded'), { action: { label: t('files.undo'), onClick: () => void press(fileId, true) } });
    } catch (e) {
      toast.error(localizeServerError(e, locale));
    }
    router.refresh();
  };
  return (
    <section aria-labelledby="bank-files-title" data-testid="bank-files" className="print:hidden">
      <h2 id="bank-files-title" className="mb-2 text-title-sm text-fg">
        {t('files.title')}
      </h2>
      <ul className="divide-y divide-line-rule rounded-card border border-line-rule bg-surface px-4 shadow-e1">
        {files.map((f) => (
          <li key={f.fileId} data-row="" data-testid="bank-file-row" className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-row-title font-medium text-fg">
                <bdi dir="ltr" className="num">
                  {f.reference}
                </bdi>{' '}
                · <Money agorot={f.totalAgorot} context="line" locale={locale} /> <span className="text-caption font-normal text-fg-secondary">{t('list.incl')}</span>
              </p>
              <p className="text-row-sub text-fg-secondary">
                {t('files.suppliers', { count: f.count })} · {countInvoicesText(f.invoiceIds.length, locale)} · {t('files.payOn', { date: formatDate(f.payOn, locale) })} · {t('files.builtOn', { date: formatDate(f.builtOn, locale) })}
              </p>
            </div>
            {f.setAside ? (
              <span className="text-body-sm text-fg-secondary">{t('files.notUploaded')}</span>
            ) : f.unpaid === 0 ? (
              <span className="text-body-sm text-fg-secondary">{t('files.marked')}</span>
            ) : f.canMark ? (
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="tertiary" size="sm" loading={aside.isPending && aside.variables?.fileId === f.fileId} onClick={() => void press(f.fileId, false)}>
                  {t('files.notUploaded')}
                </Button>
                {markPaidEnabled ? (
                  <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(f)}>
                    {t('files.mark')}
                  </Button>
                ) : null}
              </div>
            ) : !markPaidEnabled ? null : (
              <span className="text-body-sm text-fg-secondary">{t('files.ownerMarks')}</span>
            )}
          </li>
        ))}
      </ul>
      {open ? <MarkFile file={open} today={today} onClose={() => setOpen(null)} /> : null}
    </section>
  );
}

function MarkFile({ file, today, onClose }: { file: FileRow; today: string; onClose: () => void }) {
  const t = useT(ns);
  const tp = useT(payRunNs);
  const locale = useLocale();
  const toast = useToast();
  const router = useRouter();
  const utils = trpc.useUtils();
  const ref = useRef<HTMLDialogElement>(null);
  // One dialog, one key: a press sent again after a lost answer is the same press.
  const [key] = useState(() => crypto.randomUUID());
  const [paidOn, setPaidOn] = useState(file.payOn <= today ? file.payOn : today);
  const [read, setRead] = useState(false);
  const mark = trpc.bankTransfers.markPaid.useMutation();
  const unmark = trpc.payRun.unmarkPaid.useMutation();
  const check = trpc.payRun.preflight.useQuery({ invoiceIds: file.invoiceIds }, { refetchOnWindowFocus: false });
  const flagged = check.data?.invoices ?? [];
  const blocked = flagged.some((i) => i.flags.some((f) => f.severity !== 'soft'));
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const failed = (e: unknown) => {
    const { data, message } = e as { data?: { appCode?: string } | null; message?: string };
    toast.error(!data?.appCode && message?.startsWith('preflight_') ? tp('batch.checkAgain') : localizeServerError(e, locale));
  };
  const undo = async (done: { invoiceIds: string[]; markId: string }) => {
    try {
      await unmark.mutateAsync({ items: done.invoiceIds.map((invoiceId) => ({ invoiceId, expectedStatus: 'paid' as const })), undoOf: done.markId, clientMutationId: crypto.randomUUID() });
      showPaidNotes([]);
      toast.success(tp('batch.undone'));
      router.refresh();
    } catch (e) {
      failed(e);
    }
  };
  const submit = async () => {
    try {
      const done = await mark.mutateAsync({
        fileId: file.fileId,
        paidOn,
        acknowledgedFlags: flagged.map((i) => ({ invoiceId: i.invoiceId, kinds: i.flags.map((f) => f.kind) })),
        clientMutationId: key,
      });
      toast.success(tp('batch.done', { count: done.invoiceIds.length, amount: formatIls(done.payAgorot / 100, { locale, maximumFractionDigits: 2 }) }), {
        action: { label: tp('batch.undo'), onClick: () => void undo(done) },
      });
      onClose();
      // The message to each supplier, to read and copy; nothing is sent from here.
      const paid = await utils.client.payRun.deductions.query({ invoiceIds: done.invoiceIds }).catch(() => []);
      showPaidNotes(paid.map((s) => ({ supplierId: s.supplierId, name: displayName(locale, s.supplierName, s.supplierNameEn) || '—', invoiceIds: s.invoices.map((i) => i.invoiceId), paidOn: done.paidOn })));
    } catch (e) {
      failed(e);
    }
    router.refresh();
  };

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="mark-file-title"
      data-testid="mark-file-dialog"
      className="!m-auto max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100vw-2rem))] overflow-y-auto rounded-card border border-line bg-surface p-5 text-start text-ink"
    >
      <form
        method="dialog"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!mark.isPending) void submit();
        }}
      >
        <h2 id="mark-file-title" className="text-title-sm text-ink">
          {t('mark.title', { reference: file.reference })}
        </h2>
        <p className="text-body-sm text-ink">
          {countInvoicesText(file.invoiceIds.length, locale)} · <Money agorot={file.totalAgorot} context="line" locale={locale} /> {t('list.incl')}
        </p>
        <p className="text-sub text-muted">{t('mark.after')}</p>
        <label className="grid gap-1.5 text-body-sm font-medium">
          {t('mark.paidOn')}
          <Input type="date" required min="2000-01-01" max={today} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
        </label>
        {flagged.length > 0 ? (
          <section aria-labelledby="mark-file-check" className="space-y-2 rounded-control border border-line p-3" data-testid="mark-file-check">
            <h3 id="mark-file-check" className="text-body-sm font-medium">
              {tp('batch.check')}
            </h3>
            <ul className="max-h-40 space-y-1 overflow-y-auto text-sub text-muted">
              {flagged.flatMap((i) =>
                i.flags.map((f) => (
                  <li key={`${i.invoiceId}-${f.kind}`}>
                    <bdi dir="ltr" className="num">
                      {i.invoiceNumber ?? '—'}
                    </bdi>
                    {' · '}
                    {f.text[locale]}
                  </li>
                )),
              )}
            </ul>
            {blocked ? null : (
              <label className="touch-target flex items-center gap-2 text-body-sm">
                <input type="checkbox" className="h-5 w-5 accent-primary" checked={read} onChange={(e) => setRead(e.target.checked)} />
                {tp('batch.checked')}
              </label>
            )}
          </section>
        ) : null}
        {check.isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-x-3 text-body-sm text-ink" data-testid="mark-file-check-failed">
            {t('mark.checkFailed')}
            <Button type="button" size="sm" variant="tertiary" onClick={() => void check.refetch()}>
              {tp('batch.off.retry')}
            </Button>
          </div>
        ) : null}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="tertiary" onClick={onClose}>
            {tp('batch.cancel')}
          </Button>
          {/* Records a payment: never the filled button (SPEC §6.6). */}
          <Button type="submit" variant="secondary" loading={mark.isPending || check.isLoading} disabled={!check.data || blocked || (flagged.length > 0 && !read)}>
            {t('mark.confirm')}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
