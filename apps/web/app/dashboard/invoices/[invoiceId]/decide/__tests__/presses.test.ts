// INV-05 · a second press never lands on a button drawn since the first one (SPEC §2.7: "a double press never decides
// the next gap too"; an impatient second tap or Enter pays with no reason nobody read and approves no sum nobody saw).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AFTER_DRAWN_MS, AFTER_PRESS_MS, Presses, SAME_PLACE_PX, takesPress } from '../presses';

describe('takesPress', () => {
  const last = { at: 1_000, x: 100, y: 100 };
  const here = { keyboard: false, x: 100, y: 100 };
  const elsewhere = { keyboard: false, x: 100 + SAME_PLACE_PX + 1, y: 100 };
  const byKey = { keyboard: true, x: 0, y: 0 };

  it('the first press counts, and any press on something that was already there', () => {
    expect(takesPress(5, 4, null, here)).toBe(true);
    expect(takesPress(1_010, null, last, here)).toBe(true);
    expect(takesPress(1_010, null, last, byKey)).toBe(true);
  });

  it.each([
    ['at once', 1_001, 1_050],
    ['half a second later', 1_050, 1_500],
    ['just before the second is over', 1_050, 1_999],
  ])('on something drawn since, in the same place or by keyboard: not %s', (_when, drawnAt, now) => {
    expect(takesPress(now, drawnAt, last, here)).toBe(false);
    expect(takesPress(now, drawnAt, last, byKey)).toBe(false);
  });

  it('a finger lands a little beside itself: the same place is a circle of 48 px', () => {
    expect(takesPress(1_100, 1_050, last, { keyboard: false, x: 100 + SAME_PLACE_PX, y: 100 })).toBe(false);
    expect(takesPress(1_100, 1_050, last, elsewhere)).toBe(true);
  });

  it('counts again a second after the press, and never before the new button could be read', () => {
    expect(takesPress(last.at + AFTER_PRESS_MS, 1_050, last, here)).toBe(true);
    // An answer that took its time: what came with it is new, however long ago the press was.
    expect(takesPress(5_100, 5_000, last, here)).toBe(false);
    expect(takesPress(5_000 + AFTER_DRAWN_MS, 5_000, last, here)).toBe(true);
  });
});

/** A window that keeps its listeners; an event is a plain object with the few fields the guard reads. */
function fakeWindow() {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  return {
    target: {
      addEventListener: (type: string, fn: unknown) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn as (e: unknown) => void);
      },
      removeEventListener: (type: string, fn: unknown) => listeners.get(type)?.delete(fn as (e: unknown) => void),
    } as unknown as Window,
    fire(type: string, e: Record<string, unknown> = {}) {
      const event = { preventDefault: vi.fn(), stopPropagation: vi.fn(), ...e };
      for (const fn of [...(listeners.get(type) ?? [])]) fn(event);
      return event;
    },
    count: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
  };
}

/** What stands under the pointer: a control of ours (in the dock or not), a control of the page, or plain text. */
function on(what: 'ours' | 'dock' | 'page' | 'text') {
  const control = {
    closest: (selector: string) => {
      if (selector.includes('button')) return what === 'text' ? null : control;
      if (selector.includes('data-slot="dock"')) return what === 'dock' ? control : null;
      return what === 'ours' || what === 'dock' ? control : null;
    },
  };
  return control;
}

describe('Presses', () => {
  let now = 0;
  let win: ReturnType<typeof fakeWindow>;
  let presses: Presses;
  const click = (what: Parameters<typeof on>[0], over: Record<string, unknown> = {}) => {
    const e = win.fire('click', { target: on(what), detail: 1, clientX: 100, clientY: 600, ...over });
    return e.stopPropagation.mock.calls.length === 0;
  };
  const key = (k: string, over: Record<string, unknown> = {}) => win.fire('keydown', { key: k, target: on('ours'), repeat: false, ...over });
  const enter = () => {
    key('Enter');
    return click('ours', { detail: 0, clientX: 0, clientY: 0 });
  };

  beforeEach(() => {
    now = 10_000;
    win = fakeWindow();
    presses = new Presses(() => now);
    presses.bind(win.target);
  });

  it('a second tap in the same place, on what the first one drew, is taken from the page', () => {
    presses.drew();
    now += 400;
    expect(click('ours')).toBe(true);
    now += 60;
    presses.drew(); // the reasons stand where the pair was
    now += 200;
    expect(click('ours')).toBe(false);
    now += 740; // a second after the first press
    expect(click('ours')).toBe(true);
  });

  it('the echo of a press reaches nothing of the page either (the bottom bar under a closed dialog)', () => {
    presses.drew();
    now += 400;
    click('ours');
    presses.drew();
    now += 300;
    expect(click('page')).toBe(false);
  });

  it('a press elsewhere counts at once: "בטלו", another gap\'s button', () => {
    presses.drew();
    now += 400;
    click('ours');
    presses.drew();
    now += 200;
    expect(click('ours', { clientY: 300 })).toBe(true);
  });

  it('a second Enter decides nothing on what the first one drew, wherever the focus went', () => {
    presses.drew();
    now += 400;
    expect(enter()).toBe(true);
    presses.drew();
    now += 500;
    expect(enter()).toBe(false);
  });

  it('what was drawn in the same tick as the press is new, on a clock that does not move between them', () => {
    presses.drew();
    now += 400;
    click('ours');
    presses.drew(); // the same `now`: Safari rounds to 1 ms, a browser that hides its clock to 100
    expect(click('ours')).toBe(false);
    now += 100;
    expect(click('ours')).toBe(false);
  });

  it('a person who moved by keyboard meant the next press', () => {
    presses.drew();
    now += 400;
    enter();
    presses.drew();
    now += 100;
    key('Tab');
    expect(enter()).toBe(true);
  });

  it('a held Enter presses once: its repeats are stopped before they press what gets the focus', () => {
    presses.drew();
    now += 400;
    enter();
    const repeat = key('Enter', { repeat: true });
    expect(repeat.preventDefault).toHaveBeenCalled();
    // A new line in the note of a pass-on is not a press.
    const typing = key('Enter', { repeat: true, target: on('text') });
    expect(typing.preventDefault).not.toHaveBeenCalled();
    // Nothing of ours was pressed before: the page's own keys are the page's.
    now += 100;
    click('page', { clientY: 10 });
    expect(key('Enter', { repeat: true }).preventDefault).not.toHaveBeenCalled();
  });

  it('a dock that has just come under the finger takes no pointer for a moment, wherever the last press was', () => {
    now += 5_000;
    presses.drew('dock');
    now += AFTER_DRAWN_MS - 1;
    expect(click('dock')).toBe(false);
    expect(click('ours', { clientY: 100 })).toBe(true); // only the dock
    now += 1;
    expect(click('dock')).toBe(true);
  });

  it('a click on plain text, or on nothing pressable, is not looked at', () => {
    presses.drew();
    now += 400;
    click('ours');
    presses.drew();
    now += 50;
    expect(click('text')).toBe(true);
    expect(win.fire('click', { target: null, detail: 1 }).stopPropagation).not.toHaveBeenCalled();
  });

  it('says whether the person did anything since their press: a tap, a key, a scroll, never the echo of the press', () => {
    presses.drew();
    now += 400;
    win.fire('pointerdown');
    now += 80;
    click('ours');
    expect(presses.undisturbed).toBe(true);
    presses.drew();
    // The echo: its own pointerdown, then the click that does not count.
    now += 200;
    win.fire('pointerdown');
    expect(presses.undisturbed).toBe(false);
    now += 60;
    click('ours');
    expect(presses.undisturbed).toBe(true);
    for (const type of ['wheel', 'touchmove', 'pointerdown']) {
      now += 1_000;
      click('ours', { clientY: 100 });
      expect(presses.undisturbed, type).toBe(true);
      now += 10;
      win.fire(type);
      expect(presses.undisturbed, type).toBe(false);
    }
    now += 1_000;
    click('ours', { clientY: 100 });
    now += 10;
    key('ArrowDown');
    expect(presses.undisturbed).toBe(false);
  });

  it('listens to nothing more once it is stopped', () => {
    const other = fakeWindow();
    const stop = new Presses(() => now).bind(other.target);
    expect(other.count()).toBeGreaterThan(0);
    stop();
    expect(other.count()).toBe(0);
  });
});
