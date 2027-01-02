'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, FileWarning, Loader2, MessageCircle, RefreshCw } from 'lucide-react';
import { unitLabelFor } from '@restomatch/translate/units';
import type { ReconciliationLine } from '@/app/showcase/receiver/_mock';
import type { LineMark } from '@/app/showcase/receiver/_state';
import { ItemName } from '@/app/showcase/receiver/_steps/english';
import type { QtyTolerance } from '@/app/showcase/receiver/_steps/qtyEntry';
import { Button, LinkButton } from '@/lib/components';
import { trpc } from '@/lib/trpc/client';
import { formatIls } from '@/lib/money';
import { formatClock, formatDay } from '@/lib/components/money/format';
import { useAppLocale, useDir, useT } from '@/lib/i18n/client';
import type { AppLocale } from '@/lib/i18n/config';
import { formatNumber } from '@/lib/i18n/format';
import { createTranslator } from '@/lib/i18n/translate';
import { receiving } from '@/lib/i18n/messages/receiving';
import { waLink } from '@/lib/messageTemplates';
import { discrepancyLabel } from '../../approvals/vocab';
import { asksForStock, buildSlipLines, issueMessageKey, needsSlip, slipBullet, slipNote, sumIls, type EngineSlipLine, type SlipLine } from './_dockSlip';

/** Stop polling for the engine after this long; the slip still shows quantities. */
const ENGINE_WAIT_MS = 120_000;
const NO_FINDINGS: EngineSlipLine[] = [];

/** What the slip says besides the count, as far as it is known on this phone before the server answers. */
export interface SlipFacts {
  supplierName: string | null;
  supplierNameEn: string | null;
  supplierWhatsapp: string | null;
  /** The order's number as the supplier knows it. */
  poRef: string | null;
  receivedAt: string | null;
  receiverName: string | null;
  invoiceNumber: string | null;
}

type FindingWords = (typeof import('@/lib/i18n/messages/approvals'))['approvals'];

/**
 * The approvals' words for what only the engine found. A large catalog, so it is loaded when there is
 * such a finding (asked for again with each answer, `turn`, until it is here). Everything else the slip
 * says is part of the page: it must be there with no signal.
 */
function useFindingWords(needed: boolean, turn: number | undefined): FindingWords | null {
  const [words, setWords] = useState<FindingWords | null>(null);
  useEffect(() => {
    if (!needed || words) return;
    let here = true;
    import('@/lib/i18n/messages/approvals').then(
      (m) => {
        if (here) setWords(m.approvals);
      },
      () => undefined,
    );
    return () => {
      here = false;
    };
  }, [needed, words, turn]);
  return words;
}

/**
 * Dock dispute slip ("תעודת פערים", flag `dockSlip`): the verdict at the dock,
 * while the driver is still there. Quantities from the receiver's count; ₪ only
 * from the matching engine (same allocation as the claims letters). Copy text or
 * open WhatsApp with it pre-filled — nothing is sent by us. The text is in Hebrew on
 * every screen language, like the order and every letter: the supplier reads it.
 *
 * It is drawn at once from `facts` and the count, so it is there with no signal too. On the closing
 * screen it leads (`children`, the summary, stands under it): up to its send button it says what was
 * counted here, and what the server adds later stands below the summary, so nothing moves under a thumb.
 */
export function DockSlip({
  grId,
  invoiceId,
  lines,
  marks,
  duplicateNumber,
  fallbackSupplierName,
  tolerance,
  showMoney = true,
  facts = null,
  close,
  photoWaits = false,
  onOff,
  children,
}: {
  grId: string;
  invoiceId: string | null;
  lines: ReconciliationLine[];
  marks: Record<string, LineMark>;
  duplicateNumber: string | null;
  fallbackSupplierName: string;
  /** The restaurant's quantity tolerance: inside it, a line came as ordered. */
  tolerance?: QtyTolerance;
  /** Off for the receiver and the chef (owner decision): the slip carries quantities only — no ₪, not in its text either. */
  showMoney?: boolean;
  /** Without them the slip waits for the server's answer. */
  facts?: SlipFacts | null;
  /** The closing screen: the receipt was closed a moment ago, or waits on this phone to be sent. */
  close?: 'sent' | 'queued';
  /** The photo is kept on this phone: its invoice, and with it the amounts, come later. */
  photoWaits?: boolean;
  /** The server says the slip is switched off. */
  onOff?: () => void;
  /** What stands under the slip when it leads the closing screen. */
  children?: React.ReactNode;
}) {
  const t = useT(receiving);
  const appLocale = useAppLocale();
  const dir = useDir();
  const startedAt = useRef(Date.now());
  const [copied, setCopied] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const lead = children !== undefined && children !== null;

  const q = trpc.receiving.dockSlip.useQuery(
    { grId, invoiceId },
    {
      // Always the server's state on mount (W1-04 made the app default 30 s): the
      // review's copy (receipt still open) must not stand in for the slip on the
      // Confirmed screen — it said "after the close" and never polled for the ₪.
      staleTime: 0,
      // Poll only while the receipt is closed and its re-match is on the way.
      refetchInterval: (query) => {
        const d = query.state.data;
        // Held re-matches poll too (quietly — the note already says why): a
        // manager's match.runForInvoice can still bring the ₪ in.
        const waiting = showMoney && !!invoiceId && d?.enabled === true && (close !== undefined || d.engine.receiptClosed) && !d.engine.ready;
        return waiting && Date.now() - startedAt.current < ENGINE_WAIT_MS ? 4_000 : false;
      },
    },
  );
  const off = q.data?.enabled === false;
  const data = q.data?.enabled ? q.data : null;
  useEffect(() => {
    if (off) onOff?.();
  }, [off, onOff]);
  /** Closed on this phone only: the server has nothing to compute yet. */
  const unsent = close === 'queued' && !data?.engine.receiptClosed;
  const receiptClosed = !unsent && (close !== undefined || data?.engine.receiptClosed === true);
  const waiting = !!invoiceId && !!data && receiptClosed && !data.engine.ready;
  // After ENGINE_WAIT_MS stop the spinner: a calm note + a manual refresh.
  useEffect(() => {
    if (!waiting || gaveUp) return;
    const left = ENGINE_WAIT_MS - (Date.now() - startedAt.current);
    const timer = setTimeout(() => setGaveUp(true), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [waiting, gaveUp]);
  function refresh() {
    startedAt.current = Date.now();
    setGaveUp(false);
    void q.refetch();
  }

  const found = data?.engine.lines ?? NO_FINDINGS;
  const counted = useMemo(() => buildSlipLines(lines, marks, NO_FINDINGS, tolerance), [lines, marks, tolerance]);
  const complete = useMemo(() => buildSlipLines(lines, marks, found, tolerance), [lines, marks, found, tolerance]);
  const needsWords = complete.some((l) => l.issues.length === 0);
  const findingWords = useFindingWords(needsWords, q.dataUpdatedAt);
  // The engine's answer is shown whole: not before its words are here.
  const answered = !needsWords || findingWords !== null;
  const slipLines = answered ? complete : counted;
  const total = showMoney ? sumIls(slipLines.map((l) => l.amountIls ?? 0)) : 0;
  const dup = duplicateNumber ?? data?.invoice?.duplicateOfNumber ?? null;
  const header = data?.header ?? facts;

  // Nothing to dispute: no flagged line, no engine finding, no duplicate.
  if (off || !header || !needsSlip(slipLines, dup)) {
    return (
      <>
        {null}
        {children}
        {null}
      </>
    );
  }
  const engineReady = showMoney && answered && data?.engine.ready === true;
  // The notes are all about when the ₪ arrives — nothing to say without ₪, nor before the server answered.
  const note =
    showMoney && data && !unsent ? slipNote({ receiptClosed, ready: engineReady, holdReason: data.engine.holdReason }, !!invoiceId, gaveUp) : null;
  const amountOf = (l: SlipLine) => (showMoney ? l.amountIls : null);

  // The slip goes to the supplier: the order's number only when they were given one.
  const poRef = header.poRef;
  const invoiceNo = data?.invoice?.number ?? facts?.invoiceNumber ?? null;
  const receivedAt = header.receivedAt ? new Date(header.receivedAt) : new Date();
  const askStock = asksForStock(slipLines, tolerance);

  /** The slip's words in one language: the reader's on the screen, Hebrew in the message. */
  function wordsIn(lang: AppLocale) {
    const tr = createTranslator(lang, receiving);
    const ta = findingWords ? createTranslator(lang, findingWords) : null;
    const { locale } = tr;
    const money = (v: number) => formatIls(v, { locale, maximumFractionDigits: 2 });
    const qty = (v: number | null, u: string | null) =>
      v === null ? '—' : `${formatNumber(v, locale, { maximumFractionDigits: 3 })}${u ? ` ${unitLabelFor(u, lang)}` : ''}`;
    return {
      tr,
      money,
      name: (l: SlipLine) => (locale === 'en' && l.nameEn ? l.nameEn : l.name),
      supplier: (locale === 'en' && header!.supplierNameEn ? header!.supplierNameEn : header!.supplierName) ?? fallbackSupplierName,
      at: `${formatDay(receivedAt, locale)} · ${formatClock(receivedAt, locale)}`,
      issues: (l: SlipLine): string[] => {
        const out = l.issues.map((i) =>
          tr(`dockSlip.issue.${issueMessageKey(i, engineReady)}`, {
            ordered: qty(l.ordered, l.unit),
            received: qty(l.received, l.unit),
            rejected: qty(l.rejected, l.unit),
            invoiced: qty(l.invoiced, l.unit),
            po: l.poPrice === null ? '—' : money(l.poPrice),
            invoice: l.invoicePrice === null ? '—' : money(l.invoicePrice),
          }),
        );
        return out.length > 0 || !ta ? out : l.engineTypes.map((type) => discrepancyLabel(ta, type));
      },
    };
  }
  const { money, supplier, at, issues: issueTexts } = wordsIn(appLocale);

  const he = wordsIn('he');
  const numbers = [poRef ? `${he.tr('dockSlip.po')}: ${poRef}` : null, invoiceNo ? `${he.tr('dockSlip.invoice')}: ${invoiceNo}` : null].filter(Boolean);
  const text = [
    `${he.tr('dockSlip.title')} — ${he.supplier}`,
    ...(numbers.length ? [numbers.join(' · ')] : []),
    `${he.tr('dockSlip.at')}: ${he.at}${header.receiverName ? ` · ${he.tr('dockSlip.receiver')}: ${header.receiverName}` : ''}`,
    ...(dup ? [he.tr('dockSlip.duplicate', { number: dup })] : []),
    '',
    ...slipLines.map((l) => slipBullet(he.name(l), he.issues(l), amountOf(l) !== null ? he.money(amountOf(l)!) : null)),
    ...(total > 0 ? ['', `${he.tr('dockSlip.total')}: ${he.money(total)}`] : []),
    ...(askStock ? ['', he.tr('dockSlip.askStock')] : []),
  ].join('\n');

  async function copy() {
    try {
      await navigator.clipboard?.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2_000);
    } catch {
      /* clipboard blocked — the WhatsApp link still carries the text */
    }
  }
  const phone = header.supplierWhatsapp;
  const wa = phone ? waLink(phone, text) : `https://wa.me/?text=${encodeURIComponent(text)}`;

  // Leading: above the send button only what was known when the screen opened. The rest comes below the summary.
  const said = lead ? slipLines.filter((l) => l.issues.length > 0) : slipLines;
  const added = lead ? slipLines.filter((l) => l.issues.length === 0) : [];
  const dupSaid = lead ? duplicateNumber : dup;
  const dupAdded = lead && !duplicateNumber ? dup : null;

  const list = (rows: SlipLine[]) => (
    <ul className="divide-y divide-line">
      {rows.map((l) => {
        const texts = issueTexts(l);
        return (
          <li key={l.key} data-testid="dock-slip-line" className="py-2 first:pt-0 last:pb-0">
            <div className="flex items-start justify-between gap-3">
              {/* A finding on the whole invoice (VAT, its total) has no item: its words stand in the name's place. */}
              {l.name ? (
                <ItemName he={l.name} en={l.nameEn} className="min-w-0 text-title-md text-ink" />
              ) : (
                <span className="min-w-0 text-body font-semibold text-ink">{texts.join('; ')}</span>
              )}
              {showMoney ? (
                // The place of an amount is kept from the start: when it comes, no name wraps anew.
                <span className="min-w-[7.5rem] shrink-0 text-end leading-7">
                  {amountOf(l) !== null ? (
                    <bdi data-testid="dock-slip-amount" className="text-body font-semibold tabular-nums text-ink">
                      {money(amountOf(l)!)}
                    </bdi>
                  ) : (
                    <span className="text-body-sm text-muted">{t('dockSlip.quantitiesOnly')}</span>
                  )}
                </span>
              ) : null}
            </div>
            {l.name ? (
              <ul className="text-body tabular-nums text-ink">
                {texts.map((s, i) => (
                  // The two prices replace a shorter sentence once the engine is in: room for both lines on a phone.
                  <li key={s} className={showMoney && invoiceId && l.issues[i] === 'overPrice' ? 'max-sm:min-h-12' : undefined}>
                    {s}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ul>
  );

  // One row under the gaps for who sees amounts: what they come to, or when that will be known. While the slip
  // leads, its place is there from the first moment (two lines high), so the send button never moves.
  const sum =
    note === 'afterClose' ? (
      <span className="text-body-sm text-muted" data-testid="dock-slip-after-close">
        {t('dockSlip.afterClose')}
      </span>
    ) : note === 'held' ? (
      <span className="text-body-sm text-muted" data-testid="dock-slip-held">
        {t(
          data?.engine.holdReason === 'settled'
            ? 'dockSlip.heldSettled'
            : data?.engine.holdReason === 'claim_in_progress'
              ? 'dockSlip.heldClaim'
              : 'dockSlip.heldReview',
        )}
      </span>
    ) : note === 'computing' ? (
      <span className="flex items-center gap-2 text-body-sm text-muted" data-testid="dock-slip-computing">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {t('dockSlip.computing')}
      </span>
    ) : note === 'slow' ? (
      <span className="flex flex-1 items-center justify-between gap-3 text-body-sm text-muted" data-testid="dock-slip-slow">
        <span>{t('dockSlip.slow')}</span>
        <Button variant="tertiary" size="sm" onClick={refresh} className="shrink-0" icon={<RefreshCw className="h-4 w-4" aria-hidden="true" />}>
          {t('dockSlip.refresh')}
        </Button>
      </span>
    ) : total > 0 || (lead && (data || unsent)) ? (
      <>
        <span className="min-w-0 text-body font-semibold text-ink">
          {t('dockSlip.total')}
          {added.some((l) => amountOf(l) !== null) ? <span className="block text-body-sm font-normal text-muted">{t('dockSlip.withMore')}</span> : null}
        </span>
        {total > 0 ? (
          <bdi className="shrink-0 text-body font-semibold tabular-nums text-ink" data-testid="dock-slip-total">
            {money(total)}
          </bdi>
        ) : (
          <span className="shrink-0 text-body text-muted">—</span>
        )}
      </>
    ) : null;
  const sumRow = showMoney && (lead ? Boolean(invoiceId) || photoWaits : sum !== null);

  return (
    <>
      <section
        dir={dir}
        data-testid="dock-slip"
        aria-labelledby="dock-slip-title"
        className={`${lead ? 'mb-4' : 'mt-6'} rounded-card border border-line-strong bg-surface p-4 text-start`}
      >
        <h2 id="dock-slip-title" className="flex items-center gap-2 text-title-sm text-ink">
          <FileWarning className="h-5 w-5 shrink-0 text-warn" aria-hidden="true" />
          {t('dockSlip.title')}
        </h2>
        <p className="text-body text-muted">{t('dockSlip.subtitle')}</p>

        {dupSaid ? <Duplicate>{t('dockSlip.duplicate', { number: dupSaid })}</Duplicate> : null}
        {said.length > 0 ? <div className="mt-3">{list(said)}</div> : null}
        {sumRow ? (
          <div className={`mt-2 flex items-center justify-between gap-3 border-t border-line ${lead ? 'min-h-[3.25rem] py-1.5' : 'pt-3'}`}>{sum}</div>
        ) : null}

        {/* More gaps than the screen holds: they pass behind the button, which stays above the bar. */}
        <div
          className={
            lead
              ? 'sticky bottom-[calc(var(--rm-actionbar-h,0px)+var(--rm-field-bar-bottom,0px))] z-10 -mx-4 mt-1 bg-surface px-4 py-2'
              : 'mt-4 mb-2'
          }
        >
          <LinkButton
            hard
            href={wa}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="dock-slip-whatsapp"
            variant={lead ? 'primary' : 'secondary'}
            size="lg"
            className="min-h-14 w-full rounded-card"
            icon={<MessageCircle className="h-5 w-5 shrink-0" aria-hidden="true" />}
          >
            {phone ? t('dockSlip.whatsapp') : t('dockSlip.share')}
          </LinkButton>
        </div>
        <Button
          type="button"
          variant="secondary"
          size="lg"
          onClick={() => void copy()}
          data-testid="dock-slip-copy"
          data-slip-text={text}
          className="min-h-12 w-full rounded-card"
          icon={copied ? <Check className="h-5 w-5" aria-hidden="true" /> : <Copy className="h-5 w-5" aria-hidden="true" />}
        >
          {copied ? t('dockSlip.copied') : t('dockSlip.copy')}
        </Button>

        {askStock ? (
          <p className="mt-4 text-body text-ink" data-testid="dock-slip-ask">
            {t('dockSlip.askStock')}
          </p>
        ) : null}
        <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-1 rounded-control bg-surface-2 p-3 text-body-sm">
          <dt className="text-muted">{t('dockSlip.supplier')}</dt>
          <dd className="font-medium text-ink" data-testid="dock-slip-supplier">
            <bdi>{supplier}</bdi>
          </dd>
          {poRef ? (
            <>
              <dt className="text-muted">{t('dockSlip.po')}</dt>
              <dd className="font-mono text-ink">
                <bdi dir="ltr">{poRef}</bdi>
              </dd>
            </>
          ) : null}
          <dt className="text-muted">{t('dockSlip.invoice')}</dt>
          <dd className="font-mono text-ink">
            <bdi dir="ltr">{invoiceNo ?? '—'}</bdi>
          </dd>
          <dt className="text-muted">{t('dockSlip.at')}</dt>
          <dd className="text-ink">
            <bdi dir="ltr">{at}</bdi>
          </dd>
          {header.receiverName ? (
            <>
              <dt className="text-muted">{t('dockSlip.receiver')}</dt>
              <dd className="text-ink">
                <bdi>{header.receiverName}</bdi>
              </dd>
            </>
          ) : null}
        </dl>
        <p className="mt-2 text-body-sm text-muted">{t('dockSlip.noSend')}</p>
      </section>
      {children}
      {added.length > 0 || dupAdded ? (
        <section dir={dir} data-testid="dock-slip-more" aria-labelledby="dock-slip-more-title" className="mb-4 rounded-card border border-line-strong bg-surface p-4 text-start">
          <h2 id="dock-slip-more-title" className="text-title-sm text-ink">
            {t('dockSlip.more')}
          </h2>
          {dupAdded ? <Duplicate>{t('dockSlip.duplicate', { number: dupAdded })}</Duplicate> : null}
          {added.length > 0 ? <div className="mt-3">{list(added)}</div> : null}
        </section>
      ) : null}
    </>
  );
}

function Duplicate({ children }: { children: React.ReactNode }) {
  return (
    <p data-testid="dock-slip-duplicate" className="mt-3 rounded-control border border-warn/40 bg-surface px-3 py-2 text-body text-ink">
      {children}
    </p>
  );
}
