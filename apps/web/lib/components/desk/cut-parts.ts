/**
 * Where a name may be cut when its place is too short (UI-13). The browser's "…" hides whole inline-blocks but cuts
 * plain text at any character, so "28% שומן" was read as "8%…" and "330 מ״ל" as "0…". A name is therefore drawn as
 * parts that are shown or hidden whole:
 *  - a number with the word it counts ("1.5 ק״ג", "330 מ״ל", "12 × 500 גר׳");
 *  - a lone dash or dot with the word after it ("— חבית");
 *  - words of the other script, next to each other, as one part ("Coca Cola Zero"): parts stand in the page's
 *    direction, so as separate parts they would change places.
 * Pure, and nothing of the name is changed: the parts joined by a space are the name.
 */

export type Dir = 'rtl' | 'ltr';

export interface CutParts {
  /** How the name reads: the page's way, or the other one when it has no letter of the page's script. */
  dir: Dir;
  parts: string[];
}

const LETTER = /\p{L}/u;
const RTL_LETTER = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/u;

/** The direction of a text by its first letter; null without letters ("28%", "24)"). */
export function letterDir(text: string): Dir | null {
  const letter = LETTER.exec(text)?.[0];
  return letter === undefined ? null : RTL_LETTER.test(letter) ? 'rtl' : 'ltr';
}

/** "330", "1.5", "(24", "12x500": a number that still waits for the word it counts. Not "28%", "24)" or "B12". */
const OPEN_NUMBER = /^[([]?[-+±~]?\d(?:(?:[\d.,/:×*-]|[xX](?=\d))*\d)?$/u;
/** Between two numbers it holds them together: "12 × 500", "10 - 12". */
const BETWEEN = /^[×xX*/+–—-]$/u;
const isMark = (word: string) => !/[\p{L}\p{N}]/u.test(word);
/** What a number counts: a word, or a sign of its own ("38 %"). A bracket opens something new. */
const isCounted = (word: string) => !/^[([]/u.test(word) && (LETTER.test(word) ? !/^\d/u.test(word) : /^[%‰°₪$€]/u.test(word));

/** The name's words, each number with what it counts and each lone mark with the word after it. */
function wordsOf(name: string): string[] {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < words.length; i += 1) {
    const part = [words[i]!];
    while (isMark(words[i]!) && i + 1 < words.length) part.push(words[(i += 1)]!);
    while (OPEN_NUMBER.test(words[i]!) && i + 1 < words.length) {
      const next = words[i + 1]!;
      if (BETWEEN.test(next) && OPEN_NUMBER.test(words[i + 2] ?? '')) part.push(next, words[(i += 2)]!);
      else if (isCounted(next)) part.push(words[(i += 1)]!);
      else break;
    }
    out.push(part.join(' '));
  }
  return out;
}

/** The parts of `name` on a page that reads `page`. */
export function cutParts(name: string, page: Dir): CutParts {
  const words = wordsOf(name);
  const dirs = new Set(words.map(letterDir));
  const other: Dir = page === 'rtl' ? 'ltr' : 'rtl';
  const dir = dirs.has(other) && !dirs.has(page) ? other : page;
  const parts: string[] = [];
  let run = false;
  for (const word of words) {
    const own = letterDir(word);
    // A number with no word of its own goes with the run it stands in ("Jack Daniels No 7").
    const inRun: boolean = own === null ? run : own !== dir;
    if (inRun && run) parts[parts.length - 1] += ` ${word}`;
    else parts.push(word);
    run = inRun;
  }
  return { dir, parts };
}
