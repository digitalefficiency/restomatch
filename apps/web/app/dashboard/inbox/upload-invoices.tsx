'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { FileText, Loader2, Upload } from 'lucide-react';
import { Button, Card, cn } from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { ingest } from '@/lib/i18n/messages/ingest';
import { moneyText } from '@/lib/components/money/format';
import { ScanPrepError, uploadScanFile } from '@/lib/scanPrep';
import { trpc } from '@/lib/trpc/client';
import { shaOfFile, uploadIdOfSha } from './uploadId';

type Failure = 'failed' | 'tooLarge' | 'unsupported';
type Item = {
  key: string;
  file: File;
  /** One id per file for its whole life: a retry after a lost answer registers nothing twice. */
  clientMutationId: string;
} & (
  | { state: 'waiting' }
  | { state: 'preparing' }
  | { state: 'uploading' }
  | { state: 'failed'; why: Failure; mb?: number }
  | { state: 'sent'; invoiceId: string; known: boolean; at: number }
);

const ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';
const POLL_MS = 4_000;
/** After this the list stops asking; the read goes on and the invoice has its own page. */
const POLL_FOR_MS = 3 * 60_000;

/**
 * AU-10 · "העלו חשבונית": invoices that came without a delivery. Several files at once, dropped
 * anywhere on the page or chosen (a phone offers its camera and its files for the same input).
 * Every file has its own progress, result and retry; one that fails never stops the others.
 */
export function UploadInvoices({ primary }: { primary: boolean }) {
  const t = useT(ingest);
  const locale = useLocale();
  const input = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [dragging, setDragging] = useState(false);
  const running = useRef(false);
  const { mutateAsync: uploadScan } = trpc.scans.upload.useMutation();
  const { mutateAsync: register } = trpc.ingest.registerLooseInvoice.useMutation();

  const patch = useCallback((key: string, next: (i: Item) => Item) => setItems((all) => all.map((i) => (i.key === key ? next(i) : i))), []);

  const send = useCallback(
    async (item: Item) => {
      const base = { key: item.key, file: item.file, clientMutationId: item.clientMutationId };
      try {
        patch(item.key, () => ({ ...base, state: 'preparing' }));
        const sha256 = await shaOfFile(item.file);
        const stored = await uploadScanFile(item.file, (ready, contentBase64) => {
          patch(item.key, () => ({ ...base, state: 'uploading' }));
          return uploadScan({ contentBase64, mimeType: ready.type, clientUploadId: uploadIdOfSha(sha256) });
        });
        const out = await register({ storagePath: stored.storagePath, sha256, supplierId: null, clientMutationId: item.clientMutationId });
        running.current = false;
        patch(item.key, () => ({ ...base, state: 'sent', invoiceId: out.invoiceId, known: out.outcome === 'known', at: Date.now() }));
      } catch (err) {
        running.current = false;
        const prep = err instanceof ScanPrepError ? err : null;
        patch(item.key, () => ({
          ...base,
          state: 'failed',
          why: prep ? (prep.code === 'too_large' ? 'tooLarge' : 'unsupported') : 'failed',
          ...(prep ? { mb: prep.maxMb } : {}),
        }));
      }
    },
    [patch, register, uploadScan],
  );

  // One at a time. Two calls made together travel as one request: one that
  // failed would fail the other, and two photos would pass the size a request may have.
  useEffect(() => {
    if (running.current) return;
    const next = items.find((i) => i.state === 'waiting');
    if (!next) return;
    running.current = true;
    void send(next);
  }, [items, send]);

  const add = useCallback((files: Iterable<File>) => {
    const next = [...files].map((file): Item => ({ key: crypto.randomUUID(), file, clientMutationId: crypto.randomUUID(), state: 'waiting' }));
    if (next.length > 0) setItems((all) => [...next, ...all]);
  }, []);

  // The whole page takes the files; without this a file dropped beside a box opens in the browser.
  useEffect(() => {
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDragging(false);
      add(e.dataTransfer?.files ?? []);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [add]);

  const sent = items.flatMap((i) => (i.state === 'sent' ? [i] : []));
  const ids = [...new Set(sent.map((i) => i.invoiceId))].slice(0, 50);
  const [now, setNow] = useState(0);
  const status = trpc.ingest.readStatus.useQuery(
    { invoiceIds: ids },
    {
      enabled: ids.length > 0,
      placeholderData: (prev) => prev,
      refetchInterval: (q) => {
        const open = sent.some(
          (i) => Date.now() - i.at < POLL_FOR_MS && (q.state.data?.find((r) => r.invoiceId === i.invoiceId)?.state ?? 'reading') === 'reading',
        );
        return open ? POLL_MS : false;
      },
    },
  );
  useEffect(() => setNow(Date.now()), [status.dataUpdatedAt]);

  function words(i: Item): { text: string; busy: boolean; bad: boolean } {
    if (i.state === 'waiting' || i.state === 'preparing') return { text: t('upload.preparing'), busy: true, bad: false };
    if (i.state === 'uploading') return { text: t('upload.uploading'), busy: true, bad: false };
    if (i.state === 'failed') return { text: t(`upload.${i.why}`, { mb: String(i.mb ?? '') }), busy: false, bad: true };
    if (i.known) return { text: t('upload.known'), busy: false, bad: false };
    const r = status.data?.find((x) => x.invoiceId === i.invoiceId);
    if (r?.state === 'failed') return { text: t(r.failureReason === 'ocr_disabled' ? 'upload.readOff' : 'upload.readFailed'), busy: false, bad: false };
    if (r?.state === 'read') {
      const amount = r.totalInclVatAgorot === null ? '—' : moneyText(r.totalInclVatAgorot / 100, 'line', locale);
      return { text: r.supplierName ? t('upload.read', { supplier: r.supplierName, amount }) : t('upload.readNoSupplier', { amount }), busy: false, bad: false };
    }
    return now - i.at >= POLL_FOR_MS ? { text: t('upload.stillReading'), busy: false, bad: false } : { text: t('upload.reading'), busy: true, bad: false };
  }

  const settled = items.length > 0 && items.every((i) => i.state === 'sent' || i.state === 'failed');
  return (
    <section data-testid="intake-upload">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          data-testid="intake-upload-input"
          onChange={(e) => {
            add(e.target.files ?? []);
            e.target.value = '';
          }}
        />
        <Button variant={primary ? 'primary' : 'secondary'} className="min-h-11" onClick={() => input.current?.click()} data-testid="intake-upload-button">
          <Upload className="h-4 w-4" aria-hidden="true" />
          {t('upload.button')}
        </Button>
        <p className="text-sm text-muted">
          <span className="hidden md:inline">{t('upload.hint')}</span>
          <span className="md:hidden">{t('upload.hintPhone')}</span>
        </p>
      </div>

      {items.length > 0 ? (
        <Card padding="sm" className="mt-3">
          <ul className="divide-y divide-line" aria-label={t('upload.listLabel')} data-testid="intake-upload-list">
            {items.map((i) => {
              const w = words(i);
              return (
                <li key={i.key} className="flex min-h-14 flex-wrap items-center justify-between gap-2 py-1.5" data-testid="intake-upload-item" data-state={i.state}>
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    {w.busy ? (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted motion-reduce:animate-none" aria-hidden="true" />
                    ) : (
                      <FileText className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-start font-mono text-xs text-ink">
                        <bdi dir="ltr">{i.file.name}</bdi>
                      </p>
                      <p className={cn('text-sm', w.bad ? 'text-danger' : 'text-muted')} role="status">
                        {w.text}
                      </p>
                    </div>
                  </div>
                  {i.state === 'failed' && i.why === 'failed' ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="min-h-11"
                      aria-label={t('upload.retryName', { name: i.file.name })}
                      onClick={() => patch(i.key, (x) => ({ key: x.key, file: x.file, clientMutationId: x.clientMutationId, state: 'waiting' }))}
                    >
                      {t('upload.retry')}
                    </Button>
                  ) : i.state === 'sent' ? (
                    <Link
                      href={`/dashboard/invoices/${i.invoiceId}?from=inbox`}
                      aria-label={t('upload.openName', { name: i.file.name })}
                      className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline"
                    >
                      {t('upload.open')}
                    </Link>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {settled ? (
            <Button size="sm" variant="ghost" className="mt-1 min-h-11" onClick={() => setItems([])}>
              {t('upload.clear')}
            </Button>
          ) : null}
        </Card>
      ) : null}

      {dragging ? (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-surface/85 p-6" data-testid="intake-drop">
          <p className="rounded-2xl border-2 border-dashed border-primary bg-surface px-8 py-10 text-lg font-semibold text-ink">{t('upload.drop')}</p>
        </div>
      ) : null}
    </section>
  );
}
