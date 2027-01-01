import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { translateUnit } from '@restomatch/translate/units';
import { CheckCircle2, Clock, FileWarning } from 'lucide-react';
import { Card, SectionHeader, cn, displayName } from '@/lib/components';
import { formatNumber } from '@/lib/i18n/format';
import { supplierConfirm } from '@/lib/i18n/messages/supplierConfirm';
import { getLocale, getT } from '@/lib/i18n/server';
import { formatIls } from '@/lib/money';
import { dateTimeDot } from '../date-text';
import { ChangesHandled } from './changes-handled';
import { SupplierLinkButton } from './supplier-link-button';

export type SupplierResponses = inferRouterOutputs<AppRouter>['supplierConfirm']['responses'];
type Answer = NonNullable<SupplierResponses['response']>;

const CONFIRMABLE = ['sent', 'confirmed', 'partial'];

/**
 * The supplier's answer, right under the order's title (UNSLOP-05): what changed, one
 * sentence per line ("5 ק״ג פלפל אדום במקום 9"), and the note. The PO is never changed.
 * While the order is open its changes can be marked as handled.
 */
export async function SupplierAnswer({
  answer,
  poId,
  open,
  canEdit,
  handled,
}: {
  answer: Answer;
  poId: string;
  /** Sent and not received yet: the changes still count in "needs action" until handled. */
  open: boolean;
  canEdit: boolean;
  handled: { at: Date; by: string | null } | null;
}) {
  const [t, locale] = await Promise.all([getT(supplierConfirm), getLocale()]);
  const changed = answer.status !== 'confirmed';
  const n = answer.lines.length;
  const title = !changed
    ? t('card.confirmed')
    : n === 0
      ? t(answer.note ? 'card.changedNote' : 'card.changes')
      : n === 1
        ? t('card.changedOne')
        : t('card.changedMany', { count: formatNumber(n, locale) });
  const money = (v: number) => formatIls(v, { locale, maximumFractionDigits: 2 });
  const num = (v: number) => formatNumber(v, locale, { maximumFractionDigits: 3 });

  function sentence(l: Answer['lines'][number]): string {
    const item = displayName(l.description, l.descriptionEn, locale).primary;
    const unit = (locale === 'he' ? null : translateUnit(l.unit)) ?? l.unit;
    const ordered = num(l.qtyOrdered);
    if (l.qtyAvailable === 0) return t('card.lineOut', { item, ordered, unit });
    const price =
      l.proposedUnitPrice == null
        ? null
        : l.unitPriceAgreed == null
          ? t('card.priceNew', { price: money(l.proposedUnitPrice) })
          : t('card.priceInstead', {
              price: money(l.proposedUnitPrice),
              was: l.agreed ? `${money(l.unitPriceAgreed)} (${t('card.contractTag')})` : money(l.unitPriceAgreed),
            });
    if (l.qtyAvailable == null) return price ? `${item} ${price}` : item;
    const qty = t('card.lineQty', { qty: num(l.qtyAvailable), unit, item, ordered });
    return price ? `${qty}, ${price}` : qty;
  }

  return (
    <Card elevated padding="md" className="mb-6" data-testid="supplier-answer">
      <h2 className="flex items-center gap-2 text-base font-semibold text-ink">
        {changed ? (
          <FileWarning className={cn('h-4 w-4 shrink-0', handled ? 'text-muted' : 'text-warn')} aria-hidden="true" />
        ) : (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        )}
        {title}
      </h2>
      {n > 0 ? (
        <ul className="mt-2 space-y-1 text-sm text-ink">
          {answer.lines.map((l) => (
            <li key={l.poLineId} className="tabular-nums" data-testid="supplier-change">
              {sentence(l)}
            </li>
          ))}
        </ul>
      ) : null}
      {answer.note ? (
        <p className="mt-2 text-sm text-ink">
          <span className="text-muted">{t('card.note')}: </span>
          <bdi className="whitespace-pre-line break-words">{answer.note}</bdi>
        </p>
      ) : null}
      {changed ? <p className="mt-2 text-xs text-subtle">{t('card.poUnchanged')}</p> : null}
      {changed && (handled || (open && canEdit)) ? (
        <ChangesHandled poId={poId} handled={handled} canChange={open && canEdit} />
      ) : null}
    </Card>
  );
}

/**
 * Wave-1 `supplierConfirm` card at the end of the order page while the supplier has not
 * answered: create / share the supplier link. After an answer there is nothing to send.
 */
export async function SupplierConfirmCard({
  poId,
  status,
  canEdit,
  restaurantName,
  latestLink,
}: {
  poId: string;
  status: string;
  canEdit: boolean;
  restaurantName: string;
  latestLink: SupplierResponses['latestLink'];
}) {
  const [t, locale] = await Promise.all([getT(supplierConfirm), getLocale()]);
  return (
    <Card elevated padding="md" className="mt-6" data-testid="supplier-confirm-card">
      <SectionHeader level={2} title={t('card.title')} subtitle={t('card.subtitle')} />
      <div className="mt-2 space-y-3">
        {CONFIRMABLE.includes(status) ? (
          <>
            <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
              <Clock className="h-4 w-4" aria-hidden="true" />
              {t('card.waiting')}
              {latestLink ? (
                <span className="text-xs text-subtle">
                  {t('card.lastLink', { date: dateTimeDot(latestLink.createdAt, locale) })}
                </span>
              ) : null}
            </p>
            {canEdit ? <SupplierLinkButton poId={poId} restaurantName={restaurantName} /> : null}
          </>
        ) : (
          <p className="text-sm text-muted">{t('card.notSent')}</p>
        )}
      </div>
    </Card>
  );
}
