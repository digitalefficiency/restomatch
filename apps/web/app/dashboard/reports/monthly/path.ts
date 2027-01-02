import type { MoneyState } from '@restomatch/charts';

/**
 * "מה קרה לכסף" as one path (DS3-08): every agora of the month's leak stands in exactly one part, by the ledger's own
 * partition (packages/charts leak-ledger), so the parts add up to the number. Pure.
 */
interface Ledger {
  states: Record<MoneyState, number>;
  heroAgorot: number;
}

const PATH_KEYS = ['undecided', 'decided', 'sent', 'returned', 'waived', 'other'] as const;
export type PathKey = (typeof PATH_KEYS)[number];
export interface PathPart {
  key: PathKey;
  agorot: number;
  /** The list behind the part; null when this restaurant has none. */
  href: string | null;
}

export function pathParts(path: Ledger, opts: { tracked: boolean }): PathPart[] {
  const s = path.states;
  const decided = s.to_offset + s.to_send;
  const sent = s.requested + s.disputed + s.credited;
  const list = (tab: string) => (opts.tracked ? `/dashboard/recovery?tab=${tab}` : null);
  const parts: PathPart[] = [
    { key: 'undecided', agorot: s.undecided, href: '/dashboard/approvals' },
    { key: 'decided', agorot: decided, href: list('send') ?? '/dashboard/leaks/claims' },
  ];
  // Without the tracking of credits what was sent and what came back is unknown, not 0.
  if (opts.tracked || sent > 0) parts.push({ key: 'sent', agorot: sent, href: list('track') });
  if (opts.tracked || s.recovered > 0)
    parts.push({ key: 'returned', agorot: s.recovered, href: list('history') });
  if (s.waived !== 0) parts.push({ key: 'waived', agorot: s.waived, href: list('history') });
  // What no part explains is named, never hidden.
  const other = path.heroAgorot - parts.reduce((sum, p) => sum + p.agorot, 0);
  if (other !== 0) parts.push({ key: 'other', agorot: other, href: null });
  return parts;
}

export interface ClosedPathPart extends PathPart {
  /** What stands in this part today, when it is not what stood at the closing; else null. */
  todayAgorot: number | null;
}

/** A closed month: the parts at the closing (they add up to the number), each with today's amount when it moved. */
export function closedPathParts(closing: Ledger, today: Ledger, opts: { tracked: boolean }): ClosedPathPart[] {
  const at = new Map(pathParts(closing, opts).map((p) => [p.key, p]));
  const now = new Map(pathParts(today, opts).map((p) => [p.key, p]));
  return PATH_KEYS.flatMap((key) => {
    const part = at.get(key) ?? (now.has(key) ? { ...now.get(key)!, agorot: 0 } : null);
    if (!part) return [];
    const todayAgorot = now.get(key)?.agorot ?? 0;
    return [{ ...part, todayAgorot: todayAgorot === part.agorot ? null : todayAgorot }];
  });
}
