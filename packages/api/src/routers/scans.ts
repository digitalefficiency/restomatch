import { createHash, randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import { can, router } from '../trpc';
import { extFromMime, getServiceStorageClient } from '../lib/supabaseStorage';
import { localScanStorageEnabled, localScanUrl, saveLocalScan } from '../lib/localScanStorage';

const BUCKET = 'invoice-scans';
const SIGNED_URL_TTL_SEC = 60 * 30; // 30 minutes — enough for immediate OCR.

// ~10 MB raw file → base64 inflates ~33%, so cap the encoded input accordingly.
const MAX_BASE64_LEN = 14_000_000;

const ALLOWED_MIME = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

/**
 * A.3 — server-side invoice-scan upload with membership enforcement.
 *
 * SECURITY: this is the ONLY trusted write path for authenticated invoice
 * scans. The capability `scan.upload` guarantees the caller belongs to an active restaurant
 * AND is one of the roles that handle invoices: the dock (owner / manager / receiver, who
 * register through receiving.registerInvoice) and, since AU-10, bookkeeping (an invoice that
 * came with no delivery: ingest.registerLooseInvoice). A chef
 * gets FORBIDDEN and can store no orphan scan; the storage path and the invoice_scans.restaurant_id
 * are derived from `ctx.session.restaurantId` — NEVER from client input. The
 * client cannot choose its tenant, its prefix, or another tenant's namespace.
 *
 * The upload + mapping-row insert run via the service-role client (RLS bypass by
 * design — the tenant is already server-authoritative). The bucket is private;
 * we return a short-lived signed URL for the immediate OCR/register step. The
 * canonical viewer (/scans/[invoiceId]) re-signs per request from the session.
 */
export const scansRouter = router({
  upload: can('scan.upload')
    .input(
      z.object({
        contentBase64: z.string().min(1).max(MAX_BASE64_LEN),
        mimeType: z.string().min(1).max(255),
        supplierName: z.string().max(255).optional(),
        /**
         * M8: client-generated id for THIS file selection. A double-tap / retry
         * re-sends the same id and gets the same scan back (no second object,
         * no second mapping row, same URL → registerInvoice dedupes too).
         */
        clientUploadId: z.string().uuid().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!ALLOWED_MIME.has(input.mimeType)) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `unsupported mime type: ${input.mimeType}`,
        });
      }

      // Tenant + path are SERVER-derived from the authenticated session.
      const restaurantId = ctx.session.restaurantId;
      const invoiceId = input.clientUploadId
        ? deterministicScanId(restaurantId, input.clientUploadId)
        : `scan-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
      const ext = extFromMime(input.mimeType);
      const storagePath = `${restaurantId}/${invoiceId}.${ext}`;

      const storage = getServiceStorageClient();
      if (!storage) {
        // Local demo (never production): keep the flow working without Supabase.
        if (localScanStorageEnabled()) {
          await saveLocalScan({
            restaurantId,
            scanId: invoiceId,
            ext,
            mimeType: input.mimeType,
            bytes: Buffer.from(input.contentBase64, 'base64'),
            supplierName: input.supplierName ?? null,
          });
          return {
            invoiceId,
            scanRouteUrl: `/scans/${invoiceId}`,
            storagePath,
            mimeType: input.mimeType,
            signedUrl: localScanUrl(invoiceId),
          };
        }
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Storage not configured (SUPABASE_SERVICE_ROLE_KEY missing)',
        });
      }

      const bytes = Buffer.from(input.contentBase64, 'base64');

      const { error: uploadError } = await storage.storage
        .from(BUCKET)
        .upload(storagePath, bytes, { contentType: input.mimeType, upsert: false });
      const alreadyUploaded =
        uploadError !== null &&
        input.clientUploadId !== undefined &&
        /exist|duplicate|409/i.test(`${uploadError.message} ${(uploadError as { statusCode?: string }).statusCode ?? ''}`);
      if (uploadError && !alreadyUploaded) {
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: `upload failed: ${uploadError.message}`,
        });
      }

      // Mapping row via the service client (PostgREST). BEST-EFFORT: the old
      // hand-made invoice_scans table had an opaque-text invoice_id, but a
      // project built from the migrations has `invoice_id uuid` + FK to
      // invoices, so a `scan-…` id is rejected there (22P02). Nothing on the
      // upload → register → OCR path needs this row (registerInvoice gets the
      // signed URL, and /scans/<scan-id> falls back to the storage path), so a
      // failed insert must never fail the receiver's upload.
      const { error: insertError } = alreadyUploaded
        ? { error: null }
        : await storage.from('invoice_scans').insert({
            invoice_id: invoiceId,
            bucket: BUCKET,
            storage_path: storagePath,
            mime_type: input.mimeType,
            supplier_name: input.supplierName ?? null,
            restaurant_id: restaurantId,
            page_count: null,
          });
      if (insertError) {
        console.warn(`[scans.upload] invoice_scans mapping skipped for ${invoiceId}: ${insertError.message}`);
      }

      const { data: signed } = await storage.storage
        .from(BUCKET)
        .createSignedUrl(storagePath, SIGNED_URL_TTL_SEC);

      return {
        invoiceId,
        scanRouteUrl: `/scans/${invoiceId}`,
        storagePath,
        mimeType: input.mimeType,
        /** Short-lived signed URL for the immediate OCR/register step (private bucket). */
        signedUrl: signed?.signedUrl ?? null,
      };
    }),
});

/** Same tenant + same client upload id → same scan id (M8 idempotency). */
export function deterministicScanId(restaurantId: string, clientUploadId: string): string {
  const h = createHash('sha256').update(`${restaurantId}:${clientUploadId}`).digest('hex');
  return `scan-${h.slice(0, 12)}-${h.slice(12, 20)}`;
}
