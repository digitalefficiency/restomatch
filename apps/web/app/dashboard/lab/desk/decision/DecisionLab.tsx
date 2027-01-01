'use client';

import { useState } from 'react';
import { useLocale } from '@/lib/i18n/client';
import { Button } from '@/lib/components/Button';
import { useNavViewer } from '@/lib/nav/NavProvider';
import {
  GapActions,
  GapClaimNote,
  GapEscalateSheet,
  GapNotes,
  GapReasons,
  GapUndoMessage,
  useGapDecision,
  useGapMessage,
  type GapCallbacks,
  type QueueItem,
} from '@/app/dashboard/approvals/gap-decision';
import { decisionLabCopy } from './_copy';

/**
 * INV-04 · the exported decision (WORKPLAN S9) mounted the way a host with no queue mounts it — the invoice screen of
 * INV-05 — so a browser runs what unit tests cannot: the views' registration, the host's row handed to the tab's
 * store, the presenter, the clock of the undo message across a remount. Each view is its own mount of the export:
 * the gap's card, the phone's dock (which steps aside while the reasons question is open, as the invoice screen's dock
 * does: `screen.hideDock`), and the undo message, mounted a second time inside "the full screen" with `modal`, as the
 * invoice screen's whole-screen dialog does. Every callback is written to the log, one line per delivery, so a spec
 * can count them. The viewer's role is read from `useNavViewer()`, as INV-05 reads it. A press is the desk's own
 * decision on the restaurant's data; the lab adds no procedure.
 */
export function DecisionLab({ rows }: { rows: QueueItem[] }) {
  const locale = useLocale();
  const c = decisionLabCopy(locale);
  const viewerRole = useNavViewer()?.role ?? null;
  const [log, setLog] = useState<string[]>([]);
  const [dockAway, setDockAway] = useState(false);
  const [dialog, setDialog] = useState(false);
  const write = (line: string) => setLog((l) => [...l, line]);
  const callbacks = (view: string): GapCallbacks => ({
    onSent: (e) => write(`${view} · sent · ${e.procedure}`),
    onDecided: (e) => write(`${view} · decided · ${e.procedure} · ${e.message}`),
    onFailed: (e) => write(`${view} · failed · ${e.outcome.kind}`),
    onUndone: (e) => write(`${view} · undone · ${e.message}`),
    onUndoExpired: (info) => write(`${view} · expired · ${info.hadFocus ? 'focus' : 'no focus'}`),
    onAsk: (open, e) => {
      write(`${view} · ask · ${open ? 'open' : 'closed'} · ${e.why}`);
      setDockAway(open);
    },
    onSheet: (open, e) => write(`${view} · sheet · ${open ? 'open' : 'closed'} · ${e.why}`),
  });
  const gap = rows[0] ?? null;
  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-6" data-testid="decision-lab">
      <header className="space-y-1">
        <h1 className="text-title-lg font-semibold text-fg">{c.title}</h1>
        <p className="text-body-sm text-fg-secondary">{c.intro}</p>
      </header>
      {gap ? (
        <>
          <section aria-label={c.card} data-testid="lab-card" className="rounded-card border border-line-rule bg-surface p-4">
            <h2 className="mb-3 text-body font-medium text-fg">{c.card}</h2>
            <CardView gap={gap} viewerRole={viewerRole} callbacks={callbacks('card')} />
          </section>
          {dockAway ? null : (
            <section aria-label={c.dock} data-testid="lab-dock" className="rounded-card border border-line-rule bg-surface p-4">
              <h2 className="mb-3 text-body font-medium text-fg">{c.dock}</h2>
              <DockView gap={gap} viewerRole={viewerRole} callbacks={callbacks('dock')} />
            </section>
          )}
        </>
      ) : (
        <p data-testid="lab-empty" className="text-body-sm text-fg-secondary">
          {c.empty}
        </p>
      )}
      <section aria-label={c.message} data-testid="lab-message" className="space-y-3">
        <MessageView viewerRole={viewerRole} callbacks={callbacks('message')} modal={false} />
        <Button variant="secondary" size="md" data-testid="lab-dialog-toggle" onClick={() => setDialog((d) => !d)}>
          {dialog ? c.dialogClose : c.dialogOpen}
        </Button>
        {dialog ? (
          <div role="group" aria-label={c.dialog} data-testid="lab-dialog" className="rounded-card border border-line-rule bg-surface p-4">
            <MessageView viewerRole={viewerRole} callbacks={callbacks('dialog')} modal />
          </div>
        ) : null}
      </section>
      <section aria-label={c.log}>
        <h2 className="mb-2 text-body font-medium text-fg">{c.log}</h2>
        <ol data-testid="lab-log" className="space-y-1 text-caption text-fg-secondary">
          {log.map((line, i) => (
            <li key={i}>
              <bdi>{line}</bdi>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function CardView({ gap, viewerRole, callbacks }: { gap: QueueItem; viewerRole: string | null; callbacks: GapCallbacks }) {
  const d = useGapDecision({ gap, viewerRole, ...callbacks });
  return (
    <div className="space-y-3">
      <GapClaimNote row={d.row} id="lab-claim-note" />
      <GapNotes d={d} />
      {d.asking ? (
        <GapReasons d={d} layout="card" singleKeys={false} />
      ) : (
        <div className="flex flex-wrap items-center gap-2.5">
          <GapActions d={d} layout="card" host="screen" singleKeys={false} claimDescribedBy="lab-claim-note" />
        </div>
      )}
    </div>
  );
}

function DockView({ gap, viewerRole, callbacks }: { gap: QueueItem; viewerRole: string | null; callbacks: GapCallbacks }) {
  const d = useGapDecision({ gap, viewerRole, ...callbacks });
  return <GapActions d={d} layout="dock" host="screen" parts="pair" singleKeys={false} />;
}

function MessageView({ viewerRole, callbacks, modal }: { viewerRole: string | null; callbacks: GapCallbacks; modal: boolean }) {
  const m = useGapMessage({ viewerRole, modal, ...callbacks });
  return (
    <>
      <GapUndoMessage m={m} />
      <GapEscalateSheet m={m} />
    </>
  );
}
