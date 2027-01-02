import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { isBidiMark, isolated, layText, visualRtl } from './bidi';
import { priceFootnote } from './text';
import { ilsFromAgorot, qtyText } from './format';
import { HEEBO_500_BASE64, HEEBO_800_BASE64 } from './heebo-font';
import type { OrderDocument } from './types';

const A4: [number, number] = [595.28, 841.89];
const MARGIN = 40;
const INK = rgb(0.1, 0.12, 0.14);
const MUTED = rgb(0.38, 0.42, 0.46);
const LINE = rgb(0.82, 0.84, 0.86);

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
  has: Set<number>;
}

/** Characters Heebo can't draw become "?" (never a crash, never a tofu box). */
function drawable(text: string, fonts: Fonts): string {
  return Array.from(text.replace(/[\t\r\n]/g, ' '))
    .map((ch) => (ch === ' ' || isBidiMark(ch) || fonts.has.has(ch.codePointAt(0)!) ? ch : '?'))
    .join('');
}

/** The lines a text takes in a column. Nothing is cut: the supplier works from this page. */
const lay = (text: string, font: PDFFont, size: number, max: number) =>
  layText(text, size, max, (line, at) => font.widthOfTextAtSize(visualRtl(line), at));
/** From one line of a cell to the next. */
const LEADING = 13;

const HEBREW = /[\u0590-\u05FF\uFB1D-\uFB4F]/;

/**
 * Split a VISUAL-order string into draw chunks. fontkit (pdf-lib's layout
 * engine) reverses a whole glyph run when the string's first script is
 * Hebrew, which would undo `visualRtl`. So each Hebrew glyph is drawn on its
 * own (reversing one glyph is a no-op) and non-Hebrew runs are drawn whole.
 */
export function drawChunks(visual: string): string[] {
  const out: string[] = [];
  let run = '';
  for (const ch of Array.from(visual)) {
    if (HEBREW.test(ch)) {
      if (run) out.push(run);
      run = '';
      out.push(ch);
    } else {
      run += ch;
    }
  }
  if (run) out.push(run);
  return out;
}

/** Draw `text` (logical order) right-aligned so its right edge sits at `right`. */
function drawRtl(page: PDFPage, text: string, right: number, y: number, font: PDFFont, size: number, color = INK) {
  const chunks = drawChunks(visualRtl(text));
  const widths = chunks.map((c) => font.widthOfTextAtSize(c, size));
  let x = right - widths.reduce((a, b) => a + b, 0);
  chunks.forEach((c, i) => {
    page.drawText(c, { x, y, size, font, color });
    x += widths[i]!;
  });
}

/** Columns from the right edge (RTL): description, SKU, qty, unit, unit price, total. */
function columns(showPrices: boolean, width: number) {
  const right = A4[0] - MARGIN;
  const cols = showPrices
    ? [
        { key: 'description', w: width * 0.33 },
        { key: 'sku', w: width * 0.17 },
        { key: 'qty', w: width * 0.09 },
        { key: 'unit', w: width * 0.09 },
        { key: 'price', w: width * 0.16 },
        { key: 'total', w: width * 0.16 },
      ]
    : [
        { key: 'description', w: width * 0.56 },
        { key: 'sku', w: width * 0.2 },
        { key: 'qty', w: width * 0.12 },
        { key: 'unit', w: width * 0.12 },
      ];
  let edge = right;
  return cols.map((c) => {
    const col = { ...c, right: edge, w: c.w - 6 };
    edge -= c.w;
    return col;
  });
}

const HEADERS: Record<string, string> = {
  description: 'פריט',
  sku: 'מק״ט',
  qty: 'כמות',
  unit: 'יחידה',
  price: 'מחיר ליחידה',
  total: 'סה״כ',
};

/** The supplier-facing order as a Hebrew RTL A4 PDF (bytes). */
export async function renderOrderPdf(doc: OrderDocument): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`הזמנה ${doc.orderRef}`);
  pdf.setAuthor(doc.restaurantName);
  pdf.setCreator('RestoMatch');
  pdf.setProducer('RestoMatch');
  pdf.setLanguage('he-IL');
  const regular = await pdf.embedFont(Buffer.from(HEEBO_500_BASE64, 'base64'), { subset: true });
  const bold = await pdf.embedFont(Buffer.from(HEEBO_800_BASE64, 'base64'), { subset: true });
  const fonts: Fonts = { regular, bold, has: new Set(regular.getCharacterSet()) };
  const t = (s: string) => drawable(s, fonts);

  const width = A4[0] - 2 * MARGIN;
  const right = A4[0] - MARGIN;
  const cols = columns(doc.showPrices, width);
  let page = pdf.addPage(A4);
  let y = A4[1] - MARGIN;

  /** A text across the page, whole, going on to a new page when this one is full. */
  const say = (text: string, font: PDFFont, size: number, step: number, color = INK) => {
    const laid = lay(t(text), font, size, width);
    for (const line of laid.lines) {
      if (y < MARGIN) {
        page = pdf.addPage(A4);
        y = A4[1] - MARGIN - size;
      }
      drawRtl(page, line, right, y, font, laid.size, color);
      y -= step;
    }
  };

  const header = () => {
    y -= 18;
    say(`הזמנה לספק ${isolated(doc.supplierName)}`, bold, 18, 22);
    say(`מאת: ${isolated(doc.restaurantName)}`, regular, 10, 15, MUTED);
    say(
      `מס׳ הזמנה: ${doc.orderRef}   ·   תאריך: ${doc.orderDate}${doc.deliveryDate ? `   ·   אספקה מבוקשת: ${doc.deliveryDate}` : ''}`,
      regular, 10, 15, MUTED,
    );
    y -= 8;
    for (const c of cols) drawRtl(page, t(HEADERS[c.key]!), c.right, y, bold, 9.5, MUTED);
    y -= 6;
    page.drawLine({ start: { x: MARGIN, y }, end: { x: right, y }, thickness: 0.8, color: LINE });
    y -= 15;
  };
  header();

  for (const l of doc.lines) {
    const cell: Record<string, string> = {
      description: isolated(l.description),
      sku: isolated(l.sku ?? '—'),
      qty: qtyText(l.qty),
      unit: l.unit,
      price: l.unitPriceAgorot !== null ? `${ilsFromAgorot(l.unitPriceAgorot)}${l.contractPrice ? ' · חוזה' : ''}` : '—',
      total: l.lineTotalAgorot !== null ? ilsFromAgorot(l.lineTotalAgorot) : '—',
    };
    const cells = cols.map((c) => {
      const font = c.key === 'total' ? bold : regular;
      return { ...lay(t(cell[c.key]!), font, 10, c.w), right: c.right, font };
    });
    const more = LEADING * (Math.max(...cells.map((c) => c.lines.length)) - 1);
    if (y - more < MARGIN + 90) {
      page = pdf.addPage(A4);
      y = A4[1] - MARGIN;
      header();
    }
    for (const c of cells) c.lines.forEach((line, i) => drawRtl(page, line, c.right, y - LEADING * i, c.font, c.size));
    y -= more + 8;
    page.drawLine({ start: { x: MARGIN, y }, end: { x: right, y }, thickness: 0.3, color: LINE });
    y -= 13;
  }

  y -= 6;
  if (doc.showPrices) {
    say(`סה״כ הזמנה (לפני מע״מ): ${ilsFromAgorot(doc.totalAgorot)}`, bold, 13, 18);
    if (doc.hasUnpricedLines) say('שורות ללא מחיר אינן כלולות בסה״כ.', regular, 9, 14, MUTED);
    for (const note of priceFootnote(doc)) say(note, regular, 9, 16, MUTED);
  }
  if (doc.notes) for (const line of `הערות: ${doc.notes}`.split(/\s*\n\s*/)) say(line, regular, 10, 16);
  // A link is read from the left, whatever stands around it.
  for (const extra of doc.extraLines) say(extra.replace(/https?:\/\/\S+/g, isolated), regular, 10, 15);
  return pdf.save({ useObjectStreams: true });
}
