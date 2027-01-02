import { visualOrder, type Dir } from '../../reports/bidi';

/**
 * A line of a PDF in the order its glyphs are drawn, left to right: one helper for the order, the
 * supplier's meeting summary and the monthly report. The reordering itself is `visualOrder`; this
 * gives it what a browser also knows:
 *  - a line of a Hebrew document reads from the right even with no Hebrew letter in it, so ₪ stays
 *    left of its digits;
 *  - a name inside a line keeps its own direction (`isolated`);
 *  - round brackets go with what is in them and before them (UAX #9, N0).
 */
const FSI = '\u2068';
const PDI = '\u2069';
const HEBREW = /[\u0590-\u05FF]/;
/** The Latin letters of `visualOrder`. */
const LATIN = /[A-Za-z\u00C0-\u00FF]/;

/** A name or a free text inside a line: "מאת: Coca-Cola Ltd." keeps its full stop on the right. */
export const isolated = (text: string): string => `${FSI}${text}${PDI}`;

/** Characters that only tell the direction. */
export const isBidiMark = (ch: string): boolean => /[\u200E\u200F\u061C\u2066-\u2069]/.test(ch);

/** Stand-ins `visualOrder` reads as Hebrew (two code points no text has), for brackets that turn with the line. */
const TURNED = ['\u05FE', '\u05FF'] as const;

/** One line whose every letter takes part, read from the right. */
function fromTheRight(line: string): string {
  const chars = Array.from(line);
  // Stand-ins it reads as Latin, for brackets that belong to a Latin name.
  const [open, close] = Array.from('þÿðýÞÐÝ').filter((c) => !line.includes(c)) as [string, string];
  const waiting: number[] = [];
  const text = [...chars];
  chars.forEach((ch, i) => {
    if (ch === '(') waiting.push(i);
    if (ch !== ')' || waiting.length === 0) return;
    const from = waiting.pop()!;
    const inside = chars.slice(from + 1, i);
    if (!inside.some((c) => HEBREW.test(c) || LATIN.test(c) || /\d/.test(c))) return;
    const before = chars.slice(0, from).reverse().find((c) => HEBREW.test(c) || LATIN.test(c));
    const latin = !inside.some((c) => HEBREW.test(c)) && before !== undefined && LATIN.test(before);
    text[from] = latin ? open : TURNED[0];
    text[i] = latin ? close : TURNED[1];
  });
  const back: Record<string, string> = { [open]: '(', [close]: ')', [TURNED[0]]: ')', [TURNED[1]]: '(' };
  // The leading letter says "this line is Hebrew"; it is drawn last, and taken off.
  return Array.from(visualOrder(`א${text.join('')}`, 'rtl').slice(0, -1), (ch) => back[ch] ?? ch).join('');
}

/** `text` (in reading order) as it is drawn on a line of direction `dir`. */
export function visualLine(text: string, dir: Dir): string {
  const own: string[] = [];
  // An isolate is one neutral character for the line around it, and is laid out by itself.
  const line = text.replace(/\u2068([^\u2068\u2069]*)\u2069/g, (_, inner: string) => String.fromCharCode(0xe000 + own.push(HEBREW.test(inner) ? fromTheRight(inner) : inner) - 1));
  const drawn = dir === 'rtl' ? fromTheRight(line) : visualOrder(line, 'ltr');
  const whole = drawn.replace(/[\uE000-\uF8FF]/g, (ch) => own[ch.charCodeAt(0) - 0xe000] ?? ch);
  return Array.from(whole).filter((ch) => !isBidiMark(ch)).join('');
}

/** A line of a Hebrew document. */
export const visualRtl = (text: string): string => visualLine(text, 'rtl');

/** The words of a text. ₪ is never parted from its digits. */
function wordsOf(text: string): string[] {
  const words: string[] = [];
  for (const part of text.split(' ')) {
    if (part.startsWith('₪') && words.length > 0) words[words.length - 1] += ` ${part}`;
    else if (part) words.push(part);
  }
  return words;
}

/** Lines that fit, in reading order. Nothing is left out: a word longer than a line goes on in the next one. */
function wrap(text: string, fits: (line: string) => boolean): string[] {
  if (fits(text)) return [text];
  const lines: string[] = [];
  let line = '';
  for (const word of wordsOf(text)) {
    if (line && fits(`${line} ${word}`)) {
      line = `${line} ${word}`;
      continue;
    }
    if (line) lines.push(line);
    let rest = Array.from(word);
    while (rest.length > 1 && !fits(rest.join(''))) {
      let n = rest.length - 1;
      while (n > 1 && !fits(rest.slice(0, n).join(''))) n -= 1;
      lines.push(rest.slice(0, n).join(''));
      rest = rest.slice(n);
    }
    line = rest.join('');
  }
  if (line) lines.push(line);
  let open = false;
  return lines.map((l) => {
    // A separator says nothing at the edge of a line; a name that goes on keeps its direction.
    const s = (open ? FSI : '') + l.replace(/^· | ·$/g, '');
    open = s.lastIndexOf(FSI) > s.lastIndexOf(PDI);
    return open ? s + PDI : s;
  });
}

/**
 * The lines a text takes in `max` points. A number or a code that is a little too long is drawn
 * smaller (to 70%), because one broken in two, or cut, reads as another number.
 */
export function layText(text: string, size: number, max: number, widthAt: (line: string, size: number) => number): { lines: string[]; size: number } {
  const widest = Math.max(0, ...wordsOf(text).map((word) => widthAt(word, size)));
  const at = widest > max ? Math.max((size * max) / widest, size * 0.7) : size;
  return { lines: wrap(text, (line) => widthAt(line, at) <= max), size: at };
}
