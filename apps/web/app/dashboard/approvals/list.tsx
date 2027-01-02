'use client';

/**
 * The approvals desk (DS3-04): a thin shell over the controller (`use-desk.ts`, the desk's data and decisions) and
 * its view (`desk-view.tsx`). The data and the view stay apart, so a later package can put another view on the same
 * controller. Kept exports: `ApprovalsList` (the queue page and the `/approvals/[invoiceId]` landing),
 * `FiltersDisclosure`, and the `QueueFilters` / `QueueSummary` types.
 */
import { useMediaQuery } from '@/lib/components/desk/useMediaQuery';
import { useRedrawAfterDecision } from '@/lib/components/notifications/redraw';
import { usePrefs } from '@/lib/prefs';
import type { DecidedList, QueueFilters, QueueItem, QueueSummary } from './desk-types';
import { DeskView } from './desk-view';
import { NextStep, type NextStepData } from './next-step';
import { NowProvider } from './queue';
import { useDesk } from './use-desk';
import { useGapDocument } from './use-gap-document';
import type { WhoDecidesData } from './who-decides';

export { FiltersDisclosure } from './filters';
export type { QueueFilters, QueueSummary } from './desk-types';

interface ApprovalsListProps {
  initial: QueueItem[];
  initialSummary: QueueSummary;
  /** INV-04 slice 7: today's decisions under the same filters ("הוחלט היום"); null when that read failed. */
  initialDecided?: DecidedList | null;
  /** INV-04 slice 8: the card "מי מחליט על מה" (null when the settings read failed: no link then). */
  whoDecides?: WhoDecidesData | null;
  filters?: QueueFilters;
  /** A view filter is set (the empty state then says so). */
  filtered?: boolean;
  /** The views namespace's "no rows match these filters" line. */
  filteredNote?: string;
  /** INV-04: the filtered empty state's title ("כל הפערים בחשבונית טופלו" for one invoice) and its way out. */
  filteredTitle?: string;
  clearAction?: React.ReactNode;
  /** The server's `view.density`: the address `d`, else the device preference (`viewDefaults`). */
  density?: 'comfortable' | 'compact';
  /** The signed-in member's role (hides "escalate to owner" for the owner). */
  viewerRole?: string | null;
  /** `/dashboard/approvals/[invoiceId]`: one gap at a time, the narrow view at every width. */
  landing?: boolean;
  /** The server's clock for this render (#418): server HTML and hydration count days from ONE instant. */
  nowMs?: number;
  /** UI-13: a chain's branch list folded to one line, below the gap (`BranchFold`, drawn by the server). */
  branches?: React.ReactNode;
  /** UI-13: what the empty desk's next step is made of (the queue page only). */
  nextStep?: NextStepData | null;
}

export function ApprovalsList(props: ApprovalsListProps) {
  // UI-13: back from a screen where a gap was decided, the desk starts again from the queue as it is now.
  const start = useRedrawAfterDecision(props.nowMs ?? null);
  return (
    <NowProvider value={props.nowMs ?? null}>
      <ApprovalsDesk key={start} {...props} />
    </NowProvider>
  );
}

function ApprovalsDesk({
  initial,
  initialSummary,
  initialDecided = null,
  whoDecides = null,
  filters = {},
  filtered = false,
  filteredNote,
  filteredTitle,
  clearAction,
  density = 'comfortable',
  viewerRole = null,
  landing = false,
  branches = null,
  nextStep = null,
}: ApprovalsListProps) {
  // The two-pane desk from 1280 px (SPEC §10.2); below it, one gap at a time. Server render: wide (as before).
  const wide = useMediaQuery('(min-width: 1280px)', true);
  const mode = landing ? 'single' : 'desk';
  const c = useDesk({ initial, initialSummary, initialDecided, filters, viewerRole, mode, wide });
  // The picked gap's documents: the current one, or one picked from "הוחלט היום" (INV-04 slice 7).
  const doc = useGapDocument(c.current ?? c.decided ?? null, c.next);
  // What is DRAWN for single keys (caps, legend); the key handlers ask the store at every keydown.
  const { singleKeys } = usePrefs();
  return (
    <DeskView
      c={c}
      doc={doc}
      mode={mode}
      density={density === 'compact' ? 'compact' : 'regular'}
      singleKeys={singleKeys}
      wide={wide}
      filtered={filtered}
      filteredTitle={filteredTitle}
      filteredNote={filteredNote}
      clearAction={clearAction}
      viewerRole={viewerRole}
      whoDecides={whoDecides}
      branches={branches}
      nextStep={nextStep ? (empty) => <NextStep {...nextStep} undoLive={c.undo !== null} empty={empty} /> : null}
    />
  );
}
