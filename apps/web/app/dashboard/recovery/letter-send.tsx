'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { trpc } from '@/lib/trpc/client';
import { Button } from '@/lib/components';
import { formatClock, formatNumber } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { recovery } from '@/lib/i18n/messages/recovery';
import type { SentLetterNotice } from './handoff';

type State = 'saving' | 'sent' | 'failed' | 'changed' | 'returning' | 'notReturned' | 'back';

/** What the press hands over: the letter exactly as it left, so a repeat records the same one. */
export interface LetterPress {
  supplierId: string;
  supplier: string;
  claimIds: string[];
  channel: 'whatsapp' | 'email';
  token: string | null;
  letterId: string;
  fingerprint: string;
  text: string;
  /** A number typed beside the button, saved on the supplier. */
  phone?: string;
}

interface Entry extends Omit<SentLetterNotice, 'takeBackUntil'> {
  state: State;
  takeBackUntil: string | null;
  press: LetterPress | null;
  phoneFailed: boolean;
}

/** A second tap of a double tap lands where the next letter's button has just appeared. */
const DOUBLE_TAP_MS = 800;

const isConflict = (e: unknown) => (e as { data?: { code?: string } | null } | null)?.data?.code === 'CONFLICT';

/**
 * The one press that sends a letter. The link itself opens WhatsApp or mail (so it always opens inside
 * the tap); this records the letter at the same moment, keeps what was recorded on the screen, and
 * offers the way back for as long as the server takes a letter back. `letters` are the ones the server
 * says can still go back, so a reload shows the same notices.
 */
export function useLetterSend(letters: SentLetterNotice[], opts: { canAddPhone: boolean }) {
  const router = useRouter();
  const [entries, setEntries] = useState<Entry[]>([]);
  const live = useRef(entries);
  live.current = entries;
  const lastPress = useRef(0);
  const send = trpc.recovery.sendLetter.useMutation();
  const unsend = trpc.recovery.unsendLetter.useMutation();
  const savePhone = trpc.suppliers.update.useMutation();

  const patch = (letterId: string, p: Partial<Entry>) =>
    setEntries((xs) => xs.map((x) => (x.letterId === letterId ? { ...x, ...p } : x)));

  async function record(press: LetterPress) {
    const { supplierId, claimIds, channel, token, letterId, fingerprint, text } = press;
    const input = { supplierId, claimIds, channel, token, letterId, fingerprint, text };
    patch(press.letterId, { state: 'saving' });
    try {
      const sent = await send.mutateAsync(input);
      patch(press.letterId, { state: 'sent', takeBackUntil: sent.takeBackUntil, claimIds: sent.claimIds });
    } catch (e) {
      patch(press.letterId, { state: isConflict(e) ? 'changed' : 'failed' });
    }
    router.refresh();
  }

  /** From the link's own click. False when this is the second half of a double tap: the link must not open. */
  function press(p: LetterPress): boolean {
    const now = Date.now();
    if (now - lastPress.current < DOUBLE_TAP_MS || live.current.some((e) => e.letterId === p.letterId && e.state !== 'failed')) return false;
    lastPress.current = now;
    const entry: Entry = {
      letterId: p.letterId,
      supplierId: p.supplierId,
      supplier: p.supplier,
      channel: p.channel,
      claimIds: p.claimIds,
      takeBackUntil: null,
      state: 'saving',
      press: p,
      phoneFailed: false,
    };
    // A new press for a supplier takes the place of one that did not go through.
    setEntries((xs) => [entry, ...xs.filter((x) => x.supplierId !== p.supplierId || (x.state !== 'failed' && x.state !== 'changed'))]);
    void record(p);
    if (p.phone)
      savePhone.mutateAsync({ supplierId: p.supplierId, patch: { contactWhatsapp: p.phone } }).catch(() => patch(p.letterId, { phoneFailed: true }));
    return true;
  }

  async function takeBack(n: SentLetterNotice) {
    const before = live.current.find((x) => x.letterId === n.letterId);
    setEntries((xs) => [
      { ...n, press: before?.press ?? null, phoneFailed: before?.phoneFailed ?? false, state: 'returning' as const },
      ...xs.filter((x) => x.letterId !== n.letterId),
    ]);
    try {
      await unsend.mutateAsync({ claimIds: n.claimIds });
      patch(n.letterId, { state: 'back' });
    } catch {
      patch(n.letterId, { state: 'notReturned' });
    }
    router.refresh();
  }

  // The phone may have stopped the page while WhatsApp was in front: on the way back what did not go
  // through is tried once more. The same letter id never records twice.
  const retry = useRef(record);
  retry.current = record;
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState !== 'visible') return;
      for (const e of live.current) if (e.state === 'failed' && e.press) void retry.current(e.press);
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, []);

  // Once the server lists the letter, its own row is the truth and the local one goes.
  const known = letters.map((l) => l.letterId).join();
  useEffect(() => {
    const ids = new Set(known.split(','));
    setEntries((xs) => (xs.some((x) => x.state === 'sent' && ids.has(x.letterId) && !x.phoneFailed) ? xs.filter((x) => x.state !== 'sent' || !ids.has(x.letterId) || x.phoneFailed) : xs));
  }, [known]);

  const local = new Set(entries.map((e) => e.letterId));
  const notices: Entry[] = [
    ...entries.filter((e) => e.state !== 'back'),
    ...letters.filter((l) => !local.has(l.letterId)).map((l) => ({ ...l, state: 'sent' as const, press: null, phoneFailed: false })),
  ];

  /** The status a request shows before the server's rows say it: out with this press, or back with it. */
  const overrideOf = (c: { id: string; status: string; letterId: string | null }): 'letter_sent' | 'claimed' | null => {
    for (const e of entries) {
      if (!e.claimIds.includes(c.id)) continue;
      if (c.status === 'claimed' && (e.state === 'saving' || e.state === 'sent')) return 'letter_sent';
      if (c.status === 'letter_sent' && e.state === 'back' && c.letterId === e.letterId) return 'claimed';
    }
    return null;
  };
  /** Its id was used: the same draft is not offered again until the screen has a fresh one. */
  const isUsed = (letterId: string | undefined) => entries.some((e) => e.letterId === letterId && e.state !== 'failed');

  return { press, takeBack, retry: record, notices, overrideOf, isUsed, canAddPhone: opts.canAddPhone };
}

export type LetterSend = ReturnType<typeof useLetterSend>;

const Ctx = createContext<LetterSend | null>(null);
// Two @types/react copies in the tree: a raw Context.Provider fails the JSX element check (see STATE.md).
const CtxProvider = Ctx.Provider as unknown as React.ComponentType<{ value: LetterSend | null; children?: ReactNode }>;

export function LetterSendScope({ value, children }: { value: LetterSend; children: ReactNode }) {
  return <CtxProvider value={value}>{children}</CtxProvider>;
}

export function useSharedLetterSend(): LetterSend {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useSharedLetterSend needs a <LetterSendScope>');
  return ctx;
}

/** What was recorded, letter by letter, each with its way back. The newest is in sight and the rest are one press away. */
export function LetterNotices({ className }: { className?: string }) {
  const t = useT(recovery);
  const locale = useLocale();
  const { notices } = useSharedLetterSend();
  const [now, setNow] = useState<number | null>(null);
  // A notice leaves when its ten minutes pass, with no reload.
  useEffect(() => {
    setNow(Date.now());
    if (notices.length === 0) return;
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, [notices.length]);
  const shown = notices.filter((n) => n.state !== 'sent' || n.phoneFailed || now == null || (n.takeBackUntil != null && Date.parse(n.takeBackUntil) > now));
  const [first, ...rest] = shown;
  return (
    <div role="status" className={shown.length > 0 ? className : undefined}>
      {first ? (
        <div className="rounded-card border border-line-rule bg-surface px-4 print:hidden" data-testid="letter-notices">
          <Notice n={first} now={now} />
          {rest.length > 0 ? (
            <details className="border-t border-line-rule">
              <summary className="touch-target flex min-h-11 cursor-pointer items-center text-sub font-medium text-fg-link">
                {t('sent.more', { count: formatNumber(rest.length, locale) })}
              </summary>
              <ul className="divide-y divide-line-rule">
                {rest.map((n) => (
                  <li key={n.letterId}>
                    <Notice n={n} now={now} />
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Notice({ n, now }: { n: Entry; now: number | null }) {
  const t = useT(recovery);
  const locale = useLocale();
  const { takeBack, retry } = useSharedLetterSend();
  const open = n.takeBackUntil != null && (now == null || Date.parse(n.takeBackUntil) > now);
  const canReturn = open && (n.state === 'sent' || n.state === 'returning');
  const line =
    n.state === 'failed' || n.state === 'changed' || n.state === 'notReturned'
      ? t(`sent.${n.state}`, { supplier: n.supplier })
      : t(`sent.recorded.${n.channel}`, { supplier: n.supplier });
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 py-2" data-testid="letter-notice" data-state={n.state} data-supplier={n.supplierId}>
      <p className="min-w-0 flex-1 basis-64 text-body-sm text-fg">
        <span className={n.state === 'failed' || n.state === 'changed' || n.state === 'notReturned' ? 'font-medium text-warn' : undefined}>{line}</span>
        {canReturn ? <span className="block text-sub text-fg-secondary">{t('sent.until', { time: formatClock(n.takeBackUntil!, locale) })}</span> : null}
        {n.phoneFailed ? <span className="block text-sub text-warn">{t('sent.phoneFailed')}</span> : null}
      </p>
      {canReturn ? (
        <Button
          size="sm"
          variant="secondary"
          loading={n.state === 'returning'}
          aria-label={t('sent.backAria', { supplier: n.supplier })}
          data-testid="letter-take-back"
          onClick={() => void takeBack({ ...n, takeBackUntil: n.takeBackUntil! })}
        >
          {t('sent.back')}
        </Button>
      ) : n.state === 'failed' && n.press ? (
        <Button size="sm" variant="secondary" data-testid="letter-retry" onClick={() => void retry(n.press!)}>
          {t('actions.retry')}
        </Button>
      ) : null}
    </div>
  );
}
