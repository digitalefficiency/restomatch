'use client';

import { useState, useSyncExternalStore } from 'react';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { Button } from '@/lib/components';
import { formatDate } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { payRun as payRunNs } from '@/lib/i18n/messages/payRun';
import { formatIls } from '@/lib/money';
import { trpc } from '@/lib/trpc/client';
import { discrepancyLabel, displayName } from '../vocab';

type Plan = inferRouterOutputs<AppRouter>['payRun']['deductions'];

/**
 * Per supplier: the invoices, what comes off and why, and what is left to pay, all incl. VAT. Every row
 * is on by default, and a press takes it out of this payment. Only the server works the numbers out.
 */
export function ComesOff({ plan, failed, busy, onToggle, onRetry }: { plan: Plan | undefined; failed: boolean; busy: boolean; onToggle: (key: string) => void; onRetry: () => void }) {
  const t = useT(payRunNs);
  const ta = useT(approvals);
  const locale = useLocale();
  const ils = (agorot: number) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
  if (failed)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-x-3 text-body-sm text-ink" data-testid="comes-off-failed">
        {t('batch.off.failed')}
        <Button type="button" size="sm" variant="tertiary" onClick={onRetry}>
          {t('batch.off.retry')}
        </Button>
      </div>
    );
  if (!plan) return null;
  return (
    <div className="max-h-80 divide-y divide-line overflow-y-auto rounded-control border border-line" data-testid="comes-off" aria-busy={busy}>
      {plan.map((s) => (
        <section key={s.supplierId || 'none'} aria-label={displayName(locale, s.supplierName, s.supplierNameEn) || '—'} className="px-3 py-2 text-body-sm" data-supplier={s.supplierId} data-pay={s.payAgorot}>
          <h3 className="font-medium text-ink">{displayName(locale, s.supplierName, s.supplierNameEn) || '—'}</h3>
          <ul className="mt-1 space-y-0.5 text-sub text-muted" aria-label={t('batch.off.supplier', { count: s.invoices.length })}>
            {s.invoices.map((i) => (
              <li key={i.invoiceId} className="flex justify-between gap-3">
                <bdi dir={i.number ? 'ltr' : undefined}>{i.number ?? t('batch.off.noNumber')}</bdi>
                <span className="num">{ils(i.totalAgorot)}</span>
              </li>
            ))}
          </ul>
          {s.options.length > 0 ? (
            <fieldset className="mt-1 border-t border-line pt-1">
              <legend className="sr-only">{t('batch.off.title')}</legend>
              {s.options.map((o) => (
                <label key={o.key} className="flex min-h-11 items-center gap-2 py-1" data-testid="comes-off-row" data-kind={o.kind} data-taken={o.takenAgorot}>
                  <input type="checkbox" className="h-5 w-5 shrink-0 accent-primary" checked={o.on} disabled={busy} onChange={() => onToggle(o.key)} />
                  <span className="min-w-0 flex-1 text-ink">
                    {t(`batch.off.${o.kind}`, { number: o.number ?? t('batch.off.noNumber') })}
                    <span className="block text-sub text-muted">
                      {o.kind === 'credit' ? formatDate(new Date(`${o.issuedOn}T12:00:00Z`), locale) : displayName(locale, o.productName, o.productNameEn) || discrepancyLabel(ta, o.type ?? '')}
                      {o.told ? null : ` · ${t('batch.off.notTold')}`}
                      {/* A gap comes off its own invoice only: what does not stays a request to the supplier. */}
                      {o.takenAgorot === 0 ? ` · ${t(o.kind === 'gap' ? 'batch.off.staysAsked' : 'batch.off.waits')}` : o.takenAgorot < o.leftAgorot ? ` · ${t(o.kind === 'gap' ? 'batch.off.restAsked' : 'batch.off.rest', { amount: ils(o.leftAgorot - o.takenAgorot) })}` : null}
                    </span>
                  </span>
                  <span className={o.takenAgorot > 0 ? 'num text-ink' : 'num text-muted'}>
                    <bdi>{o.takenAgorot > 0 ? ils(-o.takenAgorot) : ils(o.leftAgorot)}</bdi>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : null}
          <p className="mt-1 flex items-baseline justify-between gap-3 border-t border-line pt-1 font-medium text-ink">
            <span>
              {t('batch.off.pay')} <span className="text-sub font-normal text-muted">{t('batch.off.basis')}</span>
            </span>
            <span className="num" data-testid="comes-off-pay">
              {ils(s.payAgorot)}
            </span>
          </p>
          {s.payAgorot === 0 && s.deductions.length > 0 ? <p className="text-sub text-muted">{t('batch.off.nothing')}</p> : null}
        </section>
      ))}
    </div>
  );
}

export interface PaidTo {
  supplierId: string;
  name: string;
  invoiceIds: string[];
  paidOn: string;
}

// What was marked last, kept outside the list: marking its last invoice takes the list off the page.
let lastPaid: PaidTo[] = [];
const watchers = new Set<() => void>();
export function showPaidNotes(paid: PaidTo[]) {
  lastPaid = paid;
  for (const w of watchers) w();
}
const NONE: PaidTo[] = [];
const watch = (w: () => void) => {
  watchers.add(w);
  return () => {
    watchers.delete(w);
    // Leaving the screen ends it: another screen never shows an older payment's note.
    if (watchers.size === 0) lastPaid = NONE;
  };
};

/** After the marking, one line per supplier: the payment note, read on a press. Nothing is sent from here. */
export function PaidNotes() {
  const t = useT(payRunNs);
  const paid = useSyncExternalStore(
    watch,
    () => lastPaid,
    () => NONE,
  );
  if (paid.length === 0) return null;
  const onClose = () => showPaidNotes([]);
  return (
    <section aria-labelledby="paid-notes-title" className="mb-3 rounded-card border border-line bg-surface px-4 py-3" data-testid="paid-notes">
      <div className="flex items-center justify-between gap-3">
        <h2 id="paid-notes-title" className="text-body font-medium text-ink">
          {t('batch.note.title')}
        </h2>
        <Button type="button" size="sm" variant="tertiary" className="max-md:min-h-11" onClick={onClose}>
          {t('batch.note.close')}
        </Button>
      </div>
      <ul className="divide-y divide-line" data-record="">
        {paid.map((p) => (
          <PaidNote key={p.supplierId} to={p} />
        ))}
      </ul>
    </section>
  );
}

const LINK = 'inline-flex min-h-11 items-center rounded-control border border-line px-3 text-body-sm font-medium text-ink hover:bg-surface-2 md:min-h-9';

function PaidNote({ to }: { to: PaidTo }) {
  const t = useT(payRunNs);
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const note = trpc.payRun.remittanceText.useQuery({ supplierId: to.supplierId, invoiceIds: to.invoiceIds, paidOn: to.paidOn }, { enabled: open, refetchOnWindowFocus: false });
  // The supplier reads Hebrew, in either language of this screen.
  const text = note.data?.he;
  const links = note.data?.links.he;
  return (
    <li className="py-2 text-body-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="font-medium text-ink">{to.name}</span>
        {open ? null : (
          <Button type="button" size="sm" variant="secondary" className="max-md:min-h-11" aria-label={`${t('batch.note.open')} · ${to.name}`} onClick={() => setOpen(true)} data-testid="paid-note-open">
            {t('batch.note.open')}
          </Button>
        )}
      </div>
      {open && note.isError ? <p role="alert">{t('batch.note.failed')}</p> : null}
      {open && text ? (
        <>
          <p dir="rtl" lang={locale === 'he' ? undefined : 'he'} className="mt-2 whitespace-pre-line rounded-control bg-surface-2 p-3 text-start text-ink" data-testid="paid-note-text">
            {text}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={LINK}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(text);
                  setCopied(true);
                } catch {
                  setCopied(false); // The text stays on the screen to copy by hand.
                }
              }}
            >
              {t('batch.note.copy')}
            </button>
            {links?.waMe ? (
              <a className={LINK} href={links.waMe} target="_blank" rel="noopener noreferrer">
                {t('batch.note.whatsapp')}
              </a>
            ) : null}
            {links?.mailto ? (
              <a className={LINK} href={links.mailto}>
                {t('batch.note.mail')}
              </a>
            ) : null}
            <span role="status" className="text-sub text-muted">
              {copied ? t('batch.note.copied') : null}
            </span>
          </div>
        </>
      ) : null}
    </li>
  );
}
