'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ChevronDown } from 'lucide-react';
import { Button, Money, cn } from '@/lib/components';
import { deskActionOf, isTypingTarget, moveIndex } from '@/lib/components/desk/keys';
import { formatNumber } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { recovery } from '@/lib/i18n/messages/recovery';
import { singleKeysEnabled } from '@/lib/prefs';
import { discrepancyLabel, displayName } from '../approvals/vocab';
import type { LetterView } from '../leaks/claims/letter-view';
import { basisCaption } from './basis';
import { ClaimActions, ClaimAmount, ClaimStatus, DeskMessage } from './claim-cells';
import { ClaimPeek } from './claim-peek';
import { DeferredScope, UndoBar } from './deferred';
import type { SentLetterNotice } from './handoff';
import { LetterNotices, LetterSendScope, useLetterSend } from './letter-send';
import { closeStep, openStep, setStage } from './desk-url';
import { ExportButtons } from './export-buttons';
import {
  ANSWER_DAYS,
  STAGES,
  checkingCount,
  batchMoves,
  bySupplier,
  followUps,
  isAwaitingChaseWeb,
  isCappedAway,
  stageAgorot,
  stageOf,
  stageTotals,
  sumBasis,
  supplierStep,
  waitingDays,
  type Stage,
} from './logic';
import { PeriodNav, periodHref } from './period-nav';
import { ReminderDrafts } from './reminder-drafts';
import { StageNav } from './stage-nav';
import { SupplierPanel } from './supplier-panel';
import { useClaims, type Claim, type Move, type Suggestion } from './use-claims';
import type { Period } from './logic';

type Sort = 'rank' | 'amount' | 'age';
/** Suppliers shown before "הציגו עוד". */
const PAGE_ROWS = 12;

/**
 * The credits desk (DS3-09): one row of stages, one row per supplier with its one next step, and the
 * supplier's letter beside the table. Every request of a supplier is one press away (its lines open
 * in place), and every move the line list had is still here, for a line, a supplier or several.
 */
export function CreditsDesk({
  claims: serverClaims,
  letters,
  suggestions,
  documents,
  nowIso,
  period,
  sender,
  promptLetterhead,
  sentLetters,
  canAddPhone,
  head,
}: {
  claims: Claim[];
  letters: LetterView[];
  suggestions: Suggestion[];
  /** The credit notes that arrived as documents, or nothing. */
  documents: React.ReactNode;
  nowIso: string;
  period: Period;
  sender: { restaurant: string; signer: string };
  promptLetterhead: boolean;
  /** The letters the server still takes back. */
  sentLetters: SentLetterNotice[];
  /** This role may save a supplier's number. */
  canAddPhone: boolean;
  /** The figures line, drawn by the server: it stands between the title's button and the stages. */
  head: React.ReactNode;
}) {
  const t = useT(recovery);
  const ta = useT(approvals);
  const locale = useLocale();
  const router = useRouter();
  const params = useSearchParams();
  const sends = useLetterSend(sentLetters, { canAddPhone });
  const api = useClaims(serverClaims, sends.overrideOf);
  const [sort, setSort] = useState<Sort>('rank');
  const [shownRows, setShownRows] = useState(PAGE_ROWS);
  const [peekId, setPeekId] = useState<string | null>(null);
  const [credit, setCredit] = useState<{ supplierId: string; line: Suggestion | null } | null>(null);
  const list = useRef<HTMLDivElement>(null);

  const tab = params.get('tab');
  const stage: Stage | null = (STAGES as readonly string[]).includes(tab ?? '') ? (tab as Stage) : null;
  const openKey = params.get('open');
  const docKey = params.get('doc');
  const remind = params.get('remind') === '1';

  // Every figure below follows the status a row shows, so a move and its undo are seen at once.
  // A letter marked just now starts its week of waiting now, never from the day the gap was decided.
  const live = api.claims.map((c) => {
    const status = api.statusOf(c);
    return status === 'letter_sent' && c.status !== status ? { ...c, status, letterSentAt: nowIso, daysOverdue: 0 } : status === 'claimed' && c.status !== status ? { ...c, status, letterSentAt: null, daysOverdue: 0 } : { ...c, status };
  });
  const totals = stageTotals(live);
  const queues = followUps(live, nowIso);
  const shown = live.filter((c) => {
    const s = stageOf(c);
    return stage ? s === stage : s != null && s !== 'returned';
  });
  const figure = (c: Claim) => (stage ? stageAgorot(c) : c.outstandingAgorot);
  const ageOf = (c: Claim) => waitingDays(c, nowIso) ?? -1;
  const groups = bySupplier(shown).map((g) => {
    const claims =
      sort === 'rank'
        ? g.claims
        : [...g.claims].sort((a, b) => (sort === 'amount' ? figure(b) - figure(a) : ageOf(b) - ageOf(a)) || a.id.localeCompare(b.id));
    const ages = claims.map((c) => waitingDays(c, nowIso)).filter((d): d is number => d != null);
    return {
      key: g.key,
      supplierId: claims[0]!.supplierId,
      name: api.supplierOf(claims[0]!),
      claims,
      amount: claims.reduce((s, c) => s + figure(c), 0),
      days: ages.length > 0 ? Math.max(...ages) : null,
      late: claims.some((c) => isAwaitingChaseWeb(c, nowIso, { chaseAcknowledged: false })),
      step: supplierStep(claims, nowIso),
      selectable: claims.filter((c) => c.next.length > 0 && !api.isPending(c.id) && !isCappedAway(c)).map((c) => c.id),
    };
  });
  if (sort === 'amount') groups.sort((a, b) => b.amount - a.amount || a.key.localeCompare(b.key));
  if (sort === 'age') groups.sort((a, b) => (b.days ?? -1) - (a.days ?? -1) || a.key.localeCompare(b.key));
  const visible = groups.slice(0, shownRows);
  type Group = (typeof groups)[number];

  // A letter waits while one of its requests is still to send.
  const toSend = new Map(letters.filter((l) => !sends.isUsed(l.handoff?.letterId) && l.claimIds.some((id) => live.some((c) => c.id === id && c.status === 'claimed'))).map((l) => [l.supplierId!, l]));
  const sendOrder = [...new Set([...groups.map((g) => g.supplierId), ...toSend.keys()])].filter((id): id is string => id != null && toSend.has(id));

  const docClaims = docKey ? live.filter((c) => c.supplierId === docKey) : [];
  const docOpen = docKey != null && docClaims.length > 0;
  const openDoc = (supplierId: string) => openStep('doc', supplierId);
  const openCredit = (supplierId: string, line: Suggestion | null = null) => {
    setCredit({ supplierId, line });
    openDoc(supplierId);
  };
  const closeDoc = () => {
    setCredit(null);
    closeStep('doc');
  };

  // A selection never outlives the rows it was made on.
  const selectedIds = [...api.selected].filter((id) => shown.some((c) => c.id === id) && !api.isPending(id) && !isCappedAway(api.byId.get(id)!));
  // The server's next[] per request (no client mirror of the transition table).
  const selectedMoves = batchMoves(selectedIds.map((id) => api.byId.get(id)!.next)) as Move[];
  const setPicked = (ids: string[], on: boolean) =>
    api.setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const allIds = visible.flatMap((g) => g.selectable);

  const runStep = (g: Group) => {
    if (g.step === 'confirm') api.request(g.claims.filter((c) => c.status === 'credited').map((c) => c.id), 'recovered');
    else if (!g.supplierId) openStep('open', g.key);
    else if (g.step === 'credit') openCredit(g.supplierId);
    else {
      setCredit(null);
      openDoc(g.supplierId);
    }
  };
  const toggleLines = (key: string) => (openKey === key ? closeStep('open') : openStep('open', key));

  const moveFocus = (e: KeyboardEvent<HTMLDivElement>) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[data-supplier-toggle]') ?? [])].filter((el) => el.offsetParent);
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const action = deskActionOf(e.nativeEvent, { singleKeys: singleKeysEnabled(), asking: false, region: 'rows' });
    if (action !== 'next' && action !== 'prev') return;
    e.preventDefault();
    rows[moveIndex(at, action === 'next' ? 1 : -1, rows.length)]?.focus();
  };

  // Esc closes the last thing that opened: the letter, then the lines.
  useEffect(() => {
    if (!docKey && !openKey) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isTypingTarget(e.target)) return;
      if (document.querySelector('dialog[open], [role="dialog"]:not(dialog), [role="menu"]')) return;
      if (docKey) closeDoc();
      else closeStep('open');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const hrefOf = (next: Stage | 'history' | null) => periodHref(period, next);
  const overdueGroups = bySupplier(live.filter((c) => c.daysOverdue > 0 && c.outstandingAgorot > 0 && !api.isPending(c.id)));
  const amountHead = stage === 'approved' ? t('desk.colApproved') : stage === 'returned' ? t('desk.colReturned') : t('tracker.colAmount');

  const mix = (g: Group) => {
    const checking = checkingCount(g.claims);
    const toCheck = checking > 0 ? [t('desk.checking', { count: checking })] : [];
    if (stage) return toCheck[0] ?? null;
    const of = stageTotals(g.claims);
    const parts = STAGES.flatMap((s) => {
      const count = of[s].count - (s === 'wait' ? checking : 0);
      return [...(count > 0 ? [`${formatNumber(count, locale)} ${t(`desk.stage.${s}`)}`] : []), ...(s === 'wait' ? toCheck : [])];
    });
    return parts.length < 2 && checking === 0 ? null : parts.join(' · ');
  };
  // Every supplier's sum says its VAT basis once the sums on screen are not all before VAT.
  const allExcl = sumBasis(shown, figure) === 'excl';
  const basis = (g: Group) =>
    allExcl ? null : <span className="block text-caption font-normal text-fg-tertiary">{basisCaption(sumBasis(g.claims, figure), locale)}</span>;
  const days = (g: Group) =>
    g.days == null ? null : (
      <span className={g.late ? 'font-medium text-warn' : 'text-fg-secondary'}>{t('desk.days', { days: formatNumber(g.days, locale) })}</span>
    );
  const stepButton = (g: Group, wide = false) =>
    g.step && (g.supplierId || g.step === 'confirm') && !(g.step === 'letter' && !toSend.has(g.supplierId!)) ? (
      <Button
        size="sm"
        variant="secondary"
        aria-label={`${t(`desk.step.${g.step}`)} · ${g.name}`}
        aria-pressed={g.step !== 'confirm' && docKey === g.supplierId ? true : undefined}
        className={cn(wide && 'w-full')}
        disabled={g.step === 'confirm' && g.claims.every((c) => c.status !== 'credited' || api.isPending(c.id))}
        onClick={() => runStep(g)}
      >
        {t(`desk.step.${g.step}`)}
      </Button>
    ) : null;
  const supplierFoot = (g: Group) =>
    g.supplierId && g.claims.some((c) => c.outstandingAgorot > 0 || c.awaitingDocumentAgorot > 0) ? (
      <Button size="sm" variant="ghost" onClick={() => openCredit(g.supplierId!)}>
        {t('actions.credit')}
      </Button>
    ) : null;
  const claimBox = (c: Claim, className: string) => (
    <input
      type="checkbox"
      className={className}
      checked={api.selected.has(c.id) && !api.isPending(c.id) && !isCappedAway(c)}
      disabled={api.isPending(c.id) || isCappedAway(c)}
      onChange={(e) => setPicked([c.id], e.target.checked)}
      aria-label={t('batch.select', { invoice: c.invoiceNumber ?? '—', item: api.itemOf(c) })}
    />
  );
  const th = 'px-3 pb-2 pt-3 text-caption font-medium text-fg-tertiary border-b border-line-rule';

  return (
    <DeferredScope value={api.deferred}>
      <LetterSendScope value={sends}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        {head}
        <div className="flex flex-wrap items-center gap-1 max-lg:w-full max-lg:flex-row-reverse max-lg:justify-end">
          <Link
            href="/dashboard/leaks/claims"
            className="inline-flex min-h-11 items-center lg:min-h-9 rounded-control px-3 text-body-sm text-fg-secondary hover:text-fg"
          >
            {t('tracker.lettersLink')}
          </Link>
          {sendOrder.length > 0 ? (
            <Button
              variant={docOpen ? 'secondary' : 'primary'}
              data-testid="send-letters"
              onClick={() => {
                setCredit(null);
                openDoc(sendOrder[0]!);
              }}
            >
              {t('followUp.sendTo', { count: formatNumber(sendOrder.length, locale) })}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="mt-4">
        <StageNav
          totals={totals}
          checking={checkingCount(live)}
          current={stage}
          history={false}
          hrefOf={hrefOf}
          unsent={queues.unsent}
          onPick={(s) => {
            api.setSelected(new Set());
            setShownRows(PAGE_ROWS);
            setCredit(null);
            setStage(s);
          }}
        />
      </div>

      <LetterNotices className="mt-3" />

      {queues.waiting.count > 0 ? (
        <div className="mt-3 flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-card border border-line-rule bg-surface px-4 py-1.5" data-testid="recovery-followups">
          <p
            className="min-w-0 text-body-sm font-medium text-warn"
            data-testid="recovery-followup-waiting"
            data-agorot={queues.waiting.agorot}
            data-count={queues.waiting.count}
          >
            {t('followUp.waiting', {
              count: queues.waiting.count,
              amount: api.ils(queues.waiting.agorot),
              days: formatNumber(ANSWER_DAYS, locale),
            })}
          </p>
          {remind ? null : (
            <Link
              href="/dashboard/recovery?tab=track&remind=1#reminder-drafts"
              className="touch-target inline-flex items-center text-body-sm font-medium text-fg-link hover:underline"
            >
              {t('followUp.waitingCta')}
            </Link>
          )}
        </div>
      ) : null}

      {remind && overdueGroups.length > 0 ? (
        <ReminderDrafts
          sender={sender}
          suppliers={overdueGroups.filter((g) => g.claims[0]?.supplierId).map((g) => ({ supplierId: g.claims[0]!.supplierId!, name: api.supplierOf(g.claims[0]!) }))}
        />
      ) : null}

      {documents}

      {suggestions.length > 0 ? (
        <section id="credit-suggestions" aria-labelledby="credit-suggestions-title" className="mt-3 scroll-mt-24 rounded-card border border-line-rule bg-surface px-4 py-2">
          <h2 id="credit-suggestions-title" className="text-sub font-medium text-fg-secondary">
            {t('tracker.suggestionsTitle')}
          </h2>
          <ul className="divide-y divide-line-rule" data-record="">
            {suggestions.map((s) => {
              const known = s.supplierId != null && live.some((c) => c.supplierId === s.supplierId && c.outstandingAgorot > 0);
              return (
                <li key={s.invoiceLineId} className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1 text-body-sm">
                  <span className="min-w-0">
                    <span className="font-medium text-fg">{displayName(locale, s.supplierName, s.supplierNameEn)}</span>
                    <bdi dir="ltr" className="ms-2 whitespace-nowrap text-sub text-fg-secondary">
                      {s.invoiceNumber ?? '—'}
                    </bdi>
                    <span className="ms-2 text-fg-secondary">{displayName(locale, s.description, s.descriptionEn)}</span>
                  </span>
                  <span className="flex items-center gap-3">
                    <span className="tabular-nums text-fg">{api.ils(s.amountAgorot)}</span>
                    {known ? (
                      <Button size="sm" variant="secondary" onClick={() => openCredit(s.supplierId!, s)}>
                        {t('tracker.useLine')}
                      </Button>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {/* The toolbar and the batch bar take turns in one place, so choosing a supplier moves nothing. */}
      {selectedIds.length > 0 ? (
        <div
          data-testid="batch-bar"
          className="sticky top-[var(--rm-header-h,0px)] z-30 mt-3 flex min-h-11 flex-wrap items-center gap-1 rounded-control bg-surface-selected px-3 max-lg:py-1"
        >
          <span className="me-2 text-body-sm font-medium text-fg">
            {t('batch.selected', { count: formatNumber(selectedIds.length, locale), amount: api.ils(api.sumOf(selectedIds)) })}
          </span>
          {selectedMoves.map((to) => (
            <Button
              key={to}
              size="sm"
              variant={to === 'written_off' ? 'ghost' : 'secondary'}
              className={cn(to === 'written_off' && 'text-danger')}
              onClick={() => api.request(selectedIds, to)}
            >
              {t(`actions.${to}`)}
            </Button>
          ))}
          <Button size="sm" variant="ghost" className="ms-auto" onClick={() => api.setSelected(new Set())}>
            {t('batch.clear')}
          </Button>
        </div>
      ) : (
        <div className="mt-3 flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1">
          <PeriodNav period={period} tab={tab} />
          <label className="flex items-center gap-1.5 text-sub text-fg-secondary">
            {t('tracker.sortLabel')}
            <select
              className="min-h-11 rounded-control border border-line-rule bg-surface px-2 text-sub text-fg md:min-h-8"
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as Sort);
                setShownRows(PAGE_ROWS);
              }}
              data-testid="recovery-sort"
            >
              {(['rank', 'amount', 'age'] as const).map((k) => (
                <option key={k} value={k}>
                  {t(`tracker.sort.${k}`)}
                </option>
              ))}
            </select>
          </label>
          <span className="ms-auto">
            <ExportButtons />
          </span>
        </div>
      )}

      <div className={cn('mt-1', docOpen && 'xl:grid xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)] xl:items-start xl:gap-4')}>
        <div ref={list} id="claims" onKeyDown={moveFocus} className="min-w-0">
          <DeskMessage api={api} />
          <h2 id="claims-title" className="sr-only">
            {t('tracker.claimsTitle')}
          </h2>
          {groups.length === 0 ? (
            <p className="rounded-card border border-line-rule bg-surface px-4 py-10 text-center text-body-sm text-fg-secondary">
              {t(`desk.empty.${stage ?? 'all'}`)}
            </p>
          ) : (
            <>
              <div className="hidden rounded-card border border-line-rule bg-surface shadow-e1 md:block">
                <table className="w-full border-separate border-spacing-0 text-body-sm" data-testid="recovery-claims" aria-labelledby="claims-title">
                  <thead>
                    <tr>
                      <th scope="col" className={cn(th, 'w-10 pe-0 ps-4 text-start')}>
                        <GroupBox ids={allIds} selected={api.selected} label={t('desk.pickAll')} onPick={setPicked} />
                      </th>
                      <th scope="col" className={cn(th, 'text-start')}>
                        {t('tracker.colSupplier')}
                      </th>
                      <th scope="col" className={cn(th, 'text-right')}>
                        {t('desk.colLines')}
                      </th>
                      <th scope="col" className={cn(th, 'text-right')} aria-sort={sort === 'amount' ? 'descending' : 'none'}>
                        {amountHead}
                      </th>
                      <th scope="col" className={cn(th, 'text-start')} aria-sort={sort === 'age' ? 'descending' : 'none'}>
                        {t('desk.colWait')}
                      </th>
                      <th scope="col" className={cn(th, 'text-end')}>
                        {t('tracker.colActions')}
                      </th>
                    </tr>
                  </thead>
                  {visible.map((g, gi) => {
                    const isOpen = openKey === g.key;
                    const last = gi === visible.length - 1;
                    const td = cn('px-3 py-1.5', !(last && !isOpen) && 'border-b border-line-rule');
                    return (
                      <tbody key={g.key}>
                        <tr
                          data-testid="supplier-row"
                          data-supplier={g.key}
                          aria-current={docKey != null && docKey === g.supplierId ? 'true' : undefined}
                          className={cn('h-11 cursor-pointer', docKey != null && docKey === g.supplierId ? 'bg-surface-selected' : 'hover:bg-surface-sunken')}
                          onClick={(e) => {
                            if (!(e.target as HTMLElement).closest('button, a, input, label')) toggleLines(g.key);
                          }}
                        >
                          <td className={cn(td, 'w-10 pe-0 ps-4')}>
                            <GroupBox ids={g.selectable} selected={api.selected} label={t('desk.pick', { supplier: g.name })} onPick={setPicked} />
                          </td>
                          <td className={cn(td, 'min-w-48')}>
                            <button
                              type="button"
                              data-supplier-toggle=""
                              aria-expanded={isOpen}
                              onClick={() => toggleLines(g.key)}
                              className="flex items-center gap-1.5 rounded-control text-start text-row-title text-fg"
                            >
                              <ChevronDown
                                aria-hidden="true"
                                className={cn('h-4 w-4 shrink-0 text-fg-tertiary transition-transform duration-micro ease-standard motion-reduce:transition-none', !isOpen && 'rotate-90 ltr:-rotate-90')}
                              />
                              {g.name}
                            </button>
                            {mix(g) ? <span className="block ps-[1.375rem] text-caption text-fg-tertiary">{mix(g)}</span> : null}
                          </td>
                          <td className={cn(td, 'text-right tabular-nums text-fg-secondary')}>{formatNumber(g.claims.length, locale)}</td>
                          <td className={cn(td, 'whitespace-nowrap text-right font-medium tabular-nums', stage === 'returned' ? 'text-gold' : 'text-fg')} data-agorot={g.amount}>
                            <Money agorot={g.amount} context="line" split quietParts={stage !== 'returned'} />
                            {basis(g)}
                          </td>
                          <td className={cn(td, 'whitespace-nowrap')}>{days(g)}</td>
                          <td className={cn(td, 'whitespace-nowrap text-end')}>{stepButton(g)}</td>
                        </tr>
                        {isOpen
                          ? g.claims.map((c) => (
                              <tr key={c.id} className="align-top" data-testid="claim-row" data-status={c.status}>
                                <td className={cn(td, 'pe-0 ps-4 pt-2')}>{claimBox(c, 'h-4 w-4 accent-primary')}</td>
                                <td className={cn(td, 'ps-[2.125rem]')} colSpan={2}>
                                  <span className="text-fg">{api.itemOf(c)}</span>
                                  <span className="block text-caption text-fg-tertiary">
                                    <bdi dir="ltr" className="whitespace-nowrap">
                                      {c.invoiceNumber ?? '—'}
                                    </bdi>
                                    {' · '}
                                    {discrepancyLabel(ta, c.discrepancyType)}
                                  </span>
                                </td>
                                <td className={cn(td, 'text-right')}>
                                  <ClaimAmount c={c} api={api} />
                                </td>
                                <td className={td}>
                                  <ClaimStatus c={c} api={api} nowIso={nowIso} />
                                </td>
                                <td className={td}>
                                  <ClaimActions c={c} api={api} onCredit={openCredit} onPeek={setPeekId} />
                                </td>
                              </tr>
                            ))
                          : null}
                        {isOpen && supplierFoot(g) ? (
                          <tr>
                            <td className={cn(td, last && 'border-b-0', 'ps-[4.25rem]')} colSpan={6}>
                              {supplierFoot(g)}
                            </td>
                          </tr>
                        ) : null}
                      </tbody>
                    );
                  })}
                </table>
              </div>

              <ul className="divide-y divide-line-rule rounded-card border border-line-rule bg-surface md:hidden" data-testid="recovery-claim-cards" data-record="">
                {visible.map((g) => {
                  const isOpen = openKey === g.key;
                  return (
                    <li key={g.key} className="px-4 py-3">
                      <div className="flex items-start gap-3">
                        {/* The label is the 44 px touch target around the box. */}
                        <label className="-m-3 inline-flex h-11 w-11 shrink-0 items-center justify-center">
                          <GroupBox ids={g.selectable} selected={api.selected} label={t('desk.pick', { supplier: g.name })} onPick={setPicked} big />
                        </label>
                        <button type="button" data-supplier-toggle="" aria-expanded={isOpen} onClick={() => toggleLines(g.key)} className="-my-2 min-h-11 min-w-0 flex-1 py-2 text-start">
                          <span className="flex items-baseline justify-between gap-3">
                            <span className="min-w-0 text-row-title text-fg">{g.name}</span>
                            <span className={cn('shrink-0 font-medium tabular-nums', stage === 'returned' ? 'text-gold' : 'text-fg')} data-testid="group-outstanding">
                              <Money agorot={g.amount} context="line" split quietParts={stage !== 'returned'} />
                              {basis(g)}
                            </span>
                          </span>
                          <span className="mt-0.5 flex flex-wrap gap-x-2 text-sub text-fg-secondary">
                            <span>{t('desk.lines', { count: formatNumber(g.claims.length, locale) })}</span>
                            {days(g)}
                          </span>
                        </button>
                      </div>
                      <div className="mt-2">{stepButton(g, true)}</div>
                      {isOpen ? (
                        <>
                          <ul className="mt-2 divide-y divide-line-rule border-t border-line-rule">
                            {g.claims.map((c) => (
                              <li key={c.id} className="space-y-2 py-3" data-testid="claim-card" data-status={c.status}>
                                <div className="flex items-start gap-3">
                                  <label className="-m-3 inline-flex h-11 w-11 shrink-0 items-center justify-center">{claimBox(c, 'h-5 w-5 accent-primary')}</label>
                                  <span className="min-w-0 flex-1 text-body-sm text-fg">
                                    {api.itemOf(c)}
                                    <span className="block text-caption text-fg-tertiary">
                                      <bdi dir="ltr">{c.invoiceNumber ?? '—'}</bdi>
                                      {' · '}
                                      {discrepancyLabel(ta, c.discrepancyType)}
                                    </span>
                                  </span>
                                  <span className="shrink-0 text-right text-body-sm">
                                    <ClaimAmount c={c} api={api} />
                                  </span>
                                </div>
                                <ClaimStatus c={c} api={api} nowIso={nowIso} />
                                <ClaimActions c={c} api={api} onCredit={openCredit} onPeek={setPeekId} wide />
                              </li>
                            ))}
                          </ul>
                          {supplierFoot(g)}
                        </>
                      ) : null}
                    </li>
                  );
                })}
              </ul>

              {groups.length > visible.length ? (
                <Button size="sm" variant="ghost" className="mt-2" onClick={() => setShownRows((n) => n + PAGE_ROWS)} data-testid="recovery-show-more" data-record="">
                  {t('tracker.showMore', { shown: formatNumber(visible.length, locale), total: formatNumber(groups.length, locale) })}
                </Button>
              ) : null}
            </>
          )}
        </div>

        {docOpen ? (
          <SupplierPanel
            key={docKey}
            supplierId={docKey}
            name={api.supplierOf(docClaims[0]!)}
            claims={docClaims}
            letter={toSend.get(docKey) ?? null}
            api={api}
            nowIso={nowIso}
            sender={sender}
            promptLetterhead={promptLetterhead}
            credit={credit?.supplierId === docKey ? credit : null}
            onCredit={(on) => setCredit(on ? { supplierId: docKey, line: null } : null)}
            onSaved={() => {
              setCredit(null);
              router.refresh();
            }}
            onMarked={() => {
              // The next supplier's letter takes this one's place, beside the table and over it alike.
              const next = sendOrder.find((id) => id !== docKey);
              if (next) openDoc(next);
              else closeDoc();
            }}
            onClose={closeDoc}
          />
        ) : null}
      </div>

      {api.confirmDialog}
      <ClaimPeek
        claim={(() => {
          const c = peekId ? api.byId.get(peekId) : undefined;
          return c
            ? {
                id: c.id,
                invoiceId: c.invoiceId,
                invoiceNumber: c.invoiceNumber,
                supplierLabel: api.supplierOf(c),
                itemLabel: api.itemOf(c),
                amountAgorot: c.amountAgorot,
                outstandingAgorot: c.outstandingAgorot,
              }
            : null;
        })()}
        onClose={() => setPeekId(null)}
      />
      <UndoBar
        pending={api.queue.pending}
        onUndo={api.queue.undo}
        onHold={api.queue.hold}
        undoLabel={t('undo.cta')}
        countdownLabel={(s) => t('undo.seconds', { seconds: formatNumber(s, locale) })}
      />
      </LetterSendScope>
    </DeferredScope>
  );
}

/** One box for several requests: checked when all are chosen, half when some are. */
function GroupBox({
  ids,
  selected,
  label,
  onPick,
  big = false,
}: {
  ids: string[];
  selected: ReadonlySet<string>;
  label: string;
  onPick: (ids: string[], on: boolean) => void;
  big?: boolean;
}) {
  const box = useRef<HTMLInputElement>(null);
  const n = ids.filter((id) => selected.has(id)).length;
  const some = n > 0 && n < ids.length;
  useEffect(() => {
    if (box.current) box.current.indeterminate = some;
  }, [some]);
  return (
    <input
      ref={box}
      type="checkbox"
      aria-label={label}
      className={cn('accent-primary align-middle', big ? 'h-5 w-5' : 'h-4 w-4')}
      checked={ids.length > 0 && n === ids.length}
      disabled={ids.length === 0}
      onChange={() => onPick(ids, n < ids.length)}
    />
  );
}
