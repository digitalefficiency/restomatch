import { deskActionOf, isTypingTarget, type KeyLike } from '@/lib/components/desk/keys';

/**
 * INV-02 · the keys of the list's rows (SPEC §3.6), by the physical key (`KeyboardEvent.code`):
 * ↑ ↓ always, J K when single keys are on, Home End, Enter and Space open the summary,
 * Ctrl/⌘ Enter the invoice in a new tab, Escape closes. The shared map (`deskActionOf`) decides
 * whatever it knows; the rest is here. Pure.
 */

export type RowAction = 'next' | 'prev' | 'first' | 'last' | 'open' | 'openTab' | 'close';

/** `singleKeys` is `singleKeysEnabled()` asked at the keydown, never a kept value. */
export function rowActionOf(e: KeyLike, singleKeys: boolean): RowAction | null {
  if (isTypingTarget(e.target)) return null;
  const enter = e.code === 'Enter' || e.code === 'NumpadEnter';
  if (enter && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) return e.repeat ? null : 'openTab';
  const action = deskActionOf(e, { singleKeys, asking: false, region: 'rows' });
  if (action === 'next' || action === 'prev') return action;
  if (action === 'escape') return 'close';
  if (action === 'open') return enter ? 'open' : null;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return null;
  if (e.code === 'Space') return e.repeat ? null : 'open';
  if (e.code === 'Home') return 'first';
  if (e.code === 'End') return 'last';
  return null;
}
