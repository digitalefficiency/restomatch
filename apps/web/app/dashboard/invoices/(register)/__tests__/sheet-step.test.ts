import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The router's own in the state of every step: it has to stay, or the router would load the page anew on Back. */
const ROUTER = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ['tree'] };
const LIST = '/dashboard/invoices?month=-3';
const INVOICE = '/dashboard/invoices/a?from=register';

/** A tab on the list, which was opened from elsewhere: the steps of its history, and a Back that is answered when the test says so. */
function installTab(here: string) {
  const steps: { url: string; state: unknown }[] = [{ url: '/dashboard', state: ROUTER }, { url: here, state: ROUTER }];
  let now = 1;
  const listeners = new Set<() => void>();
  const url = () => new URL(steps[now]!.url, 'https://app.test');
  // As the router's own `pushState` and `replaceState` do: what is theirs comes along.
  const write = (state: unknown, to?: string) => ({ url: to ?? steps[now]!.url, state: { ...(state as object | null), ...ROUTER } });
  const back = vi.fn();
  vi.stubGlobal('window', {
    location: {
      get href() {
        return url().href;
      },
      get pathname() {
        return url().pathname;
      },
      get search() {
        return url().search;
      },
      hash: '',
    },
    history: {
      get state() {
        return steps[now]!.state;
      },
      pushState: (state: unknown, _: string, to?: string) => {
        steps.splice(now + 1, steps.length, write(state, to));
        now += 1;
      },
      replaceState: (state: unknown, _: string, to?: string) => void steps.splice(now, 1, write(state, to)),
      back,
    },
    addEventListener: (type: string, heard: () => void) => type === 'popstate' && listeners.add(heard),
    removeEventListener: (type: string, heard: () => void) => type === 'popstate' && listeners.delete(heard),
    setTimeout,
    clearTimeout,
  });
  return {
    back,
    /** The addresses up to the one on screen. */
    addresses: () => steps.slice(0, now + 1).map((s) => s.url),
    state: () => steps[now]!.state,
    /** The browser has gone so many steps. */
    go: (by: number) => {
      now += by;
      for (const heard of [...listeners]) heard();
    },
    /** The router has asked the server for the page: it writes the state anew, with nothing but its own. */
    refetched: () => void (steps[now] = { ...steps[now]!, state: ROUTER }),
    /** What listens to Back. */
    heard: () => listeners.size,
  };
}
/** The page is loaded, or loaded anew: this file with it. */
const load = () => {
  vi.resetModules();
  return import('../sheet-step');
};

describe("the step of the browser's history that a phone's sheet has", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("opening adds one step over the list's own, and keeps what the router holds in it", async () => {
    const tab = installTab(`${LIST}&view=r-owner`);
    const step = await load();
    step.openInOwnStep('a', 1);
    expect(tab.addresses()).toEqual(['/dashboard', `${LIST}&view=r-owner`, expect.stringMatching(/\?(?=.*month=-3)(?=.*view=r-owner)(?=.*sel=a)/)]);
    expect(tab.state()).toMatchObject(ROUTER);
  });

  it('a page in the address stays, and the sheet has its step all the same', async () => {
    const tab = installTab(`${LIST}&page=2`);
    const step = await load();
    step.openInOwnStep('a', 2);
    expect(tab.addresses()).toHaveLength(3);
    expect(tab.addresses().at(-1)).toMatch(/page=2/);
  });

  it("closing takes the step back, once however often it is asked for, and not the list's", async () => {
    const tab = installTab(LIST);
    const step = await load();
    const listeners = tab.heard();
    step.openInOwnStep('a', 1);
    expect(step.leaveOwnStep()).toBe(true);
    expect(step.leaveOwnStep(), 'Escape in the same moment').toBe(true);
    expect(tab.back).toHaveBeenCalledTimes(1);
    tab.go(-1);
    vi.runAllTimers();
    expect(tab.addresses()).toEqual(['/dashboard', LIST]);
    expect(tab.heard(), 'nothing more listens').toBe(listeners);
    expect(step.leaveOwnStep(), 'the list itself is no sheet').toBe(false);
    expect(tab.back).toHaveBeenCalledTimes(1);
    // And so the next one.
    step.openInOwnStep('b', 1);
    expect(step.leaveOwnStep()).toBe(true);
    expect(tab.back).toHaveBeenCalledTimes(2);
  });

  it('a summary that was open on load has no step: closing it is not Back', async () => {
    const tab = installTab(`${LIST}&sel=a`);
    const step = await load();
    expect(step.leaveOwnStep()).toBe(false);
    // Nor has it one when the same invoice is pressed: its address is there already, and nothing was added.
    step.openInOwnStep('a', 1);
    expect(tab.addresses()).toHaveLength(2);
    step.keepOwnStep();
    expect(step.leaveOwnStep()).toBe(false);
    expect(tab.back).not.toHaveBeenCalled();
  });

  it('back from the invoice after a screen that read the server again, the router writes the state anew: the sheet keeps its step, also the next time', async () => {
    const tab = installTab(LIST);
    const step = await load();
    step.openInOwnStep('a', 1);
    for (let i = 0; i < 2; i += 1) {
      window.history.pushState(null, '', INVOICE);
      tab.go(-1);
      tab.refetched();
      step.keepOwnStep();
    }
    expect(tab.state()).toMatchObject(ROUTER);
    expect(step.leaveOwnStep()).toBe(true);
    expect(tab.back).toHaveBeenCalledTimes(1);
  });

  it('the tab loaded anew with the sheet open: the sheet still has its step', async () => {
    const tab = installTab(LIST);
    (await load()).openInOwnStep('a', 1);
    expect((await load()).leaveOwnStep()).toBe(true);
    expect(tab.back).toHaveBeenCalledTimes(1);
  });

  it('the tab loaded anew on the invoice: the router was there first, and with no mark the sheet does not go back', async () => {
    const tab = installTab(LIST);
    (await load()).openInOwnStep('a', 1);
    window.history.pushState(null, '', INVOICE);
    tab.go(-1);
    tab.refetched();
    const step = await load(); // the list's code comes with its page
    step.keepOwnStep();
    expect(step.leaveOwnStep()).toBe(false);
    expect(tab.back).not.toHaveBeenCalled();
  });

  it("the list that a link opens has no step of a sheet's, whatever was open before", async () => {
    const tab = installTab(LIST);
    const step = await load();
    step.openInOwnStep('a', 1);
    window.history.pushState(null, '', INVOICE);
    window.history.pushState(null, '', LIST);
    step.keepOwnStep();
    expect(step.leaveOwnStep()).toBe(false);
    expect(tab.back).not.toHaveBeenCalled();
  });

  it("a browser that does not go back: the address loses the summary after a moment, and its step is then the list's", async () => {
    const tab = installTab(LIST);
    const step = await load();
    step.openInOwnStep('a', 1);
    step.leaveOwnStep();
    vi.advanceTimersByTime(200);
    expect(tab.addresses().at(-1), 'not at once').toMatch(/sel=a/);
    vi.runAllTimers();
    expect(tab.addresses()).toEqual(['/dashboard', LIST, LIST]);
    expect(step.leaveOwnStep()).toBe(false);
  });

  it('nor does it touch the address of a page that was opened meanwhile', async () => {
    const tab = installTab(LIST);
    const step = await load();
    step.openInOwnStep('a', 1);
    step.leaveOwnStep();
    window.history.pushState(null, '', '/dashboard/approvals?invoice=a&sel=gap');
    vi.runAllTimers();
    expect(tab.addresses().at(-1)).toBe('/dashboard/approvals?invoice=a&sel=gap');
  });
});
