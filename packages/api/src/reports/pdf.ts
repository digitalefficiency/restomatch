import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { visualOrder } from './bidi';
import { DISPLAY_TTF_BASE64 } from './fonts/reportDisplayFont';
import { BOLD_TTF_BASE64, REGULAR_TTF_BASE64 } from './fonts/reportFont';
import {
  closedLines,
  issueLabel,
  monthLabel,
  nextActionText,
  reportCopy,
  reportFormatter,
  showsReportPct,
  supplierLabel,
  type MonthlyReportData,
} from './monthly';
import type { ReportLocale } from './money';
import { localDateKeyInTz } from '../lib/time';

/**
 * The footer's generation date, as the restaurant's (Israeli) calendar day.
 * Not `toISOString().slice(0, 10)`: that is the UTC day, so a report downloaded
 * 00:00–02:00 (03:00 in summer) was stamped YESTERDAY — on the 1st, a December
 * report dated 30 November.
 */
export function reportFooterDate(generatedAt: string, tz = 'Asia/Jerusalem'): string {
  return localDateKeyInTz(new Date(generatedAt), tz);
}

/**
 * Server-side PDF of the monthly report — pdf-lib + an embedded subset font.
 *
 * Why pdf-lib (and not Puppeteer/Playwright, @react-pdf or pdfkit):
 *  • no headless browser — Vercel functions can't ship Chromium within limits;
 *  • pure JavaScript, zero native deps, no filesystem reads at runtime (pdfkit
 *    reads its AFM font files from disk, which Next's output tracing drops);
 *  • runs the same in the worker, a Next route handler and a unit test;
 *  • ~0.7 MB installed; the font is a 55 KB Hebrew+Latin subset embedded as
 *    base64 and subset again per document, so a report is ~30 KB.
 * Trade-off: no layout engine or bidi — the page is a fixed A4 layout drawn
 * with coordinates, and Hebrew is reordered by ./bidi.ts.
 */

const A4: [number, number] = [595.28, 841.89];
const M = 48; // page margin
const C = {
  ink: rgb(0.06, 0.09, 0.16),
  muted: rgb(0.39, 0.45, 0.55),
  line: rgb(0.89, 0.91, 0.94),
  gold: rgb(0.71, 0.33, 0.04),
  band: rgb(0.04, 0.05, 0.08),
  white: rgb(1, 1, 1),
};

interface Ctx {
  page: PDFPage;
  regular: PDFFont;
  bold: PDFFont;
  /** Frank Ruhl Libre subset (D11): the cover / header lines only — it has no ₪ glyph. */
  display: PDFFont;
  rtl: boolean;
  y: number;
}

/**
 * fontkit (inside pdf-lib) runs its own script detection: a string whose first
 * letter is Hebrew is laid out RTL and reversed WHOLESALE — digits included.
 * So the visual-order line from ./bidi.ts is drawn as runs: pure-Hebrew runs
 * are handed over reversed (fontkit flips them back), everything else as is.
 */
export function pdfRuns(visual: string): string[] {
  const runs = visual.match(/[\u0590-\u05FF]+|[^\u0590-\u05FF]+/g) ?? [];
  return runs.map((r) => (/[\u0590-\u05FF]/.test(r) ? [...r].reverse().join('') : r));
}

/** Draw `text` aligned to the reading start (right in Hebrew) or end of the content box. */
function draw(
  ctx: Ctx,
  text: string,
  opts: {
    size?: number;
    bold?: boolean;
    /** Set in the display face (D11: cover / header text only). Refuses ₪. */
    display?: boolean;
    color?: ReturnType<typeof rgb>;
    at?: 'start' | 'end';
    y?: number;
    inset?: number;
  } = {},
) {
  if (opts.display) assertNoShekel(text);
  // A name with a letter outside the display subset (é, Arabic…) falls back to the
  // bold app face rather than drawing an empty box.
  const display = opts.display && displayCovers(ctx.display, text);
  const font = display ? ctx.display : opts.bold || opts.display ? ctx.bold : ctx.regular;
  const size = opts.size ?? 11;
  const runs = pdfRuns(visualOrder(text, ctx.rtl ? 'rtl' : 'ltr'));
  const widths = runs.map((r) => font.widthOfTextAtSize(r, size));
  const width = widths.reduce((a, b) => a + b, 0);
  const atStart = (opts.at ?? 'start') === 'start';
  const inset = opts.inset ?? 0;
  const leftEdge = M + inset;
  const rightEdge = A4[0] - M - inset;
  // Start of reading = right edge in RTL, left edge in LTR.
  let x = atStart === ctx.rtl ? rightEdge - width : leftEdge;
  runs.forEach((run, i) => {
    ctx.page.drawText(run, { x, y: opts.y ?? ctx.y, size, font, color: opts.color ?? C.ink });
    x += widths[i]!;
  });
}

/**
 * Owner decision D11: the display face (Frank Ruhl Libre) is never used for ₪.
 * The embedded subset has no ₪ glyph, and this refuses a money string outright
 * so the failure is loud, not a missing glyph.
 */
export function assertNoShekel(text: string): void {
  if (/\u20AA|\bILS\b|\bNIS\b/.test(text)) throw new Error(`D11: the report display face never sets ₪ (${text})`);
}

const displaySets = new WeakMap<PDFFont, Set<number>>();
/** Does the display subset have a glyph for every character of `text`? (Bidi marks are always fine.) */
export function displayCovers(font: PDFFont, text: string): boolean {
  let set = displaySets.get(font);
  if (!set) {
    set = new Set(font.getCharacterSet());
    displaySets.set(font, set);
  }
  return [...text].every((ch) => /[\u200E\u200F\u2066-\u2069]/.test(ch) || set!.has(ch.codePointAt(0)!));
}

function rule(ctx: Ctx, y: number) {
  ctx.page.drawLine({ start: { x: M, y }, end: { x: A4[0] - M, y }, thickness: 0.7, color: C.line });
}

export async function renderMonthlyReportPdf(
  data: MonthlyReportData,
  opts: { locale?: ReportLocale } = {},
): Promise<Uint8Array> {
  const locale = opts.locale ?? 'he';
  const c = reportCopy(locale);
  const f = reportFormatter(locale);
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(`RestoMatch — ${c.title} ${data.month}`);
  doc.setAuthor('RestoMatch');
  doc.setLanguage(locale === 'he' ? 'he-IL' : 'en-GB');
  doc.setCreationDate(new Date(data.generatedAt));
  doc.setModificationDate(new Date(data.generatedAt));
  const regular = await doc.embedFont(Buffer.from(REGULAR_TTF_BASE64, 'base64'), { subset: true });
  const bold = await doc.embedFont(Buffer.from(BOLD_TTF_BASE64, 'base64'), { subset: true });
  const display = await doc.embedFont(Buffer.from(DISPLAY_TTF_BASE64, 'base64'), { subset: true });
  const page = doc.addPage(A4);
  const ctx: Ctx = { page, regular, bold, display, rtl: locale === 'he', y: A4[1] - M };

  // Header band (the cover): the report title, month and restaurant in the display face (D11).
  page.drawRectangle({ x: 0, y: A4[1] - 92, width: A4[0], height: 92, color: C.band });
  draw(ctx, 'RestoMatch', { size: 18, bold: true, color: C.white, y: A4[1] - 44 });
  draw(ctx, `${c.title} · ${monthLabel(data.month, locale)}`, { size: 13, display: true, color: C.white, y: A4[1] - 68 });
  draw(ctx, data.restaurantName, { size: 12, display: true, color: C.white, at: 'end', y: A4[1] - 44 });

  // The one number.
  ctx.y = A4[1] - 140;
  draw(ctx, c.leak, { size: 12, color: C.muted });
  ctx.y -= 40;
  draw(ctx, f.ils(data.leakAgorot), { size: 38, bold: true, color: C.ink });
  const share = showsReportPct(data);
  if (share) draw(ctx, `${f.pct(data.leakPct)} ${c.ofSpend}`, { size: 16, bold: true, color: C.ink, at: 'end' });
  ctx.y -= 20;
  draw(ctx, c.oneNumber(f.ils(data.leakAgorot), share ? f.pct(data.leakPct) : null), { size: 10, color: C.muted });
  for (const line of closedLines(data, locale)) {
    ctx.y -= 15;
    draw(ctx, line, { size: 10, color: C.muted });
  }

  // Money flow.
  ctx.y -= 30;
  const flow: Array<[string, number, ReturnType<typeof rgb>]> = [
    [c.spend, data.spendAgorot, C.ink],
    [c.caught, data.caughtAgorot, C.gold],
    [c.claimed, data.claimedAgorot, C.ink],
    ...(data.recoveryTracked === false
      ? []
      : ([
          [c.returned, data.returnedAgorot, C.gold],
          [c.outstanding, data.outstandingAgorot, C.ink],
        ] as Array<[string, number, ReturnType<typeof rgb>]>)),
  ];
  for (const [label, agorot, color] of flow) {
    draw(ctx, label, { size: 12, color: C.muted });
    draw(ctx, f.ils(agorot), { size: 12, bold: true, color, at: 'end' });
    rule(ctx, ctx.y - 8);
    ctx.y -= 26;
  }

  const section = (title: string, rows: Array<[string, string]>, empty: string) => {
    ctx.y -= 14;
    draw(ctx, title, { size: 13, bold: true });
    ctx.y -= 22;
    if (rows.length === 0) {
      draw(ctx, empty, { size: 11, color: C.muted });
      ctx.y -= 20;
      return;
    }
    rows.forEach(([label, value], i) => {
      draw(ctx, `${i + 1}. ${label}`, { size: 11 });
      if (value) draw(ctx, value, { size: 11, bold: true, at: 'end' });
      ctx.y -= 19;
    });
  };

  section(
    c.topSuppliers,
    data.topSuppliers.map((s) => [supplierLabel(s, locale), `${f.ils(s.leakAgorot)}${share ? ` · ${f.pct(s.leakPct)}` : ''}`]),
    c.noLeak,
  );
  section(
    c.topIssues,
    data.topIssues.map((i) => [`${issueLabel(i.type, locale)} (${i.count})`, f.ils(i.amountAgorot)]),
    c.noLeak,
  );
  section(
    c.nextActions,
    data.nextActions.map((a) => [nextActionText(a, locale, share), '']),
    c.noLeak,
  );

  // Footer.
  rule(ctx, M + 18);
  ctx.y = M;
  draw(ctx, c.footer, { size: 9, color: C.muted });
  draw(ctx, reportFooterDate(data.generatedAt), { size: 9, color: C.muted, at: 'end' });

  return doc.save({ useObjectStreams: true });
}
