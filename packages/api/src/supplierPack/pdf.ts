import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { HEEBO_500_BASE64, HEEBO_800_BASE64 } from '../orders/document/heebo-font';
import { visualOrder } from '../reports/bidi';
import { pdfRuns } from '../reports/pdf';
import type { PackDocument } from './document';

/** AU-22 · the shared copy as a light, right-to-left A4 PDF with numbered pages. Draws `packDocument`'s strings and nothing else. */
const A4: [number, number] = [595.28, 841.89];
const M = 44;
const RIGHT = A4[0] - M;
const WIDTH = A4[0] - 2 * M;
/** Kept free for the footer. */
const BOTTOM = M + 24;
const INK = rgb(0.1, 0.12, 0.14);
const MUTED = rgb(0.38, 0.42, 0.46);
const LINE = rgb(0.84, 0.86, 0.88);

/** As read from right to left. `visualOrder` leaves a text without Hebrew alone, so "31.90 ₪" would put the sign on the wrong side. */
const rtl = (s: string): string => visualOrder(`א${s}`, 'rtl').slice(0, -1);

export async function renderPackPdf(doc: PackDocument): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(doc.title);
  pdf.setCreator('RestoMatch');
  pdf.setProducer('RestoMatch');
  pdf.setLanguage('he-IL');
  const regular = await pdf.embedFont(Buffer.from(HEEBO_500_BASE64, 'base64'), { subset: true });
  const bold = await pdf.embedFont(Buffer.from(HEEBO_800_BASE64, 'base64'), { subset: true });
  const known = new Set(regular.getCharacterSet());
  /** A letter the font has no glyph for becomes "?", never an empty box. */
  const drawable = (s: string) => Array.from(s.replace(/[\u200e\u200f\u061c]/g, '').replace(/\s/g, ' '), (ch) => (ch === ' ' || known.has(ch.codePointAt(0)!) ? ch : '?')).join('');
  const runsOf = (s: string, font: PDFFont, size: number) => {
    const runs = pdfRuns(rtl(s)).map((text) => ({ text, w: font.widthOfTextAtSize(text, size) }));
    return { runs, width: runs.reduce((a, r) => a + r.w, 0) };
  };
  const text = (page: PDFPage, raw: string, right: number, y: number, o: { font?: PDFFont; size?: number; color?: typeof INK; max?: number } = {}) => {
    const { font = regular, size = 10, color = INK, max = WIDTH } = o;
    let s = drawable(raw);
    let laid = runsOf(s, font, size);
    while (laid.width > max && s.length > 1) {
      s = `${Array.from(s.replace(/…$/, '')).slice(0, -1).join('').trimEnd()}…`;
      laid = runsOf(s, font, size);
    }
    let x = right - laid.width;
    for (const r of laid.runs) {
      page.drawText(r.text, { x, y, size, font, color });
      x += r.w;
    }
  };

  let page = pdf.addPage(A4);
  let y = A4[1] - M - 14;
  const room = (needed: number) => {
    if (y - needed >= BOTTOM) return false;
    page = pdf.addPage(A4);
    y = A4[1] - M - 10;
    return true;
  };
  const rule = (at: number, thickness = 0.4) => page.drawLine({ start: { x: M, y: at }, end: { x: RIGHT, y: at }, thickness, color: LINE });

  text(page, doc.title, RIGHT, y, { font: bold, size: 19 });
  y -= 20;
  for (const m of doc.meta) {
    text(page, m, RIGHT, y, { color: MUTED });
    y -= 15;
  }
  y -= 4;

  for (const b of doc.blocks) {
    if (b.kind === 'heading') {
      room(72); // a heading never stands alone at the foot of a page
      y -= 14;
      text(page, b.text, RIGHT, y, { font: bold, size: 12.5 });
      y -= 18;
    } else if (b.kind === 'line') {
      room(16);
      text(page, b.text, RIGHT, y, { color: MUTED, size: 9.5 });
      y -= 16;
    } else if (b.kind === 'fact') {
      room(18);
      text(page, b.label, RIGHT, y, { max: WIDTH * 0.58 });
      text(page, b.value, RIGHT - WIDTH * 0.6, y, { font: bold, max: WIDTH * 0.4 });
      rule(y - 6);
      y -= 19;
    } else {
      const edges = b.widths.map((_, i) => RIGHT - WIDTH * b.widths.slice(0, i).reduce((a, w) => a + w, 0));
      const row = (cells: string[], o: Parameters<typeof text>[4]) => cells.forEach((c, i) => text(page, c, edges[i]!, y, { ...o, max: WIDTH * b.widths[i]! - 8 }));
      const head = () => {
        row(b.head, { color: MUTED, size: 9 });
        rule(y - 6, 0.8);
        y -= 19;
      };
      room(40);
      head();
      for (const cells of b.rows) {
        if (room(18)) head();
        row(cells, {});
        rule(y - 6);
        y -= 18;
      }
      y -= 2;
    }
  }

  const pages = pdf.getPages();
  pages.forEach((p, i) => text(p, `${doc.footer} · עמוד ${i + 1} מתוך ${pages.length}`, RIGHT, M - 8, { size: 8.5, color: MUTED }));
  return pdf.save();
}
