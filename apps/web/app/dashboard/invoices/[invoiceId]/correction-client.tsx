'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { CheckCircle2, Pencil, Plus, Trash2, X } from 'lucide-react';
import { trpc } from '@/lib/trpc/client';
import { Badge, Button, Card, Field, Input, type BadgeTone } from '@/lib/components';
import { DateField, MoneyInput, QuantityInput } from '@/lib/components/form';
import { QuotaReason } from '@/lib/components/QuotaReason';
import { formatIls } from '@/lib/money';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { invoices } from '@/lib/i18n/messages/invoices';
import { localizeServerError } from '@/lib/serverErrors';
import { HebrewToggle, ItemName, useUnitLabel } from '@/app/showcase/receiver/_steps/english';
import { ReadOnlyDetails, ReadOnlyNotices, whoCompletes } from './correction-read';

type Invoice = inferRouterOutputs<AppRouter>['receiving']['getInvoice'];
type Line = Invoice['lines'][number];
type MatchResult = inferRouterOutputs<AppRouter>['match']['runForInvoice'];

/** Agorot ↔ the procedure's ₪ number (the receiving procedures take shekels). */
const toAgorot = (v: string | number | null | undefined) => (v == null || v === '' ? null : Math.round(Number(v) * 100));
const fromAgorot = (a: number | null) => (a == null ? null : a / 100);

function dateInput(d: Date | string | null): string {
  if (!d) return '';
  const dt = new Date(d);
  return Number.isNaN(dt.getTime()) ? '' : dt.toISOString().slice(0, 10);
}

const STATUS_TONE: Record<string, BadgeTone> = {
  clean: 'accent',
  minor: 'warning',
  major: 'danger',
  blocked: 'danger',
};

export function InvoiceCorrection({
  invoice,
  canEdit,
  canRematch = canEdit,
  waits = false,
  lineBadges,
}: {
  invoice: Invoice;
  canEdit: boolean;
  /** `invoice.correct` (owner, manager, bookkeeper): a save re-matches automatically. */
  canRematch?: boolean;
  /** On the list of invoices that wait for management or the owner (`invoices.needsLines`), which is what makes their task. */
  waits?: boolean;
  /** Optional server-rendered per-line badges (e.g. wave-1 "over contract"), keyed by line id. */
  lineBadges?: Record<string, React.ReactNode>;
}) {
  // A consolidated invoice (חשבונית ריכוז) has no PO to re-match against — it is
  // cross-matched against its delivery notes below; the server refuses it too.
  const consolidated = invoice.consolidated;
  const router = useRouter();
  const t = useT(invoices);
  const locale = useLocale();
  const unit = useUnitLabel();
  const money = (v: number) => formatIls(v, { maximumFractionDigits: 2, locale });
  const [error, setError] = useState<string | null>(null);
  // G-08 hold: the re-match was refused for open "זה אותו מוצר?" questions.
  const [openQuestions, setOpenQuestions] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [rematch, setRematch] = useState<MatchResult | null>(null);
  /** The invoice that already carries the number the user tried to save. */
  const [holderId, setHolderId] = useState<string | null>(null);

  // Header draft
  const [num_, setNum] = useState(invoice.invoiceNumber ?? '');
  const [date, setDate] = useState(dateInput(invoice.invoiceDate));
  const [excl, setExcl] = useState<number | null>(toAgorot(invoice.totalExclVat));
  const [vat, setVat] = useState<number | null>(toAgorot(invoice.vatAmount));
  const [incl, setIncl] = useState<number | null>(toAgorot(invoice.totalInclVat));

  // B8: hand-entered lines (an invoice the OCR could not read / held for review).
  const linesEditable = canEdit && !consolidated && invoice.linesEditable;
  const who = canEdit ? null : whoCompletes(invoice, waits);
  const missingLines = who?.place === 'lines' ? who : null;
  // A month invoice may list only its notes: no empty table, and nothing to add.
  const noTable = consolidated && invoice.lines.length === 0;
  /** poLineId: the order line this hand line bills ('' = a line that was not ordered). */
  // #216's new line: quantity and unit price as numbers (unit prices keep 4 decimals, NUMERIC(12,4)); no type=number.
  const emptyNew: { poLineId: string; rawDescription: string; qtyBilled: number | null; unit: string; unitPriceBilled: number | null } = {
    poLineId: '',
    rawDescription: '',
    qtyBilled: null,
    unit: '',
    unitPriceBilled: null,
  };
  const orderLines = invoice.orderLines;
  const [nl, setNl] = useState(emptyNew);

  // Line editing
  const [editingLine, setEditingLine] = useState<string | null>(null);
  const [ld, setLd] = useState<{ rawDescription: string; qtyBilled: number | null; unit: string; unitPriceBilled: number | null; lineTotal: number | null }>({
    rawDescription: '',
    qtyBilled: null,
    unit: '',
    unitPriceBilled: null,
    lineTotal: null,
  });

  // Saving re-matches automatically (approvals-44): no separate "rerun" step.
  // `serverMatched`: the save already re-matched (or held) on the server (#216's
  // line paths) — refresh only, never a second run.
  const onOk = (msg: string, serverMatched = false) => {
    setSaved(msg);
    setError(null);
    if (!serverMatched && canRematch && !consolidated) runMatch.mutate({ invoiceId: invoice.id });
    else router.refresh();
  };
  const onErr = (e: Parameters<typeof localizeServerError>[0] & { message: string }) => {
    // A known domain code (e.g. invoice.linesLocked) reads in the UI language.
    const known = localizeServerError(e, locale, '');
    setError(known || (locale === 'en' ? t('correction.failed') : e.message || t('correction.failed')));
    setSaved(null);
  };

  const runMatch = trpc.match.runForInvoice.useMutation({
    onSuccess: (res) => {
      setRematch(res);
      setError(null);
      setOpenQuestions(false);
      router.refresh();
    },
    onError: (e) => {
      // G-08 hold: unlinked lines → the questions, not a raw failure.
      const code = (e as { data?: { appCode?: unknown } | null }).data?.appCode;
      setOpenQuestions(code === 'invoice.unlinkedLines' || code === 'order.unlinkedLines');
      setError(localizeServerError(e, locale, t('cockpit.rematchFailed')));
      router.refresh();
    },
  });
  const updateHeader = trpc.receiving.updateInvoiceHeader.useMutation({
    onSuccess: (res) => {
      setHolderId(null);
      // Cleared totals over lines are recomputed by the server: show them.
      if (res.totals) {
        setExcl(toAgorot(res.totals.totalExclVat));
        setVat(toAgorot(res.totals.vatAmount));
        setIncl(toAgorot(res.totals.totalInclVat));
      }
      onOk(t('correction.savedHeader'));
    },
    onError: (e) => {
      const data = e.data as { appCode?: string; appParams?: { holderInvoiceId?: string } } | undefined;
      if (data?.appCode === 'invoice.numberTaken') {
        // Translated CONFLICT naming the invoice that holds the number.
        setError(localizeServerError(e, locale, t('correction.failed')));
        setHolderId(data.appParams?.holderInvoiceId || null);
        setSaved(null);
        return;
      }
      setHolderId(null);
      onErr(e);
    },
  });
  const updateLine = trpc.receiving.updateInvoiceLine.useMutation({
    onSuccess: (res) => {
      setEditingLine(null);
      // A hand line (or our header) was re-matched / held: say so, as add / delete do.
      if (res.headerRecomputed || 'rematched' in res) afterManual(t('correction.savedLine'), { rematched: false, ...res });
      else onOk(t('correction.savedLine'));
    },
    onError: onErr,
  });
  // The server re-matches after a hand edit; a refused re-match keeps the edit.
  // The header totals were recomputed from the lines: the header drafts follow
  // them (a later "save details" must never write back the stale figures).
  const afterManual = (
    msg: string,
    res: {
      rematched: boolean;
      rematchSkipped?: 'receipt_open' | 'no_lines' | 'refused' | 'awaiting_review' | 'credit_document' | 'delivery_note';
      headerRecomputed: boolean;
      totals: { totalExclVat: string | null; vatAmount: string | null; totalInclVat: string | null } | null;
    },
  ) => {
    // Only a header the server computes follows the lines; a printed or typed
    // header is the billed figure and stays as it is on screen.
    if (res.headerRecomputed && res.totals) {
      setExcl(toAgorot(res.totals.totalExclVat));
      setVat(toAgorot(res.totals.vatAmount));
      setIncl(toAgorot(res.totals.totalInclVat));
    }
    // Held for the receipt's count / nothing left to match / refused (re-run by hand).
    const note =
      res.rematched
        ? t('correction.rematchedNote')
        : res.rematchSkipped === 'no_lines'
          ? ''
        : res.rematchSkipped === 'receipt_open'
          ? t('correction.heldForCount')
        : res.rematchSkipped === 'awaiting_review'
          ? t('correction.rematchAwaitingReview')
        : res.rematchSkipped === 'credit_document'
          ? t('correction.rematchCreditDocument')
        : res.rematchSkipped === 'delivery_note'
          ? t('correction.rematchDeliveryNote')
          : t('correction.rematchLater');
    onOk(note ? `${msg} ${note}` : msg, true);
  };
  const addLine = trpc.receiving.addInvoiceLine.useMutation({
    onSuccess: (res) => {
      setNl(emptyNew);
      afterManual(t('correction.lineAdded'), res);
    },
    onError: onErr,
  });
  const deleteLine = trpc.receiving.deleteInvoiceLine.useMutation({
    onSuccess: (res) => afterManual(t('correction.lineDeleted'), res),
    onError: onErr,
  });
  const newQty = nl.qtyBilled;
  const newPrice = nl.unitPriceBilled;
  const newLineReady = !!nl.rawDescription.trim() && !!nl.unit.trim() && newQty != null && newQty > 0 && newPrice != null && newPrice >= 0;
  function saveNewLine() {
    if (!newLineReady) return;
    addLine.mutate({
      invoiceId: invoice.id,
      line: {
        rawDescription: nl.rawDescription.trim(),
        qtyBilled: newQty!,
        unit: nl.unit.trim(),
        unitPriceBilled: newPrice!,
        ...(nl.poLineId ? { poLineId: nl.poLineId } : {}),
      },
    });
  }

  // G-08 charge (round 4): a wrong "שורת חיוב" mark is reversible here, any time.
  const unCharge = trpc.mapping.markCharge.useMutation({
    // Round 6: a signed-off invoice keeps its mark — say so, never a success.
    onSuccess: (r) => {
      if (r.linesLocked > 0) {
        setError(t('correction.chargeLocked'));
        setSaved(null);
      } else onOk(t('correction.chargeUndone'));
    },
    onError: onErr,
  });
  function saveHeader() {
    updateHeader.mutate({
      invoiceId: invoice.id,
      patch: {
        invoiceNumber: num_.trim() || null,
        invoiceDate: date ? new Date(date) : null,
        totalExclVat: fromAgorot(excl),
        vatAmount: fromAgorot(vat),
        totalInclVat: fromAgorot(incl),
      },
    });
  }

  function startLine(l: Line) {
    setEditingLine(l.id);
    setLd({
      rawDescription: l.rawDescription,
      qtyBilled: Number(l.qtyBilled),
      unit: l.unit,
      unitPriceBilled: l.unitPriceBilled == null ? null : Number(l.unitPriceBilled),
      lineTotal: toAgorot(l.lineTotal),
    });
    setError(null);
  }

  function saveLine(l: Line) {
    const qty = ld.qtyBilled;
    const price = ld.unitPriceBilled;
    const total = fromAgorot(ld.lineTotal);
    updateLine.mutate({
      lineId: l.id,
      patch: {
        rawDescription: ld.rawDescription.trim(),
        ...(qty != null ? { qtyBilled: qty } : {}),
        unit: ld.unit.trim() || l.unit,
        ...(price != null ? { unitPriceBilled: price } : {}),
        ...(total != null ? { lineTotal: total } : {}),
      },
    });
  }

  // Held for an open receipt count (T4, neutral): no figure yet, never an alarm.
  // Why the lines are locked: the add/delete rule, else why the pencil is hidden
  // (an OCR-read invoice: lineEditLock — round 10). Being read has its own banner.
  const lockNotice =
    invoice.linesLockReason ?? (invoice.lineEditLock && invoice.lineEditLock !== 'being_read' ? invoice.lineEditLock : null);
  // On a reload, the server says so (getInvoice.awaitingCount).
  const held = rematch
    ? rematch.status === 'held'
      ? rematch.held ?? 'receipt_open'
      : null
    : invoice.awaitingCount
      ? 'receipt_open'
      : null;
  const st: { label: string; tone: BadgeTone } | null = rematch && !held
    ? STATUS_TONE[rematch.status]
      ? {
          label: t(`status.${rematch.status as 'clean' | 'minor' | 'major' | 'blocked'}`),
          tone: STATUS_TONE[rematch.status]!,
        }
      : { label: rematch.status, tone: 'neutral' }
    : null;

  return (
    <div className="space-y-6">
      {error && (
        <div
          // G-08 (round 4): an open question is a neutral T4 note, not an alarm.
          role={openQuestions ? 'status' : 'alert'}
          data-testid="correction-error"
          className={
            openQuestions
              ? 'rounded-md bg-surface-2 px-3 py-2 text-sm text-ink'
              : 'rounded-md bg-danger/5 px-3 py-2 text-sm text-danger'
          }
        >
          {error}
          {openQuestions ? (
            <>
              {' '}
              <Link
                href="/dashboard/catalog/mapping"
                data-testid="open-questions-link"
                className="font-semibold underline underline-offset-2"
              >
                {t('correction.openQuestions')}
              </Link>
            </>
          ) : null}
          {holderId ? (
            <>
              {' '}
              <Link
                href={`/dashboard/invoices/${holderId}`}
                data-testid="duplicate-holder-link"
                className="font-medium underline underline-offset-4"
              >
                {t('correction.openHolder')}
              </Link>
            </>
          ) : null}
        </div>
      )}
      {saved && (
        <p role="status" className="flex items-center gap-1.5 text-sm font-medium text-primary">
          <CheckCircle2 className="h-4 w-4" /> {saved}
        </p>
      )}

      {!canEdit ? <ReadOnlyNotices invoice={invoice} waits={waits} /> : null}

      {canEdit && invoice.duplicateOf ? (
        <div
          role="status"
          data-testid="invoice-duplicate-notice"
          className="rounded-md bg-surface-2 px-3 py-2 text-sm text-ink"
        >
          {t('correction.duplicateOf', { number: invoice.duplicateOf.invoiceNumber })}
        </div>
      ) : null}

      {canEdit && (invoice.ocrFailed || invoice.status === 'ocr_pending') ? (
        <div
          role="status"
          data-testid={invoice.ocrFailed ? 'invoice-ocr-failed' : 'invoice-ocr-pending'}
          className="rounded-md bg-surface-2 px-3 py-2 text-sm text-ink"
        >
          {!invoice.ocrFailed ? (
            t('correction.ocrPending')
          ) : invoice.ocrFailureReason === 'quota_exceeded' ? (
            <QuotaReason>{t('correction.ocrQuota')}</QuotaReason>
          ) : (
            t('correction.ocrFailed')
          )}
        </div>
      ) : null}

      {canEdit && lockNotice ? (
        <div
          role="status"
          data-testid="invoice-lines-locked"
          className="rounded-md bg-surface-2 px-3 py-2 text-sm text-ink"
        >
          {t(`correction.linesLocked.${lockNotice}`)}
        </div>
      ) : null}

      {/* Header */}
      <Card elevated padding="lg">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">{t('correction.details')}</h2>
            {invoice.supplierName ? (
              <p className="text-sm text-muted">
                {t('correction.supplier')}:{' '}
                {locale === 'en' && invoice.supplierNameEn ? invoice.supplierNameEn : invoice.supplierName}
              </p>
            ) : null}
          </div>
        </div>

        {invoice.rematchBlocked && !rematch && (
          <p
            data-testid="rematch-blocked"
            role="status"
            className="mb-4 rounded-lg border border-line bg-surface-2/50 px-4 py-3 text-sm text-muted"
          >
            {t('correction.rematchBlocked')}
          </p>
        )}

        {held && (
          <p
            data-testid="rematch-held"
            role="status"
            className="mb-4 rounded-lg border border-line bg-surface-2/50 px-4 py-3 text-sm text-muted"
          >
            {held === 'credit_document'
              ? t('correction.rematchCreditDocument')
              : held === 'delivery_note'
              ? t('correction.rematchDeliveryNote')
              : held === 'awaiting_review'
                ? t('correction.rematchAwaitingReview')
                : t('correction.heldForCount')}
          </p>
        )}

        {st && (
          <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-2/50 px-4 py-3">
            <Badge tone={st.tone}>{st.label}</Badge>
            <span className="text-sm text-ink" role="status" data-testid="rematch-before-after">
              {t('cockpit.rematched', {
                before: formatIls(rematch!.before / 100, { maximumFractionDigits: 2, locale }),
                after: formatIls(rematch!.after / 100, { maximumFractionDigits: 2, locale }),
              })}
            </span>
            <span className="text-sm text-muted">
              {t('correction.discrepancies', { count: rematch!.discrepancyCount })}
            </span>
            {!rematch!.poMatched && <Badge tone="neutral">{t('correction.noMatchingPo')}</Badge>}
          </div>
        )}

        {canEdit ? (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label={t('correction.number')} htmlFor="inv-num">
                <Input id="inv-num" value={num_} onChange={(e) => setNum(e.target.value)} maxLength={120} />
              </Field>
              <Field label={t('correction.date')} htmlFor="inv-date">
                <DateField id="inv-date" value={date || null} onValueChange={(v) => setDate(v ?? '')} />
              </Field>
              <Field label={t('correction.exclVat')} htmlFor="inv-excl">
                <MoneyInput id="inv-excl" value={excl} onValueChange={setExcl} />
              </Field>
              <Field label={t('correction.vat')} htmlFor="inv-vat">
                <MoneyInput id="inv-vat" value={vat} onValueChange={setVat} />
              </Field>
              <Field label={t('correction.inclVat')} htmlFor="inv-incl">
                <MoneyInput id="inv-incl" value={incl} onValueChange={setIncl} />
              </Field>
            </div>
            <div className="mt-4">
              <Button variant="secondary" size="sm" loading={updateHeader.isPending} onClick={saveHeader}>
                {t('correction.saveDetails')}
              </Button>
            </div>
          </>
        ) : (
          <ReadOnlyDetails invoice={invoice} waits={waits} />
        )}
      </Card>

      {/* Lines */}
      {locale === 'en' ? (
        <div className="flex justify-end">
          <HebrewToggle />
        </div>
      ) : null}
      {noTable ? null : (
      <Card elevated padding="none" className="overflow-x-auto">
        <table className="w-full text-start text-sm">
          <thead>
            <tr className="border-b border-line text-xs text-muted">
              <th className="px-4 py-3 text-start font-medium">{t('correction.colDescription')}</th>
              <th className="px-4 py-3 text-right font-medium">{t('correction.colQty')}</th>
              <th className="px-4 py-3 text-start font-medium">{t('correction.colUnit')}</th>
              <th className="px-4 py-3 text-right font-medium">{t('correction.colUnitPrice')}</th>
              <th className="px-4 py-3 text-right font-medium">{t('correction.colLineTotal')}</th>
              {canEdit && <th className="px-4 py-3 font-medium" />}
            </tr>
          </thead>
          <tbody>
            {invoice.lines.map((l) => {
              const editing = editingLine === l.id;
              return (
                <tr
                  key={l.id}
                  // Deep-link target (#line-<id>) from the leak proof sheet: highlighted when targeted.
                  id={`line-${l.id}`}
                  className={`scroll-mt-28 border-b border-line/60 last:border-0 hover:bg-surface-2/60 target:bg-surface-2 target:ring-2 target:ring-inset target:ring-primary/50${l.charge ? ' bg-surface-2/60 text-muted' : ''}`}
                  data-charge={l.charge ? 'true' : undefined}
                >
                  <td className="px-4 py-3 text-ink">
                    {editing ? (
                      <Input aria-label={t('correction.colDescription')} value={ld.rawDescription} onChange={(e) => setLd({ ...ld, rawDescription: e.target.value })} />
                    ) : (
                      <ItemName he={l.rawDescription} en={l.rawDescriptionEn ?? l.productNameEn} />
                    )}
                    {!editing && lineBadges?.[l.id] ? lineBadges[l.id] : null}
                    {/* G-08 charge: not a product, not checked against the order (T4, neutral). */}
                    {!editing && l.charge ? (
                      <p className="mt-1 text-xs text-muted" data-testid="invoice-line-charge">
                        {l.charge.auto
                          ? t('correction.chargeAuto')
                          : l.charge.byName
                            ? t('correction.chargeBy', { name: l.charge.byName })
                            : t('correction.charge')}
                        {canEdit && invoice.supplierId ? (
                          <>
                            {' '}
                            <Button
                              size="sm"
                              variant="ghost"
                              loading={unCharge.isPending}
                              data-testid="invoice-line-uncharge"
                              onClick={() =>
                                unCharge.mutate({
                                  supplierId: invoice.supplierId!,
                                  ...(l.supplierSku ? { supplierSku: l.supplierSku } : {}),
                                  rawName: l.rawDescription,
                                  undo: { invoiceLineIds: [l.id] },
                                })
                              }
                            >
                              {t('correction.notCharge')}
                            </Button>
                          </>
                        ) : null}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-muted">
                    {editing ? (
                      <QuantityInput aria-label={t('correction.colQty')} value={ld.qtyBilled} onValueChange={(v) => setLd({ ...ld, qtyBilled: v })} />
                    ) : (
                      <bdi>{formatNumber(Number(l.qtyBilled), locale, { maximumFractionDigits: 3 })}</bdi>
                    )}
                  </td>
                  <td className="px-4 py-3 text-muted">
                    {editing ? <Input aria-label={t('correction.colUnit')} value={ld.unit} onChange={(e) => setLd({ ...ld, unit: e.target.value })} /> : unit(l.unit)}
                  </td>
                  {/* A unit price keeps 4 decimals (NUMERIC(12,4)): never rounded to the agora here. */}
                  <td className="px-4 py-3 text-right tabular-nums text-ink">
                    {editing ? (
                      <QuantityInput aria-label={t('correction.colUnitPrice')} maxDecimals={4} value={ld.unitPriceBilled} onValueChange={(v) => setLd({ ...ld, unitPriceBilled: v })} />
                    ) : (
                      <bdi>{money(Number(l.unitPriceBilled))}</bdi>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums text-ink">
                    {editing ? (
                      <MoneyInput aria-label={t('correction.colLineTotal')} value={ld.lineTotal} onValueChange={(v) => setLd({ ...ld, lineTotal: v })} />
                    ) : (
                      <bdi>{money(Number(l.lineTotal))}</bdi>
                    )}
                  </td>
                  {canEdit && (
                    <td className="px-4 py-3">
                      {editing ? (
                        <div className="flex items-center gap-1">
                          <Button size="sm" variant="primary" loading={updateLine.isPending} disabled={!ld.rawDescription.trim()} onClick={() => saveLine(l)}>
                            {t('correction.save')}
                          </Button>
                          <Button size="sm" variant="ghost" aria-label={t('correction.cancel')} onClick={() => setEditingLine(null)}>
                            <X className="h-4 w-4" />
                          </Button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1">
                          {/* No dead pencil: hidden while the server would refuse it (getInvoice.lineEditLock). */}
                          {!invoice.lineEditLock && (
                            <Button size="sm" variant="ghost" title={t('correction.edit')} aria-label={t('correction.edit')} data-testid="edit-invoice-line" onClick={() => startLine(l)}>
                              <Pencil className="h-4 w-4" />
                            </Button>
                          )}
                          {linesEditable && invoice.deletableLineIds.includes(l.id) && (
                            <Button
                              size="sm"
                              variant="ghost"
                              data-testid="delete-invoice-line"
                              title={t('correction.deleteLine')}
                              aria-label={t('correction.deleteLine')}
                              loading={deleteLine.isPending && deleteLine.variables?.lineId === l.id}
                              onClick={() => {
                                if (window.confirm(t('correction.deleteLineConfirm'))) deleteLine.mutate({ lineId: l.id });
                              }}
                            >
                              <Trash2 className="h-4 w-4 text-danger" />
                            </Button>
                          )}
                        </div>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
            {invoice.lines.length === 0 && (
              <tr>
                <td colSpan={canEdit ? 6 : 5} className="px-4 py-6 text-center text-subtle">
                  {linesEditable ? t('correction.noLinesAddBelow') : t('correction.noLines')}
                  {missingLines ? <span data-testid="invoice-who-completes"> {t(`correction.readOnly.${missingLines.text}`)}</span> : null}
                </td>
              </tr>
            )}
            {linesEditable && (
              <tr data-testid="add-invoice-line-row" className="bg-surface-2/40">
                <td className="px-4 py-3">
                  {/* The receipt's ordered lines first: picking one links the hand
                      line to its order line (product / SKU), so a price
                      difference reads as a price gap, never "not ordered". */}
                  {orderLines.length > 0 && (
                    <select
                      aria-label={t('correction.pickOrderLine')}
                      data-testid="pick-order-line"
                      className="mb-2 w-full rounded-lg border border-line bg-surface px-2 py-2 text-sm text-ink"
                      value={nl.poLineId}
                      onChange={(e) => {
                        const ol = orderLines.find((o) => o.id === e.target.value);
                        setNl(
                          ol
                            ? { ...nl, poLineId: ol.id, rawDescription: ol.rawDescription || ol.name, unit: ol.unit }
                            : { ...nl, poLineId: '' },
                        );
                      }}
                    >
                      <option value="">{t('correction.notOrderedLine')}</option>
                      {orderLines.map((ol) => (
                        // One hand line per order line: an order line already billed by
                        // hand is shown, not offered (update that line's quantity).
                        <option key={ol.id} value={ol.id} disabled={ol.billed}>
                          {t('correction.orderLineOption', {
                            name: ol.name,
                            qty: formatNumber(Number(ol.qtyOrdered), locale, { maximumFractionDigits: 3 }),
                            unit: unit(ol.unit),
                            price: ol.unitPriceExpected != null ? money(Number(ol.unitPriceExpected)) : '—',
                          })}
                          {ol.billed ? ` · ${t('correction.orderLineBilled')}` : ''}
                        </option>
                      ))}
                    </select>
                  )}
                  <Input
                    aria-label={t('correction.colDescription')}
                    placeholder={t('correction.newLineDescription')}
                    value={nl.rawDescription}
                    maxLength={400}
                    onChange={(e) => setNl({ ...nl, rawDescription: e.target.value })}
                  />
                </td>
                <td className="px-4 py-3">
                  <QuantityInput aria-label={t('correction.colQty')} value={nl.qtyBilled} onValueChange={(v) => setNl({ ...nl, qtyBilled: v })} />
                </td>
                <td className="px-4 py-3">
                  <Input aria-label={t('correction.colUnit')} placeholder={t('correction.newLineUnit')} value={nl.unit} maxLength={32} className="min-w-20" onChange={(e) => setNl({ ...nl, unit: e.target.value })} />
                </td>
                <td className="px-4 py-3">
                  <QuantityInput aria-label={t('correction.colUnitPrice')} maxDecimals={4} value={nl.unitPriceBilled} onValueChange={(v) => setNl({ ...nl, unitPriceBilled: v })} />
                </td>
                {/* The line total is computed on the server (qty × price, to the agora). */}
                <td className="px-4 py-3 text-xs text-subtle">{t('correction.newLineTotalAuto')}</td>
                <td className="px-4 py-3">
                  <Button
                    size="sm"
                    variant="primary"
                    data-testid="add-invoice-line"
                    loading={addLine.isPending}
                    disabled={!newLineReady}
                    onClick={saveNewLine}
                  >
                    <Plus className="h-4 w-4" /> {t('correction.addLine')}
                  </Button>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
      )}

    </div>
  );
}
