/**
 * INV-01 · the document viewer's geometry (SPEC §4.4). Pure: sizes, steps, the wheel and pinch
 * rules, the reading size, the quarter turn and the point kept in the middle.
 *
 * The size is a percent of "fit to width": 100 % draws the page as wide as the canvas less a 16 px
 * margin on each side (in the whole-screen dialog at a desk, no wider than a 920 px reading column).
 * It runs from 50 % to 400 % and is kept as a fraction; the label rounds it.
 */
export const ZOOM_MIN = 50;
export const ZOOM_MAX = 400;
export const ZOOM_STEP = 25;
/** The margin around the page inside the canvas, on each side. */
export const PAGE_PAD_PX = 16;
/** At a desk the whole-screen dialog's "fit" stops at a reading width (SPEC §4.4). */
export const DIALOG_READING_PX = 920;
/**
 * "Life size": the width a page is printed at on the screen at 1:1. A photograph's pixels are not a
 * physical size, so the viewer measures against the reference's page, 760 CSS px (an A4 page at
 * about 96 dpi less its margins), which also gives SPEC's numbers: 150 % at 390 px, 175 % at 360 px.
 */
export const LIFE_PAGE_PX = 760;
/** Under this share of life size the fitted page is too small to read (SPEC §4.1). */
export const SMALL_BELOW = 0.6;
/** The reading size aims at this share of life size. */
export const READING_AIM = 0.7;
/** …and is never under fit and never over this size. */
export const READING_MAX = 200;

export type Turn = 0 | 90 | 180 | 270;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 100;
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, zoom));
}

/**
 * The next quarter up or down: buttons, keys and one wheel notch move to the next 25 %, also from a
 * size a pinch left in between (162 % → 175 % or 150 %).
 */
export function stepZoom(zoom: number, dir: 1 | -1): number {
  const z = clampZoom(zoom);
  const next = dir > 0 ? Math.floor(z / ZOOM_STEP + 1e-6) * ZOOM_STEP + ZOOM_STEP : Math.ceil(z / ZOOM_STEP - 1e-6) * ZOOM_STEP - ZOOM_STEP;
  return clampZoom(next);
}

/**
 * Ctrl (or ⌘) and the wheel. A mouse wheel's notch (line or page mode, or a large pixel step) is one
 * quarter; a trackpad pinch, which arrives as small pixel steps, scales smoothly.
 */
export function wheelZoom(zoom: number, e: { deltaY: number; deltaMode: number }): number {
  if (!e.deltaY) return clampZoom(zoom);
  if (e.deltaMode !== 0 || Math.abs(e.deltaY) >= 50) return stepZoom(zoom, e.deltaY < 0 ? 1 : -1);
  return clampZoom(zoom * Math.exp(-e.deltaY / 100));
}

/** Two fingers on a touch screen: the size follows the distance between them. */
export function pinchZoom(startZoom: number, startDistance: number, distance: number): number {
  if (!(startDistance > 0) || !(distance > 0)) return clampZoom(startZoom);
  return clampZoom((startZoom * distance) / startDistance);
}

/** The label of the size: a whole percent. */
export function zoomPercent(zoom: number): number {
  return Math.round(clampZoom(zoom));
}

/** "התאימו לרוחב" is pressed while the size is 100 %. */
export function isFitted(zoom: number): boolean {
  return Math.abs(zoom - 100) < 0.5;
}

export const atMin = (zoom: number) => zoom <= ZOOM_MIN + 1e-6;
export const atMax = (zoom: number) => zoom >= ZOOM_MAX - 1e-6;

/** The next quarter turn. */
export function nextTurn(turn: Turn): Turn {
  return ((turn + 90) % 360) as Turn;
}

/** The page's width and height once turned. */
export function turnedSize(width: number, height: number, turn: Turn): { width: number; height: number } {
  return turn % 180 ? { width: height, height: width } : { width, height };
}

/** The width the page is fitted to: the canvas less its margins, capped in the dialog at a desk. */
export function fitWidth(canvasWidth: number, cap?: number): number {
  const room = Math.max(1, canvasWidth - 2 * PAGE_PAD_PX);
  return cap ? Math.min(room, cap) : room;
}

export interface PageLayout {
  /** The box the page takes in the canvas (it scrolls). */
  box: { width: number; height: number };
  /** The picture's own drawn size (before the turn) and its transform (origin: top left). */
  picture: { width: number; height: number; transform: string };
  /** Pixels on the screen per pixel of the picture. */
  scale: number;
}

/**
 * The page laid out at `zoom` in a canvas whose fit width is `fit`: a quarter turn lays the page out
 * again at its turned width and height (SPEC §4.4), it does not just spin it in place.
 */
export function layoutPage(natural: { width: number; height: number }, turn: Turn, zoom: number, fit: number): PageLayout {
  const turned = turnedSize(natural.width, natural.height, turn);
  const scale = (fit / Math.max(1, turned.width)) * (clampZoom(zoom) / 100);
  const w = natural.width * scale;
  const h = natural.height * scale;
  const [tx, ty] = turn === 90 ? [h, 0] : turn === 180 ? [w, h] : turn === 270 ? [0, w] : [0, 0];
  return {
    box: turn % 180 ? { width: Math.round(h), height: Math.round(w) } : { width: Math.round(w), height: Math.round(h) },
    picture: { width: w, height: h, transform: `translate(${round2(tx)}px, ${round2(ty)}px) rotate(${turn}deg)` },
    scale,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The reading size (SPEC §4.1): when the fitted page is drawn under 0.6 of life size, a newly opened
 * document opens at the quarter where the print is about 0.7 of life size, never under 100 % and
 * never over 200 %; null when the fitted page can be read.
 */
export function readingZoom(fitPx: number): number | null {
  const base = fitPx / LIFE_PAGE_PX;
  if (!(base > 0) || base >= SMALL_BELOW) return null;
  return Math.max(100, Math.min(READING_MAX, Math.ceil((READING_AIM / base) * 4) * ZOOM_STEP));
}

export interface ScrollBox {
  scrollLeft: number;
  scrollTop: number;
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
}

/** The point at the middle of what is seen, as a share of the page (x is ½ when nothing overflows). */
export function centreOf(el: ScrollBox): { x: number; y: number } {
  const x = el.scrollWidth > el.clientWidth ? (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth : 0.5;
  const y = el.scrollHeight > 0 ? (el.scrollTop + el.clientHeight / 2) / el.scrollHeight : 0;
  return { x, y };
}

/** Where to scroll so that the same point of the page is in the middle again after a new layout. */
export function scrollForCentre(c: { x: number; y: number }, el: Pick<ScrollBox, 'clientWidth' | 'clientHeight' | 'scrollWidth' | 'scrollHeight'>): {
  left: number;
  top: number;
} {
  const left = c.x * el.scrollWidth - el.clientWidth / 2;
  const top = c.y * el.scrollHeight - el.clientHeight / 2;
  return {
    left: Math.max(0, Math.min(el.scrollWidth - el.clientWidth, left)),
    top: Math.max(0, Math.min(el.scrollHeight - el.clientHeight, top)),
  };
}

/** Pixels a mouse must travel before a press becomes a drag. */
export const DRAG_THRESHOLD_PX = 5;
