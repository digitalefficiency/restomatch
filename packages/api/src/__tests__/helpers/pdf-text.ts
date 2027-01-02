import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';

/** Where the leftmost text of a PDF made by pdf-lib starts, in points: below 0 it runs off the paper. */
export async function pdfLeftEdge(bytes: Uint8Array): Promise<number> {
  const pdf = await PDFDocument.load(bytes);
  const xs = pdf.getPages().flatMap((page) => {
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((r) => pdf.context.lookup(r)) : [contents];
    return streams.flatMap((s) => [...Buffer.from(decodePDFRawStream(s as PDFRawStream).decode()).toString('latin1').matchAll(/(-?[\d.]+) -?[\d.]+ Tm/g)].map((m) => Number(m[1])));
  });
  return Math.min(...xs);
}

/** The text a PDF made by pdf-lib shows, page by page, as it is drawn (Hebrew in visual order), from its own glyph maps. */
export async function pdfPages(bytes: Uint8Array): Promise<string[]> {
  const pdf = await PDFDocument.load(bytes);
  const decode = (s: unknown) => Buffer.from(decodePDFRawStream(s as PDFRawStream).decode()).toString('latin1');
  return pdf.getPages().map((page) => {
    const maps = new Map<string, Map<string, string>>();
    for (const [name, ref] of page.node.Resources()!.lookup(PDFName.of('Font'), PDFDict).entries()) {
      const cmap = decode(pdf.context.lookup(pdf.context.lookup(ref, PDFDict).get(PDFName.of('ToUnicode'))));
      const glyphs = new Map<string, string>();
      for (const block of cmap.match(/beginbfchar[\s\S]*?endbfchar/g) ?? []) {
        for (const m of block.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) glyphs.set(m[1]!.toUpperCase(), Buffer.from(m[2]!, 'hex').swap16().toString('utf16le'));
      }
      maps.set(name.asString().slice(1), glyphs);
    }
    const contents = page.node.Contents();
    const streams = contents instanceof PDFArray ? contents.asArray().map((r) => pdf.context.lookup(r)) : [contents];
    let font = new Map<string, string>();
    let y = '';
    let out = '';
    for (const m of streams.map(decode).join('\n').matchAll(/\/(\S+) [\d.]+ Tf|(-?[\d.]+) Tm|<([0-9A-Fa-f]+)> Tj/g)) {
      if (m[1]) font = maps.get(m[1]) ?? font;
      else if (m[2]) {
        if (m[2] !== y) out += '\n';
        y = m[2];
      } else for (const g of m[3]!.match(/.{4}/g) ?? []) out += font.get(g.toUpperCase()) ?? '�';
    }
    return out;
  });
}
