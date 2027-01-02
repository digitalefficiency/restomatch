/**
 * How much of a letter's message a link can carry.
 *
 * WhatsApp and the mail program open from a link that holds the whole text, and each Hebrew letter takes six
 * characters of it. A message that opened must not stop opening because it says more, so each link gets the
 * fullest text that opens wherever the message without the calculations opened. What does not fit is named in
 * the text itself; the text to copy is always the full one.
 */

/** Where a long link is known to be refused: a browser on Windows hands it to no program, a web server reads no more of it. */
const LIMITS = [2_048, 8_190];

/** A number typed beside the button joins the address after its text was chosen. */
export const TYPED_PHONE = 15;

/**
 * The first of `texts` (fullest first) whose link stays under the limit that the link of `usual` is under, or is
 * no longer than it. The last text is made never to be longer than `usual`, so there is always one.
 */
export function fitting(texts: readonly string[], usual: string, hrefOf: (text: string) => string, spare = 0): string {
  const was = hrefOf(usual).length;
  const room = LIMITS.find((limit) => was <= limit) ?? was;
  const opens = (text: string) => {
    const is = hrefOf(text).length;
    return is <= was || is + spare <= room;
  };
  return texts.find(opens) ?? texts.at(-1)!;
}

const ISOLATE = /\u2068[^\u2069]*\u2069/g;
/** A letter that is not Hebrew: it can turn a row, or a number after it, to the other side (UAX #9, P2 and W7). */
const FOREIGN = /[^\P{L}\p{Script=Hebrew}]/u;

/**
 * A row of a Hebrew message with the unseen direction marks it needs, and no more: each takes nine characters of a
 * link, and one calculation carries eight. With every foreign letter inside an isolate, numbers keep their side by
 * themselves; a ₪ does next to any number that does. A chat lays each row out by its first letter, so a row that
 * opens with a foreign name is told to be read from the right. Never longer in a link than the row it was given,
 * when that row holds a sum.
 */
export function hebrewRow(row: string): string {
  let lean = row.replace(/\u200F₪/g, '₪');
  if (!FOREIGN.test(row.replace(ISOLATE, '')))
    lean = lean.replace(/\u2068[^\u2069]*\u2069|\u200F/g, (part) => (FOREIGN.test(part) ? part : part.replace(/[\u200F\u2068\u2069]/g, '')));
  return /^[^\p{L}\u200F]*[\p{Script=Hebrew}\u200F]/u.test(lean.replace(ISOLATE, '')) ? lean : `\u200F${lean}`;
}
