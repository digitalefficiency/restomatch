// INV-05 · a second press never lands on a button the person did not go to (SPEC §2.7: "a double press never decides
// the next gap too"; an impatient second tap or Enter pays with no reason nobody read and approves no sum nobody saw).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AFTER_DRAWN_MS, AFTER_PRESS_MS, AFTER_STOOD_MS, Presses, SAME_PLACE_PX, WHEEL_REST_MS, takesPress } from '../presses';

describe('takesPress', () => {
  const last = { at: 1_000, x: 100, y: 100 };
  const here = { by: 'pointer', x: 100, y: 100, again: false, put: false } as const;
  const elsewhere = { ...here, x: 100 + SAME_PLACE_PX + 1 };
  const byKey = { by: 'key', x: 0, y: 0, again: true, put: false } as const;
  const byReader = { ...byKey, by: 'reader' } as const;

  it('the first press counts, and any press on something that was already there', () => {
    expect(takesPress(5, 4, null, here)).toBe(true);
    expect(takesPress(1_010, null, last, here)).toBe(true);
    expect(takesPress(1_010, null, last, byKey)).toBe(true);
    expect(takesPress(1_010, null, last, byReader)).toBe(true);
  });

  it('by keyboard, on another control than the last one: the focus was moved there, so it is an echo with nothing drawn', () => {
    const moved = { ...byKey, again: false };
    expect(takesPress(1_010, null, last, moved)).toBe(false);
    expect(takesPress(last.at + AFTER_PRESS_MS - 1, null, last, moved)).toBe(false);
    expect(takesPress(last.at + AFTER_PRESS_MS, null, last, moved)).toBe(true);
  });

  it('a screen reader goes to another control unseen: only one the focus was put on by us is an echo there', () => {
    const moved = { ...byReader, again: false };
    expect(takesPress(1_010, 1_005, last, moved)).toBe(true);
    expect(takesPress(1_010, null, last, { ...moved, put: true })).toBe(false);
    expect(takesPress(last.at + AFTER_PRESS_MS, null, last, { ...moved, put: true })).toBe(true);
  });

  it.each([
    ['at once', 1_001, 1_050],
    ['half a second later', 1_050, 1_500],
    ['just before the second is over', 1_050, 1_999],
  ])('on something drawn since, in the same place or on the same control: not %s', (_when, drawnAt, now) => {
    expect(takesPress(now, drawnAt, last, here)).toBe(false);
    expect(takesPress(now, drawnAt, last, byKey)).toBe(false);
    expect(takesPress(now, drawnAt, last, byReader)).toBe(false);
  });

  it('a finger lands a little beside itself: the same place is a circle of 48 px', () => {
    expect(takesPress(1_100, 1_050, last, { ...here, x: 100 + SAME_PLACE_PX })).toBe(false);
    expect(takesPress(1_100, 1_050, last, elsewhere)).toBe(true);
  });

  it('counts again a second after the press, and never before the new button could be read', () => {
    expect(takesPress(last.at + AFTER_PRESS_MS, 1_050, last, here)).toBe(true);
    // An answer that took its time: what came with it is new, however long ago the press was.
    expect(takesPress(5_100, 5_000, last, here)).toBe(false);
    expect(takesPress(5_000 + AFTER_DRAWN_MS, 5_000, last, here)).toBe(true);
  });

  it('what has stood there for two seconds takes a press, however close the one before it was', () => {
    const drawnAt = last.at - AFTER_STOOD_MS + 500;
    for (const press of [here, byKey, byReader, { ...byKey, again: false }]) {
      expect(takesPress(last.at + 499, drawnAt, last, press), press.by).toBe(false);
      expect(takesPress(last.at + 500, drawnAt, last, press), press.by).toBe(true);
    }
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

/** The mounts of the screen a control may stand in, and the gap each speaks for. */
const MOUNTS = {
  card: ['card', 'g1'],
  'other card': ['card', 'g2'],
  next: ['card', 'g1'],
  dock: ['dock', 'g1'],
  dialog: ['dialog', 'g1'],
  bar: ['bar', 'g1'],
  message: ['message', null],
} as const;
type Ours = keyof typeof MOUNTS;
/** A control of ours (each decides, but for the button to the next gap), the backdrop of our sheet, a control of the page, plain text (the card that holds the focus too),
 *  or a field. */
type What = Ours | 'backdrop' | 'page' | 'text' | 'field';

/** The same word is the same element. */
const elements = new Map<What, object>();
function on(what: What) {
  const known = elements.get(what);
  if (known) return known;
  const [slot, gap] = what in MOUNTS ? MOUNTS[what as Ours] : what === 'backdrop' ? MOUNTS.message : [null, null];
  const el = {
    getAttribute: (name: string) => (name === 'data-slot' ? slot : name === 'data-gap' ? gap : null),
    getBoundingClientRect: () => ({ left: 70, top: 578, width: 60, height: 44 }),
    closest: (selector: string) => {
      if (selector.includes('button')) return what === 'text' || what === 'field' || what === 'backdrop' ? null : el;
      if (selector.endsWith(' dialog')) return what === 'backdrop' ? el : null;
      if (selector.includes('decide-') && what === 'next') return null;
      if (selector.includes('textarea')) return what === 'field' ? el : null;
      return slot === null ? null : el;
    },
  };
  elements.set(what, el);
  return el;
}

describe('Presses', () => {
  let now = 0;
  let win: ReturnType<typeof fakeWindow>;
  let presses: Presses;
  const drew = (what: Ours) => presses.drew(MOUNTS[what][0], MOUNTS[what][1] ?? undefined);
  /** Whether the click reached the page. */
  const click = (what: What, over: Record<string, unknown> = {}) => {
    const e = win.fire('click', { target: on(what), detail: 1, clientX: 100, clientY: 600, ...over });
    return e.stopPropagation.mock.calls.length === 0;
  };
  const key = (k: string, over: Record<string, unknown> = {}) => win.fire('keydown', { key: k, target: on('card'), repeat: false, ...over });
  /** A click with no key and no pointer. */
  const byReader = (what: What) => click(what, { detail: 0, clientX: 0, clientY: 0 });
  const enter = (what: What = 'card') => {
    key('Enter', { target: on(what) });
    return byReader(what);
  };

  beforeEach(() => {
    now = 10_000;
    win = fakeWindow();
    presses = new Presses(() => now);
    presses.bind(win.target);
  });

  it('a second tap in the same place, on what the first one drew, is taken from the page', () => {
    drew('card');
    now += 400;
    expect(click('card')).toBe(true);
    now += 60;
    drew('card'); // the reasons stand where the pair was
    now += 540;
    expect(click('card')).toBe(false);
    now += AFTER_PRESS_MS;
    expect(click('card')).toBe(true);
  });

  it('the echo of a press reaches nothing of the page either (the bottom bar under a closed dialog)', () => {
    drew('card');
    now += 400;
    click('card');
    drew('card');
    now += 300;
    expect(click('page')).toBe(false);
  });

  it('a press elsewhere counts at once: another gap\'s button', () => {
    drew('card');
    now += 400;
    click('card');
    drew('card');
    now += 200;
    expect(click('other card', { clientY: 300 })).toBe(true);
  });

  it.each([200, 500, 700, 950])('presses that follow each other within the second are one (%i ms apart), however long it goes on and whatever is drawn under them', (step) => {
    expect(click('card')).toBe(true);
    for (let i = 0; i < 12; i += 1) {
      now += step / 2;
      drew('card');
      now += step / 2;
      expect(click('card'), `press ${i + 2}`).toBe(false);
    }
    now += AFTER_PRESS_MS;
    expect(click('card')).toBe(true);
    // By keyboard too: Enter on "בטלו" again and again, while the undo is answered and the claim takes the focus.
    now += 5_000;
    expect(enter('message')).toBe(true);
    for (let i = 0; i < 12; i += 1) {
      now += 250;
      expect(enter('card'), `Enter ${i + 2}`).toBe(false);
    }
  });

  it('an impatient finger on the dock: the claim, then nothing there, then the next gap\'s claim', () => {
    expect(click('dock')).toBe(true);
    now += 700;
    expect(click('text')).toBe(true); // the dock is gone while the screen reads: the tap falls on the page
    now += 100;
    drew('dock'); // with the next gap
    now += 500; // 1.3 s after the claim
    expect(click('dock')).toBe(false);
    // Whoever stops for a second, or still wants it once it has stood there for two, means it.
    now += 700;
    expect(click('dock')).toBe(false);
    now += AFTER_STOOD_MS - 1_200;
    expect(click('dock')).toBe(true);
  });

  it('a tap on the page away from the last press, or long after it, is no part of a series', () => {
    click('dock');
    now += 600;
    click('text', { clientY: 100 });
    now += 100;
    drew('dock');
    now += 400;
    expect(click('dock')).toBe(true); // 1.1 s after the one before it
    now += AFTER_PRESS_MS;
    click('text');
    drew('dock');
    now += AFTER_DRAWN_MS;
    expect(click('dock')).toBe(true);
  });

  it('the pass-on sheet: the second tap of the one that opened it does not close it on its backdrop', () => {
    expect(click('card')).toBe(true); // "העבירו לבעלים"
    now += 60;
    drew('message'); // the sheet is open, its backdrop under the finger
    now += 200;
    expect(click('backdrop')).toBe(false);
    now += 500;
    expect(click('backdrop')).toBe(false);
    now += AFTER_PRESS_MS;
    expect(click('backdrop')).toBe(true);
  });

  it('nor does the second tap of the one that closed the sheet reach what the sheet covered', () => {
    drew('message');
    now += 2_000;
    expect(click('message')).toBe(true); // its "ביטול"
    now += 40;
    drew('message');
    for (const wait of [200, 600, 900]) {
      now += wait;
      expect(click('dock'), `${wait} ms later, another gap's claim`).toBe(false);
      expect(click('page'), `${wait} ms later, the bottom bar`).toBe(false);
    }
  });

  it('a second Enter decides nothing on what the first one drew, wherever the focus went', () => {
    drew('card');
    now += 400;
    expect(enter()).toBe(true);
    drew('card');
    now += 600;
    expect(enter()).toBe(false);
  });

  it('a second Enter where the first one sent the focus decides nothing, though nothing new was drawn there', () => {
    // The pinned amount's button gives the focus to the claim, which has been in the card all along.
    expect(enter('bar')).toBe(true);
    now += 300;
    expect(enter('card')).toBe(false);
    // Nor does it close the document whose "בטלו" was pressed and whose close button holds the focus since.
    now += 300;
    expect(enter('page')).toBe(false);
    now += AFTER_PRESS_MS;
    expect(enter('card')).toBe(true);
  });

  it('with a screen reader: the control the focus was put on is an echo, the one the person went to is not', () => {
    expect(byReader('card')).toBe(true);
    presses.focused(on('dock') as unknown as Element);
    now += 300;
    expect(byReader('dock')).toBe(false);
    expect(byReader('other card')).toBe(true); // reached by the reader's own cursor, which nobody here sees
    now += 300;
    expect(byReader('dock')).toBe(true); // the focus was put there before the press on the other card
  });

  it('the same button again, with nothing new on it, is the desk\'s own to judge', () => {
    expect(enter()).toBe(true);
    now += 100;
    expect(enter()).toBe(true);
  });

  it('a second Space, or a held one, does not scroll away the card that got the focus; in a field it is a space', () => {
    key(' ');
    byReader('card');
    now += 200;
    expect(key(' ', { target: on('text') }).preventDefault).toHaveBeenCalled();
    expect(presses.undisturbed).toBe(true);
    expect(key(' ', { target: on('field') }).preventDefault).not.toHaveBeenCalled();
    now += AFTER_PRESS_MS;
    expect(key(' ', { target: on('text'), repeat: true }).preventDefault).toHaveBeenCalled();
    // Later, and pressed anew, it is the page's own key again.
    now += AFTER_PRESS_MS;
    expect(key(' ', { target: on('text') }).preventDefault).not.toHaveBeenCalled();
    expect(presses.undisturbed).toBe(false);
  });

  it('by keyboard an answer that draws another gap\'s card is nothing new where the focus stands; under a finger it may be', () => {
    for (const [press, taken] of [[enter, true], [click, false]] as const) {
      press('card'); // "שלמו כפי שחויב"
      drew('card'); // its reasons, the first of them with the focus
      now += AFTER_PRESS_MS;
      drew('other card'); // the answer about the gap before it
      drew('dock');
      now += 50;
      expect(press('next')).toBe(taken);
      now += 5_000;
    }
  });

  it('what was drawn in the same tick as the press is new, on a clock that does not move between them', () => {
    drew('dock');
    now += 400;
    click('dock');
    drew('dock'); // the same `now`: Safari rounds to 1 ms, a browser that hides its clock to 100
    expect(enter('dock')).toBe(false);
    now += 100;
    expect(enter('dock')).toBe(false);
  });

  it('a person who moved by keyboard meant the next press', () => {
    drew('card');
    now += 400;
    enter();
    drew('card');
    now += 100;
    key('Tab');
    expect(enter()).toBe(true);
  });

  it.each(['wheel', 'pointercancel'])('a person who rolled or panned the page (%s) brought what is under the pointer there: the next press is meant', (by) => {
    click('card');
    now += 60;
    drew('other card');
    win.fire(by);
    now += AFTER_DRAWN_MS - 1;
    expect(click('other card')).toBe(false); // still nobody reads that fast
    win.fire(by);
    now += 1;
    expect(click('other card')).toBe(true);
    // A finger that trembles on its tap pans nothing.
    now += 5_000;
    click('card');
    drew('card');
    win.fire('touchmove');
    now += 600;
    expect(click('card')).toBe(false);
  });

  it('a wheel that was spinning as the person pressed goes on by itself: a second press on what it brings is an echo', () => {
    const spins = (times: number) => {
      for (let i = 0; i < times; i += 1) {
        win.fire('wheel');
        now += 40;
      }
    };
    now += 5_000;
    spins(3);
    click('card');
    drew('card');
    spins(15);
    expect(click('other card')).toBe(false);
    spins(2);
    expect(presses.undisturbed).toBe(false); // the page moves all the same: no focus takes it along
    // It came to rest, and the person rolled on: now they aim.
    now += WHEEL_REST_MS;
    spins(1);
    expect(click('other card')).toBe(true);
  });

  it('a decision took the page back to its gap: for a second no finger decides another one in its card', () => {
    now += 5_000;
    click('dock');
    presses.sent();
    now += 40;
    presses.moved();
    now += AFTER_PRESS_MS - 41;
    expect(click('other card', { clientY: 100 })).toBe(false);
    // What decides nothing answers as after any move.
    expect(click('next', { clientY: 100 })).toBe(true);
    // Whoever came to the button by Tab is on it, wherever the page went.
    presses.sent();
    presses.moved();
    now += 100;
    key('Tab');
    expect(enter('other card')).toBe(true);
    // The page stood still: a quick second decision further down is meant.
    now += 5_000;
    click('dock');
    presses.sent();
    now += 400;
    expect(click('other card', { clientY: 100 })).toBe(true);
  });

  it('a phone that hears of a tap late, busy drawing the answer: the tap counts from when it was made', () => {
    now += 5_000;
    drew('dock');
    const made = now + 100; // the finger came down on what stood there before
    now += 700;
    expect(click('dock', { timeStamp: made })).toBe(false);
    expect(click('card', { timeStamp: made, clientY: 100 })).toBe(true);
    // A clock of another kind is no clock to go by.
    now += 5_000;
    expect(click('dock', { timeStamp: 12 })).toBe(true);
    now += 5_000;
    expect(click('dock', { timeStamp: Date.UTC(2026, 11, 31) })).toBe(true);
  });

  it('a held Enter presses once: its repeats are stopped before they press what gets the focus', () => {
    drew('card');
    now += 400;
    enter();
    const repeat = key('Enter', { repeat: true });
    expect(repeat.preventDefault).toHaveBeenCalled();
    // A new line in the note of a pass-on is not a press.
    const typing = key('Enter', { repeat: true, target: on('field') });
    expect(typing.preventDefault).not.toHaveBeenCalled();
    // Nothing of ours was pressed before: the page's own keys are the page's.
    now += 100;
    click('page', { clientY: 10 });
    expect(key('Enter', { repeat: true }).preventDefault).not.toHaveBeenCalled();
  });

  it.each(['card', 'dock', 'dialog'] as const)('a %s that just drew something takes no pointer, wherever the last press was; a key it does', (where) => {
    now += 5_000;
    drew(where);
    now += AFTER_DRAWN_MS - 1;
    expect(click(where)).toBe(false);
    expect(click('other card', { clientY: 100 })).toBe(true); // it stands where it stood
    now += 1;
    expect(click(where)).toBe(true);
    // Whoever moves by keyboard goes to it, and nothing comes under a key by itself.
    now += 5_000;
    key('Tab');
    drew(where);
    expect(enter(where)).toBe(true);
  });

  it('"בטלו" that just came, or stands for another decision since: neither a finger nor a key; lifted by the dock: no finger', () => {
    now += 5_000;
    for (const why of ['message', 'dock'] as const) {
      key('Tab'); // no press before it: it is new, not the place of an echo
      drew(why);
      now += AFTER_DRAWN_MS - 1;
      expect(click('message', { clientY: 100 }), why).toBe(false);
      expect(enter('message'), why).toBe(why === 'dock');
      now += AFTER_PRESS_MS;
      expect(click('message', { clientY: 100 }), why).toBe(true);
      now += 5_000;
      drew(why);
      now += AFTER_DRAWN_MS;
      expect(click('message', { clientY: 100 }), why).toBe(true);
      now += 5_000;
    }
  });

  it('a press on something too new begins a series of its own, where it was made', () => {
    click('card', { clientY: 100 });
    now += 5_000;
    drew('dock');
    now += AFTER_DRAWN_MS - 1;
    expect(click('dock')).toBe(false);
    now += 600;
    expect(click('dock')).toBe(false);
    now += AFTER_PRESS_MS;
    expect(click('dock')).toBe(true);
  });

  it('the page was scrolled for the person: what came under a resting pointer is not pressed; a key goes with the focus', () => {
    now += 5_000;
    presses.moved();
    now += AFTER_DRAWN_MS - 1;
    expect(click('other card')).toBe(false);
    expect(click('page')).toBe(true); // the page's own controls are its own
    expect(enter('other card')).toBe(true);
    now += 1;
    expect(click('dock', { clientY: 100 })).toBe(true);
  });

  it('the message ends by itself under a finger that was going for "בטלו": the tap is none on what it covered', () => {
    const undo = on('message') as unknown as Element;
    presses.ended(undo, false);
    now += 501;
    expect(click('card', { clientX: 90, clientY: 610 })).toBe(false); // beside the middle of "בטלו", 60 by 44
    expect(click('card', { clientX: 90, clientY: 300 })).toBe(true); // anywhere else a tap is a tap
    presses.ended(undo, false);
    now += AFTER_PRESS_MS;
    expect(click('card', { clientX: 90, clientY: 610 })).toBe(true);
    // No message on the page: nothing was under the finger.
    presses.ended(null, true);
    expect(enter()).toBe(true);
  });

  it('and by keyboard: only a focus that was on "בטלו" was moved, so only then an Enter is its echo', () => {
    const undo = on('message') as unknown as Element;
    drew('card'); // long before: where the focus goes now is no place it stood on
    now += 5_000;
    presses.ended(undo, true);
    now += 50;
    expect(enter()).toBe(false);
    now += AFTER_PRESS_MS;
    presses.ended(undo, false);
    now += 50;
    expect(enter()).toBe(true);
  });

  it('a click on plain text, or on nothing pressable, goes to the page', () => {
    drew('card');
    now += 400;
    click('card');
    drew('card');
    now += 50;
    expect(click('text')).toBe(true);
    expect(win.fire('click', { target: null, detail: 1 }).stopPropagation).not.toHaveBeenCalled();
  });

  it('says whether the person did anything since their press: a tap, a key, a scroll, never the echo of the press', () => {
    drew('card');
    now += 400;
    win.fire('pointerdown');
    now += 80;
    click('card');
    expect(presses.undisturbed).toBe(true);
    drew('card');
    // The echo: its own pointerdown, then the click that does not count.
    now += 200;
    win.fire('pointerdown');
    expect(presses.undisturbed).toBe(false);
    now += 60;
    click('card');
    expect(presses.undisturbed).toBe(true);
    for (const type of ['wheel', 'touchmove', 'pointerdown']) {
      now += 1_000;
      click('card', { clientY: 100 });
      expect(presses.undisturbed, type).toBe(true);
      now += 10;
      win.fire(type);
      expect(presses.undisturbed, type).toBe(false);
    }
    now += 1_000;
    click('card', { clientY: 100 });
    now += 10;
    key('ArrowDown');
    expect(presses.undisturbed).toBe(false);
    // The page moving for them (the message comes into sight) is not their doing, and does not bring them back either.
    presses.moved();
    expect(presses.undisturbed).toBe(false);
    now += 5_000;
    click('card', { clientY: 100 });
    presses.moved();
    expect(presses.undisturbed).toBe(true);
  });

  it('says whether the last press was a pointer\'s: then the focus shows nowhere', () => {
    expect(presses.byPointer).toBe(true);
    enter();
    expect(presses.byPointer).toBe(false);
    now += 5_000;
    click('card');
    expect(presses.byPointer).toBe(true);
    now += 5_000;
    byReader('card');
    expect(presses.byPointer).toBe(false);
  });

  it('listens to nothing more once it is stopped', () => {
    const other = fakeWindow();
    const stop = new Presses(() => now).bind(other.target);
    expect(other.count()).toBeGreaterThan(0);
    stop();
    expect(other.count()).toBe(0);
  });
});
