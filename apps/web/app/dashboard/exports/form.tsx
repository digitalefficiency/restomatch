'use client';

import { useEffect, useId, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { FileDown } from 'lucide-react';
import { trpc } from '@/lib/trpc/client';
import {
  Button,
  EntitlementUpsell,
  Input,
  cn,
  entitlementCauseOf,
  friendlyError,
  useSingleFlight,
  useToast,
  type EntitlementCause,
} from '@/lib/components';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import { accounting } from '@/lib/i18n/messages/accounting';
import { components } from '@/lib/i18n/messages/components';
import { integrations } from '@/lib/i18n/messages/integrations';
import { base64ToBytes } from '../integrations/logic';
import { FILE_KINDS, isPackageKind, type FileKind } from './address';
import { FirstRows } from './first-rows';
import { PackageResult, type PackageResultView } from './package-result';
import { monthOfRange, presetRange, rangeError, withBom, type RangePreset } from './range';
import { ExportSummary } from './summary';
import { ExportPreview } from './preview';

const PRESETS: RangePreset[] = ['thisMonth', 'lastMonth', 'last30', 'thisYear'];

function save(content: BlobPart, type: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function Part({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="border-b border-line-rule px-5 py-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 id={id} className="text-title-sm text-fg">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * The export (DS3-09), in the order of the work: the period, what the file will hold, the kind of
 * file, one button; the file's first rows stand beside it before anything is downloaded.
 */
export function ExportsForm({ initial, initialKind }: { initial: { from: string; to: string }; initialKind: FileKind }) {
  const t = useT(accounting);
  const ti = useT(integrations);
  const tc = useT(components);
  const locale = useLocale();
  const toast = useToast();
  const once = useSingleFlight();
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [picked, setPicked] = useState<FileKind>(initialKind);
  const [busy, setBusy] = useState(false);
  const [gated, setGated] = useState<EntitlementCause | null>(null);
  // Checked invoices with no invoice date in the last downloaded range: they
  // can't be placed in a period, so the file doesn't carry them.
  const [undated, setUndated] = useState(0);
  const [result, setResult] = useState<PackageResultView | null>(null);

  const utils = trpc.useUtils();
  // Wave-1 `integrations` flag: accounting-package files show only when it's on.
  const packagesOn = trpc.integrations.status.useQuery(undefined, { staleTime: 60_000 }).data?.enabled ?? false;
  const kinds = FILE_KINDS.filter((k) => packagesOn || !isPackageKind(k));
  const kind = kinds.includes(picked) ? picked : 'csv';
  const invalid = rangeError(from, to);
  // The same count the summary shows: with no invoice in the range a file would be empty, so the button is off.
  const summary = trpc.exports.summary.useQuery({ from, to }, { staleTime: 30_000, retry: false, enabled: !invalid });
  const empty = !invalid && summary.data?.invoiceCount === 0;
  const month = monthOfRange(from, to);
  const day = (iso: string) => formatDate(`${iso}T12:00:00Z`, locale);
  const activePreset = PRESETS.find((p) => {
    const r = presetRange(p);
    return r.from === from && r.to === to;
  });

  // What a download said belongs to that range and file only.
  useEffect(() => {
    setUndated(0);
    setResult(null);
  }, [from, to, kind]);

  /** The address keeps the range and the file, so a link opens the same export. */
  const remember = (next: { from: string; to: string; kind: FileKind }) => {
    if (rangeError(next.from, next.to)) return;
    const q = new URLSearchParams({ from: next.from, to: next.to });
    if (next.kind !== 'csv') q.set('type', next.kind);
    window.history.replaceState(null, '', `${window.location.pathname}?${q}`);
  };
  const pickRange = (r: { from: string; to: string }) => {
    setFrom(r.from);
    setTo(r.to);
    remember({ ...r, kind });
  };
  const pickKind = (k: FileKind) => {
    setPicked(k);
    remember({ from, to, kind: k });
  };

  const download = () =>
    once(async () => {
      if (invalid) return;
      setBusy(true);
      try {
        if (isPackageKind(kind)) {
          const data = await utils.integrations.accountingExport.fetch({ format: kind, from, to });
          save(base64ToBytes(data.base64), data.mimeType, data.filename);
          setResult({ kind, ...data });
        } else {
          const data =
            kind === 'csv' ? await utils.exports.invoicesCsv.fetch({ from, to }) : await utils.exports.uniform1000.fetch({ from, to });
          save(
            kind === 'csv' ? withBom(data.content) : data.content,
            kind === 'csv' ? 'text/csv;charset=utf-8' : 'text/plain;charset=utf-8',
            data.filename,
          );
          setUndated(data.undatedCount);
          toast.success(data.rowCount === 0 ? t('downloadedEmpty') : t('downloaded', { count: data.rowCount }));
        }
      } catch (err) {
        const ent = entitlementCauseOf(err);
        if (ent) setGated(ent);
        else toast.error(`${t('failed')} ${friendlyError(err, tc)}`);
      } finally {
        setBusy(false);
      }
    });

  const cause = gated ?? (summary.error ? entitlementCauseOf(summary.error) : null);
  if (cause) return <EntitlementUpsell cause={cause} className="mt-4 max-w-2xl" />;

  return (
    <div className="mt-4 grid grid-cols-1 overflow-hidden rounded-card border border-line-rule bg-surface shadow-e1 xl:grid-cols-[26rem_minmax(0,1fr)]">
      <div className="min-w-0 xl:border-e xl:border-line-rule">
        <Part
          title={t('range')}
          aside={
            invalid ? null : (
              // The browser's own date field may show the month first: the range in words is always day first.
              <p className="text-body-sm tabular-nums text-fg" data-testid="export-range">
                {month ? (
                  <span data-testid="export-month">
                    {formatDate(`${month}-15T12:00:00Z`, locale, { month: 'long', year: 'numeric' })}
                    {' · '}
                  </span>
                ) : null}
                <bdi>{day(from)}</bdi>–<bdi>{day(to)}</bdi>
              </p>
            )
          }
        >
          <div role="group" aria-label={t('presets.label')} className="-ms-2.5 mb-2 flex flex-wrap gap-0.5">
            {PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={activePreset === p}
                onClick={() => pickRange(presetRange(p))}
                className={cn(
                  'inline-flex min-h-11 items-center rounded-control px-2.5 text-sub transition-colors duration-micro ease-standard md:min-h-8',
                  activePreset === p ? 'bg-surface-sunken font-medium text-fg' : 'text-fg-secondary hover:text-fg',
                )}
              >
                {t(`presets.${p}`)}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            {(['from', 'to'] as const).map((k) => (
              <div key={k} className="min-w-0">
                <label htmlFor={`export-${k}`} className="mb-1 block text-caption text-fg-secondary">
                  {t(k)}
                </label>
                <Input
                  id={`export-${k}`}
                  type="date"
                  value={k === 'from' ? from : to}
                  max={k === 'from' ? to || undefined : undefined}
                  min={k === 'to' ? from || undefined : undefined}
                  onChange={(e) => pickRange(k === 'from' ? { from: e.target.value, to } : { from, to: e.target.value })}
                  aria-invalid={!!invalid || undefined}
                  aria-describedby={invalid ? 'export-range-error' : undefined}
                  className="tabular-nums"
                />
              </div>
            ))}
          </div>
          {invalid ? (
            <p id="export-range-error" role="alert" className="mt-2 text-sub text-danger">
              {invalid === 'invalid' ? t('rangeInvalid') : t('rangeMissing')}
            </p>
          ) : null}
        </Part>

        {invalid ? null : (
          <Part title={t('summary.label')}>
            {empty ? (
              <p id="export-empty" role="status" data-testid="export-empty" className="text-body-sm text-fg-secondary">
                {t('summary.none')}
              </p>
            ) : (
              <ExportSummary from={from} to={to} />
            )}
            <ExportPreview from={from} to={to} />
            <details className="mt-1 text-sub text-fg-secondary">
              <summary className="touch-target inline-flex cursor-pointer items-center font-medium text-fg-link underline-offset-2 hover:underline">
                {t('noteTitle')}
              </summary>
              <p className="mt-1">{t('note')}</p>
            </details>
          </Part>
        )}

      </div>
      <div className="min-w-0">
        <Part
          title={t('type.label')}
          aside={
            isPackageKind(kind) ? (
              <Link href="/dashboard/integrations#accounting" className="touch-target text-sub text-fg-link underline-offset-2 hover:underline">
                {ti('accounting.mappingLink')}
              </Link>
            ) : null
          }
        >
          <div role="radiogroup" aria-label={t('type.label')} className="-mx-2">
            {kinds.map((k) => (
              <label
                key={k}
                className={cn(
                  'flex min-h-11 cursor-pointer items-center gap-3 rounded-control px-2 py-1 xl:min-h-9',
                  kind === k ? 'bg-surface-selected' : 'hover:bg-surface-2',
                )}
              >
                <input
                  type="radio"
                  name="export-type"
                  value={k}
                  checked={kind === k}
                  onChange={() => pickKind(k)}
                  className="h-4 w-4 shrink-0 accent-primary"
                />
                <span className="min-w-0 text-body-sm text-fg">
                  {isPackageKind(k) ? ti(`accounting.formats.${k}.name`) : t(k === 'csv' ? 'csv.title' : 'uniform.title')}
                  {/* What a file is for shows once it is chosen: five explanations at once are a wall of words. */}
                  {kind === k ? (
                    <span className="ms-2 text-caption text-fg-tertiary">
                      {isPackageKind(k) ? ti(`accounting.formats.${k}.hint`) : t(k === 'csv' ? 'csv.body' : 'uniform.body')}
                    </span>
                  ) : null}
                </span>
              </label>
            ))}
          </div>
        </Part>

        <div className="border-b border-line-rule px-5 py-4">
          <Button
            variant="primary"
            size="lg"
            className="max-md:w-full"
            onClick={download}
            disabled={busy || !!invalid || empty}
            aria-describedby={empty ? 'export-empty' : undefined}
            loading={busy}
            data-testid="export-download"
            icon={<FileDown className="h-4 w-4" aria-hidden="true" />}
          >
            {t('download')}
          </Button>
          {undated > 0 ? (
            <p role="status" className="mt-3 text-sub text-warn">
              {t('undated', { count: formatNumber(undated, locale) })}
            </p>
          ) : null}
          {result ? <PackageResult result={result} /> : null}
        </div>
        <FirstRows from={from} to={to} kind={kind} enabled={!invalid && !empty} />
      </div>
    </div>
  );
}
