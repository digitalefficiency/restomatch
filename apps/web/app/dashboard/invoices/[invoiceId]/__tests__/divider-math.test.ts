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
  docValueNow,
  docValueText,
  dividerKey,
  shownDoc,
} from '../divider-math';

// The content box beside the side menu (pull request 349: the 64 px rail from 1024 to 1279 px, the 248 px
// panel from 1280 px unless the person chose the rail) and 32 px gutters (SPEC §4.1).
const FRAME = {
  w1440: 1440 - 248 - 64,
  w1280panel: 1280 - 248 - 64,
  w1280rail: 1280 - 64 - 64,
  w1024rail: 1024 - 64 - 64,
};
const docPx = (frame: number, doc: number) => (frame * doc) / 100;
const dataPx = (frame: number, doc: number) => frame - docPx(frame, doc) - GUTTER_PX;

describe('docStop: the widest share the 448 px data floor allows', () => {
  it('stops the document at 428 px beside the rail at 1024 and at 500 px beside the panel at 1280 (SPEC §4.1)', () => {
    expect(FRAME).toEqual({ w1440: 1128, w1280panel: 968, w1280rail: 1152, w1024rail: 896 });
    // the floor, to the pixel: the data pane is 448 px and the document has the rest
    expect(docPx(FRAME.w1024rail, docStop(FRAME.w1024rail))).toBeCloseTo(428, 0);
    expect(dataPx(FRAME.w1024rail, docStop(FRAME.w1024rail))).toBeGreaterThanOrEqual(DATA_FLOOR_PX);
    expect(docPx(FRAME.w1280panel, docStop(FRAME.w1280panel))).toBeCloseTo(500, 0);
    expect(dataPx(FRAME.w1280panel, docStop(FRAME.w1280panel))).toBeGreaterThanOrEqual(DATA_FLOOR_PX);
    // just under 48 % and just under 52 %
    expect(docStop(FRAME.w1024rail)).toBeGreaterThan(47.7);
    expect(docStop(FRAME.w1024rail)).toBeLessThan(48);
    expect(docStop(FRAME.w1280panel)).toBeGreaterThan(51.6);
    expect(docStop(FRAME.w1280panel)).toBeLessThan(52);
  });

  it('lets 58 % be reached at 1280 beside the rail and at 1440 beside the panel', () => {
    expect(docStop(FRAME.w1280rail)).toBeGreaterThan(DOC_DEFAULT);
    expect(docStop(FRAME.w1440)).toBeGreaterThan(DOC_DEFAULT);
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
    expect(defaultDoc(docStop(FRAME.w1280rail))).toBe(DOC_DEFAULT);
    expect(defaultDoc(docStop(FRAME.w1280panel))).toBe(docStop(FRAME.w1280panel));
    expect(defaultDoc(docStop(FRAME.w1024rail))).toBe(docStop(FRAME.w1024rail));
  });

  it('clamps any value into 34 … stop: a whole percent, or the stop itself', () => {
    expect(clampDoc(70, 58)).toBe(58);
    expect(clampDoc(10, 58)).toBe(34);
    expect(clampDoc(45.6, 58)).toBe(46);
    expect(clampDoc(Number.NaN, 62)).toBe(58);
    expect(clampDoc(50, 47.7678)).toBe(47.7678);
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
    expect(dividerKey(40, 'End', 'rtl', 47.7678)).toBe(47.7678);
    expect(dividerKey(40, 'Enter', 'rtl', 62)).toBe(DOC_DEFAULT);
    expect(dividerKey(40, 'Enter', 'rtl', 51)).toBe(51);
    // from the exact stop the arrows go on in whole percents
    expect(dividerKey(47.7678, 'ArrowLeft', 'rtl', 47.7678)).toBe(46);
    expect(dividerKey(46, 'ArrowRight', 'rtl', 47.7678)).toBe(47.7678);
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

  it('says the value as a screen reader hears it, to a tenth of a percent', () => {
    expect(docValueText(58)).toBe('58%');
    expect(docValueText(47.7678)).toBe('47.8%');
    expect(docValueNow(51.6528)).toBe(51.7);
  });
});
