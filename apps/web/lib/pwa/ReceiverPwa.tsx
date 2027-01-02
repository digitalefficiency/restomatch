'use client';

import type { UserRole } from '@restomatch/db';
import { useRouter } from 'next/navigation';
import { registerReceivingWorker } from './registerWorker';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CloudOff, Download, Loader2, UploadCloud } from 'lucide-react';
import { claimOfflineChip } from '@/lib/net/offlineChipOwner';
import { useOnline } from '@/lib/net/online';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { ingest } from '@/lib/i18n/messages/ingest';
import { receivingDelivery } from '@/lib/i18n/messages/receiving/delivery';
import { ensurePhotosMigrated } from './fieldOutbox';
import { SNAPSHOT_OWNER_ATTR, keptDay, markSnapshot, refreshFieldSnapshot, snapshotDue, snapshotOwnerKey } from './fieldSnapshot';
import { QUEUE_EVENT, idbAvailable, queueDbExists } from './offlineQueue';
import { OUTBOX_EVENT, countOutbox, idbOutboxStore, waitingSaidIn, type DrainResult, type OutboxItem } from './outbox';
import { OutboxStatusSheet } from './OutboxStatusSheet';
import { DRAINED_EVENT, drainNow } from './useOutboxDrainer';
import { useReauthResumed } from './useReauthResumed';

export { blobToBase64 } from './useQueuedPhotoUpload';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
}

/** "Syncing" shows only when it lasts longer than this — a fast sync never flashes (perf-states-05). */
export const SYNC_CHIP_DELAY_MS = 400;

/** How long "uploaded · taken by …" stays up. */
const ATTRIBUTION_MS = 8_000;

/**
 * Large-touch-target "installed" mode: only when launched from the home screen
 * (display-mode: standalone, or the manifest's ?source=pwa start URL).
 */
const INSTALLED_CSS = `
html[data-pwa='installed'] main button,
html[data-pwa='installed'] main a,
html[data-pwa='installed'] main input,
html[data-pwa='installed'] main select { min-height: 56px; }
html[data-pwa='installed'] main button { font-size: 1.0625rem; }
html[data-pwa='installed'] body { overscroll-behavior-y: contain; }
`;

/**
 * Receiver PWA shell (flag `receiverPwa`), mounted on the receiving pages and
 * on a receiver's "היום" (UNSLOP-08): manifest + theme links, service-worker
 * registration (scope /dashboard/receiving), the offline photo queue uploader
 * and the install prompt. Its state is ONE fixed chip under the header (mobile-field
 * §3.7) — it never sits in the content flow, so it can't push the delivery
 * cards under the receiver's thumb (CLS). Offline is neutral (T4), never a
 * warning. Renders nothing while online with an empty queue. A colleague's
 * photo of this branch (shared tablet) uploads too, and the chip says who took
 * it ("צולם על ידי", decision 22 default).
 */
export function ReceiverPwa({
  restaurantId,
  userId,
  role,
  snapshotPaths,
  listedAt,
  home = false,
}: {
  restaurantId: string;
  userId: string;
  role: UserRole;
  /** Pages to keep readable offline (snapshotPathsFor); refreshed while online. */
  snapshotPaths?: string[];
  /**
   * A receiver's "היום" and "קבלות" (UNSLOP-08): when the server drew this list (epoch ms). Without a
   * connection the chip names its day if that is not today, and once back online the list is drawn again.
   */
  listedAt?: number;
  /**
   * On "היום", under the app-wide shell (AppPwa): that one asks to install, once two deliveries are done, and its
   * worker already serves this address. The receiving pages' worker comes once their copy is complete, not at once:
   * it fetches its files, and one asked for just before a branch switch brings the old branch back.
   */
  home?: boolean;
}) {
  const t = useT(ingest);
  const tr = useT(receivingDelivery);
  const locale = useLocale();
  // Connectivity from the shell's probe-backed store, not the window events:
  // a dead Wi-Fi / captive portal keeps navigator.onLine true and fires none.
  const online = useOnline();
  const [queued, setQueued] = useState(0);
  const [photosOnly, setPhotosOnly] = useState(true);
  const [items, setItems] = useState<OutboxItem[]>([]);
  const [waitingSaid, setWaitingSaid] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [others, setOthers] = useState(0);
  const [syncingShown, setSyncingShown] = useState(false);
  const [syncError, setSyncError] = useState(false);
  const [attributed, setAttributed] = useState<DrainResult['attributed']>([]);
  // The session expired: queued photos wait for a sign-in (no auto-sync that would re-open the sheet).
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const needsSignInRef = useRef(false);
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);
  const running = useRef(false);
  // Only invoice photos waiting: the W1 wording; otherwise "⟳ 3 waiting" (counts, closes, photos).
  const queuedText = photosOnly
    ? queued === 1
      ? t('pwa.queuedOne')
      : t('pwa.queued', { count: formatNumber(queued, locale) })
    : tr('pwa.waiting', { count: formatNumber(queued, locale) });

  // This branch's work — the colleague's too — goes here; another branch's waits for it.
  const ofBranch = useCallback((i: { restaurantId: string }) => i.restaurantId === restaurantId, [restaurantId]);

  const refreshCount = useCallback(async () => {
    if (!idbAvailable()) return;
    try {
      if (!(await queueDbExists())) return;
      await ensurePhotosMigrated();
      const all = await idbOutboxStore.list();
      const c = countOutbox(all, { restaurantId, userId });
      const mine = all.filter(ofBranch);
      setItems(mine);
      setQueued(c.waiting);
      setPhotosOnly(mine.every((i) => i.kind === 'photo'));
      setOthers(c.otherBranch);
    } catch {
      /* private mode without IndexedDB */
    }
  }, [ofBranch, restaurantId, userId]);

  /** The dashboard shell's drainer sends; this chip only shows what happened. */
  const onDrained = useCallback((r: DrainResult) => {
    setSyncError(r.failed.length > 0 && !r.offline && !r.authExpired);
    if (r.attributed.length > 0) setAttributed(r.attributed);
    if (r.authExpired) {
      // Signed out (W1-04): the drainer opened the re-auth sheet; "sign in to upload" — never "sync failed".
      needsSignInRef.current = true;
      setNeedsSignIn(true);
      setSyncError(false);
    }
    void refreshCount();
  }, [refreshCount]);

  const sync = useCallback(async () => {
    if (running.current || needsSignInRef.current || !idbAvailable() || !navigator.onLine) return;
    running.current = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      // Nothing of this branch waiting: no sync, no chip, no layout work at all.
      if (!(await queueDbExists())) return;
      await ensurePhotosMigrated();
      if ((await idbOutboxStore.list()).filter(ofBranch).length === 0) return;
      timer = setTimeout(() => setSyncingShown(true), SYNC_CHIP_DELAY_MS);
      await drainNow(); // the result arrives through DRAINED_EVENT
    } catch {
      setSyncError(true);
    } finally {
      if (timer) clearTimeout(timer);
      running.current = false;
      setSyncingShown(false);
    }
  }, [ofBranch]);

  // Keep today's deliveries readable offline (zero bars at the back door).
  const snapshotKey = (snapshotPaths ?? []).join('|');
  useEffect(() => {
    if (!snapshotKey || !navigator.onLine) return;
    const owner = { userId, restaurantId, role };
    const what = `${snapshotOwnerKey(owner)}|${snapshotKey}`;
    if (!snapshotDue(what)) return;
    const id = setTimeout(() => {
      markSnapshot(what);
      void refreshFieldSnapshot(owner, snapshotKey.split('|')).then((stored) => {
        if (stored === 0) markSnapshot(null);
        // Due again already: a branch switch or a sign-out stopped this round, and nothing may be asked for now.
        else if (home && !snapshotDue(what)) void registerReceivingWorker();
      });
    }, 3_000);
    return () => clearTimeout(id);
  }, [snapshotKey, userId, restaurantId, role, listedAt, home]);

  // A list that was on the screen without a connection is from then: back online, draw it again. Only the
  // lists: a delivery being counted passes no `listedAt`, and is never touched.
  const router = useRouter();
  const wasOffline = useRef(false);
  useEffect(() => {
    if (listedAt === undefined) return;
    if (online && wasOffline.current) router.refresh();
    wasOffline.current = !online;
  }, [online, listedAt, router]);

  // Signed in again: upload what waited.
  useReauthResumed(() => {
    needsSignInRef.current = false;
    setNeedsSignIn(false);
    void sync();
  });

  useEffect(() => {
    if (attributed.length === 0) return;
    const id = setTimeout(() => setAttributed([]), ATTRIBUTION_MS);
    return () => clearTimeout(id);
  }, [attributed]);

  // Counting with a connection, each line is saved within a second: the chip speaks of what stays, not of every tick.
  useEffect(() => {
    const wait = waitingSaidIn(items, online);
    setWaitingSaid(wait === 0);
    if (!wait) return;
    const id = setTimeout(() => setWaitingSaid(true), wait);
    return () => clearTimeout(id);
  }, [items, online]);

  const names = [...new Set(attributed.map((a) => a.capturedByName ?? tr('pwa.someoneElse')))].join(', ');

  // This chip (offline + queued-photo count) is the one offline indicator on
  // receiving routes: it claims the spot only while it shows "no connection",
  // so the shell's generic chip yields exactly then (one chip, never zero).
  useEffect(() => (online ? undefined : claimOfflineChip()), [online]);

  useEffect(() => {
    const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      new URLSearchParams(window.location.search).get('source') === 'pwa' ||
      sessionStorage.getItem('rm-pwa') === '1';
    if (standalone) {
      sessionStorage.setItem('rm-pwa', '1');
      document.documentElement.dataset.pwa = 'installed';
      setInstalled(true);
    }
    // The offline shell at the receiving scope (lib/pwa/registerWorker); on "היום" it waits for the copy (above).
    if (!home && 'serviceWorker' in navigator) void registerReceivingWorker();
    // Back online (browser event): start a sync. The chip itself follows useOnline().
    const onOnline = () => void sync();
    const onQueue = () => void refreshCount();
    const onDrainedEvent = (e: Event) => onDrained((e as CustomEvent<DrainResult>).detail);
    const onInstall = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as BeforeInstallPromptEvent);
    };
    window.addEventListener('online', onOnline);
    window.addEventListener(QUEUE_EVENT, onQueue);
    window.addEventListener(OUTBOX_EVENT, onQueue);
    window.addEventListener(DRAINED_EVENT, onDrainedEvent);
    window.addEventListener('beforeinstallprompt', onInstall);
    void refreshCount().then(() => sync());
    const timer = window.setInterval(() => void sync(), 60_000);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener(QUEUE_EVENT, onQueue);
      window.removeEventListener(OUTBOX_EVENT, onQueue);
      window.removeEventListener(DRAINED_EVENT, onDrainedEvent);
      window.removeEventListener('beforeinstallprompt', onInstall);
      window.clearInterval(timer);
    };
  }, [refreshCount, sync, onDrained, home]);

  const fromDay = !online && listedAt !== undefined ? keptDay(listedAt, locale) : null;
  const chip = !online
    ? { testId: 'pwa-offline-banner', icon: <CloudOff className="h-4 w-4 shrink-0" aria-hidden="true" />, text: tr('pwa.offline') }
    : syncingShown
      ? { testId: 'pwa-sync-banner', icon: <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />, text: t('pwa.syncing') }
      : needsSignIn && queued > 0
        ? {
            testId: 'pwa-signin-banner',
            icon: <UploadCloud className="h-4 w-4 shrink-0" aria-hidden="true" />,
            text: tr('pwa.signInToUpload'),
          }
      : queued > 0 && waitingSaid
        ? {
            testId: 'pwa-sync-banner',
            icon: <UploadCloud className="h-4 w-4 shrink-0" aria-hidden="true" />,
            text: syncError ? t('pwa.syncFailed') : queuedText,
          }
        : attributed.length > 0
          ? {
              testId: 'pwa-attributed',
              icon: <UploadCloud className="h-4 w-4 shrink-0" aria-hidden="true" />,
              text:
                attributed.length === 1
                  ? tr('pwa.capturedByOne', { names })
                  : tr('pwa.capturedByMany', { count: formatNumber(attributed.length, locale), names }),
            }
          : null;
  return (
    <>
      <link rel="manifest" href="/pwa/manifest.webmanifest" />
      <link rel="apple-touch-icon" href="/pwa/apple-touch-icon.png" />
      <meta name="theme-color" content="#F8FBF9" />
      <meta name="mobile-web-app-capable" content="yes" />
      <meta name="apple-mobile-web-app-capable" content="yes" />
      <style>{INSTALLED_CSS}</style>

      {/* Fixed, out of the flow: appearing or leaving never moves the page (CLS ≤ 0.05). A status pill (DS3 SPEC:
          22 px, 12 px text), so it fits in the strip between the bar and what the page opens with: the title of a
          list stays readable, and the way back from a delivery stays readable and takes its taps.
          It also says whom this page was drawn for: only that owner's copy is ever kept (fieldSnapshot). */}
      <div
        {...{ [SNAPSHOT_OWNER_ATTR]: snapshotOwnerKey({ userId, restaurantId, role }) }}
        className="pointer-events-none fixed inset-x-0 z-30 flex flex-col items-center gap-2 px-4"
        // The bar is not enlarged with the content (large text), so its height is divided back.
        style={{ top: 'calc((var(--rm-header-h, 4.25rem) + 0.125rem) / var(--text-zoom, 1))' }}
      >
        <div role="status" aria-live="polite" className="contents">
          {chip ? (
            <p
              data-testid={chip.testId}
              className="pointer-events-auto inline-flex max-w-full flex-wrap items-center gap-x-1 rounded-full border border-line bg-surface px-3 py-0.5 text-xs font-medium text-ink shadow-card"
            >
              {/* One sentence: on a narrow phone it wraps between its facts, and what waits goes down together with its "details". */}
              <span className="flex min-w-0 items-center gap-1.5 [&>svg]:h-3.5 [&>svg]:w-3.5">
                {chip.icon}
                <span className="min-w-0">
                  {chip.text}
                  {fromDay ? (
                    <>
                      {' · '}
                      <span data-testid="pwa-kept-day" className="inline-block tabular-nums">
                        {fromDay}
                      </span>
                    </>
                  ) : null}
                  {!online && queued > 0 ? ' ·' : null}
                </span>
              </span>
              {queued > 0 ? (
                <span className="flex grow items-center">
                  {!online ? (
                    <span data-testid="pwa-queue-count" className="text-muted">
                      {queuedText}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    data-testid="pwa-outbox-open"
                    onClick={() => setStatusOpen(true)}
                    // A thumb's 48 px around a 12 px word, at the far end: over empty space, not over the page's first line.
                    className="-my-4 -me-3 ms-auto inline-flex min-h-12 shrink-0 items-center rounded-full px-3 font-semibold text-primary underline underline-offset-4"
                  >
                    {tr('pwa.details')}
                  </button>
                </span>
              ) : null}
            </p>
          ) : null}
        </div>
        {others > 0 && online && !chip ? (
          <p
            data-testid="pwa-others-queued"
            className="pointer-events-auto rounded-full border border-line bg-surface px-4 py-2 text-sm text-muted shadow-card"
          >
            {tr('pwa.othersQueued', { count: formatNumber(others, locale) })}
          </p>
        ) : null}
        {!home && installEvent && !installed ? (
          <button
            type="button"
            data-testid="pwa-install"
            onClick={async () => {
              await installEvent.prompt().catch(() => null);
              setInstallEvent(null);
            }}
            className="pointer-events-auto inline-flex min-h-12 items-center gap-2 rounded-full border border-line bg-surface px-4 text-sm font-medium text-ink shadow-card"
          >
            <Download className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            {t('pwa.install')}
          </button>
        ) : null}
      </div>
      <OutboxStatusSheet
        open={statusOpen}
        onClose={() => setStatusOpen(false)}
        items={items}
        userId={userId}
        onRetry={() => void sync()}
      />
    </>
  );
}
