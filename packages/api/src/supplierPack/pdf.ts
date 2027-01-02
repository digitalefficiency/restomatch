import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { isBidiMark, layText, visualRtl } from '../orders/document/bidi';
import { HEEBO_500_BASE64, HEEBO_800_BASE64 } from '../orders/document/heebo-font';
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
/** From one line of a cell to the next. */
const LEADING = 13;

export async function renderPackPdf(doc: PackDocument): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(Array.from(doc.title).filter((ch) => !isBidiMark(ch)).join(''));
  pdf.setCreator('RestoMatch');
  pdf.setProducer('RestoMatch');
  pdf.setLanguage('he-IL');
  const regular = await pdf.embedFont(Buffer.from(HEEBO_500_BASE64, 'base64'), { subset: true });
  const bold = await pdf.embedFont(Buffer.from(HEEBO_800_BASE64, 'base64'), { subset: true });
  const known = new Set(regular.getCharacterSet());
  /** A letter the font has no glyph for becomes "?", never an empty box. */
  const drawable = (s: string) => Array.from(s.replace(/\s/g, ' '), (ch) => (ch === ' ' || isBidiMark(ch) || known.has(ch.codePointAt(0)!) ? ch : '?')).join('');
  const runsOf = (s: string, font: PDFFont, size: number) => {
    const runs = pdfRuns(visualRtl(s)).map((text) => ({ text, w: font.widthOfTextAtSize(text, size) }));
    return { runs, width: runs.reduce((a, r) => a + r.w, 0) };
  };
  interface Style { font?: PDFFont; size?: number; color?: typeof INK; max?: number }
  /** The lines a text takes: long names go on, nothing is cut. */
  const lay = (raw: string, { font = regular, size = 10, color = INK, max = WIDTH }: Style = {}) => ({
    ...layText(drawable(raw), size, max, (line, at) => runsOf(line, font, at).width),
    font,
    color,
  });
  const put = (page: PDFPage, laid: ReturnType<typeof lay>, right: number, y: number, step: number) =>
    laid.lines.forEach((line, i) => {
      const { runs, width } = runsOf(line, laid.font, laid.size);
      let x = right - width;
      for (const r of runs) {
        page.drawText(r.text, { x, y: y - step * i, size: laid.size, font: laid.font, color: laid.color });
        x += r.w;
      }
    });

  let page = pdf.addPage(A4);
  let y = A4[1] - M - 14;
  const room = (needed: number) => {
    if (y - needed >= BOTTOM) return false;
    page = pdf.addPage(A4);
    y = A4[1] - M - 10;
    return true;
  };
  const rule = (at: number, thickness = 0.4) => page.drawLine({ start: { x: M, y: at }, end: { x: RIGHT, y: at }, thickness, color: LINE });

  /** One text across the page; `after` is the way down from its last line. */
  const say = (raw: string, style: Style, step: number, after: number) => {
    const laid = lay(raw, style);
    put(page, laid, RIGHT, y, step);
    y -= step * (laid.lines.length - 1) + after;
  };

  say(doc.title, { font: bold, size: 19 }, 24, 20);
  for (const m of doc.meta) say(m, { color: MUTED }, 15, 15);
  y -= 4;

  for (const b of doc.blocks) {
    if (b.kind === 'heading') {
      room(72); // a heading never stands alone at the foot of a page
      y -= 14;
      say(b.text, { font: bold, size: 12.5 }, 16, 18);
    } else if (b.kind === 'line') {
      room(16);
      say(b.text, { color: MUTED, size: 9.5 }, 14, 16);
    } else if (b.kind === 'fact') {
      room(18);
      put(page, lay(b.label, { max: WIDTH * 0.58 }), RIGHT, y, LEADING);
      put(page, lay(b.value, { font: bold, max: WIDTH * 0.4 }), RIGHT - WIDTH * 0.6, y, LEADING);
      rule(y - 6);
      y -= 19;
    } else {
      const edges = b.widths.map((_, i) => RIGHT - WIDTH * b.widths.slice(0, i).reduce((a, w) => a + w, 0));
      const row = (cells: string[], style: Style) => cells.map((c, i) => lay(c, { ...style, max: WIDTH * b.widths[i]! - 8 }));
      const putRow = (cells: ReturnType<typeof row>) => cells.forEach((c, i) => put(page, c, edges[i]!, y, LEADING));
      const head = () => {
        putRow(row(b.head, { color: MUTED, size: 9 }));
        rule(y - 6, 0.8);
        y -= 19;
      };
      room(40);
      head();
      for (const cells of b.rows) {
        const laid = row(cells, {});
        const more = LEADING * (Math.max(...laid.map((c) => c.lines.length)) - 1);
        if (room(18 + more)) head();
        putRow(laid);
        y -= more;
        rule(y - 6);
        y -= 18;
      }
      y -= 2;
    }
  }

  const pages = pdf.getPages();
  pages.forEach((p, i) => put(p, lay(`${doc.footer} · עמוד ${i + 1} מתוך ${pages.length}`, { size: 8.5, color: MUTED }), RIGHT, M - 8, 11));
  return pdf.save();
}
