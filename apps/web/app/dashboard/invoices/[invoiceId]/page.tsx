import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { auth } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { Badge, LinkButton } from '@/lib/components';
import { StatusChip, StatusDot } from '@/lib/components/feedback';
import { formatDate } from '@/lib/i18n/format';
import { vat } from '@/lib/i18n/messages/vat';
import { enabledFeatures } from '@/lib/ingest/features';
import { formatIls } from '@/lib/money';
import { resolveScan } from '@/lib/supabase/server';
import { getLocale, getT } from '@/lib/i18n/server';
import { invoices } from '@/lib/i18n/messages/invoices';
import { approvals } from '@/lib/i18n/messages/approvals';
import { consolidated as consolidatedNs } from '@/lib/i18n/messages/consolidated';
import { discrepancyLabel, toleranceLabel, resolutionLabel } from '../../approvals/vocab';
import { overContractBadgesForInvoice } from '../../contracts/over-contract';
import { InvoiceCorrection } from './correction-client';
import { dockPriceNotesForInvoice, mergeLineBadges } from './dock-price-notes';
import { ConsolidatedPanel } from './consolidated-panel';
import { AllocationField } from './allocation-field';
import { Cockpit, type CockpitCopy, type CockpitFrom } from './cockpit';
import { loadDetail } from './load';
import { anyFailed, settled, valueOf } from './partial';
import { holdReasonKeys } from '../hold-reasons';

export const dynamic = 'force-dynamic';

/** Year·month in Israel time (the register's month rule). */
const ilMonth = (d: Date) => {
  const [y, m] = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' })
    .format(d)
    .split('-')
    .map(Number);
  return y! * 12 + (m! - 1);
};
/** The register month for [ / ]: `?month=` from the register, else the invoice's own month (≤ 0, ≥ −24). */
function queueMonthOf(param: string | undefined, invoiceDate: Date | string | null): number {
  const raw = param != null ? Number.parseInt(param, 10) : invoiceDate ? ilMonth(new Date(invoiceDate)) - ilMonth(new Date()) : 0;
  return Number.isFinite(raw) ? Math.max(-24, Math.min(0, raw)) : 0;
}

const FROM: readonly CockpitFrom[] = ['approvals', 'payRun', 'inbox', 'register', 'leaks'];
const FROM_HREF: Record<CockpitFrom, string> = {
  approvals: '/dashboard/approvals',
  payRun: '/dashboard/approvals/pay-run',
  inbox: '/dashboard/inbox',
  register: '/dashboard/invoices',
  leaks: '/dashboard/leaks',
};

export async function generateMetadata({ params }: { params: Promise<{ invoiceId: string }> }): Promise<Metadata> {
  const { invoiceId } = await params;
  const d = await loadDetail(invoiceId);
  if (!d) return {};
  const locale = await getLocale();
  const supplier = locale === 'en' && d.supplierNameEn ? d.supplierNameEn : d.supplierName;
  return { title: [d.invoiceNumber, supplier].filter(Boolean).join(' · ') || undefined };
}

/**
 * W2-02 · the invoice cockpit (approvals-39/40/41/48, exec-desktop-02): the
 * document at the start edge, the three-way lines beside it with the ₪ gap,
 * flagged lines expanded, one "decide" CTA, and an explicit OCR edit mode that
 * re-matches on save. Owner, manager, bookkeeper (receiver/chef never: nav gate).
 */
export default async function InvoiceCockpitPage({
  params,
  searchParams,
}: {
  params: Promise<{ invoiceId: string }>;
  searchParams: Promise<{ from?: string; view?: string; month?: string }>;
}) {
  const [{ invoiceId }, sp] = await Promise.all([params, searchParams]);
  const detail = await loadDetail(invoiceId);
  if (!detail) notFound();

  const caller = await createServerCaller();
  const [locale, t, ta, session] = await Promise.all([getLocale(), getT(invoices), getT(approvals), auth()]);
  const role = session?.user?.role ?? null;
  const restaurantId = session?.user?.restaurantId ?? null;
  const finance = role === 'owner' || role === 'manager' || role === 'bookkeeper';
  // OCR edits go through receiving.updateInvoice* (manager tier until W2-05 grants
  // `invoice.correct`); the re-match is already on `invoice.correct` (bookkeeper too).
  const canEdit = role === 'owner' || role === 'manager';
  const canRematch = finance;

  const features = restaurantId ? await enabledFeatures(restaurantId) : [];
  // One read of the invoice: the correction, the SKUs and the stored file's path all come from it.
  const invoiceRead = caller.receiving.getInvoice({ invoiceId });
  const [invoice, overContract, dockPrice, tc, vatRes, proposalRes, scan, needsRes, queueRes, historyRes] = await Promise.all([
    invoiceRead,
    // Wave-1 line badges — {} when the flag/role is off.
    overContractBadgesForInvoice(invoiceId),
    dockPriceNotesForInvoice(invoiceId),
    getT(consolidatedNs),
    // VAT at risk and the consolidated cross-match are ₪ reads: a failure is an
    // in-shell error with retry, never a silent "nothing here" (approvals-45).
    finance && features.includes('vatAtRisk') ? settled(caller.owner.vatAtRisk({ period: 'all', invoiceId })) : Promise.resolve(null),
    finance && detail.consolidated ? settled(caller.consolidated.proposal({ invoiceId })) : Promise.resolve(null),
    // A file that cannot be resolved is null here; the screen then says it cannot show it (with a
    // retry), never "no file" (`detail.hasImage` stays true).
    detail.hasImage && restaurantId
      ? resolveScan(invoiceId, restaurantId, async () => (await invoiceRead).rawImageUrl ?? null).catch(() => null)
      : Promise.resolve(null),
    // #222: a held invoice says why (S13 review reasons; link-only holds are G-08's). No ₪; finance roles only.
    finance ? settled(caller.invoices.needsLines()) : Promise.resolve(null),
    // INV-01: the open gaps are the desk's own rows (the ₪0 twin is never one), asked only for a role that
    // may read the queue: the receiver may read the invoice and is refused the queue (routers/approvals.ts).
    finance ? settled(caller.approvals.myQueue({ scope: 'all', invoiceIds: [invoiceId], limit: 100 })) : Promise.resolve(null),
    // INV-01: the invoice's story (INV-00's read: roles, never names).
    finance ? settled(caller.invoices.history({ invoiceId })) : Promise.resolve(null),
  ]);
  const vatRow = valueOf(vatRes)?.rows[0] ?? null;
  const tv = vatRow ? await getT(vat) : null;
  const proposal = valueOf(proposalRes);
  // A failed read is "couldn't load" (neutral T4 + retry), never ₪0 / "nothing at risk" / "not held" (G-16).
  const partialError = anyFailed(vatRes, proposalRes, needsRes, queueRes, historyRes);
  const held = valueOf(needsRes)?.rows.find((r) => r.id === invoiceId && r.reviewReasons.length > 0) ?? null;
  const fieldMounted = finance && features.includes('vatAtRisk');

  const from: CockpitFrom = FROM.includes(sp.from as CockpitFrom) ? (sp.from as CockpitFrom) : 'register';
  const supplier = locale === 'en' && detail.supplierNameEn ? detail.supplierNameEn : detail.supplierName;
  const types = new Set([...detail.lines.flatMap((l) => l.findings), ...detail.headerFindings].map((f) => f.type));
  const tolerances = new Set([...detail.lines.flatMap((l) => l.findings), ...detail.headerFindings].map((f) => f.toleranceUsed ?? ''));
  const statuses = new Set([...detail.lines.flatMap((l) => l.findings), ...detail.headerFindings].map((f) => f.resolutionStatus));

  const copy: CockpitCopy = {
    back: t('cockpit.back'),
    fromLabel: t(`cockpit.from.${from}`),
    fromHref: FROM_HREF[from] + (from === 'register' && sp.view ? `?view=${encodeURIComponent(sp.view)}` : ''),
    notCounted: t('cockpit.notCounted'),
    col: {
      item: t('cockpit.item'),
      ordered: t('cockpit.ordered'),
      received: t('cockpit.received'),
      billed: t('cockpit.billed'),
      expected: t('cockpit.expected'),
      invoicePrice: t('cockpit.invoicePrice'),
      gap: t('cockpit.gap'),
    },
    source: {
      po_price: t('cockpit.expectedSource.po_price'),
      receipt: t('cockpit.expectedSource.receipt'),
      invoice: t('cockpit.expectedSource.invoice'),
    },
    noGaps: t('cockpit.noGaps'),
    headerFindings: t('cockpit.headerFindings'),
    review: t('cockpit.review'),
    lowConfidence: t('cockpit.lowConfidence'),
    editMode: t('cockpit.editMode'),
    exitEdit: t('cockpit.exitEdit'),
    duplicateTemplate: t('cockpit.duplicate', { number: '{number}' }),
    prev: t('cockpit.prev'),
    next: t('cockpit.next'),
    keysHint: t('cockpit.keysHint'),
    flow: {
      label: t('cockpit.flow.label'),
      po: t('cockpit.flow.po'),
      gr: t('cockpit.flow.gr'),
      invoice: t('cockpit.flow.invoice'),
      claim: t('cockpit.flow.claim'),
      missing: t('cockpit.flow.missing'),
    },
    findingType: Object.fromEntries([...types].map((ty) => [ty, discrepancyLabel(ta, ty)])),
    tolerance: Object.fromEntries([...tolerances].filter(Boolean).map((x) => [x, t('cockpit.tolerance', { t: toleranceLabel(ta, x) })])),
    resolution: Object.fromEntries([...statuses].map((s) => [s, resolutionLabel(ta, s)])),
  };

  // G-09 (round 6): a page of this invoice still waits for a decision in the inbox — held, act now (T2).
  const pageQuestion = finance ? await caller.ingest.pageQuestionOf({ invoiceId }).catch(() => null) : null;

  return (
    <div>
      <Cockpit
        loadFailed={partialError}
        retryHref={`/dashboard/invoices/${invoiceId}?from=${from}`}
        nowIso={new Date().toISOString()}
        notes={
          pageQuestion ? (
        // G-09: a page of this invoice waits for a person in the inbox — held until answered.
        <div
          key="page-question"
          role="note"
          data-testid="invoice-page-question"
          className="flex flex-wrap items-center gap-3 rounded-2xl border border-warn/40 bg-surface p-4 shadow-card"
        >
          <Badge tone={pageQuestion.flag === 'page_duplicate' ? 'danger-solid' : 'warning-solid'}>{t('pageQuestion.badge')}</Badge>
          <p className="min-w-0 flex-1 text-sm text-ink">{t('pageQuestion.body')}</p>
          <LinkButton href={`/dashboard/inbox/compare?invoice=${invoiceId}`} size="sm" variant="primary" className="touch-target">
            {t('pageQuestion.cta')}
          </LinkButton>
        </div>
          ) : null
        }
        detail={detail}
        queue={valueOf(queueRes) ?? null}
        queueFailed={queueRes?.ok === false}
        history={valueOf(historyRes) ?? null}
        historyFailed={historyRes?.ok === false}
        skuByLine={Object.fromEntries(invoice.lines.map((l) => [l.id, l.supplierSku ?? null]))}
        features={features}
        supplierName={supplier ?? ''}
        invoiceNumber={detail.invoiceNumber ?? null}
        fromParam={typeof sp.from === 'string' ? sp.from : null}
        title={[detail.invoiceNumber, supplier].filter(Boolean).join(' · ') || t('correction.title')}
        locale={locale}
        view={sp.view ?? null}
        queueMonth={queueMonthOf(sp.month, detail.invoiceDate)}
        copy={copy}
        scan={scan ? { src: scan.signedUrl, mimeType: scan.mimeType } : null}
        showMoney={finance}
        canRematch={canRematch && !detail.consolidated}
        // Open in edit mode while there is nothing to decide yet: still being read, or no lines
        // (a failed read that a person has already completed opens on the lines, like #222's list).
        startEditing={invoice.status === 'ocr_pending' || invoice.lines.length === 0}
        fieldMounted={fieldMounted}
        // Today's held-reasons note and VAT note, inside the payment block (their test ids kept).
        paymentNotes={
          held || (vatRow && vatRow.vatAtRisk !== null && tv) ? (
            <div key="payment-notes" className="space-y-2.5">
              {held ? (
                <div role="note" data-testid="invoice-held-reasons" className="rounded-control bg-surface-2 px-3 py-2.5">
                  {/* The bookkeeper can't edit here — the owner or manager reviews it. */}
                  <p className="text-sub font-semibold text-ink">{t(canEdit ? 'needsLines.heldTitle' : 'needsLines.heldTitleReadOnly')}</p>
                  <ul className="mt-2 flex flex-wrap gap-1">
                    {holdReasonKeys(held.reviewReasons).map((k) => (
                      <li key={k}>
                        <StatusChip tone="neutral" emphasis="subtle" shape="control" icon={null} label={t(`needsLines.held.${k}`)} />
                      </li>
                    ))}
                  </ul>
                  {/* Owner/manager only: the bookkeeper can't open the supplier pages. */}
                  {canEdit && held.supplierId && held.reviewReasons.includes('supplier_id_mismatch') ? (
                    <Link
                      href={`/dashboard/suppliers/${held.supplierId}`}
                      data-testid="invoice-held-supplier-link"
                      className="mt-2 inline-flex min-h-6 items-center text-sub font-semibold text-primary underline underline-offset-4 max-lg:min-h-11"
                    >
                      {t('needsLines.supplierDetails')}
                    </Link>
                  ) : null}
                </div>
              ) : null}
              {vatRow && vatRow.vatAtRisk !== null && tv ? (
                // A missing allocation number waits for an action: an amber dot, and the ₪ in ink (SPEC §2.3).
                <div role="note" data-testid="invoice-vat-at-risk" className="flex items-start gap-2.5 rounded-control bg-surface-2 px-3 py-2.5">
                  <StatusDot tone="warn" className="mt-1.5" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sub font-semibold text-ink">{tv('invoice.badge', { amount: formatIls(vatRow.vatAtRisk, { locale }) })}</p>
                    <p className="mt-0.5 text-sub text-ink">{vatRow.allocationNumber ? tv('invoice.invalid') : tv('invoice.missing')}</p>
                    <p className="mt-0.5 text-caption text-muted">
                      {vatRow.daysLeft >= 0
                        ? tv('invoice.deadline', { date: formatDate(vatRow.deductionDeadline, locale) })
                        : tv('invoice.closed', { date: formatDate(vatRow.deductionDeadline, locale) })}
                    </p>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null
        }
        // AU-08 (A13): the allocation-number field's one mount (pull request 341), moved unchanged into the
        // payment block's named wrapper — behind vatAtRisk, finance roles (writes: owner + bookkeeper).
        allocationField={
          fieldMounted ? (
            // Keyed, as every node the page hands the screen: React checks the keys of a node a server
            // component passes down when the client draws it beside others.
            <div key="allocation-slot" data-testid="invoice-allocation-slot">
              <AllocationField invoiceId={invoiceId} />
            </div>
          ) : null
        }
        // A חשבונית מרכזת: its cross-match, after the gap cards and the payment block.
        consolidated={
          proposal ? (
            <ConsolidatedPanel key="consolidated" proposal={proposal} t={tc} locale={locale} supplierName={invoice.supplierName} invoiceNumber={invoice.invoiceNumber} />
          ) : null
        }
        editor={
          <InvoiceCorrection
            invoice={invoice}
            canEdit={canEdit}
            canRematch={canRematch}
            lineBadges={mergeLineBadges(overContract, dockPrice)}
          />
        }
      />
    </div>
  );
}
