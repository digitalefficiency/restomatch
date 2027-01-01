'use client';

import { Component, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Check } from 'lucide-react';
import {
  GapActions as DecisionButtons,
  GapClaimNote,
  GapEscalateSheet,
  GapNotes,
  GapReasons,
  GapUndoMessage,
  REOPEN_WINDOW_MS,
  UNDO_CAP_MS,
  claimNoteShown,
  focusTargetIn,
  gapDecisionStore,
  gapViewOf,
  undoneLine,
  useGapDecision,
  useGapMessage,
  type GapDecision,
} from '@/app/dashboard/approvals/gap-decision';
import { Button } from '@/lib/components';
import { cn } from '@/lib/components/cn';
import { isTypingTarget, useMediaQuery } from '@/lib/components/desk';
import { useLocale, useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { invoices } from '@/lib/i18n/messages/invoices';
import type { DecisionRecord, QueueRow } from '@/lib/invoices/types';
import { amountText, decisionLine, mayDecideTooText, reasonText, roleWord } from '@/lib/invoices/words';
import { useNavViewer } from '@/lib/nav/NavProvider';
import { trpc } from '@/lib/trpc/client';
import { GapActions as WithoutDecision, type GapActionsProps, type GapSlot } from '../gap-actions';
import type { Screen } from '../screen-controller';
import { Flow, msSinceSent } from './flow';
import * as look from './look';
import { NEXT_GAP_READ, decidedMeanwhile, mayReadQueue, nextGapHref, nextGapLabel, nextGapOf } from './next-gap';
import { place } from './place';
import { presses } from './presses';

/**
 * INV-05 · the decision on the invoice screen, one component for the five places of `gap-actions.tsx` (WORKPLAN S7).
 * Every button, reason, refusal, message and undo is the desk's (the export of INV-04, S9), on the tab's one store, so
 * the card, the phone's dock and the whole-screen dialog show one state of a gap. What is written here is where each
 * part stands, the two lines under the buttons and the button to the next gap; what happens around a decision (the
 * screen's own read, the focus, the words that are spoken) is flow.ts.
 */
export function DecideGap(props: GapActionsProps) {
  const { gap, decided, slot, screen } = props;
  if (slot === 'message') return <Message screen={screen} />;
  if (gap === null) return decided ? <DecidedGap key={decided.gapId} decided={decided} screen={screen} /> : null;
  // The dock, the dialog's foot and the pinned bar go from one gap to the next. The bar's button may hold the focus
  // then, so it is one for all of them; the others are drawn anew.
  if (slot === 'bar') return <Bar mount={props} gap={gap} />;
  return <OpenGap key={gap.id} mount={props} gap={gap} slot={slot} />;
}

/** INV-01's own drawing of a mount, as with the key off: "לפרטי הפער", the button to the desk. */
function asWithoutDecision(mount: GapActionsProps) {
  return <WithoutDecision {...mount} features={[]} />;
}

const flows = new WeakMap<Screen, Flow>();

/** The screen's one flow: the screen gives the same `screen` object to its five places for as long as it is mounted. */
function useFlow(screen: Screen): Flow {
  const utils = trpc.useUtils();
  const made = flows.get(screen);
  if (made) return made;
  const flow = new Flow({
    screen,
    place,
    presses,
    readQueue: () => utils.client.approvals.myQueue.query(NEXT_GAP_READ),
    settled: () => store.getState().hidden,
  });
  flows.set(screen, flow);
  return flow;
}

/** The flow, and drawn anew with what it knows. */
function useFlowNow(screen: Screen): Flow {
  const flow = useFlow(screen);
  useSyncExternalStore(flow.subscribe, flow.version, () => 0);
  return flow;
}

const useViewerRole = () => useNavViewer()?.role ?? null;

const store = gapDecisionStore();
const useStore = <T,>(read: (s: ReturnType<typeof store.getState>) => T) =>
  useSyncExternalStore(
    store.subscribe,
    () => read(store.getState()),
    () => read(store.getServerState()),
  );

/** A gap the viewer decides: in its card, in the phone's dock, at the foot of the whole-screen dialog. */
function OpenGap({ mount, gap, slot }: { mount: GapActionsProps; gap: QueueRow; slot: Exclude<GapSlot, 'bar' | 'message'> }) {
  const { screen } = mount;
  const viewerRole = useViewerRole();
  const t = useT(invoices);
  const locale = useLocale();
  const flow = useFlowNow(screen);
  const d = useGapDecision({ gap, viewerRole, ...flow.callbacks });
  // A page of the invoice waits (a refusal said so): its link is then the one filled button.
  const pageWaits = useStore((s) => s.items.some((r) => r.invoiceId === gap.invoiceId && r.pageQuestion === true && !s.hidden.has(r.id)));
  const inCard = slot === 'card';
  const asking = d.asking !== null;
  const typing = d.asking?.draft?.otherOpen === true;
  const settled = d.state !== 'open' && d.state !== 'elsewhere';

  useLayoutEffect(() => (inCard ? flow.offers(gap.id) : undefined), [flow, gap.id, inCard]);
  useLayoutEffect(() => {
    if (inCard) flow.drawnFrom(gap);
  }, [flow, gap, inCard]);
  // The sum counts as a new button too: a refusal, or a decision on a gap beside this one, may change it. So does
  // "אחר" with its field open: its second press closes it.
  useLayoutEffect(() => presses.drew(slot, gap.id), [slot, gap.id, d.state, asking, typing, pageWaits, d.row.claimAgorot]);
  useLayoutEffect(() => {
    if (slot === 'dock') place.follow(gap.id);
  }, [slot, gap.id]);
  useLayoutEffect(() => {
    if (inCard && typing) place.showQuestion(gap.id);
  }, [inCard, typing, gap.id]);
  const box = useSteadyHeight(settled, asking);
  useEscape(inCard && asking, d);
  const stuck = useStaleRow(inCard && settled && !d.inFlight, d.state === null, screen);

  const offered = d.state === 'open' && d.canAct && !d.blocked;
  // What a person must know before the claim, beside its button wherever that stands: that the supplier billed less, not
  // more, and why the claim names another figure than the gap (the invoice's cap, in the desk's words).
  const notesId = useId();
  const less = offered && d.barKind === 'claimPay' ? billedLess(d.row) : null;
  const capped = offered && claimNoteShown(d);
  const claimNotes =
    less || capped ? (
      <div id={notesId} data-testid="claim-notes">
        {less ? <p className="text-sub text-ink">{t(`decide.effect.billedLess.${less}`)}</p> : null}
        {capped ? <GapClaimNote row={d.row} id={`${notesId}-cap`} /> : null}
      </div>
    ) : null;
  const buttons = (
    <DecisionButtons
      d={d}
      layout={slot === 'dock' ? 'dock' : 'card'}
      parts={inCard ? 'both' : 'pair'}
      host="screen"
      singleKeys={false}
      primary={inCard ? (d.blocked ? 'primary' : 'secondary') : pageWaits && slot === 'dock' ? 'secondary' : 'primary'}
      claimDescribedBy={claimNotes ? notesId : undefined}
    />
  );
  const root = { 'data-testid': 'gap-actions', 'data-slot': slot, 'data-gap': gap.id };

  if (!inCard) {
    // Decided here, and still open in what the screen last read: the read failed. INV-01's way to the desk, as below.
    if (settled && d.state === null) return asWithoutDecision(mount);
    return (
      <div {...root} className={cn('space-y-2', slot === 'dock' ? look.DOCK : look.DIALOG)}>
        {settled ? (
          <Result d={d} />
        ) : (
          <>
            {slot === 'dialog' ? <GapNotes d={d} /> : null}
            {claimNotes}
            {d.barKind === 'review' || d.barKind === 'link' ? <Kind type={gap.type} /> : null}
            {buttons}
          </>
        )}
      </div>
    );
  }
  if (stuck && d.state === null) return asWithoutDecision(mount);
  if (settled) {
    return (
      <div {...root} ref={box}>
        <Result d={d} />
      </div>
    );
  }
  return (
    <div {...root} ref={box} className={cn('space-y-2.5', look.CARD_TOUCH, look.CARD_LEAVES_PAIR_TO_DOCK, !pageWaits && look.CARD_FILL)}>
      {viewerRole === 'owner' ? <PassedOnNote gap={gap} /> : null}
      <GapNotes d={d} />
      {d.state === 'open' ? <Note flow={flow} id={gap.id} /> : null}
      {asking ? (
        <GapReasons d={d} layout="card" singleKeys={false} />
      ) : (
        <>
          {claimNotes}
          <div className={look.CARD_ROW}>
            {buttons}
            {offered && viewerRole === 'owner' && d.row.waitingOn !== 'owner' ? (
              <p data-testid="gap-may-decide-too" className="text-sub text-subtle">
                {mayDecideTooText(locale)}
              </p>
            ) : null}
          </div>
          {offered ? <WhatEachDoes d={d} /> : null}
        </>
      )}
    </div>
  );
}

/** The desk's words about a press that did not count, where nothing else on the card has them (`Flow.note`). */
function Note({ flow, id }: { flow: Flow; id: string }) {
  if (flow.note?.id !== id) return null;
  return (
    <p data-testid="gap-elsewhere" className="text-body-sm text-ink">
      {flow.note.text}
    </p>
  );
}

/** Until the screen has read itself again, a gap decided here takes the room its buttons took: what is below the card
 *  moves once, not up at the press and down again at the answer. */
function useSteadyHeight(settled: boolean, asking: boolean) {
  const box = useRef<HTMLDivElement>(null);
  const withButtons = useRef(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.minHeight = settled ? `${withButtons.current}px` : '';
    if (!settled && !asking) withButtons.current = el.offsetHeight;
  });
  return box;
}

/** What the gap was decided as, until the screen has read itself again and the card says it in full. */
function Result({ d }: { d: GapDecision }) {
  if (d.result === null) return null;
  return (
    <p data-testid="gap-result" className="flex items-center gap-2 text-body-sm font-semibold text-ink">
      <Check className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
      {d.result}
    </p>
  );
}

/** The two lines under the pair (SPEC §4.5): what the claim adds to the request, and what paying as billed does. Only
 *  where the pair is these two: a review and an arrival with no order have one button, and SPEC has no line for a held copy, whose whole sum goes into
 *  the request as well. A claim of ₪0 adds nothing. For a row whose claim the supplier has answered already neither line
 *  is true: the claim adds nothing, and stands either way. */
function WhatEachDoes({ d }: { d: GapDecision }) {
  const t = useT(invoices);
  const locale = useLocale();
  const { claimed, claimAgorot, claimBasis } = d.row;
  if (d.barKind !== 'claimPay' || claimed) return null;
  return (
    <ul data-testid="gap-effects" className="space-y-1 text-sub text-muted">
      {claimAgorot > 0 ? <li>{t('decide.effect.credit', { amount: amountText(claimAgorot, claimBasis, locale) })}</li> : null}
      <li>{t('decide.effect.asBilled')}</li>
    </ul>
  );
}

/** A VAT or a total below what it should be. The server lets it be claimed like one above, and the card's evidence has
 *  no figures for these two kinds, so nothing else says that the supplier billed less. */
function billedLess({ type, actualValue, expectedValue }: QueueRow): 'vat' | 'total' | null {
  const kind = type === 'VAT_MISMATCH' ? 'vat' : type === 'TOTAL_MISMATCH' ? 'total' : null;
  if (kind === null || actualValue === null || expectedValue === null) return null;
  return Number(actualValue) < Number(expectedValue) ? kind : null;
}

/** The gap's kind, the desk's word for it. "סמנו כנבדק" has no ₪ and asks nothing first, so away from its card it says
 *  what it closes. */
function Kind({ type }: { type: QueueRow['type'] }) {
  const t = useT(approvals);
  return (
    <p data-testid="gap-kind" className="text-sub text-ink">
      {t(`types.${type}.label`)}
    </p>
  );
}

/** What whoever passed the gap on wrote to the owner, who may now decide it here, and which role that was when the card's
 *  own line does not say it ("כי הניהול העביר אחרי 4 ימים"): the desk's two lines. */
function PassedOnNote({ gap }: { gap: QueueRow }) {
  const t = useT(approvals);
  const locale = useLocale();
  const by = gap.passedOn?.byRole;
  if (!by || !gap.message) return null;
  return (
    <div data-testid="gap-passed-on-note" className="space-y-0.5 text-body-sm">
      {reasonText(gap, locale) === null ? (
        <p className="text-muted">{t('desk.passedOn.lineNoTime', { result: t('decision.escalated'), role: roleWord(by, 'bare', locale) })}</p>
      ) : null}
      <p className="text-ink">{t('desk.passedOn.note', { role: roleWord('owner', 'to', locale), note: gap.message })}</p>
    </div>
  );
}

/** Escape closes the reasons from anywhere on the screen; with the focus inside them the desk's own handler does. */
function useEscape(on: boolean, d: GapDecision): void {
  const close = useRef(d.closeReasons);
  useEffect(() => {
    close.current = d.closeReasons;
  });
  useEffect(() => {
    if (!on) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // A held one may have closed the document a moment ago: the question behind it stays, with the words typed there.
      if (e.key !== 'Escape' || e.repeat || e.defaultPrevented || isTypingTarget(e.target) || document.querySelector('dialog[open]')) return;
      close.current();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [on]);
}

/**
 * A row the store already knows as decided, while the screen still draws it open: the browser went Back to an earlier
 * copy of the page, or the read after the decision did not come. The screen is read once more, when the card is drawn
 * so and again when the decision's undo is over. True when the row is still here after that (an undo whose answer was
 * lost, a failed read): the card then keeps INV-01's way to the desk rather than an empty place.
 */
function useStaleRow(stale: boolean, over: boolean, screen: Screen): boolean {
  const [stuck, setStuck] = useState(false);
  const isStale = useRef(stale);
  isStale.current = stale;
  useEffect(() => {
    if (!isStale.current) return;
    let on = true;
    queueMicrotask(() => {
      if (on) void screen.refresh().then(() => on && setStuck(true));
    });
    return () => {
      on = false;
    };
  }, [over, screen]);
  return stuck;
}

/** The pinned amount's button at a desk: "להחלטה", which takes the pane back to the card and the focus to the claim. */
function Bar({ mount, gap }: { mount: GapActionsProps; gap: QueueRow }) {
  const t = useT(invoices);
  const viewerRole = useViewerRole();
  const flow = useFlow(mount.screen);
  const view = useStore((s) => {
    const v = gapViewOf(s, gap, viewerRole);
    return v.state !== 'open' || v.blocked ? 'details' : v.asking ? 'asking' : 'open';
  });
  if (view === 'details') return asWithoutDecision(mount);
  return (
    <div data-testid="gap-actions" data-slot="bar" data-gap={gap.id}>
      <button
        type="button"
        data-testid="gap-bar-button"
        aria-label={t('decide.bar.aria.decide')}
        onClick={() => {
          presses.moved();
          flow.attend(gap.id);
          mount.screen.toTop({ focus: () => place.land(view === 'asking' ? 'question' : 'primary', gap.id) });
        }}
        className={cn(
          'inline-flex min-h-8 items-center rounded-control px-2 text-sub font-medium text-primary transition-colors duration-micro ease-standard hover:bg-surface-hover [@media(pointer:coarse)]:min-h-11',
          look.PINNED,
        )}
      >
        {t('screen.actions.decideButton')}
      </button>
    </div>
  );
}

/** A decided gap's card: the one button to the next gap the viewer may decide, and the desk's sentence when someone
 *  else decided first. The result itself, its stamp and its reason are INV-01's, above. */
function DecidedGap({ decided, screen }: { decided: DecisionRecord; screen: Screen }) {
  const t = useT(invoices);
  const locale = useLocale();
  const viewerRole = useViewerRole();
  const router = useRouter();
  const from = useSearchParams().get('from');
  const { invoiceId } = useParams<{ invoiceId: string }>();
  const flow = useFlowNow(screen);
  const known = useStore((s) => s);
  const mayRead = mayReadQueue(viewerRole);

  const result = decisionLine(decided, locale);
  useEffect(() => {
    if (mayRead) flow.decidedShown(decided.gapId, result);
  }, [flow, decided.gapId, mayRead, result]);

  const next =
    flow.after === decided.gapId && flow.rows
      ? nextGapOf(flow.rows, viewerRole, {
          exclude: decidedMeanwhile(known, flow.settled),
          here: invoiceId,
        })
      : null;
  const nextId = next?.id;
  useLayoutEffect(() => {
    if (nextId !== undefined) presses.drew('card', decided.gapId);
  }, [nextId, decided.gapId]);
  const looking = flow.looking && flow.after === decided.gapId;
  if (!next && !looking && flow.note?.id !== decided.gapId) return null;
  return (
    <div data-testid="gap-actions" data-slot="card" data-gap={decided.gapId} className="space-y-2.5">
      <Note flow={flow} id={decided.gapId} />
      {next ? (
        <Button
          type="button"
          variant="secondary"
          size="lg"
          data-testid="next-gap"
          className={look.NEXT_GAP}
          onClick={() => {
            if (next.invoiceId === invoiceId) void flow.toGap(next.id);
            else router.push(nextGapHref(next, from));
          }}
        >
          {nextGapLabel(next, viewerRole, t, locale)}
        </Button>
      ) : looking ? (
        <div className={look.NEXT_GAP_PLACE} />
      ) : null}
    </div>
  );
}

/**
 * The message about the last decision, "בטלו" with its time, and the pass-on sheet. It belongs to the tab, so it goes
 * on with the person to the next invoice. Two may be mounted (the page's, and the whole-screen dialog's while it is
 * open); the export draws it in one. The page's is always on the screen, so it also keeps what the screen needs one of:
 * the guard of the presses, Tab to and from "בטלו", the dock's and the stepping's switches.
 */
function Message({ screen }: { screen: Screen }) {
  const root = useRef<HTMLDivElement>(null);
  const [where, setWhere] = useState<'page' | 'dialog' | null>(null);
  useLayoutEffect(() => setWhere(root.current?.closest('dialog') ? 'dialog' : 'page'), []);
  const flow = useFlow(screen);
  const viewerRole = useViewerRole();
  const m = useGapMessage({ viewerRole, modal: where === 'dialog', ...flow.callbacks });
  usePageDuties(where === 'page', { flow, screen, viewerRole, root });

  const undo = m.present ? m.undo : null;
  const about = undo?.ids[0] ?? null;
  const sentAt = undo?.sentAt;
  const busy = undo?.busy === true;
  const failed = undo?.failed === true;
  const t = useT(approvals);
  const failedText = t('undo.failed');
  const undoneText = undoneLine(t, 'screen');
  const sheetOpen = useStore((s) => s.escalateFor !== null);
  // The message came or went, and at first the whole screen with it: the press before may have been on another invoice.
  // The pass-on sheet opened over the page, or gave back what it covered.
  useLayoutEffect(() => presses.drew('message'), [sentAt, sheetOpen]);
  useLayoutEffect(() => {
    if (where === 'page' && sentAt !== undefined && root.current) place.showMessage(root.current);
  }, [where, sentAt]);
  useLayoutEffect(() => {
    if (sentAt === undefined || about === null) return;
    const taken = { sentAt, about, until: sentAt + REOPEN_WINDOW_MS, failed: failedText, undone: undoneText };
    if (busy) flow.undoSent(taken);
    if (failed) flow.undoFailed(taken);
  }, [busy, failed, sentAt, about, flow, failedText, undoneText]);

  return (
    <div
      ref={root}
      data-testid="gap-actions"
      data-slot="message"
      className={undo ? (where === 'dialog' ? look.MESSAGE_IN_DIALOG : look.MESSAGE_ON_PAGE) : undefined}
      onBlur={() => flow.leftUndo()}
    >
      {where === 'page' ? <KeepsPlace flow={flow} /> : null}
      <GapUndoMessage m={m} />
      <GapEscalateSheet m={m} />
    </div>
  );
}

/** What the person is at keeps its place through every change of the page (`place.hold`). Drawn anew with whatever changes
 *  a card: the desk's store, what the flow knows, and, as the message is, the screen. */
function KeepsPlace({ flow }: { flow: Flow }) {
  useStore((s) => s);
  useSyncExternalStore(flow.subscribe, flow.version, () => 0);
  return <BeforeAndAfter />;
}

/** A class: React asks nothing else right before it changes the page. */
class BeforeAndAfter extends Component {
  override getSnapshotBeforeUpdate(): () => void {
    return place.hold();
  }
  override componentDidUpdate(_props: object, _state: object, keep: () => void): void {
    keep();
  }
  override render() {
    return null;
  }
}

/** A page zoomed to 400 % (a window of 1280 by 1024 has 256 px then), or a small phone on its side. */
const LOW_WINDOW = '(max-height: 339px)';

/** What the screen needs one of, kept by the page's message. */
function usePageDuties(
  on: boolean,
  { flow, screen, viewerRole, root }: { flow: Flow; screen: Screen; viewerRole: string | null; root: React.RefObject<HTMLDivElement | null> },
): void {
  useEffect(() => (on ? flow.onScreen() : undefined), [on, flow]);
  useEffect(() => (on ? presses.bind(window) : undefined), [on]);
  useEffect(() => {
    if (!on) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const undo = store.getState().undo;
      // While it is on its way "בטלו" takes no focus: Tab goes its own way.
      flow.onTab(e, undo?.busy ? null : focusTargetIn(root.current, 'undo'), undo?.ids[0] ?? null);
      requestAnimationFrame(() => place.uncoverFocus());
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [on, flow, root]);

  // The message leaves a screen that stays (the key was switched off): the dock and the stepping are INV-01's again.
  const hidden = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    if (!on) return;
    return () => {
      hidden.current = null;
      screen.hideDock(false);
      screen.holdStep(false);
    };
  }, [on, screen]);

  // The stepping to another invoice waits while a decision is on its way, so its refusal is not lost between two
  // screens (never longer than an undo could still follow), and while the pass-on sheet is open, whose note would go.
  const onItsWay = useStore((s) => [...s.inFlight].join(' '));
  const sheetOpen = useStore((s) => s.escalateFor !== null);
  useLayoutEffect(() => {
    if (!on) return;
    const wait = onItsWay === '' ? 0 : Math.max(0, UNDO_CAP_MS - msSinceSent());
    screen.holdStep(sheetOpen || wait > 0);
    if (wait === 0) return;
    const release = setTimeout(() => screen.holdStep(sheetOpen), wait);
    return () => clearTimeout(release);
  }, [on, onItsWay, sheetOpen, screen]);

  // The dock stands for a gap that is open and may be decided now: not while the reasons are open (they stand in the
  // card), not once the gap is decided here, not under a page's question. Read off the store and the current card at
  // every draw, so there is nothing to put back when an answer or a read never comes. In a very low window it would
  // cover the card and push "בטלו" out of sight, so there the card keeps its pair.
  const low = useMediaQuery(LOW_WINDOW);
  useLayoutEffect(() => {
    if (!on) return;
    const s = store.getState();
    const current = place.currentGap();
    const row = s.items.find((r) => r.id === current);
    const v = row ? gapViewOf(s, row, viewerRole) : null;
    const hide = low || s.asking !== null || (v !== null && (v.state !== 'open' || v.blocked !== null));
    if (hide === hidden.current) return;
    hidden.current = hide;
    screen.hideDock(hide);
    presses.drew('dock');
  });
}
