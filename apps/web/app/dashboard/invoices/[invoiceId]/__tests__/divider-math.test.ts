// INV-01 · the divider between the data and the document (SPEC §4.1, §4.4; WORKPLAN INV-01 slice 3, acceptance 1).
import { afterEach, describe, expect, it } from 'vitest';
import {
  DATA_FLOOR_PX,
  DOC_DEFAULT,
  DOC_MAX,
  DOC_MIN,
  GUTTER_PX,
  chooseDoc,
  chosenDoc,
  clampDoc,
  defaultDoc,
  docFromPointer,
  docStop,
  docValueText,
  dividerKey,
  shownDoc,
} from '../divider-math';

// The content box beside a 248 px side menu and 32 px gutters (nav.tsx:203, layout.tsx:233).
const FRAME = { w1440: 1440 - 248 - 64, w1280: 1280 - 248 - 64, w1024: 1024 - 248 - 64 };
const dataPx = (frame: number, doc: number) => frame - (frame * doc) / 100 - GUTTER_PX;

describe('docStop: the widest share the 448 px data floor allows', () => {
  it('reaches 58 % at a 1440 px window, stops under it at 1280 and at 34 % at 1024 (side menu open)', () => {
    expect(FRAME).toEqual({ w1440: 1128, w1280: 968, w1024: 712 });
    expect(docStop(FRAME.w1440)).toBe(58);
    expect(docStop(FRAME.w1280)).toBe(51);
    expect(docStop(FRAME.w1024)).toBe(DOC_MIN);
  });

  it('never lets the data pane go under the floor while the stop is above 34 %', () => {
    for (let w = 700; w <= 2600; w += 7) {
      const stop = docStop(w);
      expect(stop).toBeGreaterThanOrEqual(DOC_MIN);
      expect(stop).toBeLessThanOrEqual(DOC_MAX);
      if (stop > DOC_MIN) expect(dataPx(w, stop)).toBeGreaterThanOrEqual(DATA_FLOOR_PX);
    }
  });

  it('is 62 % on a very wide frame and 34 % on a degenerate one', () => {
    expect(docStop(4000)).toBe(DOC_MAX);
    expect(docStop(0)).toBe(DOC_MIN);
    expect(docStop(Number.NaN)).toBe(DOC_MIN);
  });
});

describe('the default and the reset', () => {
  it('rest at 58 %, or at the widest stop where the floor comes first', () => {
    expect(defaultDoc(docStop(FRAME.w1440))).toBe(DOC_DEFAULT);
    expect(defaultDoc(docStop(FRAME.w1280))).toBe(51);
    expect(defaultDoc(docStop(FRAME.w1024))).toBe(34);
  });

  it('clamps any value into 34 … stop, in whole percent', () => {
    expect(clampDoc(70, 58)).toBe(58);
    expect(clampDoc(10, 58)).toBe(34);
    expect(clampDoc(45.6, 58)).toBe(46);
    expect(clampDoc(Number.NaN, 62)).toBe(58);
  });
});

describe('dividerKey: the arrows move it in their own direction', () => {
  it('in Hebrew the document is on the left: ← narrows it by 2 %, → widens it', () => {
    expect(dividerKey(50, 'ArrowLeft', 'rtl', 58)).toBe(48);
    expect(dividerKey(50, 'ArrowRight', 'rtl', 58)).toBe(52);
  });

  it('in a left-to-right language the document is on the right: the arrows swap', () => {
    expect(dividerKey(50, 'ArrowLeft', 'ltr', 58)).toBe(52);
    expect(dividerKey(50, 'ArrowRight', 'ltr', 58)).toBe(48);
  });

  it('Home and End go to the stops, Enter back to the default; other keys are not taken', () => {
    expect(dividerKey(50, 'Home', 'rtl', 58)).toBe(DOC_MIN);
    expect(dividerKey(50, 'End', 'rtl', 51)).toBe(51);
    expect(dividerKey(40, 'Enter', 'rtl', 62)).toBe(DOC_DEFAULT);
    expect(dividerKey(40, 'Enter', 'rtl', 51)).toBe(51);
    expect(dividerKey(40, 'KeyA', 'rtl', 58)).toBeNull();
    expect(dividerKey(40, ' ', 'rtl', 58)).toBeNull();
  });

  it('stays inside the stops at both ends', () => {
    expect(dividerKey(34, 'ArrowLeft', 'rtl', 58)).toBe(34);
    expect(dividerKey(58, 'ArrowRight', 'rtl', 58)).toBe(58);
  });
});

describe('docFromPointer: the divider follows the pointer', () => {
  const rect = { left: 100, right: 1100, width: 1000 };
  it('measures the document from the end edge, the divider centred on the pointer', () => {
    // Hebrew: the document is at the left. Pointer at 100 + 500 + 10 → the document is 500 px = 50 %.
    expect(docFromPointer(610, rect, 'rtl')).toBeCloseTo(50, 6);
    // English: the document is at the right. Pointer at 1100 − 500 − 10.
    expect(docFromPointer(590, rect, 'ltr')).toBeCloseTo(50, 6);
  });

  it('is the default on a frame with no width', () => {
    expect(docFromPointer(10, { left: 0, right: 0, width: 0 }, 'rtl')).toBe(DOC_DEFAULT);
  });
});

describe('the place a person chose, for the tab only', () => {
  afterEach(() => chooseDoc(null));

  it('is the default until the person moves the divider, then their place, clamped to the frame', () => {
    expect(chosenDoc()).toBeNull();
    expect(shownDoc(58)).toBe(58);
    chooseDoc(40);
    expect(shownDoc(58)).toBe(40);
    chooseDoc(60);
    expect(shownDoc(51)).toBe(51);
    expect(chosenDoc()).toBe(60);
  });

  it('says the value as a screen reader hears it', () => {
    expect(docValueText(58)).toBe('58%');
  });
});
