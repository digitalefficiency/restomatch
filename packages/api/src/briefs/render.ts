import { emailLink, renderEmail } from '../notifications/templates';
import type { BriefLocale } from './types';

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** A titled group of lines under the main list (AU-12: what waited a day, the week's evening lines). */
export interface BriefHtmlSection {
  title: string;
  lines: BriefHtmlLine[];
}

export interface BriefHtmlLine {
  text: string;
  /** Optional per-line link (rendered as a small link after the text). */
  href?: string;
  linkLabel?: string;
}

/**
 * The brief body inside the shared brand frame (`renderEmail`, read-only import):
 * a lead line, then one row per item, then one CTA. Everything is escaped here.
 */
export function briefHtml(args: {
  locale: BriefLocale;
  preview: string;
  heading: string;
  lead?: string;
  lines: BriefHtmlLine[];
  sections?: readonly BriefHtmlSection[];
  extraHtml?: string;
  cta?: { label: string; url: string };
}): string {
  const align = args.locale === 'en' ? 'left' : 'right';
  const list = (items: readonly BriefHtmlLine[]) =>
    items.length === 0
      ? ''
      : `<ul style="margin:0;padding-inline-start:20px">${items
          .map(
            (l) =>
              `<li style="margin:4px 0;text-align:${align}">${esc(l.text)}${
                l.href ? ` · ${emailLink(l.href, l.linkLabel ?? '')}` : ''
              }</li>`,
          )
          .join('')}</ul>`;
  const sections = (args.sections ?? [])
    .map((s) => `<p style="margin:16px 0 4px;text-align:${align}"><strong>${esc(s.title)}</strong></p>${list(s.lines)}`)
    .join('');
  return renderEmail({
    locale: args.locale,
    preview: args.preview,
    heading: args.heading,
    bodyHtml: `${args.lead ? `<p style="margin:0 0 6px">${esc(args.lead)}</p>` : ''}${list(args.lines)}${sections}${args.extraHtml ?? ''}`,
    cta: args.cta,
  });
}

/** The plain-text twin of the list and its sections: one bullet per line, its link under it. */
export function briefText(heading: string, lines: readonly BriefHtmlLine[], sections: readonly BriefHtmlSection[] = []): string {
  const bullets = (items: readonly BriefHtmlLine[]) => items.map((l) => `• ${l.text}${l.href ? `\n  ${l.href}` : ''}`).join('\n');
  return [heading, ...(lines.length ? [bullets(lines)] : []), ...sections.map((s) => (s.lines.length ? `${s.title}\n${bullets(s.lines)}` : s.title))].join('\n\n');
}
