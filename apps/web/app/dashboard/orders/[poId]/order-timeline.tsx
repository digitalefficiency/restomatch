'use client';

import { useLocale, useT } from '@/lib/i18n/client';
import { orders as ordersNs } from '@/lib/i18n/messages/orders';
import { dateTimeDot } from '../date-text';
import { useSendStatus, type SendStatusData } from '../send-status';
import { dayKey } from '../w2-logic';

/**
 * The order's one line of times (W2-06 §5.5, UNSLOP-05), under the title:
 * "נשלחה 30.12.2026 · 10:00   הספק ענה 31.12.2026 · 11:41". It reads the same send state
 * as the badge and the list, so an order nobody sent says "נרשמה", never "נשלחה".
 * "נוצרה" shows for a draft, or when the order was created on another day.
 */
export function OrderTimeline({
  poId,
  draft,
  createdAt,
  placedAt,
  initialSend,
  answeredAt,
}: {
  poId: string;
  draft: boolean;
  createdAt: Date | string;
  placedAt: Date | string | null;
  initialSend?: SendStatusData;
  /** When the supplier answered (null: no answer, or the feature is off). */
  answeredAt: Date | string | null;
}) {
  const t = useT(ordersNs);
  const locale = useLocale();
  const send = useSendStatus(poId, { enabled: !!placedAt, initial: initialSend });
  const at = (d: Date | string) => (
    <time dateTime={new Date(d).toISOString()} className="tabular-nums">
      {dateTimeDot(d, locale)}
    </time>
  );
  return (
    <span className="flex flex-wrap gap-x-6 gap-y-1" data-testid="order-timeline">
      {draft ? <span>{t('detail.subtitle')}</span> : null}
      {!placedAt || dayKey(createdAt) !== dayKey(placedAt) ? (
        <span>
          {t('detail.created')} {at(createdAt)}
        </span>
      ) : null}
      {placedAt ? (
        <span>
          {/* Pilot (S16 step 4): "sent" only when the message went out; else "recorded". */}
          <span data-testid="placed-label">{send.data?.state === 'sent' ? t('detail.sentAt') : t('detail.recordedAt')}</span>{' '}
          {at(send.data?.sentAt ?? placedAt)}
        </span>
      ) : null}
      {answeredAt ? (
        <span>
          {t('w2.answeredAt')} {at(answeredAt)}
        </span>
      ) : null}
    </span>
  );
}
