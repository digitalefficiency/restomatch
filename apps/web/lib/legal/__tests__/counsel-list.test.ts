import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { contactChannels, operatorText, PUBLIC_FACTS } from '@/lib/contact';
import { legalEn } from '@/lib/i18n/messages/marketing/legal.en';
import { legalHe } from '@/lib/i18n/messages/marketing/legal.he';

/**
 * UNSLOP-10 · the review tag left the legal pages (31.12.2026), so the duty it
 * carried lives in one list: every sentence that had a tag stands, word for word
 * and in the page's order, in docs/legal/SITE-PAGES-REVIEW.he.md. A clause that is
 * added or reworded without telling counsel fails here.
 */
const PAGES = ['privacy', 'terms', 'cookies'] as const;
const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), 'utf8');
const LIST = read('../../docs/legal/SITE-PAGES-REVIEW.he.md');

/** A sentence as the page shows it ('legal.privacy.s1.c1' → text with the operator and the privacy e-mail). */
function say(locale: 'he' | 'en', key: string): string {
  const node = key
    .split('.')
    .slice(1)
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], locale === 'he' ? legalHe : legalEn);
  const vars: Record<string, string> = {
    operator: operatorText(locale, () => '') ?? '',
    email: PUBLIC_FACTS.company.privacyContact ?? contactChannels({}).email?.address ?? '',
  };
  return String(node).replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? `{${name}}`);
}

/** The page's own order: the intro, then every clause under its section's number ("3.2 <section title>"). */
function clausesOf(page: (typeof PAGES)[number]): string[][] {
  const src = read(`app/(marketing)/${page}/page.tsx`);
  const rows = [['פתיח', say('he', `legal.${page}.intro`), say('en', `legal.${page}.intro`)]];
  let section: { number: string; title: string } | null = null;
  let n = 0;
  for (const m of src.matchAll(/<LegalSection\b[^>]*\bheading=\{t\('([^']+)'\)\}|<LegalClause>\{t\('([^']+)'/g)) {
    if (m[1]) {
      const [, number, title] = /^(\d+)\. (.+)$/.exec(say('he', m[1]))!;
      section = { number: number!, title: title! };
      n = 0;
      continue;
    }
    n += 1;
    const place = section ? `${section.number}.${n} ${section.title}` : 'לפני סעיף 1';
    rows.push([place, say('he', m[2]!), say('en', m[2]!)]);
  }
  // No clause may slip past the pattern above (inline text, a variable, another prop).
  expect(rows.length - 1, page).toBe(src.match(/<LegalClause\b/g)?.length ?? 0);
  return rows;
}

/** The list's table for one page: place, Hebrew, English (the last column is counsel's note). */
function listedFor(page: string): string[][] {
  const from = LIST.indexOf(`(\`/${page}\`)`);
  expect(from, `no table for /${page}`).toBeGreaterThan(-1);
  const next = LIST.indexOf('\n### ', from);
  return LIST.slice(from, next === -1 ? undefined : next)
    .split('\n')
    .filter((line) => line.startsWith('| '))
    .slice(1) // the header row; the rule under it starts with "|-"
    .map((line) => line.split('|').slice(1, 4).map((cell) => cell.trim()));
}

describe('counsel’s list of the legal pages', () => {
  it.each(PAGES)('/%s: every clause is listed, word for word and in order', (page) => {
    expect(listedFor(page)).toEqual(clausesOf(page));
  });

  it('the pages carry one warning, in the approved words, and no review tag', () => {
    expect(legalHe.shell.draftNotice).toBe('זו טיוטה שעוד לא נבדקה משפטית. אין להסתמך עליה.');
    expect(JSON.stringify([legalHe, legalEn])).not.toMatch(/לאימות|\[pending/);
    expect(LIST).toContain(legalHe.shell.draftNotice);
  });
});
