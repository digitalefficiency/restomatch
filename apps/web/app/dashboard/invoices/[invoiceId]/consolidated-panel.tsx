import { CheckCircle2, ClipboardList, Clock, Truck } from 'lucide-react';
import type { ConsolidatedProposal } from '@restomatch/api';
import { Badge, type BadgeTone } from '@/lib/components/Badge';
import { Card } from '@/lib/components/Card';
import { SectionHeader } from '@/lib/components';
import { displayName } from '@/lib/components/displayName';
import { UnitText } from '@/lib/components/UnitText';
import { formatNumber, formatPercent } from '@/lib/i18n/format';
import type { Locale } from '@/lib/i18n/config';
import type { Translator } from '@/lib/i18n/translate';
import type { he as consolidatedHe } from '@/lib/i18n/messages/consolidated/he';
import { formatIls } from '@/lib/money';
import { translateUnit } from '@restomatch/translate/units';
import { PrintButton } from '../../leaks/claims/print-button';
import { formatDay } from '@/lib/components/money/format';
import { CellStateView } from '@/lib/components/table';

type T = Translator<typeof consolidatedHe>;

const NOTE_TONE: Record<ConsolidatedProposal['deliveryNotes'][number]['status'], BadgeTone> = {
  covered: 'accent',
  partly: 'warning',
  not_billed: 'neutral',
};
const SETTLED = new Set(['matched', 'approved', 'paid']);
/** Only what is wrong is marked: a product that matches has no badge, so its row stays quiet. */
const PRODUCT_TONE: Record<Exclude<ConsolidatedProposal['products'][number]['status'], 'ok'>, BadgeTone> = {
  difference: 'danger-solid',
  not_received: 'danger-solid',
  not_billed: 'neutral',
};

type NoteSum = NonNullable<ConsolidatedProposal['noteSums']>[number];
/** The same rule for a note read by its sum: one that fits has no badge. */
const SUM_TONE: Partial<Record<NoteSum['state'], BadgeTone>> = { above: 'warning', no_price: 'warning' };

type Finding = ConsolidatedProposal['findings'][number];
type ReviewItem = NonNullable<ConsolidatedProposal['reviewItems']>[number];

/** G-04 §9 tiers → badge: T2 act-now (solid), warn (tinted), T4 neutral. */
const REVIEW_TONE: Record<ReviewItem['tier'], BadgeTone> = { T2: 'warning-solid', warn: 'warning', T4: 'neutral' };

/**
 * "התאמה מול תעודות משלוח" — the read-only cross-match of a consolidated invoice
 * against the supplier's delivery notes. Tiers: the proposal itself is T4 (calm,
 * neutral — it is not counted yet); differences are T2 (solid badge + ₪ + one
 * primary action, which prints only this panel as a letter to the supplier); a
 * clean match is T3 (calm green).
 */
export function ConsolidatedPanel({
  proposal,
  t,
  locale,
  supplierName,
  invoiceNumber,
  set = null,
  missing = null,
  release = null,
}: {
  proposal: ConsolidatedProposal;
  t: T;
  locale: Locale;
  supplierName: string | null;
  invoiceNumber: string | null;
  /** AU-09: which notes the invoice covers (`ConsolidatedSet`). */
  set?: React.ReactNode;
  /** The notes it lists that no receipt carries (`MissingNotes`). */
  missing?: React.ReactNode;
  /** The release for payment, last: under the notes and the gap it is about. */
  release?: React.ReactNode;
}) {
  // Agorot: a cross-match is about small differences (₪0.86 must not read as ₪1).
  const ils = (v: number) => formatIls(v, { locale, maximumFractionDigits: 2 });
  // Unit prices keep their 4 decimals (₪2.385, ₪0.0459) — never rounded to the agora.
  const price = (v: number) => formatIls(v, { locale, maximumFractionDigits: 4 });
  const num = (v: number) => formatNumber(v, locale, { maximumFractionDigits: 3 });
  const day = (iso: string) => formatDay(iso, locale);
  const unitText = (u: string | null) => (!u ? '' : locale === 'he' ? u : (translateUnit(u) ?? u));
  // periodEnd is exclusive: the last day of the period is the instant before it.
  const period = `${day(proposal.periodStart)} – ${day(new Date(new Date(proposal.periodEnd).getTime() - 1).toISOString())}`;
  const { totals } = proposal;
  const cell = 'px-3 py-2';
  // A ריכוז already matched / approved / paid: the same cross-match, for reference.
  const settled = SETTLED.has(proposal.invoiceStatus);
  const noteDeltas = proposal.deliveryNotes.some((n) => n.deltaIls > 0);
  // The state column of the products exists only when a product has something to say.
  const productStates = proposal.products.some((p) => p.status !== 'ok');
  const leaking = proposal.findings.filter((f) => f.countsAsLeak);
  /** The finding as the owner (and the supplier) reads it: "חלב 3% · 24 ליטר · חויב ₪7.90 במקום ₪6.40 = ₪36.00". */
  const findingText = (f: Finding) => {
    // Header-level findings name the invoice, not a product.
    const headerLabel =
      f.type === 'DUPLICATE_INVOICE'
        ? t('finding.duplicate')
        : f.type === 'VAT_MISMATCH'
          ? t('finding.vat')
          : f.type === 'TOTAL_MISMATCH'
            ? t('finding.total')
            : null;
    const name =
      headerLabel ?? (f.productName ? displayName(f.productName, f.productNameEn, locale).primary : t('products.unnamed'));
    if (f.noteSum && f.actual != null && f.expected != null) return t('finding.noteSum', { billed: ils(f.actual), received: ils(f.expected), delta: ils(f.deltaAmount) });
    if (f.alreadyBilledOn) return t('finding.twice', { other: f.alreadyBilledOn.invoiceNumber ?? '—', delta: ils(f.deltaAmount) });
    if ((f.type === 'PRICE_HIGHER' || f.type === 'PRICE_LOWER') && f.qty != null && f.actual != null && f.expected != null) {
      return t('finding.price', {
        name,
        qty: num(f.qty),
        unit: unitText(f.unit),
        billed: price(f.actual),
        po: price(f.expected),
        delta: ils(f.deltaAmount),
      });
    }
    return t('finding.other', { name, delta: ils(f.deltaAmount) });
  };
  // AU-09: an invoice that lists notes and their sums is read note by note.
  const sums = new Map((proposal.noteSums ?? []).map((r) => [r.number, r]));
  const sumOf = (number: string | null) => (number ? sums.get(number) : undefined);
  const stateOf = (n: ConsolidatedProposal['deliveryNotes'][number]) => {
    const r = sumOf(n.number);
    if (!r) return <Badge tone={NOTE_TONE[n.status]}>{t(`notes.${n.status}`)}</Badge>;
    if (r.state === 'fits') return null;
    const words = r.state === 'within' ? t('noteSum.within', { percent: formatPercent(proposal.noteSumPercent ?? 0, locale) }) : t(`noteSum.${r.state}`);
    return <Badge tone={SUM_TONE[r.state] ?? 'neutral'}>{words}</Badge>;
  };
  // Like the products' state column: it exists only when a note has something to say.
  const noteStates = proposal.deliveryNotes.some((n) => sumOf(n.number)?.state !== 'fits');
  /** What came on the note; goods with no order price have no value, and a part of one is not said. */
  const valueOf = (n: ConsolidatedProposal['deliveryNotes'][number]) => (sumOf(n.number)?.state === 'no_price' ? <CellStateView state="na" /> : ils(n.receivedValueIls));
  const billedOf = (number: string | null) => {
    const agorot = sumOf(number)?.billedAgorot;
    return agorot == null ? null : ils(agorot / 100);
  };
  // The printed page goes to the supplier: of the notes' sums it holds the letter, not the notes billed less.
  const onScreen = sums.size > 0 ? 'print:hidden' : '';
  const findingsOf = (number: string | null) => (number ? leaking.filter((f) => f.deliveryNoteNumber === number) : []);
  // The ask is the API's claim, capped exactly like the claims letters and split by
  // each line's VAT basis (lib/claims.ts): "+ מע״מ" only on amounts before VAT.
  const exclAsk = proposal.claim.exclIls;
  const inclAsk = proposal.claim.inclIls;
  const letterAsk =
    exclAsk > 0 && inclAsk > 0
      ? t('letter.askBoth', { excl: ils(exclAsk), incl: ils(inclAsk) })
      : inclAsk > 0
        ? t('letter.askIncl', { amount: ils(inclAsk) })
        : t('letter.ask', { amount: ils(exclAsk) });
  /** What the large number is: the credit asked for, or, with nothing to ask, the whole gap. */
  const heroCaption =
    totals.leakIls > 0
      ? exclAsk > 0 && inclAsk > 0
        ? t('status.ask')
        : inclAsk > 0
          ? t('status.askIncl')
          : exclAsk > 0
            ? t('status.askExcl')
            : null
      : t('status.beforeVat');
  // G-04 §9: review items and notes still being counted are read-only rows. When they
  // are all that keeps the ריכוז from "תואמת" (nothing to claim, no leak), there is no
  // red "פערים" card and no supplier letter — never a letter asking ₪0.00.
  const review = proposal.reviewItems ?? [];
  const pending = proposal.pendingNotes ?? [];
  const reviewOnly =
    proposal.status === 'differences' && exclAsk + inclAsk <= 0 && totals.leakIls <= 0 && (sums.size > 0 || review.some((r) => r.blocksMatched));
  const showDifferences = proposal.status === 'differences' && !reviewOnly;
  /** One review row, its parts joined: "ת״מ 9001 · חשבונית A-M-1 · 36.00 ₪". ₪ only when known — never ₪0. */
  const reviewParts = (r: ReviewItem) =>
    [
      r.noteNumber ? t('finding.note', { number: r.noteNumber }) : r.flag === 'note_billed_twice' ? t('review.monthTotal') : null,
      r.otherInvoice ? t('review.otherInvoice', { number: r.otherInvoice.invoiceNumber ?? '—' }) : null,
      r.receivedOn ? t('review.receivedOn', { date: day(r.receivedOn) }) : null,
      r.amountIls != null ? (r.flag === 'note_other_month' ? t('review.value', { amount: ils(r.amountIls) }) : ils(r.amountIls)) : null,
    ].filter((x): x is string => !!x);

  return (
    <section
      className="mt-10 min-w-0 max-w-full print:mt-0"
      aria-label={t('title')}
      data-testid="consolidated-panel"
      data-print-root="xmatch"
    >
      {showDifferences ? (
        // Print only: the letter for the supplier. TODO(H-03): move to W2-10's claim
        // letter once consolidated_invoice_links lets the claims page carry ריכוז findings.
        <div className="mb-6 hidden space-y-1 text-sm text-ink print:block" data-testid="xmatch-letter">
          <p className="font-semibold">{t('letter.to', { supplier: supplierName ?? '—' })}</p>
          <p>{t('letter.subject', { number: invoiceNumber ?? '—', period })}</p>
          <p className="pt-2">{t('letter.intro')}</p>
          <ul className="list-disc ps-5">
            {leaking.map((f, i) => (
              <li key={i}>
                {f.deliveryNoteNumber ? `${t('finding.note', { number: f.deliveryNoteNumber })} · ` : ''}
                {findingText(f)}
                {f.basis !== 'excl' ? ` ${t('letter.inclVat')}` : ''}
              </li>
            ))}
          </ul>
          <p className="pt-2 font-semibold">{letterAsk}</p>
        </div>
      ) : null}

      <div className={onScreen}>
        <SectionHeader title={t('title')} subtitle={t('subtitle', { period })} />
      </div>
      {set}

      {/* T4: a proposal, not counted yet — calm and neutral. */}
      <p className="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted print:hidden">
        <Badge tone="neutral" icon={<ClipboardList className="h-3.5 w-3.5" aria-hidden="true" />}>
          {t(settled ? 'reference' : 'proposal')}
        </Badge>
        <span>{t(settled ? 'referenceNote' : release ? 'proposalNoteRelease' : 'proposalNote')}</span>
      </p>

      {reviewOnly ? (
        // Only review items block "תואמת": calm, no ₪ hero, no letter (G-04 §9).
        <Card padding="md" className="mb-4 flex items-start gap-3 print:hidden" data-testid="xmatch-review-only">
          <ClipboardList className="mt-0.5 h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
          <div>
            <p className="font-semibold text-ink">{t('review.title')}</p>
            <p className="text-sm text-muted">{t('review.blocked')}</p>
          </div>
        </Card>
      ) : showDifferences ? (
        // T2: act now — solid badge + ₪ + ONE primary action.
        <Card padding="md" className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between print:hidden" data-testid="xmatch-differences">
          <div>
            <Badge tone="danger-solid">{t('status.differences')}</Badge>
            <p className="mt-2 font-mono text-2xl font-semibold tabular-nums text-ink">
              {ils(totals.leakIls > 0 ? totals.leakIls : Math.max(totals.differenceIls, 0))}
            </p>
            {heroCaption ? <p className="text-xs text-muted" data-testid="xmatch-hero-caption">{heroCaption}</p> : null}
            {/* The copy follows the sign: "billed more than delivered" only when it is. */}
            <p className="mt-2 text-sm text-muted">
              {totals.differenceIls > 0
                ? t('status.differencesBody', { amount: ils(totals.differenceIls) })
                : t('status.differencesBodyLines')}
            </p>
          </div>
          <div className="print:hidden">
            {/* TODO(H-03): link to the supplier's claim letter (W2-10) instead, once the claims page includes ריכוז findings. */}
            <PrintButton label={t('print')} primary scope="xmatch" />
          </div>
        </Card>
      ) : proposal.status === 'pending' ? (
        // T4 (G-04 Q6, owner 11.11 (ב)): a listed note is still being counted —
        // neutral until counting ends, never the green "matched".
        <Card padding="md" className="mb-4 flex items-start gap-3" data-testid="xmatch-pending">
          <Clock className="mt-0.5 h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
          <div>
            <p className="font-semibold text-ink">{t('status.pending')}</p>
            <p className="text-sm text-muted">{t('status.pendingBody')}</p>
          </div>
        </Card>
      ) : proposal.status === 'matched' ? (
        // T3: good news — calm green.
        <Card padding="md" className="mb-4 flex items-start gap-3" data-testid="xmatch-matched">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
          <div>
            <p className="font-semibold text-primary">{t('status.matched')}</p>
            <p className="text-sm text-muted">{t('status.matchedBody')}</p>
          </div>
        </Card>
      ) : (
        <Card padding="md" className="mb-4 flex items-start gap-3" data-testid="xmatch-none">
          <Truck className="mt-0.5 h-5 w-5 shrink-0 text-muted" aria-hidden="true" />
          <div>
            <p className="font-semibold text-ink">{t('status.none')}</p>
            <p className="text-sm text-muted">{t('status.noneBody')}</p>
          </div>
        </Card>
      )}

      {missing}

      {review.length > 0 || pending.length > 0 ? (
        <div className="mb-6 print:hidden" data-testid="xmatch-review">
          <h3 className="mb-1 text-sm font-semibold text-ink">{t('review.title')}</h3>
          <p className="mb-2 text-xs text-muted">{t('review.body')}</p>
          <ul className="space-y-2">
            {review.map((r, i) => (
              <li
                key={`${r.flag}-${r.noteNumber ?? 'month'}-${i}`}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-sm"
                data-testid={`xmatch-review-${r.flag}`}
              >
                <Badge tone={REVIEW_TONE[r.tier]}>{t(`review.${r.flag}`)}</Badge>
                <span className="text-ink">
                  <bdi>{reviewParts(r).join(' · ')}</bdi>
                </span>
              </li>
            ))}
            {pending.map((p) => (
              <li
                key={`pending-${p.number}`}
                className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-sm"
                data-testid="xmatch-review-pending"
              >
                <Badge tone="neutral">{t('review.pending')}</Badge>
                <span className="text-ink">
                  <bdi>{[t('finding.note', { number: p.number }), p.billedIls == null ? null : t('review.billed', { amount: ils(p.billedIls) })].filter(Boolean).join(' · ')}</bdi>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {proposal.deliveryNotes.length > 0 ? (
        <div className={onScreen} data-testid="xmatch-notes-block">
          <dl className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="xmatch-totals">
            {[
              [t('totals.notes'), ils(totals.deliveryNotesIls)],
              [t('totals.invoice'), ils(totals.invoiceSubtotalIls)],
              [t('totals.difference'), totals.differenceIls < 0 ? `${t('set.less')} ${ils(-totals.differenceIls)}` : ils(totals.differenceIls)],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-xl border border-line bg-surface-2 px-4 py-3">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
                  {/* bdi: the amount keeps its own direction beside a word ("פחות 10.00 ₪"). */}
                  <bdi className="whitespace-nowrap">{value}</bdi>
                </dd>
              </div>
            ))}
          </dl>
          {proposal.byContract ? <p className="-mt-3 mb-6 text-xs text-muted" data-testid="xmatch-by-contract">{t('totals.byContract')}</p> : null}

          <h3 className="mb-2 text-sm font-semibold text-ink">{t('notes.title')}</h3>
          {/* Phone: one card per note, so the Δ and the state are never clipped. */}
          <ul className="mb-6 space-y-2 md:hidden" data-testid="xmatch-note-cards">
            {proposal.deliveryNotes.map((n) => (
              <li key={n.grId} className="rounded-xl border border-line bg-surface px-3 py-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs text-ink">{n.number ?? <CellStateView state="na" />}</span>
                  <span className="text-xs text-muted">{day(n.receivedAt)}</span>
                  {stateOf(n)}
                </div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span className="font-mono tabular-nums text-ink">{valueOf(n)}</span>
                  {billedOf(n.number) ? <bdi className="text-xs text-muted">{t('review.billed', { amount: billedOf(n.number)! })}</bdi> : null}
                  {n.deltaIls > 0 ? <span className="font-mono font-semibold tabular-nums text-ink">{ils(n.deltaIls)}</span> : null}
                </div>
                {findingsOf(n.number).map((f, i) => (
                  <p key={i} className={`mt-1 text-xs ${f.noteSum ? 'text-ink' : 'text-danger'}`}>
                    {findingText(f)}
                  </p>
                ))}
              </li>
            ))}
          </ul>
          <div
            className="relative mb-6 hidden max-w-full rounded-xl border border-line md:block"
            tabIndex={0}
            role="region"
            aria-label={t('notes.title')}
          >
            <table className="w-full text-sm" data-testid="xmatch-notes">
              <thead className="bg-surface-2 text-xs text-muted">
                <tr>
                  <th scope="col" className={`${cell} text-start font-semibold`}>{t('notes.number')}</th>
                  <th scope="col" className={`${cell} text-start font-semibold`}>{t('notes.date')}</th>
                  <th scope="col" className={`${cell} text-start font-semibold`}>{t('notes.po')}</th>
                  <th scope="col" className={`${cell} text-end font-semibold`}>{t('notes.value')}</th>
                  {sums.size > 0 ? <th scope="col" className={`${cell} text-end font-semibold`}>{t('notes.billed')}</th> : null}
                  {noteDeltas ? <th scope="col" className={`${cell} text-end font-semibold`}>{t('notes.delta')}</th> : null}
                  {noteStates ? <th scope="col" className={`${cell} text-end font-semibold`}>{t('notes.state')}</th> : null}
                </tr>
              </thead>
              <tbody>
                {proposal.deliveryNotes.flatMap((n) => {
                  const rows = [
                    <tr key={n.grId} className="border-t border-line">
                      <td className={`${cell} font-mono text-xs text-ink`}>{n.number ?? <CellStateView state="na" />}</td>
                      <td className={`${cell} text-ink`}>{day(n.receivedAt)}</td>
                      <td className={`${cell} font-mono text-xs text-muted`}>{n.poRef ?? t('notes.noRef')}</td>
                      <td className={`${cell} text-end font-mono tabular-nums text-ink`}>{valueOf(n)}</td>
                      {sums.size > 0 ? (
                        <td className={`${cell} text-end font-mono tabular-nums text-ink`}>{billedOf(n.number) ?? <CellStateView state="na" />}</td>
                      ) : null}
                      {noteDeltas ? (
                        <td className={`${cell} text-end font-mono tabular-nums ${n.deltaIls > 0 ? 'font-semibold text-ink' : 'text-muted'}`}>
                          {n.deltaIls > 0 ? ils(n.deltaIls) : <CellStateView state="na" />}
                        </td>
                      ) : null}
                      {noteStates ? <td className={`${cell} text-end`}>{stateOf(n)}</td> : null}
                    </tr>,
                  ];
                  const fs = findingsOf(n.number);
                  if (fs.length > 0) {
                    rows.push(
                      <tr key={`${n.grId}-f`} data-testid="xmatch-note-finding">
                        <td colSpan={4 + (noteStates ? 1 : 0) + (noteDeltas ? 1 : 0) + (sums.size > 0 ? 1 : 0)} className={`px-3 pb-2 text-xs ${fs.every((f) => f.noteSum) ? 'text-ink' : 'text-danger'}`}>
                          {fs.map((f) => findingText(f)).join(' · ')}
                        </td>
                      </tr>,
                    );
                  }
                  return rows;
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {proposal.products.length > 0 ? (
        <>
          <h3 className="mb-2 text-sm font-semibold text-ink">{t('products.title')}</h3>
          <div className="relative max-w-full overflow-x-auto rounded-xl border border-line" tabIndex={0} role="region" aria-label={t('products.title')}>
            <table className={`w-full text-sm ${productStates ? 'min-w-[36rem]' : 'min-w-[32rem]'}`} data-testid="xmatch-products">
              <thead className="bg-surface-2 text-xs text-muted">
                <tr>
                  <th scope="col" className={`${cell} text-start font-semibold`}>{t('products.product')}</th>
                  <th scope="col" className={`${cell} text-end font-semibold`}>{t('products.received')}</th>
                  <th scope="col" className={`${cell} text-end font-semibold`}>{t('products.billed')}</th>
                  <th scope="col" className={`${cell} text-end font-semibold`}>{t('products.poPrice')}</th>
                  <th scope="col" className={`${cell} text-end font-semibold`}>{t('products.billedPrice')}</th>
                  <th scope="col" className={`${cell} text-end font-semibold`}>{t('products.delta')}</th>
                  {productStates ? (
                    <th scope="col" className={`${cell} text-end font-semibold`}>
                      <span className="sr-only">{t('notes.state')}</span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {proposal.products.map((p) => {
                  const name = p.name ? displayName(p.name, p.nameEn, locale).primary : t('products.unnamed');
                  return (
                    <tr key={p.key} className="border-t border-line">
                      <td className={`${cell} font-medium text-ink`}>
                        {name}
                        {p.unit ? (
                          <span className="ms-1 text-xs text-subtle">
                            (<UnitText unit={p.unit} />)
                          </span>
                        ) : null}
                      </td>
                      <td className={`${cell} text-end font-mono tabular-nums text-ink`}>{num(p.qtyReceived)}</td>
                      <td className={`${cell} text-end font-mono tabular-nums text-ink`}>{num(p.qtyBilled)}</td>
                      <td className={`${cell} text-end font-mono tabular-nums text-muted`}>{p.poPrice != null ? price(p.poPrice) : <CellStateView state="na" />}</td>
                      <td className={`${cell} text-end font-mono tabular-nums text-muted`}>{p.billedPrice != null ? price(p.billedPrice) : <CellStateView state="na" />}</td>
                      <td className={`${cell} text-end font-mono tabular-nums ${p.deltaIls > 0 ? 'font-semibold text-ink' : 'text-muted'}`}>
                        {p.deltaIls > 0 ? ils(p.deltaIls) : <CellStateView state="na" />}
                      </td>
                      {productStates ? (
                        <td className={`${cell} text-end`}>
                          {p.status !== 'ok' ? <Badge tone={PRODUCT_TONE[p.status]}>{t(`products.${p.status}`)}</Badge> : null}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
      {release}
    </section>
  );
}
