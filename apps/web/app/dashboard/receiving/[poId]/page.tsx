import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { TRPCError } from '@trpc/server';
// The engine's own quantity tolerance — the UI reads it, never redefines it (AGENTS.md).
import { DEFAULT_TOLERANCES } from '@restomatch/matching';
import { auth } from '@/auth';
import { createServerCaller } from '@/lib/trpc/server';
import { getAppLocale, getLocale, getT } from '@/lib/i18n/server';
import { isReceiverLocale } from '@/lib/i18n/config';
import { receiving } from '@/lib/i18n/messages/receiving';
import { enabledFeatures } from '@/lib/ingest/features';
import { deliveriesHref } from '@/lib/nav/deliveries';
import { ReceiverPwa } from '@/lib/pwa/ReceiverPwa';
import { ReceivingWizard, type ReceiptForClient } from './wizard';
import { localizePoLines, type LocalNames } from './_localize';

export const dynamic = 'force-dynamic';

export default async function ReceivingPoPage({
  params,
}: {
  params: Promise<{ poId: string }>;
}) {
  const { poId } = await params;
  const caller = await createServerCaller();
  const session = await auth();
  const restaurantId = session?.user?.restaurantId ?? null;
  const userId = session?.user?.id ?? null;
  // Owner decision (REVIEW-REPORT §8 #6): the receiver and the chef see no ₪ at the
  // dock — quantities, units, supplier and photos only. UI now; the server-side
  // block is a human PR (H-11).
  const role = session?.user?.role ?? null;
  const showMoney = role === 'owner' || role === 'manager' || role === 'bookkeeper';
  const receiverName = session?.user?.name?.trim() || null;

  const [locale, appLocale, t, features] = await Promise.all([
    getLocale(),
    getAppLocale(),
    getT(receiving),
    enabledFeatures(restaurantId),
  ]);
  const pwa = features.includes('receiverPwa');
  // DS3-05 (an open owner decision, off unless a restaurant opts in): count first, photo after, quantity empty.
  const countFirst = features.includes('dockCountFirst');

  // Everything the first paint needs, in parallel (RCV-28). The English /
  // receiver-language names stay capped at 4 s each, and the wizard re-checks
  // after OCR, so a slow translation never holds the driver at the door.
  const englishNames =
    locale === 'en'
      ? Promise.race([
          caller.receiving.ensureEnglish({ poId }).catch(() => null),
          new Promise((resolve) => setTimeout(resolve, 4000)),
        ])
      : Promise.resolve(null);
  const receiverNames: Promise<LocalNames> = isReceiverLocale(appLocale)
    ? Promise.race([
        caller.receiverLangs.localNames({ locale: appLocale, poId }).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
      ]).then((r) => ({ ...(r?.names ?? {}) })) // plain object for the client boundary
    : Promise.resolve({});
  // Flag `dockPriceContext`: fail silent (off) on any error.
  const priceContext = caller.receiving
    .priceContext({})
    .then((r) => r.enabled)
    .catch(() => false);
  // An existing receipt: resume the count, or show it read-only once closed.
  // Never probe getReceipt for a receipt that may not exist: every procedure error
  // is reported (console.error in dev, replayed into the browser), so a fresh PO
  // must cost no NOT_FOUND. Today's list says whether this PO has a receipt; a PO
  // outside today's window (e.g. due after midnight in the restaurant's timezone)
  // asks the order's own receipt status first.
  const receipt = caller.receiving
    .todayExpectations()
    .catch(() => null)
    .then(async (today) => {
      const row = today?.find((e) => e.poId === poId);
      if (row) return row.receiptId ? caller.receiving.getReceipt({ grId: row.receiptId }).catch(() => null) : null;
      const order = await caller.orders.get({ poId }).catch(() => null);
      if (!order?.receiptStatus) return null;
      return caller.receiving.getReceipt({ poId }).catch(() => null);
    });

  // English names first: getPo must read the names it fills.
  await englishNames;
  let po;
  try {
    po = await caller.receiving.getPo({ poId });
  } catch (err) {
    // A malformed id fails zod (BAD_REQUEST) — that is a missing page, not a crash.
    if (err instanceof TRPCError && (err.code === 'NOT_FOUND' || err.code === 'BAD_REQUEST')) notFound();
    throw err;
  }
  const [localNames, dockPriceContext, existing] = await Promise.all([receiverNames, priceContext, receipt]);
  const existingReceipt: ReceiptForClient | null = existing
    ? {
        id: existing.id,
        status: existing.status,
        receivedAt: existing.receivedAt ? new Date(existing.receivedAt).toISOString() : null,
        version: existing.updatedAt ? new Date(existing.updatedAt).toISOString() : null,
        closedUncounted: existing.closedUncounted ?? 0,
        deliveryNoteNumber: existing.deliveryNoteNumber,
        lines: existing.lines.map((l) => ({
          grLineId: l.grLineId,
          poLineId: l.poLineId,
          productId: l.productId,
          productName: l.productName,
          productNameEn: l.productNameEn,
          rawDescription: l.rawDescription,
          orderedQty: l.orderedQty,
          unit: l.unit,
          qtyReceived: l.qtyReceived,
          qtyRejected: l.qtyRejected,
          rejectReason: l.rejectReason,
          conditionNotes: l.conditionNotes,
        })),
      }
    : null;

  // Normalize numerics / dates for the client boundary. The receiver / chef
  // get no money in the page payload at all — no PO prices, no order total
  // (owner decision; the server-side block of the procedures is H-11).
  const poForClient = {
    id: po.id,
    supplierId: po.supplierId,
    supplierName: po.supplierName,
    supplierNameEn: po.supplierNameEn ?? null,
    expectedAt: po.expectedAt ? new Date(po.expectedAt).toISOString() : null,
    status: po.status,
    totalEstimated: showMoney && po.totalEstimated != null ? Number(po.totalEstimated) : null,
    // Goods that came without an order: nothing to compare with at the door, so no slip for the driver.
    features: { dockSlip: po.features.dockSlip && !po.walkIn },
    walkIn: po.walkIn,
    lines: localizePoLines(po.lines.map((l) => ({
      id: l.id,
      productId: l.productId ?? null,
      rawDescription: l.rawDescription ?? null,
      rawDescriptionEn: l.rawDescriptionEn ?? null,
      productNameEn: l.productNameEn ?? null,
      qtyOrdered: Number(l.qtyOrdered),
      unit: l.unit,
      unitPriceExpected: showMoney && l.unitPriceExpected != null ? Number(l.unitPriceExpected) : null,
    })), localNames),
  };

  return (
    <div>
      {pwa && restaurantId && userId && role ? <ReceiverPwa restaurantId={restaurantId} userId={userId} role={role} /> : null}
      <Link
        href={deliveriesHref(role)}
        className="mb-2 inline-flex min-h-12 items-center gap-1.5 text-base text-muted transition-colors hover:text-ink"
      >
        <ArrowRight className="h-4 w-4 ltr:-scale-x-100" aria-hidden="true" />
        {t('po.backToList')}
      </Link>

      <ReceivingWizard
        po={poForClient}
        restaurantId={restaurantId}
        offlineQueue={pwa}
        userId={userId}
        localNames={localNames}
        dockPriceContext={dockPriceContext}
        existingReceipt={existingReceipt}
        showMoney={showMoney}
        receiverName={receiverName}
        noteAccess={role === 'owner' || role === 'manager' ? 'always' : role === 'receiver' ? 'open' : 'none'}
        // With no order the count is always first and blind: the invoice never stands beside it.
        countFirst={countFirst || po.walkIn}
        listHref={deliveriesHref(role)}
        tolerance={{ qtyPercent: DEFAULT_TOLERANCES.qtyPercent, qtyAbsolute: DEFAULT_TOLERANCES.qtyAbsolute }}
      />
    </div>
  );
}
