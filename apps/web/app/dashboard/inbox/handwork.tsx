'use client';

import { useRef, useState } from 'react';
import { Mail, MessageCircle } from 'lucide-react';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@restomatch/api';
import { Button, Card, useToast } from '@/lib/components';
import { CopyQuestion } from '@/lib/components/invoice/CopyQuestion';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { ingest } from '@/lib/i18n/messages/ingest';
import { originalProps } from '@/lib/i18n/original';
import { localizeServerError } from '@/lib/serverErrors';
import { trpc } from '@/lib/trpc/client';
import { UploadInvoices } from './upload-invoices';

export type Handwork = inferRouterOutputs<AppRouter>['ingest']['handwork'];
type Group = Handwork['groups'][number];
type Proposal = Handwork['proposals'][number];

/** The rest waits in the list below, or comes up as these are cleared. */
const SHOWN = 5;
/** Suggestions are the least urgent: the first few, and the rest on a press. */
const PROPOSALS_SHOWN = 2;

/**
 * AU-10 · the top of the inbox: what needs a hand, each thing one press. Documents by sender, the
 * same paper twice, and known senders to add to the list. One filled button: the largest sender's
 * documents, or the upload when nobody's documents wait.
 */
export function IntakeTop({
  initial,
  canList,
  quiet = false,
  onChanged,
}: {
  initial: Handwork;
  /** Owner and management: who may add a sender to the list. */
  canList: boolean;
  /** Something else on the page holds the filled button now (a selection). */
  quiet?: boolean;
  onChanged?: () => Promise<unknown>;
}) {
  const t = useT(ingest);
  const locale = useLocale();
  const toast = useToast();
  const utils = trpc.useUtils();
  const work = trpc.ingest.handwork.useQuery(undefined, { initialData: initial, refetchOnMount: false });
  const bulk = trpc.ingest.bulkApprove.useMutation();
  const accept = trpc.ingest.acceptSenderProposal.useMutation();
  const dismiss = trpc.ingest.dismissSenderProposal.useMutation();
  const remove = trpc.ingest.removeSender.useMutation();
  const keys = useRef(new Map<string, string>());
  const [busy, setBusy] = useState(false);
  const [allProposals, setAllProposals] = useState(false);

  const { groups, proposals, copies, canUpload } = work.data;
  const waiting = groups.filter((g) => g.waiting > 0);
  const writes = (p: Proposal) => waiting.some((g) => g.kind === p.kind && g.sender === p.sender);
  // Whoever has documents waiting now comes first.
  const shownProposals = [...proposals].sort((a, b) => Number(writes(b)) - Number(writes(a))).slice(0, allProposals ? undefined : PROPOSALS_SHOWN);
  const nameOf = (s: { supplierName: string | null; supplierNameEn: string | null }) => (locale === 'en' && s.supplierNameEn ? s.supplierNameEn : s.supplierName);
  const count = (n: number) => formatNumber(n, locale);

  async function refresh() {
    await Promise.all([utils.ingest.handwork.invalidate(), onChanged?.()]);
  }
  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast.error(localizeServerError(err, locale));
    } finally {
      await refresh().catch(() => undefined);
      setBusy(false);
    }
  }

  const approveText = (g: Group) => (g.documentIds.length === 1 ? t('hand.approveOne') : t('hand.approveAll', { count: count(g.documentIds.length) }));
  const approveAll = (g: Group) =>
    run(async () => {
      const r = await bulk.mutateAsync({ documentIds: g.documentIds });
      toast.success(t('inbox.bulkDone', { count: count(r.invoiceIds.length) }));
    });
  const addSender = (p: Proposal) =>
    run(async () => {
      const id = `${p.kind}:${p.sender}`;
      const key = keys.current.get(id) ?? crypto.randomUUID();
      keys.current.set(id, key);
      try {
        const r = await accept.mutateAsync({ kind: p.kind, sender: p.sender, supplierId: p.supplierId, basis: p.basis, clientMutationId: key });
        toast.success(t('hand.senderAdded'), { action: { label: t('copy.undo'), onClick: () => void run(() => remove.mutateAsync({ id: r.senderId })) } });
        keys.current.delete(id);
      } catch (err) {
        if ((err as { data?: { code?: string } } | null)?.data?.code === 'CONFLICT') keys.current.delete(id);
        throw err;
      }
    });

  const sender = (s: { kind: 'whatsapp' | 'email'; sender: string }) => (
    <bdi dir="ltr" className="font-mono text-sub">
      {s.sender}
    </bdi>
  );
  const Icon = ({ kind }: { kind: 'whatsapp' | 'email' }) =>
    kind === 'whatsapp' ? <MessageCircle className="h-5 w-5 shrink-0 text-muted" aria-hidden="true" /> : <Mail className="h-5 w-5 shrink-0 text-muted" aria-hidden="true" />;
  const row = 'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0';

  return (
    <div className="space-y-4">
      {canUpload ? <UploadInvoices primary={waiting.length === 0 && !quiet} /> : null}
      {waiting.length + copies.length + (canList ? proposals.length : 0) > 0 ? (
        <Card padding="md" elevated data-testid="intake-handwork">
          <h2 className="mb-3 text-base font-semibold text-ink">{t('hand.title')}</h2>
          <ul className="divide-y divide-line">
            {waiting.slice(0, SHOWN).map((g, i) => (
              <li key={`${g.kind}:${g.sender}`} className={row} data-testid="intake-group">
                <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
                  <Icon kind={g.kind} />
                  <div className="min-w-0">
                    <p className="font-semibold text-ink">
                      {nameOf(g) ? <span {...originalProps(nameOf(g)!)}>{nameOf(g)}</span> : sender(g)}
                      {' · '}
                      {t('hand.waiting', { count: count(g.waiting) })}
                    </p>
                    <p className="text-sub text-muted">
                      {nameOf(g) ? <>{sender(g)} · </> : null}
                      {t(g.listed ? 'hand.unverified' : 'inbox.unknownSender')}
                    </p>
                    {g.filenames.length > 0 ? (
                      <p className="truncate text-sub text-muted">
                        {g.filenames.map((n, k) => (
                          <span key={`${n}-${k}`}>
                            {k > 0 ? ', ' : null}
                            <bdi dir="ltr">{n}</bdi>
                          </span>
                        ))}
                        {g.waiting > g.filenames.length ? ` ${t('hand.more', { count: count(g.waiting - g.filenames.length) })}` : null}
                      </p>
                    ) : null}
                  </div>
                </div>
                <Button
                  variant={i === 0 && !quiet ? 'primary' : 'secondary'}
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => void approveAll(g)}
                  aria-label={`${approveText(g)}: ${nameOf(g) ?? g.sender}`}
                  data-testid="intake-approve-group"
                >
                  {approveText(g)}
                </Button>
              </li>
            ))}
            {waiting.length > SHOWN ? <li className="py-3 text-sub text-muted">{t('hand.moreSenders', { count: count(waiting.length - SHOWN) })}</li> : null}
            {copies.slice(0, SHOWN).map((q) => (
              <li key={q.invoiceId} className="py-3 first:pt-0 last:pb-0">
                <CopyQuestion question={q} canFixNumber={canList} onAnswered={refresh} />
              </li>
            ))}
            {canList
              ? shownProposals.map((p) => (
                  <li key={`${p.kind}:${p.sender}`} className={row} data-testid="intake-proposal">
                    <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
                      <Icon kind={p.kind} />
                      <div className="min-w-0">
                        <p className="font-semibold text-ink">
                          {t('hand.proposal')} <span {...originalProps(nameOf(p)!)}>{nameOf(p)}</span>
                        </p>
                        <p className="text-sub text-muted">
                          {sender(p)} · {p.basis === 'supplier_contact' ? t('hand.basisContact') : t('hand.basisApproved', { count: count(p.approved) })}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" variant="secondary" className="min-h-11" disabled={busy} onClick={() => void addSender(p)}>
                        {t('hand.addSender')}
                      </Button>
                      <Button size="sm" variant="ghost" className="min-h-11" disabled={busy} onClick={() => void run(() => dismiss.mutateAsync({ kind: p.kind, sender: p.sender }))}>
                        {t('hand.notNow')}
                      </Button>
                    </div>
                  </li>
                ))
              : null}
          </ul>
          {canList && shownProposals.length < proposals.length ? (
            <Button size="sm" variant="ghost" className="mt-2 min-h-11" onClick={() => setAllProposals(true)} data-testid="intake-more-proposals">
              {t('hand.moreProposals', { count: count(proposals.length - shownProposals.length) })}
            </Button>
          ) : null}
        </Card>
      ) : null}
    </div>
  );
}
