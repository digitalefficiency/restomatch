'use client';

import { useState } from 'react';
import { ExternalLink, FileWarning, Maximize2 } from 'lucide-react';
import { useT } from '@/lib/i18n/client';
import { invoices } from '@/lib/i18n/messages/invoices';
import { LookFor } from './look-for';
import type { LookFor as LookForFacts } from './screen-model';

/**
 * INV-01 · the phone's window onto the document (SPEC §4.1, §4.4): 156 px of the head of the page, the
 * pill "פתחו את המסמך", and under it the caption "תמונה · חפשו במסמך: …". One tap opens the whole
 * screen. A PDF, which a phone's frame may not draw, shows one calm line and "פתחו את המקור" instead.
 */
export function PhoneWindow({
  src,
  pdf,
  kind,
  lookFor,
  onOpen,
  onFailed,
}: {
  src: string;
  pdf: boolean;
  /** The kind of file ("תמונה", "PDF"). */
  kind: string;
  lookFor: LookForFacts | null;
  onOpen: () => void;
  /** The picture could not load (most often its short-lived address expired): the screen may fetch a new one. */
  onFailed?: () => void;
}) {
  const t = useT(invoices);
  const [failed, setFailed] = useState(false);
  const caption = lookFor ? (
    <LookFor facts={lookFor} variant="caption" kind={kind} className="mt-2" />
  ) : (
    <p data-testid="look-for-caption" className="mt-2 text-sub text-muted">
      {kind}
    </p>
  );

  if (pdf || failed) {
    return (
      <div data-testid="doc-window">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card border border-line-rule bg-surface-2 px-3 py-3">
          <p data-testid="viewer-cannot-show" className="flex min-w-0 items-start gap-2 text-sub text-muted">
            <FileWarning className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {t('screen.viewer.cannotShow')}
          </p>
          <a
            href={src}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="viewer-open-original"
            className="inline-flex min-h-11 items-center gap-1 text-sub font-medium text-primary underline-offset-4 hover:underline"
          >
            <ExternalLink className="h-4 w-4" aria-hidden="true" />
            {t('cockpit.openOriginal')}
          </a>
        </div>
        {caption}
      </div>
    );
  }

  return (
    <div data-testid="doc-window">
      <button
        type="button"
        onClick={onOpen}
        aria-label={t('screen.window.aria.label')}
        data-testid="doc-window-open"
        className="relative block h-[9.75rem] w-full overflow-hidden rounded-card border border-line-rule bg-surface-2 text-start"
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a short-lived signed address of a private scan */}
        <img
          src={src}
          alt=""
          aria-hidden="true"
          className="pointer-events-none block w-full"
          onError={() => {
            setFailed(true);
            onFailed?.();
          }}
        />
        <span className="absolute bottom-2 start-2 inline-flex min-h-8 items-center gap-1 rounded-pill bg-surface px-3 text-sub font-medium text-ink shadow-e2">
          <Maximize2 className="h-4 w-4" aria-hidden="true" />
          {t('screen.window.open')}
        </span>
      </button>
      {caption}
    </div>
  );
}
