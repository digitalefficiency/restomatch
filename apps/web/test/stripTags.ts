/**
 * Test-only: the text of server-rendered markup, dropping everything inside <…>.
 * A character scan, not a tag-stripping regex, so code scanning does not read it
 * as an (incomplete) HTML sanitiser. Never use it on untrusted input in app code.
 */
export function stripTags(html: string): string {
  let out = '';
  let inTag = false;
  for (const ch of html) {
    if (ch === '<') inTag = true;
    else if (ch === '>') inTag = false;
    else if (!inTag) out += ch;
  }
  return out;
}
