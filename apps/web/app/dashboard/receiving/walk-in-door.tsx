'use client';

import { useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Camera, Check, ChevronLeft, PackagePlus, Plus, Search, Truck } from 'lucide-react';
import { Button, Input, LatePart, LinkButton, Sheet, Skeleton, cn } from '@/lib/components';
import { formatDay } from '@/lib/components/money/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { receiving } from '@/lib/i18n/messages/receiving';
import { walkIn as walkInNs } from '@/lib/i18n/messages/walkIn';
import { useOnline } from '@/lib/net/online';
import { uploadScanFile } from '@/lib/scanPrep';
import { trpc } from '@/lib/trpc/client';
import { shaOfFile, uploadIdOfSha } from '../inbox/uploadId';
import { receivingErrorText } from './[poId]/_errors';
import { PHONE_CTA } from './[poId]/_phone';

interface OpenOrder {
  poId: string;
  expectedAt: string | null;
  lineCount: number;
}
interface SupplierRow {
  id: string;
  name: string;
  nameEn: string | null;
  recent: boolean;
  openOrders: OpenOrder[];
}

const ROW =
  'flex min-h-14 w-full items-center justify-between gap-3 border-b border-line px-1 py-2 text-start text-body text-ink transition-colors duration-micro hover:bg-surface-2 disabled:text-subtle';

/**
 * "סחורה בלי הזמנה" (owner decision 21): goods came and no order was entered. One button, one sheet:
 * who brought them. A supplier with an open order of these days is asked about first, so nobody
 * walks past a real order; then the same count screen opens. Starting needs a connection; counting
 * does not. No ₪.
 */
export function WalkInDoor({ primary, canAddSupplier }: { primary: boolean; canAddSupplier: boolean }) {
  const t = useT(walkInNs);
  const tr = useT(receiving);
  const locale = useLocale();
  const router = useRouter();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [asked, setAsked] = useState<{ supplier: SupplierRow; orders: OpenOrder[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  /** One id per choice: a second press, or a retry after a lost answer, starts nothing twice. */
  const ids = useRef(new Map<string, string>());
  const busy = useRef(false);
  const allId = useId();
  const recentId = useId();

  const list = trpc.walkIn.suppliers.useQuery(undefined, { enabled: open && online });
  const start = trpc.walkIn.start.useMutation();
  const waiting = start.isPending || leaving;

  const rows = useMemo(() => {
    const all: SupplierRow[] = list.data ?? [];
    const needle = q.trim().toLowerCase();
    return needle ? all.filter((s) => `${s.name} ${s.nameEn ?? ''}`.toLowerCase().includes(needle)) : all;
  }, [list.data, q]);
  const recent = q.trim() ? [] : rows.filter((s) => s.recent);
  const rest = q.trim() ? rows : rows.filter((s) => !s.recent);
  const nameOf = (s: SupplierRow) => (locale === 'en' && s.nameEn ? s.nameEn : s.name);

  function show() {
    setAsked(null);
    setError(null);
    setQ('');
    ids.current.clear();
    setOpen(true);
  }

  async function choose(supplier: SupplierRow, otherDelivery: boolean) {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    const key = `${supplier.id}:${otherDelivery}`;
    const clientMutationId = ids.current.get(key) ?? crypto.randomUUID();
    ids.current.set(key, clientMutationId);
    try {
      const out = await start.mutateAsync({ supplierId: supplier.id, ...(otherDelivery ? { otherDelivery: true } : {}), clientMutationId });
      if (out.status === 'open_orders') {
        ids.current.delete(key); // answered: a later press asks anew
        setAsked({ supplier, orders: out.orders });
      } else {
        setLeaving(true);
        router.push(`/dashboard/receiving/${out.poId}`);
        return;
      }
    } catch (err) {
      setError(receivingErrorText(err, tr, locale));
    } finally {
      busy.current = false;
    }
  }

  const supplierRow = (s: SupplierRow) => (
    <li key={s.id}>
      <button type="button" disabled={!online || waiting} onClick={() => void choose(s, false)} className={ROW} data-testid="walk-in-supplier" data-supplier={s.id}>
        <span className="min-w-0">
          <bdi className="block truncate font-medium">{nameOf(s)}</bdi>
          {s.openOrders.length > 0 ? <span className="block text-body-sm text-muted">{t('door.openOrder')}</span> : null}
        </span>
        <ChevronLeft className="h-5 w-5 shrink-0 text-muted ltr:-scale-x-100" aria-hidden="true" />
      </button>
    </li>
  );

  return (
    <>
      <Button
        size="xl"
        variant={primary ? 'primary' : 'secondary'}
        onClick={show}
        className={cn(PHONE_CTA, 'w-full sm:w-auto')}
        icon={<PackagePlus className="h-5 w-5" aria-hidden="true" />}
        data-testid="walk-in-open"
        data-primary={primary ? 'true' : 'false'}
      >
        {t('door.cta')}
      </Button>

      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        detent={asked ? 'auto' : 'full'}
        title={asked ? t('door.orders.title') : t('door.title')}
        description={asked ? <bdi>{nameOf(asked.supplier)}</bdi> : t('door.pick')}
        primary={
          asked ? (
            <div className="flex flex-col gap-2">
              {asked.orders.length === 1 ? (
                <LinkButton size="xl" href={`/dashboard/receiving/${asked.orders[0]!.poId}`} className={PHONE_CTA} data-testid="walk-in-open-order">
                  {t('door.orders.open')}
                </LinkButton>
              ) : null}
              <Button size="xl" variant="secondary" loading={waiting} disabled={!online} onClick={() => void choose(asked.supplier, true)} className={PHONE_CTA} data-testid="walk-in-other">
                {t('door.orders.other')}
              </Button>
            </div>
          ) : undefined
        }
      >
        <div className="space-y-4 pt-1" data-testid="walk-in-sheet">
          {!online ? (
            <p role="status" className="rounded-card border border-line bg-surface-2 px-4 py-3 text-body text-ink" data-testid="walk-in-offline">
              {t('door.offline')}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="rounded-card border border-danger/40 bg-surface px-4 py-3 text-body text-ink" data-testid="walk-in-error">
              {error}
            </p>
          ) : null}

          {asked ? (
            <>
              <p className="text-body text-ink">{t('door.orders.text')}</p>
              <ul className="border-t border-line" data-testid="walk-in-orders">
                {asked.orders.map((o) => {
                  const text = [
                    o.expectedAt ? t('door.orders.due', { date: formatDay(o.expectedAt, locale) }) : t('door.orders.undated'),
                    t('door.orders.items', { count: formatNumber(o.lineCount, locale) }),
                  ].join(' · ');
                  return (
                    <li key={o.poId}>
                      {asked.orders.length === 1 ? (
                        <p className="flex min-h-14 items-center gap-3 border-b border-line px-1 text-body text-ink">
                          <Truck className="h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
                          {text}
                        </p>
                      ) : (
                        <Link href={`/dashboard/receiving/${o.poId}`} className={ROW} data-testid="walk-in-open-order">
                          {text}
                          <ChevronLeft className="h-5 w-5 shrink-0 text-muted ltr:-scale-x-100" aria-hidden="true" />
                        </Link>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <>
              <label className="relative block">
                <span className="sr-only">{t('door.search')}</span>
                <Search className="pointer-events-none absolute start-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" aria-hidden="true" />
                <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('door.search')} className="min-h-12 ps-10" autoComplete="off" data-testid="walk-in-search" />
              </label>

              {online && list.isLoading ? (
                <LatePart
                  wait={
                    <div className="border-t border-line">
                      {[0, 1, 2, 3, 4].map((i) => (
                        <Skeleton key={i} delayed variant="row" className="min-h-14 px-1" />
                      ))}
                    </div>
                  }
                >
                  {null}
                </LatePart>
              ) : null}
              {list.error && online ? (
                <p role="alert" className="text-body text-ink">
                  {receivingErrorText(list.error, tr, locale)}
                </p>
              ) : null}
              {list.data && rows.length === 0 ? <p className="text-body text-muted">{q.trim() ? t('door.none') : t('door.empty')}</p> : null}

              {recent.length > 0 ? (
                <section aria-labelledby={recentId}>
                  <h3 id={recentId} className="pb-1 text-body-sm font-semibold text-muted">
                    {t('door.recent')}
                  </h3>
                  <ul className="border-t border-line">{recent.map(supplierRow)}</ul>
                </section>
              ) : null}
              {rest.length > 0 ? (
                <section aria-labelledby={allId}>
                  <h3 id={allId} className={recent.length > 0 ? 'pb-1 text-body-sm font-semibold text-muted' : 'sr-only'}>
                    {t('door.all')}
                  </h3>
                  <ul className="border-t border-line">{rest.map(supplierRow)}</ul>
                </section>
              ) : null}

              <div className="space-y-2 pt-2" data-testid="walk-in-missing">
                <p className="text-body font-medium text-ink">{t('door.missing')}</p>
                {canAddSupplier ? (
                  <LinkButton variant="secondary" size="lg" href="/dashboard/suppliers?view=manage" className="min-h-12" icon={<Plus className="h-5 w-5" aria-hidden="true" />}>
                    {t('door.addSupplier')}
                  </LinkButton>
                ) : (
                  <>
                    <p className="text-body text-muted">{t('door.askToAdd')}</p>
                    <PhotoOnly online={online} />
                  </>
                )}
              </div>
            </>
          )}
        </div>
      </Sheet>
    </>
  );
}

/** The invoice's photo alone, for a supplier nobody entered yet: it waits with the incoming invoices. */
function PhotoOnly({ online }: { online: boolean }) {
  const t = useT(walkInNs);
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  const upload = trpc.scans.upload.useMutation();
  const register = trpc.walkIn.photo.useMutation();

  async function send(file: File) {
    setState('sending');
    try {
      const sha256 = await shaOfFile(file);
      const stored = await uploadScanFile(file, (ready, contentBase64) =>
        upload.mutateAsync({ contentBase64, mimeType: ready.type, clientUploadId: uploadIdOfSha(sha256) }),
      );
      await register.mutateAsync({ storagePath: stored.storagePath, sha256, clientMutationId: crypto.randomUUID() });
      setState('sent');
    } catch {
      setState('failed');
    }
  }

  return (
    <div className="space-y-2">
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        data-testid="walk-in-photo-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void send(file);
        }}
      />
      <Button
        variant="secondary"
        size="lg"
        className="min-h-12"
        disabled={!online}
        loading={state === 'sending'}
        onClick={() => input.current?.click()}
        icon={<Camera className="h-5 w-5" aria-hidden="true" />}
        data-testid="walk-in-photo"
      >
        {t('door.photo')}
      </Button>
      <p role="status" className="flex items-center gap-2 text-body text-ink" data-testid="walk-in-photo-state" data-state={state}>
        {state === 'sent' ? <Check className="h-5 w-5 shrink-0 text-ok" aria-hidden="true" /> : null}
        {state === 'sending' ? t('door.photoSending') : state === 'sent' ? t('door.photoSent') : state === 'failed' ? t('door.photoFailed') : null}
      </p>
    </div>
  );
}
