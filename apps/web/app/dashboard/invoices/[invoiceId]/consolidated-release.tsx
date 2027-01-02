'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ConsolidatedReleaseView } from '@restomatch/api';
import { Button, friendlyError, useToast } from '@/lib/components';
import { trpcErrorCode } from '@/lib/components/errors';
import { Money } from '@/lib/components/money';
import { formatDay } from '@/lib/components/money/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { components } from '@/lib/i18n/messages/components';
import { consolidated } from '@/lib/i18n/messages/consolidated';
import { roleWord, waiveReasonText } from '@/lib/invoices/words';
import { trpc } from '@/lib/trpc/client';
import { newClientMutationId } from '@/lib/vat/caseView';
import { ReasonsQuestion } from '../../approvals/reasons-question';
import { Template } from '../../approvals/rich-message';
import type { WaiveReason } from '../../approvals/vocab';
import { RELEASE_REASONS, releaseState } from './release-state';

/**
 * Owner decision 01.01.2027 · the release of a consolidated invoice for payment, at the end of its panel:
 * the notes and the gap were just read. Everything fits: one press. Otherwise a reason is asked first. The
 * message takes it back for its ten seconds, and "בטלו את השחרור" until the invoice is paid. The owner and
 * management only; the bookkeeper reads who releases. The server decides all of it (`view`).
 */
export function ConsolidatedRelease({
  invoiceId,
  view,
  supplierName,
  totalAgorot,
  compared,
}: {
  invoiceId: string;
  view: ConsolidatedReleaseView;
  supplierName: string | null;
  /** Including VAT: what is paid. Null when the reading has none. */
  totalAgorot: number | null;
  /** The panel above shows notes; false: there was nothing to compare with. */
  compared: boolean;
}) {
  const t = useT(consolidated);
  const tc = useT(components);
  const locale = useLocale();
  const toast = useToast();
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const block = useRef<HTMLDivElement>(null);
  /** Where the focus goes once the press changed what is drawn: it never falls to the page's top. */
  const focus = useRef<'first' | 'button' | 'block' | null>(null);
  const state = releaseState(view);

  const failed = (e: unknown) => {
    toast.error(friendlyError(e, tc, { CONFLICT: t('set.conflict') }));
    if (trpcErrorCode(e) === 'CONFLICT') {
      setAsking(false);
      router.refresh();
    }
  };
  const undo = trpc.consolidated.undoRelease.useMutation({
    onSuccess: () => {
      toast.info(t('release.undone'));
      focus.current = 'block';
      router.refresh();
    },
    onError: failed,
  });
  const release = trpc.consolidated.release.useMutation({
    onSuccess: (r) => {
      // A release that already stood is not this press's to take back.
      toast.success(t('release.saved'), r.recorded ? { action: { label: t('release.undo'), onClick: () => undo.mutate({ invoiceId, releaseId: r.releaseId }) } } : {});
      setAsking(false);
      focus.current = 'block';
      router.refresh();
    },
    onError: failed,
  });
  const send = (reason?: { reasonCode: WaiveReason; reason: string }) =>
    release.mutate({ invoiceId, seen: view.seen, ...reason, clientMutationId: newClientMutationId() });

  useEffect(() => {
    const to = focus.current;
    if (!to) return;
    const el = to === 'first' ? block.current?.querySelector<HTMLElement>('[data-reason-chip]') : to === 'button' ? block.current?.querySelector<HTMLElement>('[data-release]') : block.current;
    if (!el) return;
    focus.current = null;
    el.focus();
  });

  if (!state) return null;
  const busy = release.isPending || undo.isPending;
  const r = view.release;
  const why = r ? waiveReasonText({ reasonCode: r.reasonCode as WaiveReason | null, reasonText: r.reason }, locale) : null;
  /** What a release pays, said before the press. No total, no sentence. */
  const cost =
    totalAgorot === null ? null : (
      <Template
        text={t('release.cost', { supplier: supplierName?.trim() || t('release.supplierFallback') })}
        values={{
          amount: (
            <b className="font-semibold text-fg">
              <Money agorot={totalAgorot} context="line" />
            </b>
          ),
        }}
      />
    );

  return (
    <div
      ref={block}
      id="consolidated-release"
      tabIndex={-1}
      role="group"
      aria-labelledby="consolidated-release-title"
      data-testid="consolidated-release"
      data-state={state}
      className="mt-6 scroll-mt-24 space-y-3 rounded-card border border-line-rule bg-surface px-4 py-3.5 print:hidden"
    >
      <h3 id="consolidated-release-title" className="text-title-sm text-ink">
        {t('release.title')}
      </h3>
      {state === 'released' && r ? (
        <p className="text-body-sm text-ink" data-testid="release-done">
          <bdi>{[t('release.done'), r.role ? roleOf(r.role, locale) : null, formatDay(r.at, locale), why].filter(Boolean).join(' · ')}</bdi>
        </p>
      ) : null}
      {state !== 'released' && r ? (
        <p className="text-body-sm text-ink" data-testid="release-changed">
          {t('release.changed', { date: formatDay(r.at, locale) })}
        </p>
      ) : null}
      {state !== 'released' && !compared ? (
        <p className="text-body-sm text-ink" data-testid="release-not-compared">
          {t('release.notCompared')}
        </p>
      ) : null}
      {state === 'others' ? (
        <p className="text-body-sm text-muted" data-testid="release-who">
          {t('release.who')}
        </p>
      ) : null}
      {cost && (state === 'press' || (state === 'ask' && !asking)) ? (
        <p className="text-body-sm text-ink" data-testid="release-cost">
          {cost}
        </p>
      ) : null}
      {state === 'press' ? (
        <Button
          type="button"
          variant="primary"
          size="lg"
          loading={busy}
          className="min-h-11 max-md:w-full"
          data-release=""
          data-testid="release-press"
          onClick={() => send()}
        >
          {t('release.press')}
        </Button>
      ) : null}
      {state === 'ask' && !asking ? (
        <Button
          type="button"
          variant="secondary"
          size="lg"
          loading={busy}
          className="min-h-11 max-md:w-full"
          data-release=""
          data-testid="release-as-billed"
          onClick={() => {
            focus.current = 'first';
            setAsking(true);
          }}
        >
          {t('release.asBilled')}
        </Button>
      ) : null}
      {state === 'ask' && asking ? (
        <fieldset disabled={busy} className="min-w-0">
          <ReasonsQuestion
            id="release-reasons"
            mode="single"
            codes={RELEASE_REASONS}
            cost={cost}
            onPick={(reasonCode, reason) => send({ reasonCode, reason })}
            onBack={() => {
              focus.current = 'button';
              setAsking(false);
            }}
          />
        </fieldset>
      ) : null}
      {view.canUndo && r ? (
        <Button
          type="button"
          variant="ghost"
          size="lg"
          loading={busy}
          className="min-h-11"
          data-testid="release-undo"
          onClick={() => undo.mutate({ invoiceId, releaseId: r.releaseId })}
        >
          {t('release.undoRelease')}
        </Button>
      ) : null}
    </div>
  );
}

const roleOf = (role: string, locale: Parameters<typeof roleWord>[2]) =>
  role === 'owner' || role === 'manager' || role === 'bookkeeper' ? roleWord(role, 'bare', locale) : null;
