'use client';

/**
 * What is open on the credits desk, kept in the address: `tab` the stage, `open` the supplier whose
 * lines show, `doc` the supplier whose letter is beside the table. Opening one of the last two is a
 * step of its own in the browser's history, so Back closes it. The addresses other screens already
 * link to (`?tab=track`, `&remind=1`, `#credit-suggestions`) stay as they are.
 */
export type OpenKey = 'open' | 'doc';
const MARK = 'creditsStep';

function go(mode: 'push' | 'replace', patch: Record<string, string | null>, mark: OpenKey | null) {
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(patch)) {
    if (v == null) url.searchParams.delete(k);
    else url.searchParams.set(k, v);
  }
  url.hash = '';
  const href = `${url.pathname}${url.search}`;
  // Next follows a native call only when it carries no state of its own; the mark is added beside Next's after it.
  if (mode === 'push') window.history.pushState(null, '', href);
  else window.history.replaceState(null, '', href);
  window.history.replaceState({ ...window.history.state, [MARK]: mark }, '');
}

/** Show a supplier's lines or letter. A second supplier takes the first one's place, in the same step. */
export function openStep(key: OpenKey, supplier: string): void {
  const now = new URL(window.location.href).searchParams;
  const isOpen = now.get(key) != null;
  const held: OpenKey | null = window.history.state?.[MARK] ?? null;
  go(isOpen ? 'replace' : 'push', { [key]: supplier }, isOpen ? held : key);
}

/** Close it: the step that opened it is taken back, or dropped from an address that was opened as it is. */
export function closeStep(key: OpenKey): void {
  if (window.history.state?.[MARK] === key) window.history.back();
  else go('replace', { [key]: null }, null);
}

/** An old link lands on a step that is open already: no step of its own, so Back leaves the page. */
export function landOn(key: OpenKey, what: string): void {
  go('replace', { [key]: what }, null);
}

/** Press a stage: the filter changes and what was open closes. */
export function setStage(tab: string | null): void {
  go('push', { tab, open: null, doc: null, remind: null }, null);
}
