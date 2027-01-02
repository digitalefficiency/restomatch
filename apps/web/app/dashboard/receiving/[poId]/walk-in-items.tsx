'use client';

import { useId, useMemo, useRef, useState } from 'react';
import { Check, Plus, Search } from 'lucide-react';
import { Button, Input, LatePart, Sheet, Skeleton } from '@/lib/components';
import { useUnitLabel } from '@/app/showcase/receiver/_steps/english';
import { useLocale, useT } from '@/lib/i18n/client';
import { receiving } from '@/lib/i18n/messages/receiving';
import { walkIn as walkInNs } from '@/lib/i18n/messages/walkIn';
import { useOnline } from '@/lib/net/online';
import { trpc } from '@/lib/trpc/client';
import { receivingErrorText } from './_errors';
import { PHONE_CTA } from './_phone';

interface Item {
  key: string;
  name: string;
  nameEn: string | null;
  unit: string;
  productId: string | null;
  supplierSku: string | null;
  from: 'invoice' | 'usual' | 'list';
}

/** What a typed item is counted in; an item from the list keeps its own unit. */
const UNITS = ['יח׳', 'ק״ג', 'ארגז', 'קרטון', 'ליטר', 'חבילה'] as const;
/** While the photographed invoice is read, the list looks again; after this many looks it stops. */
const READ_LOOKS = 20;
const READ_EVERY_MS = 4_000;
/** The list on screen; the search goes through all of it. */
const SHOWN = 60;

/**
 * "מה הגיע?": the items of goods that came without an order. First what the photographed invoice
 * says (names and units; its quantities are never here), then what this restaurant usually orders
 * from the supplier, then the supplier's list, or a name that is typed. Adding needs a connection.
 */
export function WalkInItems({
  open,
  receiptId,
  photographed,
  taken,
  onClose,
  onAdded,
}: {
  open: boolean;
  receiptId: string;
  /** An invoice was photographed: its items join the list once it is read. */
  photographed: boolean;
  /** The names already on the count (trimmed, as `name|unit`). */
  taken: ReadonlySet<string>;
  onClose: () => void;
  /** The item is on the count; the sheet closes once the count shows it. */
  onAdded: (poLineId: string) => Promise<void>;
}) {
  const t = useT(walkInNs);
  const tr = useT(receiving);
  const locale = useLocale();
  const online = useOnline();
  const unitLabel = useUnitLabel();
  const unitId = useId();
  const [q, setQ] = useState('');
  const [unit, setUnit] = useState<string>(UNITS[0]);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const busy = useRef(false);
  const looks = useRef(0);
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQ('');
      setError(null);
    }
  }

  const list = trpc.walkIn.items.useQuery(
    { receiptId },
    {
      enabled: open && online,
      staleTime: 0,
      refetchInterval: (query) => (photographed && query.state.data?.invoiceRead !== true && looks.current++ < READ_LOOKS ? READ_EVERY_MS : false),
    },
  );
  const add = trpc.walkIn.addLine.useMutation();

  const typed = q.trim();
  const nameOf = (i: Item) => (locale === 'en' && i.nameEn ? i.nameEn : i.name);
  const found = useMemo(() => {
    const all: Item[] = list.data?.items ?? [];
    const needle = typed.toLowerCase();
    return needle ? all.filter((i) => `${i.name} ${i.nameEn ?? ''}`.toLowerCase().includes(needle)) : all;
  }, [list.data, typed]);
  const exact = found.some((i) => i.name.trim() === typed || i.nameEn?.trim() === typed);

  async function put(item: { name: string; unit: string; productId?: string | null; supplierSku?: string | null }) {
    if (busy.current) return;
    busy.current = true;
    setAdding(true);
    setError(null);
    try {
      const out = await add.mutateAsync({ receiptId, name: item.name, unit: item.unit, productId: item.productId ?? null, supplierSku: item.supplierSku ?? null });
      await onAdded(out.poLineId);
    } catch (err) {
      setError(receivingErrorText(err, tr, locale));
    } finally {
      busy.current = false;
      setAdding(false);
    }
  }

  let left = SHOWN;
  const group = (from: Item['from'], title: string) => {
    const rows = found.filter((i) => i.from === from).slice(0, Math.max(0, left));
    left -= rows.length;
    if (rows.length === 0) return null;
    return (
      <section data-testid={`walk-in-items-${from}`}>
        <h3 className="pb-1 text-body-sm font-semibold text-muted">{title}</h3>
        <ul className="border-t border-line">
          {rows.map((i) => {
            const on = taken.has(`${i.name.trim()}|${i.unit}`);
            return (
              <li key={i.key}>
                <button
                  type="button"
                  disabled={!online || adding}
                  onClick={() => void put(i)}
                  className="flex min-h-14 w-full items-center justify-between gap-3 border-b border-line px-1 py-2 text-start text-body text-ink transition-colors duration-micro hover:bg-surface-2 disabled:text-subtle"
                  data-testid="walk-in-item"
                >
                  <span className="min-w-0">
                    <bdi className="block font-medium [overflow-wrap:anywhere]">{nameOf(i)}</bdi>
                    <span className="block text-body-sm text-muted">{unitLabel(i.unit)}</span>
                  </span>
                  {on ? (
                    <span className="inline-flex shrink-0 items-center gap-1 text-body-sm text-muted">
                      <Check className="h-4 w-4" aria-hidden="true" />
                      {t('items.added')}
                    </span>
                  ) : (
                    <Plus className="h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    );
  };

  const canType = typed !== '' && !exact;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      detent="full"
      title={t('items.title')}
      primary={
        canType ? (
          <Button
            size="xl"
            loading={adding}
            disabled={!online}
            onClick={() => void put({ name: typed, unit })}
            className={PHONE_CTA}
            icon={<Plus className="h-5 w-5" aria-hidden="true" />}
            data-testid="walk-in-add-typed"
          >
            {t('items.addTyped')}
          </Button>
        ) : undefined
      }
    >
      <div className="space-y-4 pt-1" data-testid="walk-in-items">
        {!online ? (
          <p role="status" className="rounded-card border border-line bg-surface-2 px-4 py-3 text-body text-ink">
            {t('count.offline')}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="rounded-card border border-danger/40 bg-surface px-4 py-3 text-body text-ink">
            {error}
          </p>
        ) : null}
        <label className="relative block">
          <span className="sr-only">{t('items.search')}</span>
          <Search className="pointer-events-none absolute start-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" aria-hidden="true" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('items.search')} maxLength={200} className="min-h-12 ps-10" autoComplete="off" data-testid="walk-in-item-search" />
        </label>

        {canType ? (
          <div data-testid="walk-in-typed">
            <p className="text-body font-medium text-ink">{t('items.typed', { name: typed })}</p>
            <p id={unitId} className="mt-2 text-body-sm text-muted">
              {t('items.unit')}
            </p>
            <div role="group" aria-labelledby={unitId} className="mt-2 flex flex-wrap gap-2">
              {UNITS.map((u) => (
                <button
                  key={u}
                  type="button"
                  aria-pressed={unit === u}
                  onClick={() => setUnit(u)}
                  className={`inline-flex min-h-12 items-center rounded-pill border px-4 text-body font-medium ${unit === u ? 'border-ink bg-ink text-on-bold' : 'border-line-strong bg-surface text-ink'}`}
                >
                  {unitLabel(u)}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {photographed && list.data && !list.data.invoiceRead ? <p className="text-body-sm text-muted">{t('items.reading')}</p> : null}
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
        {group('invoice', t('items.invoice'))}
        {group('usual', t('items.usual'))}
        {group('list', t('items.list'))}
        {list.data && list.data.items.length === 0 && typed === '' ? <p className="text-body text-muted">{t('items.typeHint')}</p> : null}
      </div>
    </Sheet>
  );
}
