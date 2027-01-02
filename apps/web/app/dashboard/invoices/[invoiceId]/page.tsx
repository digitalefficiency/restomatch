import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { auth } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { Badge, LinkButton } from '@/lib/components';
import { StatusChip, StatusDot } from '@/lib/components/feedback';
import { vat } from '@/lib/i18n/messages/vat';
import { enabledFeatures } from '@/lib/ingest/features';
import { formatIls } from '@/lib/money';
import { resolveScan } from '@/lib/supabase/server';
import { getLocale, getT } from '@/lib/i18n/server';
import { invoices } from '@/lib/i18n/messages/invoices';
import { consolidated as consolidatedNs } from '@/lib/i18n/messages/consolidated';
import { overContractBadgesForInvoice } from '../../contracts/over-contract';
import { InvoiceCorrection } from './correction-client';
import { WalkInReview } from '../../receiving/walk-in-review';
import { dockPriceNotesForInvoice, mergeLineBadges } from './dock-price-notes';
import { ConsolidatedPanel } from './consolidated-panel';
import { ConsolidatedRelease } from './consolidated-release';
import { releaseState } from './release-state';
import { ConsolidatedSet } from './consolidated-set';
import { DeliveryNotePaper } from './delivery-note-paper';
import { MissingNotes } from './missing-notes';
import { SupplierQuestion } from './supplier-question';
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
  searchParams: Promise<{ from?: string; view?: string; month?: string; edit?: string }>;
}) {
  const [{ invoiceId }, sp] = await Promise.all([params, searchParams]);
  const detail = await loadDetail(invoiceId);
  if (!detail) notFound();

  const caller = await createServerCaller();
  const [locale, t, session] = await Promise.all([getLocale(), getT(invoices), auth()]);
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
  // The allocation field's own read comes with the page, after the read it stands beside (not next to it: no
  // further connection), so the field is in the first paint. When it fails the field asks for itself.
  const vatRead = finance && features.includes('vatAtRisk') ? settled(caller.owner.vatAtRisk({ period: 'all', invoiceId })) : Promise.resolve(null);
  const caseRead = vatRead.then((r) => (r ? settled(caller.vat.invoiceCase({ invoiceId })) : null));
  const [invoice, overContract, dockPrice, tc, vatRes, proposalRes, releaseRes, scan, needsRes, queueRes, historyRes, caseRes, walkInRes] = await Promise.all([
    invoiceRead,
    // Wave-1 line badges — {} when the flag/role is off.
    overContractBadgesForInvoice(invoiceId),
    dockPriceNotesForInvoice(invoiceId),
    getT(consolidatedNs),
    // VAT at risk and the consolidated cross-match are ₪ reads: a failure is an
    // in-shell error with retry, never a silent "nothing here" (approvals-45).
    vatRead,
    finance && detail.consolidated ? settled(caller.consolidated.proposeSet({ invoiceId })) : Promise.resolve(null),
    finance && detail.consolidated ? settled(caller.consolidated.releaseView({ invoiceId })) : Promise.resolve(null),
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
    caseRead,
    // Goods that came without an order (owner decision 21): what was counted, and the owner's or management's answer.
    canEdit ? caller.walkIn.forInvoice({ invoiceId }).catch(() => null) : Promise.resolve(null),
  ]);
  const walkInAnswer = walkInRes && walkInRes.state !== 'confirmed' ? walkInRes : null;
  const vatRow = valueOf(vatRes)?.rows[0] ?? null;
  const tv = vatRow ? await getT(vat) : null;
  // AU-09: the cross-match is read against the notes the invoice covers (every open note when no set fits).
  const noteSet = valueOf(proposalRes);
  // Owner decision 01.01.2027: its release for payment, also when it could not be compared with any note.
  const releaseView = valueOf(releaseRes);
  const release =
    releaseView && releaseState(releaseView) ? (
      <ConsolidatedRelease
        key="release"
        invoiceId={invoiceId}
        view={releaseView}
        supplierName={(locale === 'en' && detail.supplierNameEn) || detail.supplierName}
        totalAgorot={detail.totalInclVatAgorot ?? null}
        compared={!!noteSet}
      />
    ) : null;
  // A failed read is "couldn't load" (neutral T4 + retry), never ₪0 / "nothing at risk" / "not held" (G-16).
  const partialError = anyFailed(vatRes, proposalRes, releaseRes, needsRes, queueRes, historyRes);
  const held = valueOf(needsRes)?.rows.find((r) => r.id === invoiceId && r.reviewReasons.length > 0) ?? null;
  const fieldMounted = finance && features.includes('vatAtRisk');

  const from: CockpitFrom = FROM.includes(sp.from as CockpitFrom) ? (sp.from as CockpitFrom) : 'register';
  // "נסו שוב" opens this very address again: the origin, the list's view and its month as they were (a
  // bare address stays bare, so the retry never turns the stepping on).
  const again = new URLSearchParams();
  for (const k of ['from', 'view', 'month'] as const) {
    const v = sp[k];
    if (typeof v === 'string' && v) again.set(k, v);
  }
  const retryQuery = again.toString();
  const back = new URLSearchParams();
  if (typeof sp.view === 'string' && sp.view) back.set('view', sp.view);
  if (typeof sp.month === 'string' && /^-?\d+$/.test(sp.month)) back.set('month', sp.month);
  const listQuery = back.toString();
  const supplier = locale === 'en' && detail.supplierNameEn ? detail.supplierNameEn : detail.supplierName;

  const copy: CockpitCopy = {
    back: t('cockpit.back'),
    fromLabel: t(`cockpit.from.${from}`),
    // Back to the list's own place: its view and its month, as the list's links carry them.
    fromHref: FROM_HREF[from] + (from === 'register' && listQuery ? `?${listQuery}` : ''),
    // Who cannot correct opens the same data to read it (UI-14): the button promises no more than that.
    editMode: t(canEdit ? 'cockpit.editMode' : 'cockpit.showData'),
    exitEdit: t(canEdit ? 'cockpit.exitEdit' : 'cockpit.hideData'),
    duplicateTemplate: t('cockpit.duplicate', { number: '{number}' }),
    prev: t('cockpit.prev'),
    next: t('cockpit.next'),
    keysHint: t('cockpit.keysHint'),
  };

  // G-09 (round 6): a page of this invoice still waits for a decision in the inbox — held, act now (T2).
  // AU-02: a read invoice with no supplier asks whose it is (the printed ח״פ suggests one).
  // AU-10: may be a copy of another invoice. Bookkeeping answers it too, so the note says it waits for them.
  const [pageQuestion, supplierQuestion, copyQuestion] = finance
    ? await Promise.all([
        caller.ingest.pageQuestionOf({ invoiceId }).catch(() => null),
        detail.supplierId ? null : caller.ingest.supplierSuggestionOf({ invoiceId }).catch(() => null),
        held || detail.duplicateOf ? caller.ingest.copyQuestionOf({ invoiceId }).catch(() => null) : null,
      ])
    : [null, null, null];
  // The notes a month invoice lists that no receipt carries: a person says which receipt each one is.
  const missingNotes = noteSet && finance ? await caller.consolidated.missingNotes({ invoiceId }).catch(() => null) : null;
  const theirsToAnswer = supplierQuestion !== null || (copyQuestion !== null && copyQuestion.state !== 'copy');

  return (
    <div>
      <Cockpit
        loadFailed={partialError}
        retryHref={`/dashboard/invoices/${invoiceId}${retryQuery ? `?${retryQuery}` : ''}`}
        nowIso={new Date().toISOString()}
        notes={
          (walkInAnswer || pageQuestion || supplierQuestion || detail.creditNote === 'waiting' || detail.deliveryNote) && !detail.confirmedCopy ? (
            <div key="notes" className="space-y-4">
              {walkInAnswer ? <WalkInReview key="walk-in" review={walkInAnswer} invoiceId={invoiceId} place="invoice" /> : null}
              {detail.creditNote === 'waiting' ? (
                // A supplier's credit note: recorded or returned to the invoices on the credits desk, when there is one.
                <div key="credit-note" role="note" data-testid="invoice-credit-note" className="flex flex-wrap items-center gap-3 rounded-card border border-line-rule bg-surface px-4 py-3">
                  <p className="min-w-0 flex-1 text-body-sm text-ink">{t('creditNote.body')}</p>
                  {finance && features.includes('recovery') ? (
                    <LinkButton href="/dashboard/recovery#credit-documents" size="sm" variant="secondary" className="max-lg:min-h-11">
                      {t('creditNote.cta')}
                    </LinkButton>
                  ) : null}
                </div>
              ) : null}
              {detail.deliveryNote ? <DeliveryNotePaper invoiceId={invoiceId} number={detail.deliveryNote.number} canRule={finance} /> : null}
              {supplierQuestion ? <SupplierQuestion invoiceId={invoiceId} suggestion={supplierQuestion.suggestion} /> : null}
              {pageQuestion ? (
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
              ) : null}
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
        // A month invoice that lists only its notes has none to add: it opens on the comparison.
        canFixNumber={canEdit}
        startEditing={(sp.edit === '1' && canEdit) || invoice.status === 'ocr_pending' || (invoice.lines.length === 0 && !detail.deliveryNote?.number && !noteSet?.chosen.noteSums)}
        fieldMounted={fieldMounted}
        // Today's held-reasons note and VAT note, inside the payment block (their test ids kept).
        paymentNotes={
          held || (vatRow && vatRow.vatAtRisk !== null && tv) ? (
            <div key="payment-notes" className="space-y-2.5">
              {held ? (
                <div role="note" data-testid="invoice-held-reasons" className="rounded-control bg-surface-2 px-3 py-2.5">
                  {/* The bookkeeper can't edit here — the owner or manager reviews it. The supplier question and "the same invoice?" are the bookkeeper's too. */}
                  <p className="text-sub font-semibold text-ink">{t(canEdit || theirsToAnswer ? 'needsLines.heldTitle' : 'needsLines.heldTitleReadOnly')}</p>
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
                // A missing allocation number waits for an action: an amber dot, and the ₪ at risk in ink
                // (SPEC §2.3). The note is drawn only where the allocation field is mounted (the same
                // feature and roles), and the field says the number's state and the deadline: said once.
                <div role="note" data-testid="invoice-vat-at-risk" className="flex items-center gap-2.5 rounded-control bg-surface-2 px-3 py-2.5">
                  <StatusDot tone="warn" />
                  <p className="min-w-0 flex-1 text-sub font-semibold text-ink">
                    {/* To the agora, as the block's own VAT figure above it: the same money at one precision. */}
                    {tv('invoice.badge', { amount: formatIls(vatRow.vatAtRisk, { locale, maximumFractionDigits: 2 }) })}
                  </p>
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
              <AllocationField invoiceId={invoiceId} initial={caseRes?.ok ? caseRes.value : undefined} />
            </div>
          ) : null
        }
        // A חשבונית מרכזת: its cross-match, after the gap cards and the payment block.
        consolidated={
          noteSet && !detail.confirmedCopy ? (
            <ConsolidatedPanel
              key="consolidated"
              proposal={noteSet.chosen}
              t={tc}
              locale={locale}
              supplierName={invoice.supplierName}
              invoiceNumber={invoice.invoiceNumber}
              set={<ConsolidatedSet data={noteSet} t={tc} locale={locale} />}
              missing={missingNotes && missingNotes.notes.length > 0 ? <MissingNotes invoiceId={invoiceId} data={missingNotes} inGap={noteSet.chosen.status === 'differences'} /> : null}
              release={release}
            />
          ) : (
            release
          )
        }
        editor={
          <InvoiceCorrection
            // The question above says it already, with what can be done about it.
            invoice={copyQuestion ? { ...invoice, duplicateOf: null } : invoice}
            canEdit={canEdit}
            canRematch={canRematch}
            // The very read that makes the task of management and of the owner: "already waits" is said only when it does.
            waits={valueOf(needsRes)?.rows.some((r) => r.id === invoiceId) ?? false}
            lineBadges={mergeLineBadges(overContract, dockPrice)}
          />
        }
      />
    </div>
  );
}
