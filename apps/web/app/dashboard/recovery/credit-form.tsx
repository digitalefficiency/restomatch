'use client';

import { useState } from 'react';
import { trpc } from '@/lib/trpc/client';
import { formatIls } from '@/lib/money';
import { useLocale, useT } from '@/lib/i18n/client';
import { recovery } from '@/lib/i18n/messages/recovery';
import { approvals } from '@/lib/i18n/messages/approvals';
import { Button, Field, Input, cn } from '@/lib/components';
import { localDay } from '@/lib/components/views/labels';
import { discrepancyLabel, displayName } from '../approvals/vocab';
import { parseIlsInput } from './parseIls';
import { previewExclAgorot } from './logic';
import type { Claim, Out, Suggestion } from './use-claims';

/** The credit invoice that arrived, recorded on the requests it closes. The paper is the source, so nothing is filled in. */
export function CreditForm({
  supplier,
  supplierId,
  claims: open,
  line,
  busy,
  onSubmit,
  onCancel,
}: {
  supplier: string;
  supplierId: string;
  claims: Claim[];
  /** A suggested invoice credit line: amount / number / date come from the invoice. */
  line: Suggestion | null;
  busy: boolean;
  onSubmit: (v: {
    claimIds: string[];
    number?: string;
    printedAgorot?: number;
    vat?: 'incl' | 'excl';
    issuedOn?: string;
    invoiceLineId?: string;
    note?: string;
    idempotencyKey: string;
  }) => void;
  onCancel: () => void;
}) {
  const t = useT(recovery);
  // A gap that came off a payment waits only for its paper; a credit line on an invoice is not that paper.
  const claims = open.flatMap((c) => {
    const toCredit = (c.outstandingAgorot > 0 ? c.outstandingAgorot : 0) + (line ? 0 : c.awaitingDocumentAgorot);
    return toCredit > 0 ? [{ ...c, outstandingAgorot: toCredit }] : [];
  });
  const ta = useT(approvals);
  const locale = useLocale();
  const ils = (agorot: number) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });
  // One key per form instance: a double submit records the note once (server-side idempotency).
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  // chain-09: nothing is pre-selected and the amount starts empty — the paper is the source, not our number.
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const chosen = claims.filter((c) => selected.has(c.id));
  const owed = chosen.reduce((sum, c) => sum + c.outstandingAgorot, 0);
  const [number, setNumber] = useState(line?.invoiceNumber ?? '');
  const [amount, setAmount] = useState(line ? (line.amountAgorot / 100).toFixed(2) : '');
  // As printed: incl. or excl. VAT — NO default; the server converts (agorot, half-up, the supplier's rate).
  const [vat, setVat] = useState<'incl' | 'excl' | null>(line ? 'excl' : null);
  // Owner 7.11: which document arrived — the supplier's credit invoice, or a credit note (kept on the note).
  const [docKind, setDocKind] = useState<'invoice' | 'note' | null>(line ? 'invoice' : null);
  // Today on the Israeli calendar, not the UTC day (yesterday between local midnight and 02:00/03:00).
  const [date, setDate] = useState(line?.invoiceDate?.slice(0, 10) ?? localDay(new Date()));
  const [error, setError] = useState<string | null>(null);
  // TODO(G-13): parseDecimalInput(raw, 'ils') once it lands; "1,250" = ₪1,250.00 either way.
  const typed = line ? line.amountAgorot : parseIlsInput(amount);
  // Before-VAT preview of what the server will book (it converts again); compares like with like.
  const rateBp = claims[0]?.vatRateBp ?? 1800;
  const typedExcl = typed != null && vat ? previewExclAgorot(typed, vat, rateBp) : null;
  const diff = typedExcl == null ? null : typedExcl - owed;
  // W3-11 · "שיוך זיכוי": the server proposes which requests the note answers; the user confirms.
  const utils = trpc.useUtils();
  const [basis, setBasis] = useState<Out['suggestAllocation']['suggestion']['basis'] | null>(null);
  const [remainder, setRemainder] = useState(0);
  const [suggesting, setSuggesting] = useState(false);
  async function suggest() {
    // The claims are before VAT. The server converts the amount as printed with #197's rule
    // (the supplier's rate, integer agorot, half-up): the same figure recordCreditNote books.
    if (!line && (typed == null || typed <= 0)) {
      setError(t('creditForm.invalidAmount'));
      return;
    }
    if (!line && !vat) {
      setError(t('creditForm.vatRequired'));
      return;
    }
    setSuggesting(true);
    setError(null);
    try {
      const r = await utils.recovery.suggestAllocation.fetch(
        line ? { supplierId, amountAgorot: line.amountAgorot } : { supplierId, printedAgorot: typed!, vat: vat! },
      );
      const known = new Set(claims.map((c) => c.id));
      const ids = r.suggestion.allocations.map((a) => a.id);
      const shown = ids.filter((id) => known.has(id));
      setSelected(new Set(shown));
      if (shown.length !== ids.length) {
        // A suggested request is not on this screen: never present a partial match as exact.
        setBasis(null);
        setError(t('allocation.failed'));
      } else {
        setBasis(r.suggestion.basis);
        setRemainder(r.suggestion.remainderAgorot);
      }
    } catch {
      setError(t('allocation.failed'));
    } finally {
      setSuggesting(false);
    }
  }
  const toggle = (id: string) => {
    // A hand-edited selection is no longer the suggestion.
    setBasis(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const canSubmit = chosen.length > 0 && (line != null || (vat != null && typed != null && docKind != null));
  return (
    <form
      className="grid gap-4 sm:grid-cols-3"
      data-testid="credit-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (chosen.length === 0) {
          setError(t('creditForm.noneSelected'));
          return;
        }
        const claimIds = chosen.map((c) => c.id);
        if (line) {
          onSubmit({ claimIds, invoiceLineId: line.invoiceLineId, idempotencyKey });
          return;
        }
        if (typed == null) {
          setError(t('creditForm.invalidAmount'));
          return;
        }
        if (!vat) {
          setError(t('creditForm.vatRequired'));
          return;
        }
        if (!docKind) {
          setError(t('creditForm.docRequired'));
          return;
        }
        onSubmit({
          claimIds,
          number: number.trim() || undefined,
          printedAgorot: typed,
          vat,
          issuedOn: date,
          note: t(`creditForm.doc.${docKind}`),
          idempotencyKey,
        });
      }}
    >
      <h3 className="text-title-sm text-fg sm:col-span-3">{t('creditForm.title', { supplier })}</h3>
      <fieldset className="sm:col-span-3">
        <legend className="mb-1.5 text-sub font-medium text-fg-secondary">{t('creditForm.selectClaims')}</legend>
        <ul className="max-h-56 divide-y divide-line-rule overflow-y-auto border-y border-line-rule">
          {claims.map((c) => (
            <li key={c.id}>
              <label className="flex min-h-11 items-center gap-2 text-body-sm text-fg md:min-h-9">
                <input type="checkbox" className="h-4 w-4 accent-primary" checked={selected.has(c.id)} onChange={() => toggle(c.id)} />
                <bdi className="whitespace-nowrap text-sub text-fg-secondary">{c.invoiceNumber ?? '—'}</bdi>
                <span className="min-w-0 flex-1 truncate">
                  {displayName(locale, c.productName, c.productNameEn) || discrepancyLabel(ta, c.discrepancyType)}
                </span>
                <span className="text-right tabular-nums">{ils(c.outstandingAgorot)}</span>
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      {line ? null : (
        <fieldset className="sm:col-span-3">
          <legend className="mb-1.5 text-sub font-medium text-fg-secondary">{t('creditForm.docLegend')}</legend>
          <div role="radiogroup" aria-label={t('creditForm.docLegend')} className="flex flex-wrap gap-2" data-testid="credit-doc">
            {(['invoice', 'note'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={docKind === k}
                onClick={() => {
                  setDocKind(k);
                  setError(null);
                }}
                className={cn(
                  'min-h-11 rounded-control border px-3 text-body-sm md:min-h-9',
                  docKind === k ? 'border-primary bg-primary-subtle font-medium text-primary' : 'border-line text-fg-secondary hover:text-fg',
                )}
              >
                {t(`creditForm.doc.${k}`)}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      <Field label={t('creditForm.number')}>
        <Input value={number} onChange={(e) => setNumber(e.target.value)} maxLength={64} readOnly={!!line} />
      </Field>
      <Field label={t('creditForm.amountAsPrinted')} hint={error ?? undefined}>
        <Input
          inputMode="decimal"
          dir="ltr"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setError(null);
            setBasis(null);
          }}
          readOnly={!!line}
          data-testid="credit-amount"
        />
      </Field>
      <Field label={t('creditForm.date')}>
        <Input type="date" dir="ltr" value={date} onChange={(e) => setDate(e.target.value)} required readOnly={!!line} />
      </Field>
      {line ? null : (
        <fieldset className="sm:col-span-3">
          <legend className="mb-1.5 text-sub font-medium text-fg-secondary">{t('creditForm.vatLegend')}</legend>
          <div role="radiogroup" aria-label={t('creditForm.vatLegend')} className="flex flex-wrap gap-2" data-testid="credit-vat">
            {(['incl', 'excl'] as const).map((v) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={vat === v}
                onClick={() => {
                  setVat(v);
                  setError(null);
                  setBasis(null);
                }}
                className={cn(
                  'min-h-11 rounded-control border px-3 text-body-sm md:min-h-9',
                  vat === v ? 'border-primary bg-primary-subtle font-medium text-primary' : 'border-line text-fg-secondary hover:text-fg',
                )}
              >
                {t(`creditForm.vat.${v}`)}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      <p className="text-body-sm text-fg sm:col-span-3" aria-live="polite" data-testid="credit-remainder">
        {t('creditForm.running', { chosen: ils(owed), typed: typedExcl == null ? '—' : ils(typedExcl) })}
        {diff == null ? null : diff === 0 ? (
          <span className="ms-2 font-semibold text-gold">✓</span>
        ) : (
          <span className="ms-2 font-semibold text-warn">{t('creditForm.diff', { amount: ils(Math.abs(diff)) })}</span>
        )}
      </p>
      <p className="text-sub text-fg-secondary sm:col-span-3" data-testid="allocation-basis" aria-live="polite">
        {basis ? t(`allocation.basis.${basis}`) : t('allocation.hint')}
        {basis && remainder > 0 ? ` · ${t('allocation.remainder', { amount: ils(remainder) })}` : ''}
      </p>
      <div className="flex flex-wrap gap-2 sm:col-span-3">
        <Button type="button" size="sm" variant="secondary" loading={suggesting} onClick={() => void suggest()}>
          {t('allocation.suggest')}
        </Button>
        <Button type="submit" size="sm" loading={busy} disabled={!canSubmit}>
          {basis ? t('allocation.confirm') : t('creditForm.submit')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t('creditForm.cancel')}
        </Button>
      </div>
    </form>
  );
}
