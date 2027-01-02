'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { BatchBar } from '@/lib/components/table/BatchBar';
import { downloadCsv, type CsvColumn, type CsvRow } from '@/lib/components/views';
import { useLocale, useT } from '@/lib/i18n/client';
import { payRun as payRunNs } from '@/lib/i18n/messages/payRun';
import { bankTransfers as bankTransfersNs } from '@/lib/i18n/messages/bankTransfers';
import { useToast } from '@/lib/components';
import { formatIls } from '@/lib/money';
import { trpc } from '@/lib/trpc/client';
import { splitChosen } from './chosen';
import { transfersHref } from './transfers/ids';
import { TRANSFERS_MAX } from '@restomatch/api/bank';
import { useMarkPaid, type MarkItem } from './mark-paid';

/** One selectable pay-run row, as the server rendered it. */
export interface SelectableRow extends MarkItem {
  csv: CsvRow;
  /** This viewer may mark it as paid. */
  canMark: boolean;
  noAmount: boolean;
}

interface Ctx {
  selected: ReadonlySet<string>;
  toggle: (id: string) => void;
  clear: () => void;
}
const SelectionCtx = createContext<Ctx>({ selected: new Set(), toggle: () => {}, clear: () => {} });
// Same cast as Toast.tsx: the repo's mixed @types/react copies reject Context.Provider as a JSX type.
const SelectionProvider = SelectionCtx.Provider as unknown as React.ComponentType<{
  value: Ctx;
  children?: ReactNode;
}>;

/**
 * W2-03 · the pay-run batch: a client island around the server-rendered table. Only payable rows
 * (no hold of any kind) get a checkbox. Mark-paid is NOT an approval, so there is no ₪200 cap
 * (`capAgorot: null`); held / duplicate / missing-allocation rows are never selectable. Every
 * payable row can be picked, for the export; the marking takes only those this viewer may mark, and
 * its dialog says what stays (each row's note says it before).
 */
export function PayRunSelection({
  rows,
  markPaidEnabled,
  csvColumns,
  csvFile,
  children,
}: {
  rows: SelectableRow[];
  markPaidEnabled: boolean;
  csvColumns: CsvColumn[];
  csvFile: string;
  children: ReactNode;
}) {
  const t = useT(payRunNs);
  const tb = useT(bankTransfersNs);
  const toast = useToast();
  const locale = useLocale();
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const byId = useMemo(() => new Map(rows.map((r) => [r.invoiceId, r])), [rows]);

  // Drop ids that left the list (after a refresh).
  useEffect(() => {
    setSelected((prev) => new Set([...prev].filter((id) => byId.has(id))));
  }, [byId]);

  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const clear = useCallback(() => setSelected(new Set()), []);
  const chosen = [...selected].map((id) => byId.get(id)).filter((r): r is SelectableRow => !!r);
  const { items, left } = splitChosen(chosen);
  const sumAgorot = chosen.reduce((s, r) => s + r.agorot, 0);
  // What is left to pay of what this viewer may mark, as the dialog will show it.
  const ids = items.map((i) => i.invoiceId).sort();
  const plan = trpc.payRun.deductions.useQuery({ invoiceIds: ids }, { enabled: markPaidEnabled && ids.length > 0 && ids.length <= 200, placeholderData: (prev) => prev, refetchOnWindowFocus: false });
  const pay = plan.data && !plan.isPlaceholderData && ids.length > 0 ? plan.data.reduce((n, s) => n + s.payAgorot, 0) : null;
  const cameOff = pay !== null && plan.data!.some((s) => s.deductions.length > 0);
  const { openMark, dialogs } = useMarkPaid((marked) => {
    if (marked) clear();
    router.refresh();
  });

  const ctx = useMemo(() => ({ selected, toggle, clear }), [selected, toggle, clear]);
  return (
    <SelectionProvider value={ctx}>
      <BatchBar
        className="mb-3"
        count={chosen.length}
        // A row whose total is unknown (the server sends 0) is counted as "+N", never summed as ₪0.
        sum={{ kind: 'sum', sumAgorot, unknownCount: chosen.filter((r) => r.agorot === 0).length }}
        detail={cameOff ? t('batch.off.left', { amount: formatIls(pay! / 100, { locale, maximumFractionDigits: 2 }) }) : undefined}
        onClear={clear}
        actions={[
          ...(markPaidEnabled && items.length > 0
            ? [
                {
                  id: 'mark',
                  label: t('batch.markPaid'),
                  // A paying action is never the filled button (SPEC §6.6; DS3 §5).
                  primary: false,
                  onRun: () => openMark(items, left),
                },
              ]
            : []),
          {
            id: 'transfers',
            label: tb('fromPayRun'),
            onRun: () => (chosen.length > TRANSFERS_MAX ? toast.error(tb('tooMany', { max: TRANSFERS_MAX })) : router.push(transfersHref(chosen.map((r) => r.invoiceId)))),
          },
          {
            id: 'export',
            label: t('batch.exportSel'),
            onRun: () =>
              downloadCsv(
                csvFile,
                csvColumns,
                chosen.map((r) => r.csv),
              ),
          },
        ]}
      />
      {children}
      {dialogs}
    </SelectionProvider>
  );
}

/** The row checkbox (payable rows only). */
export function RowCheck({ id, label }: { id: string; label: string }) {
  const { selected, toggle } = useContext(SelectionCtx);
  return (
    <input
      type="checkbox"
      className="h-5 w-5 accent-primary"
      aria-label={label}
      checked={selected.has(id)}
      onChange={() => toggle(id)}
      data-testid="payrun-select"
    />
  );
}
