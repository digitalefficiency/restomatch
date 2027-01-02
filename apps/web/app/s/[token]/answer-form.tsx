'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { Button, Card, cn } from '@/lib/components';
import { UnitText } from '@/lib/components/UnitText';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { supplierConfirm } from '@/lib/i18n/messages/supplierConfirm';
import { Money } from '@/lib/components/money';
import { DiffList } from './Diff';
import { buildAnswer, mergeAfterOrderChange, orderChangedKey, type Answer, type AnswerLimits, type DiffItem, type PortalLine } from './logic';
import { rememberAttempt } from './attempt';

export type { PortalLine } from './logic';

type Phase =
  | { kind: 'edit' }
  | { kind: 'sending'; what: 'answer' | 'asIs' }
  | { kind: 'done'; status: 'confirmed' | 'changes'; diff: DiffItem[]; note: string | null }
  | { kind: 'error'; key: ErrorKey; count?: number; removed?: number; refilled?: number };
type ErrorKey =
  | 'notFound'
  | 'expired'
  | 'closed'
  | 'rateLimited'
  | 'incomplete'
  | 'intentMismatch'
  | 'orderChanged'
  | 'orderChangedOne'
  | 'orderChangedNeutral'
  | 'orderChangedRemovedOne'
  | 'orderChangedRemoved'
  | 'orderChangedBoth'
  | 'tooLarge'
  | 'generic';

const inputClass =
  'mt-1 block min-h-12 w-full rounded-lg border bg-surface px-3 py-2.5 text-base text-ink tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-primary';

/** ₪ for a line or a total: `<Money context="line">` (2 dp; in Hebrew the ₪ sits left of the digits). */
function Ils({ agorot, locale }: { agorot: number; locale: 'he' | 'en' }) {
  return <Money agorot={agorot} context="line" locale={locale} />;
}

/**
 * The supplier's answer (auth-02, auth-16, auth-28): per line the quantity they
 * will deliver ("אין במלאי" in one tap) and their unit price, both prefilled
 * with the order. ONE adaptive, sticky primary:
 *  - nothing changed → "אישור ההזמנה כפי שהיא";
 *  - something changed → "שליחת התשובה · N שינויים" with the diff above it, and
 *    "as ordered" demoted to a text button that first asks to discard the edits.
 * A marked change can therefore never be dropped by the natural tap.
 */
export function SupplierAnswerForm({
  token,
  poNumber,
  lines,
  linesVersion,
  limits,
}: {
  token: string;
  poNumber: string;
  lines: PortalLine[];
  linesVersion: string;
  limits: AnswerLimits;
}) {
  const t = useT(supplierConfirm);
  const locale = useLocale();
  const router = useRouter();
  const [qty, setQty] = useState<Record<string, string>>(() =>
    Object.fromEntries(lines.map((l) => [l.id, String(l.qtyOrdered)])),
  );
  const [price, setPrice] = useState<Record<string, string>>(() =>
    Object.fromEntries(lines.map((l) => [l.id, l.unitPrice == null ? '' : String(l.unitPrice)])),
  );
  const [note, setNote] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'edit' });
  // The order changed under the supplier (409 order_changed → refresh). Keep every
  // value typed on a line that is still the same line — a typed shortage must never
  // fall back to "as ordered" (G-10 review #2.1) — prefill only new or changed
  // lines, mark them, and move focus to the first one.
  const shown = useRef({ version: linesVersion, lines });
  const [changedIds, setChangedIds] = useState<ReadonlySet<string>>(() => new Set());
  const qtyRef = useRef(qty);
  const priceRef = useRef(price);
  qtyRef.current = qty;
  priceRef.current = price;
  useEffect(() => {
    if (shown.current.version === linesVersion) return;
    const merged = mergeAfterOrderChange(shown.current.lines, lines, qtyRef.current, priceRef.current);
    shown.current = { version: linesVersion, lines };
    setQty(merged.qtyText);
    setPrice(merged.priceText);
    setChangedIds(new Set(merged.changedIds));
    const n = merged.changedIds.length;
    setPhase({
      kind: 'error',
      key: orderChangedKey(n, merged.removed),
      count: n,
      removed: merged.removed,
      refilled: merged.refilled,
    });
    const first = merged.changedIds[0];
    if (first) requestAnimationFrame(() => document.getElementById(`qty-${first}`)?.focus());
  }, [linesVersion, lines]);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const asIsRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  // Closing the discard question returns focus to the button that opened it.
  useEffect(() => {
    if (wasConfirming.current && !confirmDiscard) asIsRef.current?.focus();
    wasConfirming.current = confirmDiscard;
  }, [confirmDiscard]);
  const [showInvalid, setShowInvalid] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  // ONE answer model (G-10): the primary, its count, "as ordered" and the discard confirm.
  const built = useMemo(
    () => buildAnswer({ lines, linesVersion, limits, qtyText: qty, priceText: price, note }),
    [lines, linesVersion, limits, qty, price, note],
  );
  const { answer, diff, count: changeCount, discardCount: lineChangeCount } = built;
  const { rows, invalid } = answer;
  const hasChanges = changeCount > 0;

  async function send(what: 'answer' | 'asIs') {
    setConfirmDiscard(false);
    setPhase({ kind: 'sending', what });
    const body = what === 'asIs' ? built.asOrderedBody : built.body;
    try {
      const res = await fetch(`/api/supplier-confirm/${encodeURIComponent(token)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; status?: 'confirmed' | 'changes'; error?: string };
      if (res.ok && data.ok && data.status) {
        return setPhase({
          kind: 'done',
          status: data.status,
          diff: what === 'asIs' ? [] : diff,
          note: body.note,
        });
      }
      // The order changed after this form was opened: nothing was saved. Reload
      // the order; the effect above keeps what was typed and marks what changed.
      if (res.status === 409 && data.error === 'order_changed') {
        // Say so at once (a failed refresh still leaves feedback); the effect
        // above refines the message once the new lines arrive.
        setPhase({ kind: 'error', key: 'orderChangedNeutral' });
        router.refresh();
        return;
      }
      // The order was cancelled or closed meanwhile: say so, then reload the page
      // (which shows the same "closed" message instead of the form).
      if (res.status === 410 && data.error === 'order_closed') {
        setPhase({ kind: 'error', key: 'closed' });
        router.refresh();
        return;
      }
      if (res.status === 409) {
        // auth-03: someone already answered this order. Never a false success —
        // reload the page, which shows the RECORDED answer, its date, and that
        // these changes were not saved.
        // The page then compares the recorded answer with this attempt: a
        // retried submit whose first try did land is the supplier's own answer.
        rememberAttempt(token, body);
        router.refresh();
        return;
      }
      // A 422 is always an inline error on the form — never the done card.
      const key: ErrorKey =
        res.status === 422
          ? data.error === 'incomplete_answer'
            ? 'incomplete'
            : data.error === 'intent_mismatch'
              ? 'intentMismatch'
              : 'generic'
          : res.status === 413
            ? 'tooLarge'
            : res.status === 404 ? 'notFound' : res.status === 410 ? 'expired' : res.status === 429 ? 'rateLimited' : 'generic';
      setPhase({ kind: 'error', key });
    } catch {
      setPhase({ kind: 'error', key: 'generic' });
    }
  }

  if (phase.kind === 'done') {
    return (
      <Card elevated padding="md" className="mt-6" role="status" data-testid="portal-done">
        <p className="flex items-center gap-2 text-lg font-bold text-ink">
          <CheckCircle2 className="h-5 w-5 text-primary" aria-hidden="true" />
          {t('portal.doneTitle')}
        </p>
        {phase.diff.length === 0 && !phase.note ? (
          <p className="mt-2 text-base text-ink">{t('portal.doneConfirmedOrder', { number: poNumber })}</p>
        ) : (
          <>
            <p className="mt-2 text-base text-ink">{t('portal.doneChangesOrder', { number: poNumber })}</p>
            <DiffList items={phase.diff} note={phase.note} className="mt-2 space-y-1 text-sm text-ink" />
            <p className="mt-3 text-sm text-muted">{t('portal.doneChanges')}</p>
          </>
        )}
      </Card>
    );
  }

  const busy = phase.kind === 'sending';
  const primaryLabel = !hasChanges
    ? t('portal.confirmAll')
    : changeCount === 1
      ? t('portal.sendAnswerOne')
      : t('portal.sendAnswerMany', { count: formatNumber(changeCount, locale) });

  function onPrimary() {
    const action = built.primary;
    if (action === 'invalid') {
      // An invalid field blocks the send — never a fallback to "as is", never a
      // silently disabled button: say why and go to the first bad field.
      setShowInvalid(true);
      formRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    void send(action === 'as_ordered' ? 'asIs' : 'answer');
  }

  return (
    <form
      ref={formRef}
      className="mt-6 space-y-3 pb-64"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onPrimary();
      }}
    >
      <OrderTotals answer={answer} locale={locale} />

      <ul className="space-y-3">
        {rows.map(({ line: l, qtyBad, priceBad, shortage, out, priceChanged, orderAgorot, answerAgorot, changed }) => {
          const qtyId = `qty-${l.id}`;
          const priceId = `price-${l.id}`;
          return (
            <li key={l.id} data-order-changed={changedIds.has(l.id) || undefined}>
              <Card padding="sm" className={cn((shortage || priceChanged || changedIds.has(l.id)) && 'border-warn')}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-base font-semibold text-ink">{l.name}</p>
                    {l.sku ? <p className="text-sm text-muted">{t('portal.sku', { sku: l.sku })}</p> : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap justify-end gap-1">
                    {changedIds.has(l.id) ? (
                      <span className="rounded-full border border-warn px-2 py-0.5 text-sm font-semibold text-ink">{t('portal.lineUpdated')}</span>
                    ) : null}
                    {shortage && !out ? (
                      <span className="rounded-full border border-warn px-2 py-0.5 text-sm font-semibold text-ink">{t('portal.shortage')}</span>
                    ) : null}
                    {priceChanged ? (
                      <span className="rounded-full border border-warn px-2 py-0.5 text-sm font-semibold text-ink">{t('portal.priceChange')}</span>
                    ) : null}
                  </div>
                </div>
                <p className="mt-1 text-sm text-ink">
                  {t('portal.ordered')}: <bdi className="tabular-nums">{formatNumber(l.qtyOrdered, locale)}</bdi>{' '}
                  <UnitText unit={l.unit} />
                  {l.unitPrice != null ? (
                    <>
                      {' · '}
                      {t(l.agreed ? 'portal.agreedPrice' : 'portal.orderPrice')}:{' '}
                      <Money value={l.unitPrice} context="line" locale={locale} />
                    </>
                  ) : null}
                </p>
                {orderAgorot !== null ? (
                  <p className="mt-0.5 text-sm text-muted" data-testid="line-total">
                    {t('portal.lineTotal')}: <Ils agorot={orderAgorot} locale={locale} />
                    {changed && answerAgorot !== null && answerAgorot !== orderAgorot ? (
                      <>
                        {' · '}
                        {t('portal.answerLineTotal')}: <Ils agorot={answerAgorot} locale={locale} />
                      </>
                    ) : null}
                  </p>
                ) : null}

                <div className="mt-3">
                  <button
                    type="button"
                    aria-pressed={out}
                    onClick={() => setQty((s) => ({ ...s, [l.id]: out ? String(l.qtyOrdered) : '0' }))}
                    className={cn(
                      'inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                      out ? 'border-warn bg-warn text-on-primary' : 'border-line-strong bg-surface text-ink',
                    )}
                  >
                    {t('portal.outOfStock')}
                  </button>
                </div>

                {/* Label, field and error share their rows, so a label of two lines does not push its field down. */}
                <div className="mt-3 grid grid-cols-2 gap-x-3">
                  <div className="row-span-3 grid grid-rows-subgrid">
                    <label htmlFor={qtyId} className="block self-end text-sm font-medium text-ink">
                      {t('portal.available')}
                    </label>
                    <input
                      id={qtyId}
                      inputMode="decimal"
                      dir="ltr"
                      autoComplete="off"
                      value={qty[l.id] ?? ''}
                      onChange={(e) => setQty((s) => ({ ...s, [l.id]: e.target.value }))}
                      aria-invalid={qtyBad || undefined}
                      aria-describedby={qtyBad ? `${qtyId}-error` : undefined}
                      className={cn(inputClass, qtyBad ? 'border-danger' : 'border-line-strong')}
                    />
                    {qtyBad ? (
                      <span id={`${qtyId}-error`} className="mt-1 block text-sm text-danger">
                        {t('portal.invalidQty')}
                      </span>
                    ) : null}
                  </div>
                  <div className="row-span-3 grid grid-rows-subgrid">
                    <label htmlFor={priceId} className="block self-end text-sm font-medium text-ink">
                      {t('portal.yourPrice')}{' '}
                      <span className="font-normal text-muted">
                        ({t('portal.perUnit')} <UnitText unit={l.unit} /> · {t('portal.beforeVat')})
                      </span>
                    </label>
                    <input
                      id={priceId}
                      inputMode="decimal"
                      dir="ltr"
                      autoComplete="off"
                      value={price[l.id] ?? ''}
                      onChange={(e) => setPrice((s) => ({ ...s, [l.id]: e.target.value }))}
                      aria-invalid={priceBad || undefined}
                      aria-describedby={priceBad ? `${priceId}-error` : undefined}
                      className={cn(inputClass, priceBad ? 'border-danger' : 'border-line-strong')}
                    />
                    {priceBad ? (
                      <span id={`${priceId}-error`} className="mt-1 block text-sm text-danger">
                        {t('portal.invalidPrice')}
                      </span>
                    ) : null}
                  </div>
                </div>
              </Card>
            </li>
          );
        })}
      </ul>

      <div>
        <label htmlFor="portal-note" className="block text-sm font-medium text-ink">
          {t('portal.note')}
        </label>
        <textarea
          id="portal-note"
          value={note}
          maxLength={1000}
          rows={2}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t('portal.notePlaceholder')}
          className="mt-1 block w-full rounded-lg border border-line-strong bg-surface px-3 py-2 text-base text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        />
      </div>

      {/* The sticky action bar — above the cookie bar and the home indicator. */}
      <div
        className="fixed inset-x-0 z-30 border-t border-line bg-surface/95 shadow-card backdrop-blur"
        style={{ bottom: 'var(--consent-h, 0px)' }}
        data-testid="portal-actions"
      >
        <div className="mx-auto w-full max-w-xl px-4 pb-[max(env(safe-area-inset-bottom),0.75rem)] pt-3">
          <div aria-live="polite" className="mb-2">
            {diff.length > 0 || note.trim() ? (
              <div className="rounded-lg border border-warn bg-surface px-3 py-2" data-testid="portal-diff">
                <DiffList items={diff} note={note.trim() || null} limit={3} className="space-y-0.5 text-sm text-ink" />
              </div>
            ) : !hasChanges ? (
              <p className="text-sm text-muted">{t('portal.noChanges')}</p>
            ) : null}
            {showInvalid && invalid ? (
              <p role="alert" className="mt-1 text-sm font-medium text-danger">
                {t('portal.fixFields')}
              </p>
            ) : null}
            {phase.kind === 'error' ? (
              <p role="alert" className="mt-1 text-sm font-medium text-danger">
                {t(`portal.errors.${phase.key}`, {
                  count: formatNumber(phase.count ?? 0, locale),
                  removed: formatNumber(phase.removed ?? 0, locale),
                })}
                {phase.refilled ? ` ${t('portal.errors.orderRefilled')}` : null}
              </p>
            ) : null}
          </div>

          {confirmDiscard ? (
            <div role="alertdialog" aria-labelledby="discard-q" className="space-y-2">
              <p id="discard-q" className="text-base font-semibold text-ink">
                {lineChangeCount === 1
                  ? t('portal.discardOne')
                  : t('portal.discardMany', { count: formatNumber(lineChangeCount, locale) })}
              </p>
              <div className="grid grid-cols-2 gap-2">
                <Button type="button" variant="secondary" className="min-h-12" onClick={() => setConfirmDiscard(false)} autoFocus>
                  {t('portal.discardNo')}
                </Button>
                <Button type="button" variant="danger" className="min-h-12" onClick={() => void send('asIs')}>
                  {t('portal.discardYes')}
                </Button>
              </div>
            </div>
          ) : (
            <>
              <Button
                type="submit"
                data-keep-clear
                data-primary
                className="min-h-14 w-full text-base"
                disabled={busy}
                loading={busy}
              >
                {busy ? t('portal.sending') : primaryLabel}
              </Button>
              {lineChangeCount > 0 ? (
                <button
                  type="button"
                  disabled={busy}
                  ref={asIsRef}
                  onClick={() => setConfirmDiscard(true)}
                  className="mt-1 inline-flex min-h-11 w-full items-center justify-center text-sm font-semibold text-primary hover:underline disabled:opacity-50"
                >
                  {t('portal.asIsText')}
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>
    </form>
  );
}

function OrderTotals({ answer, locale }: { answer: Answer; locale: 'he' | 'en' }) {
  const t = useT(supplierConfirm);
  const { orderTotalAgorot, answerTotalAgorot, unpriced, rows, changeCount, invalid } = answer;
  if (rows.length === unpriced) return null;
  return (
    <div className="rounded-xl border border-line-strong bg-surface px-3 py-3" data-testid="order-total">
      <p className="flex items-baseline justify-between gap-3 text-base font-semibold text-ink">
        <span>
          {t('portal.orderTotal')} <span className="text-sm font-normal text-muted">({t('portal.beforeVat')})</span>
        </span>
        <Ils agorot={orderTotalAgorot} locale={locale} />
      </p>
      {changeCount > 0 && !invalid && answerTotalAgorot !== orderTotalAgorot ? (
        <p className="mt-1 flex items-baseline justify-between gap-3 text-sm text-ink">
          <span>{t('portal.answerOrderTotal')}</span>
          <Ils agorot={answerTotalAgorot} locale={locale} />
        </p>
      ) : null}
      {unpriced > 0 ? (
        <p className="mt-1 text-sm text-muted">
          {unpriced === 1 ? t('portal.unpricedOne') : t('portal.unpricedMany', { count: formatNumber(unpriced, locale) })}
        </p>
      ) : null}
    </div>
  );
}
