// INV-01 · the document viewer's geometry (SPEC §4.1, §4.4; WORKPLAN INV-01 slice 4, acceptance 2 and 15).
import { describe, expect, it } from 'vitest';
import {
  DIALOG_READING_PX,
  PAGE_PAD_PX,
  ZOOM_MAX,
  ZOOM_MIN,
  atMax,
  atMin,
  centreOf,
  clampZoom,
  fitWidth,
  isFitted,
  layoutPage,
  nextTurn,
  pinchZoom,
  readingZoom,
  scrollForCentre,
  stepZoom,
  turnedSize,
  wheelZoom,
  zoomPercent,
} from '../viewer-math';
import { VIEWER_SHORTCUTS, viewerAction } from '../viewer-keys';

describe('the size: 50 to 400 %, in quarters, kept as a fraction', () => {
  it('steps to the next quarter, also from a size a pinch left in between', () => {
    expect(stepZoom(100, 1)).toBe(125);
    expect(stepZoom(100, -1)).toBe(75);
    expect(stepZoom(162, 1)).toBe(175);
    expect(stepZoom(162, -1)).toBe(150);
    expect(stepZoom(175, 1)).toBe(200);
  });

  it('stops at 50 % and 400 %', () => {
    expect(stepZoom(ZOOM_MIN, -1)).toBe(ZOOM_MIN);
    expect(stepZoom(ZOOM_MAX, 1)).toBe(ZOOM_MAX);
    expect(clampZoom(10)).toBe(ZOOM_MIN);
    expect(clampZoom(1000)).toBe(ZOOM_MAX);
    expect(atMin(50)).toBe(true);
    expect(atMax(400)).toBe(true);
    expect(atMin(75)).toBe(false);
  });

  it('labels a whole percent; fit is pressed only at 100 %', () => {
    expect(zoomPercent(162.4)).toBe(162);
    expect(isFitted(100)).toBe(true);
    expect(isFitted(100.4)).toBe(true);
    expect(isFitted(125)).toBe(false);
  });
});

describe('the wheel and the fingers', () => {
  it('a mouse wheel notch is one quarter (line mode, or a large pixel step)', () => {
    expect(wheelZoom(100, { deltaY: -3, deltaMode: 1 })).toBe(125);
    expect(wheelZoom(100, { deltaY: 100, deltaMode: 0 })).toBe(75);
  });

  it('a trackpad pinch (small pixel steps) scales smoothly: six of −8 px give about 162 %', () => {
    let z = 100;
    for (let i = 0; i < 6; i++) z = wheelZoom(z, { deltaY: -8, deltaMode: 0 });
    expect(zoomPercent(z)).toBe(162);
  });

  it('two fingers follow their distance, inside the stops', () => {
    expect(pinchZoom(100, 100, 150)).toBe(150);
    expect(pinchZoom(100, 100, 10)).toBe(ZOOM_MIN);
    expect(pinchZoom(100, 0, 150)).toBe(100);
  });
});

describe('fit to width and the quarter turn', () => {
  it('fits the page to the canvas less its margins, and to 920 px at most in the dialog at a desk', () => {
    expect(fitWidth(670)).toBe(670 - 2 * PAGE_PAD_PX);
    expect(fitWidth(1440, DIALOG_READING_PX)).toBe(920);
    expect(fitWidth(390, DIALOG_READING_PX)).toBe(358);
  });

  it('draws the page at the fit width at 100 %, twice as wide at 200 %', () => {
    const page = { width: 1200, height: 1700 };
    expect(layoutPage(page, 0, 100, 600).box).toEqual({ width: 600, height: 850 });
    expect(layoutPage(page, 0, 200, 600).box).toEqual({ width: 1200, height: 1700 });
  });

  it('lays a turned page out again at its turned width and height', () => {
    const page = { width: 1200, height: 1700 };
    expect(turnedSize(1200, 1700, 90)).toEqual({ width: 1700, height: 1200 });
    const turned = layoutPage(page, 90, 100, 600);
    // the page's height now fits the 600 px width
    expect(turned.box).toEqual({ width: 600, height: 424 });
    expect(turned.picture.transform).toMatch(/^translate\(600px, 0px\) rotate\(90deg\)$/);
    expect(layoutPage(page, 180, 100, 600).picture.transform).toBe('translate(600px, 850px) rotate(180deg)');
    // turned back: the picture's drawn width (1200 × 600 / 1700) moves it down into the box
    expect(layoutPage(page, 270, 100, 600).picture.transform).toBe('translate(0px, 423.53px) rotate(270deg)');
    expect(layoutPage(page, 270, 100, 600).box).toEqual({ width: 600, height: 424 });
  });

  it('turns by quarters and comes back', () => {
    expect(nextTurn(0)).toBe(90);
    expect(nextTurn(90)).toBe(180);
    expect(nextTurn(270)).toBe(0);
  });
});

describe('the reading size', () => {
  it('opens a page too small to read at the quarter that reads at about 0.7 of life size', () => {
    // SPEC §4.4: the whole-screen document at 390 px opens at 150 %, at 360 px at 175 %.
    expect(readingZoom(fitWidth(390))).toBe(150);
    expect(readingZoom(fitWidth(360))).toBe(175);
  });

  it('leaves a readable fit alone (a tablet at 768 px, the desk pane at 1440)', () => {
    expect(readingZoom(fitWidth(768))).toBeNull();
    expect(readingZoom(fitWidth(654))).toBeNull();
  });

  it('never goes over 200 % (the narrowest desk pane, 34 % of 712 px)', () => {
    expect(readingZoom(fitWidth(242))).toBe(200);
  });
});

describe('the point kept in the middle', () => {
  it('restores the same point of the page after a new layout', () => {
    const before = { scrollLeft: 200, scrollTop: 300, clientWidth: 400, clientHeight: 500, scrollWidth: 1000, scrollHeight: 2000 };
    const c = centreOf(before);
    expect(c).toEqual({ x: 0.4, y: 0.275 });
    // the page is drawn twice as large: the same point is in the middle again
    const after = { clientWidth: 400, clientHeight: 500, scrollWidth: 2000, scrollHeight: 4000 };
    expect(scrollForCentre(c, after)).toEqual({ left: 600, top: 850 });
  });

  it('centres a page that does not overflow sideways, and never scrolls past the ends', () => {
    expect(centreOf({ scrollLeft: 0, scrollTop: 0, clientWidth: 400, clientHeight: 500, scrollWidth: 400, scrollHeight: 800 }).x).toBe(0.5);
    expect(scrollForCentre({ x: 1, y: 1 }, { clientWidth: 400, clientHeight: 500, scrollWidth: 800, scrollHeight: 900 })).toEqual({
      left: 400,
      top: 400,
    });
  });
});

describe('the keys + − 0 R, by the physical key', () => {
  const key = (code: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...mods,
  });

  it('works on any layout: the key, not the letter', () => {
    expect(viewerAction(key('Equal'), false, true)).toBe('in');
    expect(viewerAction(key('NumpadAdd'), false, true)).toBe('in');
    expect(viewerAction(key('Minus'), false, true)).toBe('out');
    expect(viewerAction(key('Digit0'), false, true)).toBe('fit');
    expect(viewerAction(key('KeyR'), false, true)).toBe('turn');
  });

  it('never fires while typing, with a modifier, or with single keys switched off', () => {
    expect(viewerAction(key('KeyR'), true, true)).toBeNull();
    expect(viewerAction(key('Equal', { ctrlKey: true }), false, true)).toBeNull();
    expect(viewerAction(key('Digit0', { metaKey: true }), false, true)).toBeNull();
    expect(viewerAction(key('KeyR'), false, false)).toBeNull();
    expect(viewerAction(key('KeyQ'), false, true)).toBeNull();
  });

  it('names the shortcuts for assistive technology', () => {
    expect(VIEWER_SHORTCUTS).toEqual({ in: 'Plus', out: 'Minus', fit: '0', turn: 'R' });
  });
});
