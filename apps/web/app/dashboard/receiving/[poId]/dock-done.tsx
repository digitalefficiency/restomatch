'use client';

import { useState } from 'react';
import { ArrowLeft, Check, ExternalLink } from 'lucide-react';
import { Button } from '@/lib/components';
import type { ReconciliationResult } from '@/app/showcase/receiver/_mock';
import type { CapturedImage } from '@/app/showcase/receiver/_state';
import { ActionBar } from '@/app/showcase/receiver/_steps/ActionBar';
import { useDir, useLocale, useT } from '@/lib/i18n/client';
import { formatDate, formatNumber } from '@/lib/i18n/format';
import { receiving } from '@/lib/i18n/messages/receiving';
import { receivingDelivery } from '@/lib/i18n/messages/receiving/delivery';
import type { DockGap } from './_dock';
import { PHONE_CTA } from './_phone';
import { GapList, type DocState } from './dock-close-sheet';

/** Where the photographed paper stands, once it is asked: still being read, read, or its reading failed. */
export type PaperState = 'reading' | 'read' | 'unread';

/**
 * The end screen (SPEC §10.3): closed — or closed on the phone and sent when the
 * connection returns. Something is missing and the driver is still at the door: the
 * slip for the driver comes first. Then the items and the gaps, what was marked as
 * ordered without a count, where the document stands, where the data is, and a button
 * to the next delivery (the one filled button only where no slip leads). A calm
 * summary: no celebration motion, no internal ids, no client-side ₪ (the dock slip
 * carries the engine's amounts, for the roles that see money).
 */
export function DockDone({
  supplierName,
  result,
  confirmedAt,
  capturedImage,
  invoiceHref,
  invoiceNumber,
  amount,
  receivedBy,
  bulkCount = 0,
  gaps,
  doc,
  countFirst = false,
  paper = countFirst ? 'reading' : 'read',
  onRetake,
  retakeAsked = false,
  retakeRefused = false,
  otherFindings = false,
  waitsFor,
  closeQueued,
  resetLabel,
  onReset,
  listLabel,
  onList,
  slip,
  slipNeeded = false,
}: {
  supplierName: string;
  result: ReconciliationResult | null;
  confirmedAt: string | null;
  /** Money roles only: the photographed page (the receiver and the chef get no link to it). */
  capturedImage: CapturedImage | null;
  /** Money roles only: the invoice page. */
  invoiceHref: string | null;
  invoiceNumber: string | null;
  /** Money roles only: "set after the check" — never a client estimate. */
  amount: React.ReactNode;
  receivedBy: string | null;
  bulkCount?: number;
  gaps: DockGap[];
  doc: DocState;
  /** The document came after the count (flag `dockCountFirst`): it is read in the background. */
  countFirst?: boolean;
  /** What is known of the reading of the photo by now. */
  paper?: PaperState;
  /** Take the photo again. Given only while that works: this person received the delivery, and nothing stands on the photo yet. */
  onRetake?: () => void;
  /** It was pressed: who comes back from the photo comes back to this line, not to the top. */
  retakeAsked?: boolean;
  /** The second photo was not accepted: the first one stays. */
  retakeRefused?: boolean;
  /**
   * Something beyond the count is still open for this receipt (the invoice's lines, the dock slip,
   * a price for the desk): a clean count is then not called "all as ordered".
   */
  otherFindings?: boolean;
  /** Goods without an order: the clean count waits for an answer, and is never called "as ordered". */
  waitsFor?: string;
  /** Closed on this phone with no signal: the close waits in the outbox and goes by itself. */
  closeQueued: boolean;
  resetLabel: string;
  onReset: () => void;
  /** A second way out, to the deliveries list, when the first button goes to the next delivery. */
  listLabel?: string;
  onList?: () => void;
  /**
   * The slip for the driver. It is given the summary to stand above it, or null: then it stands below,
   * because the count left nothing open and only the server may still find something.
   */
  slip?: (summary: React.ReactNode) => React.ReactNode;
  /** The count itself leaves something for the slip to say. */
  slipNeeded?: boolean;
}) {
  const t = useT(receiving);
  const td = useT(receivingDelivery);
  const locale = useLocale();
  const dir = useDir();
  const time = confirmedAt ? formatDate(confirmedAt, locale, { hour: '2-digit', minute: '2-digit' }) : '';
  const lines = result?.lines.length ?? 0;
  const items = td('delivery.dock.items', { count: lines, n: formatNumber(lines, locale) });
  const n = gaps.length;
  const scanHref = invoiceHref ?? (capturedImage?.scanRouteUrl ? (capturedImage.publicUrl ?? capturedImage.scanRouteUrl) : null);
  const docText =
    doc === 'none'
      ? td('delivery.dock.done.docNone')
      : doc === 'queued' || (closeQueued && countFirst)
        ? td('delivery.dock.done.docLater')
        : paper === 'reading'
          ? td('delivery.dock.done.docReading')
          : paper === 'unread'
            ? td('delivery.dock.done.docUnread')
            : td('delivery.dock.done.docDone');
  // Decided as the screen opens, from the count alone: what the server adds later moves nothing that is on it.
  const [leads] = useState(slipNeeded);

  const summary = (
    <>
      <dl className="mb-4 divide-y divide-line rounded-card border border-line bg-surface text-body">
        <Row term={td('delivery.dock.done.supplier')}>
          {/* Isolated: a Latin name ending in "." stays whole beside the Hebrew (copy-rtl-13). */}
          <bdi>{supplierName}</bdi>
          {time ? <span className="text-muted"> · {td('delivery.dock.done.at', { time })}</span> : null}
        </Row>
        {n > 0 ? (
          <Row term={td('delivery.dock.done.gaps', { count: n })}>
            <GapList gaps={gaps} />
          </Row>
        ) : null}
        {bulkCount > 0 ? (
          <Row term={td('delivery.dock.done.notCounted')} testId="confirmed-bulk-note">
            {td('delivery.dock.done.bulk', { count: bulkCount, n: formatNumber(bulkCount, locale) })}
          </Row>
        ) : null}
        {/* A close found waiting on this phone at reopen: what it carries is not on screen, so no claim. */}
        {result ? (
          <Row term={td('delivery.dock.done.doc')} testId="confirmed-doc" left={retakeAsked}>
            {/* With a photo the row keeps the height of a link, so that one that goes moves nothing. */}
            <span className={`flex flex-wrap items-center justify-between gap-2 ${doc === 'none' ? '' : 'min-h-11'}`}>
              <span>
                {docText}
                {invoiceNumber ? (
                  <>
                    {' · '}
                    <bdi className="font-semibold text-ink">{invoiceNumber}</bdi>
                  </>
                ) : null}
              </span>
              {onRetake ? (
                <button
                  type="button"
                  onClick={onRetake}
                  className="inline-flex min-h-11 shrink-0 items-center font-semibold text-primary underline underline-offset-4"
                  data-testid="confirmed-retake"
                >
                  {t('steps.scan.retake')}
                </button>
              ) : null}
              {scanHref ? (
                <a
                  href={scanHref}
                  {...(invoiceHref ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
                  className="inline-flex min-h-12 shrink-0 items-center gap-1.5 rounded-control border border-line px-3 font-semibold text-primary"
                  data-testid="confirmed-invoice-link"
                >
                  {invoiceHref ? td('delivery.confirmed.viewInvoice') : t('steps.confirmed.viewScan')}
                  {invoiceHref ? null : <ExternalLink className="h-4 w-4" aria-hidden="true" />}
                </a>
              ) : null}
            </span>
            {retakeRefused ? (
              <span role="status" className="block text-body-sm text-muted" data-testid="confirmed-retake-refused">
                {td('delivery.dock.done.retakeRefused')}
              </span>
            ) : null}
          </Row>
        ) : null}
        {closeQueued ? (
          <Row term={td('delivery.dock.done.sending')}>
            <span role="status" data-testid="close-queued">
              {td('delivery.dock.done.sendingAuto')}
            </span>
          </Row>
        ) : (
          <Row term={td('delivery.dock.done.saving')}>{td('delivery.dock.done.saved')}</Row>
        )}
        {receivedBy ? (
          <Row term={td('delivery.dock.done.receiver')} testId="confirmed-received-by">
            <bdi>{receivedBy}</bdi>
          </Row>
        ) : null}
      </dl>

      {amount ? <p className="mb-4 text-body text-muted">{amount}</p> : null}
    </>
  );

  return (
    <div dir={dir} className="mx-auto w-full max-w-xl py-2" data-testid="receipt-confirmed" data-queued={closeQueued ? 'true' : 'false'}>
      <div className="mb-4 flex items-start gap-3">
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-pill border border-ok-subtle bg-ok-subtle text-ok">
          <Check className="h-7 w-7" strokeWidth={3} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h1 tabIndex={-1} data-step-heading="" className="text-title-lg text-ink outline-none">
            {closeQueued ? td('delivery.dock.done.titleQueued') : t('steps.confirmed.title')}
          </h1>
          {/* A close found waiting on this phone at reopen has no count on screen: no summary to give. */}
          {result ? (
            <p className="text-body text-muted" data-testid="confirmed-summary">
              {waitsFor && !closeQueued
                ? td('delivery.dock.done.sum', { items, rest: waitsFor })
                : n > 0
                ? td('delivery.dock.done.sum', { items, rest: td('delivery.dock.check.gaps', { count: n, n: formatNumber(n, locale) }) })
                : otherFindings || waitsFor
                  ? items
                  : td('delivery.dock.done.sum', { items, rest: td('delivery.dock.done.clean') })}
            </p>
          ) : null}
        </div>
      </div>

      {slip && leads ? (
        slip(summary)
      ) : (
        <>
          {summary}
          {slip?.(null)}
        </>
      )}

      <ActionBar testId="confirmed-actions">
        {/* While the slip leads, its send button is the filled one: first the driver, then the next delivery. */}
        <Button
          size="xl"
          variant={slip && leads ? 'secondary' : 'primary'}
          onClick={onReset}
          className={PHONE_CTA}
          data-testid="confirmed-next"
          iconEnd={<ArrowLeft className="h-5 w-5 ltr:-scale-x-100" aria-hidden="true" />}
        >
          {resetLabel}
        </Button>
        {onList && listLabel ? (
          <Button size="lg" variant="tertiary" onClick={onList} className="min-h-12" data-testid="confirmed-list">
            {listLabel}
          </Button>
        ) : null}
      </ActionBar>
    </div>
  );
}

/** `left`: the line from which the person went away and to which the focus comes back. */
function Row({ term, children, testId, left = false }: { term: string; children: React.ReactNode; testId?: string; left?: boolean }) {
  return (
    <div
      className="flex flex-col gap-0.5 px-4 py-3 outline-none sm:flex-row sm:gap-4"
      data-testid={testId}
      {...(left ? { tabIndex: -1, 'data-step-left': '' } : {})}
    >
      <dt className="shrink-0 text-body-sm font-semibold text-muted sm:w-32 sm:pt-0.5">{term}</dt>
      <dd className="min-w-0 flex-1 text-ink">{children}</dd>
    </div>
  );
}
