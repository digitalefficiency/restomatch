/**
 * INV-01 · the viewer's keys (SPEC §2.6, §4.4): + − 0 R, read by the physical key so that they work
 * on a Hebrew layout. They act only while the focus is inside the viewer (its toolbar included) or
 * its dialog, never while typing, never with Ctrl, ⌘ or Alt, and they follow the personal switch for
 * single-character keys (`singleKeysEnabled()`, read by the caller). Pure.
 */
export type ViewerAction = 'in' | 'out' | 'fit' | 'turn';

const BY_CODE: Readonly<Record<string, ViewerAction>> = {
  Equal: 'in', // + (Shift) and = share the key
  NumpadAdd: 'in',
  Minus: 'out',
  NumpadSubtract: 'out',
  Digit0: 'fit',
  Numpad0: 'fit',
  KeyR: 'turn',
};

export interface KeyLike {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  defaultPrevented?: boolean;
}

/** The action of a key press, or null when the viewer does not take it. `typing`: the focus is in a field. */
export function viewerAction(e: KeyLike, typing: boolean, singleKeys: boolean): ViewerAction | null {
  if (!singleKeys || typing || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return null;
  return BY_CODE[e.code] ?? null;
}

/** `aria-keyshortcuts` of the toolbar's buttons. */
export const VIEWER_SHORTCUTS: Readonly<Record<ViewerAction, string>> = {
  in: 'Plus',
  out: 'Minus',
  fit: '0',
  turn: 'R',
};
