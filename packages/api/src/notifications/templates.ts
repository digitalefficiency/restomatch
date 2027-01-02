/**
 * RestoMatch transactional email templates — Hebrew RTL, inline-styled HTML.
 *
 * Every customer-facing email renders through `renderEmail()` so the brand
 * frame (header, footer, button, ₪ styling) is defined ONCE. Each kind exports
 * a builder that returns `{ subject, html, text }`:
 *
 *   • magicLinkEmail        — passwordless login link
 *   • supplierDelayEmail    — a placed PO is past its expected delivery
 *   • orderNotPlacedEmail   — today is an order-day but no PO was SENT (an unsent draft is linked)
 *   • approvalNeededEmail    — a discrepancy needs a manager decision
 *   • weeklyLeakReportEmail — the Sunday "found in discrepancies / still open" digest
 *   • endOfDayReportEmail   — the evening open-credits digest
 *   • invoiceOcrFailedEmail — an uploaded invoice could not be read (no ₪, G-06)
 *   • taskNoticeEmail       — a generic act-now notice (₪ only when the caller passes it)
 *
 * Copy: every subject/body string lives in `./copy/{he,en}.ts` (EMAIL_COPY, W2-13),
 * filled by `fill()` (plurals with the Hebrew dual; values isolated with FSI…PDI in
 * text and <bdi> in HTML). This file only lays out markup.
 *
 * Design notes:
 *   - Inline styles + table layout: Gmail/Outlook strip <style> and flexbox.
 *   - dir="rtl" + text-align:right throughout (Hebrew-first product).
 *   - Colours are ui-tokens roles (DS3 SPEC §2): one green action, every ₪ figure in ink.
 *     Green is only for money that came back (`ilsSpan(…, 'returned')`).
 *   - No external assets — everything self-contained for deliverability.
 */

import { status, surfaces, text as ink } from '@restomatch/ui-tokens';
import { EMAIL_COPY, escapeHtml, fill, type CopyVars, type EmailCopy } from './copy';
import type { NamedGap } from '../approvals/gapNames';

/** Email language. Hebrew (RTL) is the default; English renders LTR. */
export type EmailLocale = 'he' | 'en';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/** ui-tokens roles only (AA by construction; ui-tokens contrast tests). */
export const EMAIL_COLORS = {
  bg: surfaces.canvas,
  card: surfaces.surface,
  line: surfaces.line,
  ink: ink.ink,
  muted: ink.muted,
  action: status.primary.bgBold, // the one button, and links
  onAction: status.primary.onBold,
  returned: status.gold.text, // T3: money that came back
} as const;
const COLORS = EMAIL_COLORS;

const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Rubik,Arial,sans-serif";
/** Tabular figures in the body font: ₪ columns align without a mono face (DoD-4). */
const NUMS = 'font-variant-numeric:tabular-nums';

export interface EmailLayout {
  /** Pre-header / preview text shown in the inbox list (kept out of the body). */
  preview: string;
  /** Big headline at the top of the card. */
  heading: string;
  /** Inner HTML for the body (already escaped/trusted markup from a builder). */
  bodyHtml: string;
  /** Optional call-to-action button. */
  cta?: { label: string; url: string };
  /**
   * Marketing-only one-click opt-out (E.7 — Communications Law §30A). When set,
   * the footer renders an unsubscribe line. TRANSACTIONAL emails (magic-link,
   * supplier-delay, approval, reports) MUST NOT pass this — they are operational
   * and exempt from the marketing opt-out requirement.
   */
  unsubscribeUrl?: string;
  /** Language/direction of the frame (default Hebrew RTL). */
  locale?: EmailLocale;
  /** The sign-in code mail also goes out in the receiver languages: its own lang and direction. */
  lang?: { code: string; dir: 'rtl' | 'ltr' };
  /** The mail's own footer line instead of the shared one; false = the body already says it. */
  footer?: string | false;
}

/** Brand frame shared by every email. Builders supply only the inner body. */
export function renderEmail(layout: EmailLayout): string {
  const en = layout.locale === 'en';
  const dir = layout.lang?.dir ?? (en ? 'ltr' : 'rtl');
  const align = dir === 'ltr' ? 'left' : 'right';
  const copy = EMAIL_COPY[en ? 'en' : 'he'];
  const cta = layout.cta
    ? `<tr><td style="padding:8px 0 4px">
         <a href="${escapeHtml(layout.cta.url)}"
            style="display:inline-block;background:${COLORS.action};color:${COLORS.onAction};
                   text-decoration:none;font-weight:600;font-size:16px;line-height:20px;
                   padding:12px 20px;border-radius:8px;font-family:${FONT}">
           ${escapeHtml(layout.cta.label)}
         </a></td></tr>`
    : '';

  return `<!doctype html>
<html lang="${escapeHtml(layout.lang?.code ?? (en ? 'en' : 'he'))}" dir="${dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"></head>
<body style="margin:0;padding:0;background:${COLORS.bg};font-family:${FONT}">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(layout.preview)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${COLORS.bg};padding:28px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" dir="${dir}"
             style="max-width:560px;background:${COLORS.card};border-radius:12px;overflow:hidden;
                    border:1px solid ${COLORS.line}">
        <tr><td style="padding:22px 28px 0">
          <span style="font-size:18px;font-weight:600;color:${COLORS.ink}">RestoMatch</span>
        </td></tr>
        <tr><td style="padding:20px 28px 0">
          <h1 style="margin:0 0 4px;font-size:21px;font-weight:600;line-height:1.35;color:${COLORS.ink};text-align:${align}">
            ${escapeHtml(layout.heading)}
          </h1>
        </td></tr>
        <tr><td style="padding:14px 28px 4px;color:${COLORS.ink};font-size:15px;line-height:1.7;text-align:${align}">
          ${layout.bodyHtml}
        </td></tr>
        ${cta ? `<tr><td style="padding:8px 28px 4px" align="${align}"><table role="presentation"><tr><td>${cta}</td></tr></table></td></tr>` : ''}
        ${
          layout.footer === false
            ? '<tr><td style="height:24px;line-height:24px;font-size:0">&nbsp;</td></tr>'
            : `<tr><td style="padding:22px 28px 24px">
          <div style="border-top:1px solid ${COLORS.line};margin-top:8px;padding-top:14px;
                      color:${COLORS.muted};font-size:12px;line-height:1.6;text-align:${align}">
            ${escapeHtml(layout.footer ?? copy.frame.footer)}
            ${
              layout.unsubscribeUrl
                ? `<br><a href="${escapeHtml(layout.unsubscribeUrl)}"
                       style="color:${COLORS.muted};text-decoration:underline">
                     ${escapeHtml(copy.frame.unsubscribe)}
                   </a>`
                : ''
            }
          </div>
        </td></tr>`
        }
      </table>
    </td></tr>
  </table>
</body></html>`;
}

/** A ₪ figure: aligned, in ink. `returned` (green) is only for money that came back. */
export function ilsSpan(text: string, tone: 'ink' | 'returned' = 'ink'): string {
  const color = tone === 'returned' ? COLORS.returned : COLORS.ink;
  return `<span style="${NUMS};font-weight:700;color:${color}"><bdi>${escapeHtml(text)}</bdi></span>`;
}

/** A text link inside a mail body, in the product's action colour. */
export function emailLink(url: string, label: string): string {
  return `<a href="${escapeHtml(url)}" style="color:${COLORS.action};font-weight:600">${escapeHtml(label)}</a>`;
}

/** A sign-in or join code, large, always left to right. */
export function emailCodeHtml(code: string): string {
  return `<p dir="ltr" style="margin:8px 0 12px;font-size:28px;line-height:1.35;font-weight:600;letter-spacing:6px">${escapeHtml(code)}</p>`;
}

/** The quiet note under the body text. */
export function emailNoteHtml(text: string): string {
  return `${NOTE}${escapeHtml(text)}</p>`;
}

/* ─────────────────────────── copy helpers ───────────────────────── */

function copyOf(locale: EmailLocale | undefined): EmailCopy {
  return EMAIL_COPY[locale === 'en' ? 'en' : 'he'] as EmailCopy;
}
function loc(locale: EmailLocale | undefined): EmailLocale {
  return locale === 'en' ? 'en' : 'he';
}
/** Plain text (subjects, previews, text bodies): values isolated with FSI…PDI where needed. */
function txt(locale: EmailLocale, template: string, vars: CopyVars = {}, raw?: readonly string[]): string {
  return fill(template, vars, { locale, raw });
}
/** Escaped HTML: values in <bdi> where needed, `strong` vars bold, `trusted` vars spliced as markup. */
function htm(
  locale: EmailLocale,
  template: string,
  vars: CopyVars = {},
  strong?: readonly string[],
  trusted?: readonly string[],
): string {
  return fill(template, vars, { locale, html: true, strong, trustedHtml: trusted });
}
const P = '<p style="margin:0 0 10px">';
const NOTE = `<p style="margin:0;color:${COLORS.muted};font-size:13px">`;
const lines = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join('\n');


/* ─────────────────────────── magic link ─────────────────────────── */

export function magicLinkEmail(args: { url: string; locale?: EmailLocale }): RenderedEmail {
  const l = loc(args.locale);
  const c = copyOf(l).magicLink;
  return {
    subject: c.subject,
    html: renderEmail({
      locale: l,
      preview: c.preview,
      heading: c.heading,
      bodyHtml: `${P}${htm(l, c.body)}</p>${NOTE}${htm(l, c.note)}</p>`,
      cta: { label: c.cta, url: args.url },
    }),
    text: lines(c.heading, '', c.textIntro, args.url, '', c.ignore),
  };
}

/* ─────────────────────────── password reset ─────────────────────── */

export function passwordResetEmail(args: { url: string; locale?: EmailLocale }): RenderedEmail {
  const l = loc(args.locale);
  const c = copyOf(l).passwordReset;
  return {
    subject: c.subject,
    html: renderEmail({
      locale: l,
      preview: c.preview,
      heading: c.heading,
      bodyHtml: `${P}${htm(l, c.body)}</p>${NOTE}${htm(l, c.note)}</p>`,
      cta: { label: c.cta, url: args.url },
    }),
    text: lines(c.heading, '', c.textIntro, args.url, '', c.ignore),
  };
}

/* ─────────────────────────── team invite ────────────────────────── */

export function inviteEmail(args: {
  url: string;
  restaurantName: string;
  roleLabel: string;
  inviterName?: string | null;
  /** Invitee's language (chosen by the inviter). Default Hebrew. */
  locale?: EmailLocale;
}): RenderedEmail {
  const l = loc(args.locale);
  const c = copyOf(l).invite;
  const vars = { restaurant: args.restaurantName, role: args.roleLabel, inviter: args.inviterName ?? '' };
  const by = Boolean(args.inviterName);
  return {
    subject: txt(l, c.subject, vars),
    html: renderEmail({
      locale: l,
      // renderEmail escapes the preview itself: pass plain text (no double escape).
      preview: txt(l, by ? c.previewBy : c.preview, vars),
      heading: c.heading,
      bodyHtml: `<p style="margin:0 0 8px">${htm(l, by ? c.bodyBy : c.body, vars, ['restaurant', 'role'])}</p>${NOTE}${htm(l, c.note)}</p>`,
      cta: { label: c.cta, url: args.url },
    }),
    text: lines(txt(l, c.text, vars), '', c.textIntro, args.url),
  };
}

/* ─────────────────────── supplier delivery delay ─────────────────── */

export function supplierDelayEmail(args: {
  supplierName: string;
  expectedAtLabel: string; // already formatted IL date/time
  daysLate: number;
  lineCount: number;
  poUrl?: string;
  /**
   * AU-04 A6 (manager): pre-addressed wa.me / mailto drafts to the supplier. Each is
   * `null` when that contact is missing; both null → the "no contact details" hint.
   * Nothing is ever sent to the supplier by the server.
   */
  chase?: { whatsapp: string | null; mailto: string | null };
  /** AU-04 A6 (receiver, day 1): the "manager is on it" wording, no supplier link. */
  forReceiver?: boolean;
  /** Our message with the order never left, so the supplier may not know of it (manager only, without `chase`). */
  neverLeft?: boolean;
  locale?: EmailLocale;
}): RenderedEmail {
  const l = loc(args.locale);
  const c = copyOf(l).supplierDelay;
  const late = args.daysLate >= 1 ? txt(l, c.late, { days: args.daysLate }) : c.notOnTime;
  const vars = { supplier: args.supplierName, late, date: args.expectedAtLabel, lines: args.lineCount };
  const chase = args.forReceiver ? undefined : args.chase;
  const chaseLinks: Array<{ label: string; url: string }> = [];
  if (chase?.whatsapp) chaseLinks.push({ label: c.whatsapp, url: chase.whatsapp });
  if (chase?.mailto) chaseLinks.push({ label: c.emailLink, url: chase.mailto });
  const chaseHtml = !chase
    ? ''
    : chaseLinks.length > 0
      ? `<p style="margin:10px 0 0">${htm(l, c.sendToSupplier)} ${chaseLinks
          .map((k) => emailLink(k.url, `[${k.label}]`))
          .join(' ')}</p>`
      : `<p style="margin:10px 0 0">${htm(l, c.noContact)}</p>`;
  const chaseText = !chase
    ? null
    : chaseLinks.length > 0
      ? `${c.sendToSupplier}\n${chaseLinks.map((k) => `${k.label}: ${k.url}`).join('\n')}`
      : c.noContact;
  const html = renderEmail({
    locale: l,
    preview: txt(l, c.preview, vars),
    heading: txt(l, c.heading, vars),
    bodyHtml: `
      ${P}<strong>${htm(l, c.callout, vars)}</strong><br>
         ${htm(l, c.expected, vars, ['date'])}</p>
      <p style="margin:0">${htm(l, args.forReceiver ? c.receiverBody : args.neverLeft ? c.neverLeftBody : c.body, vars)}</p>${chaseHtml}`,
    cta: args.poUrl ? { label: c.cta, url: args.poUrl } : undefined,
  });
  const text = lines(
    txt(l, c.subject, vars),
    '',
    txt(l, c.text, vars),
    args.forReceiver && txt(l, c.receiverBody),
    args.neverLeft && txt(l, c.neverLeftBody),
    chaseText && `\n${chaseText}`,
    args.poUrl && `\n${c.cta}: ${args.poUrl}`,
  );
  return { subject: txt(l, c.subject, vars), html, text };
}

/* ─────────────────────── order not placed (cadence) ─────────────── */

export function orderNotPlacedEmail(args: {
  supplierName: string;
  orderDayLabel: string; // e.g. "יום ראשון"
  cutoffLabel?: string; // e.g. "12:00"
  ordersUrl?: string;
  /**
   * AU-04 A5: the supplier's newest unsent draft. When set, the mail says a draft is
   * not an order and links that draft (`ordersUrl` is ignored).
   */
  draftUrl?: string;
  locale?: EmailLocale;
}): RenderedEmail {
  const l = loc(args.locale);
  const c = copyOf(l).orderNotPlaced;
  const vars = { supplier: args.supplierName, day: args.orderDayLabel, cutoff: args.cutoffLabel ?? '' };
  const draft = Boolean(args.draftUrl);
  const k = draft
    ? { subject: c.draftSubject, preview: c.draftPreview, heading: c.draftHeading, callout: c.draftCallout, body: c.draftBody, cta: c.draftCta }
    : { subject: c.subject, preview: c.preview, heading: c.heading, callout: c.callout, body: c.body, cta: c.cta };
  const url = draft ? args.draftUrl : args.ordersUrl;
  const html = renderEmail({
    locale: l,
    preview: txt(l, k.preview, vars),
    heading: txt(l, k.heading, vars),
    bodyHtml: `
      ${P}${htm(l, k.callout, vars, ['day', 'supplier'])}${args.cutoffLabel ? `<br>${htm(l, c.cutoff, vars, ['cutoff'])}` : ''}</p>
      <p style="margin:0">${htm(l, k.body)}</p>`,
    cta: url ? { label: k.cta, url } : undefined,
  });
  const text = lines(
    txt(l, k.heading, vars),
    '',
    txt(l, k.callout, vars) + (args.cutoffLabel ? ` ${txt(l, c.cutoff, vars)}.` : ''),
    url && `\n${k.cta}: ${url}`,
  );
  return { subject: txt(l, k.subject, vars), html, text };
}

/* ─────────────────────── approval needed ─────────────────────────── */

/**
 * The approval decision vocabulary (W1-07), named by what happens to the money.
 * ONE map for the queue buttons (apps/web approvals i18n + vocab.ts — a web unit
 * test locks them equal to this), the activity titles the approvals router
 * writes and the approval e-mail below. The procedure each verb calls is fixed:
 *
 *   approve()  → resolution 'accepted' → the ₪ is claimed from the supplier;
 *   reject()   → resolution 'rejected' → waived, the invoice is paid as billed;
 *   escalate() → resolution 'escalated', routed to the owner.
 *
 * Never swap a label onto the other procedure (functional-flows-08): "אשר" used
 * to mean "claim" and every AP tool reads it as "pay".
 *
 * The strings live in EMAIL_COPY.{he,en}.decision (W2-13); this keeps the old shape.
 * The three masculine-singular verbs are W2-04's work item (pinned by its test).
 */
export const DECISION_COPY = {
  he: EMAIL_COPY.he.decision,
  en: EMAIL_COPY.en.decision,
} as const satisfies Record<EmailLocale, Record<string, string>>;

/** How many gaps the approval mail names; the rest it counts. */
const NAMED_GAPS = 3;

export function approvalNeededEmail(args: {
  supplierName: string;
  discrepancyCount: number;
  /** The gaps the reader may see, by name, in the order of their queue (`openGapsByName`): the first ones are named. */
  gaps?: ReadonlyArray<Pick<NamedGap, 'type' | 'item' | 'itemEn'>>;
  /** Formatted ₪ by the hero's leak rule; null for a review-only match (no ₪ named). */
  atRiskIls: string | null;
  /** Formatted ₪ the owner can request back (W2-04: Σ claimableLines). Replaces the at-risk line. */
  claimableIls?: string | null;
  approvalsUrl?: string;
  /** Deep link to this invoice's decision (W2-04). Preferred over `approvalsUrl` for the CTA. */
  invoiceUrl?: string;
  /** No ₪ yet: the invoice waits for its order link (W2-04, Train C B1) — its own wording. */
  pendingLink?: boolean;
  locale?: EmailLocale;
}): RenderedEmail {
  const l = loc(args.locale);
  const c = copyOf(l).approvalNeeded;
  const d = DECISION_COPY[l];
  const amount = args.claimableIls ?? args.atRiskIls ?? null;
  const vars = {
    supplier: args.supplierName,
    count: args.discrepancyCount,
    amount: amount ?? '',
    approve: d.approve.replace(/\s*·?\s*\{amount\}\s*/, ' ').trim(), // W2-04: 'בקשת זיכוי · {amount}' → 'בקשת זיכוי'
    reject: d.reject,
  };
  const pending = !amount && args.pendingLink === true;
  const subject = txt(l, amount ? c.subject : pending ? c.pendingSubject : c.reviewSubject, vars);
  const found = amount ? c.found : pending ? c.pendingFound : c.reviewFound;
  const amountLine = amount ? (args.claimableIls ? c.claimable : c.atRisk) : null;
  // Which item and why, in the queue's words (UI-14). An invoice that only waits for its order: `found` says so already.
  const gaps = pending && args.gaps?.length === 1 && args.gaps[0]!.type === 'UNORDERED_ARRIVAL' ? [] : (args.gaps ?? []);
  const named = gaps.slice(0, NAMED_GAPS).map((g): { line: string; vars: CopyVars } => {
    const item = (l === 'en' && g.itemEn) || g.item;
    return item ? { line: c.gap, vars: { item, kind: c.kinds[g.type] } } : { line: c.kinds[g.type], vars: {} };
  });
  const left = named.length ? args.discrepancyCount - named.length : 0;
  const more = left > 0 && txt(l, c.more, { count: left });
  const row = (body: string) => `<li style="margin:0;padding:8px 0;border-top:1px solid ${COLORS.line}">${body}</li>`;
  const list = named.length
    ? `<ul style="list-style:none;margin:0 0 10px;padding:0;border-bottom:1px solid ${COLORS.line}">${named
        .map((g) => row(htm(l, g.line, g.vars, ['item'])))
        .join('')}${more ? row(escapeHtml(more)) : ''}</ul>`
    : '';
  const html = renderEmail({
    locale: l,
    // In the inbox, under a subject that counts the gaps: what can be claimed in all, then the gaps themselves.
    preview: named.length
      ? [amountLine && txt(l, amountLine, vars), ...named.map((g) => txt(l, g.line, g.vars)), more].filter(Boolean).join(' · ')
      : txt(l, amount ? c.preview : pending ? c.pendingPreview : c.reviewPreview, vars),
    heading: c.heading,
    bodyHtml: `
      ${P}${htm(l, found, vars, ['supplier'])}</p>${list}
      ${amountLine ? `${P}${htm(l, amountLine, { amount: ilsSpan(amount!) }, [], ['amount'])}</p>` : ''}
      <p style="margin:0">${htm(l, c.choices, vars, ['approve', 'reject'])}</p>`,
    cta: args.invoiceUrl
      ? { label: c.ctaInvoice, url: args.invoiceUrl }
      : args.approvalsUrl
        ? { label: c.cta, url: args.approvalsUrl }
        : undefined,
  });
  const link = args.invoiceUrl ?? args.approvalsUrl;
  const text = lines(
    subject,
    '',
    txt(l, found, vars),
    ...named.map((g) => `• ${txt(l, g.line, g.vars)}`),
    more,
    amountLine && txt(l, amountLine, vars),
    txt(l, c.choices, vars),
    link && `\n${args.invoiceUrl ? c.ctaInvoice : c.cta}: ${link}`,
  );
  return { subject, html, text };
}

/* ─────────────────────── weekly digest ──────────────────────────── */

export function weeklyLeakReportEmail(args: {
  weekLabel: string; // e.g. "13–19 ביוני"
  savedIls: string; // formatted ₪ found in discrepancies this week
  leakedIls: string; // formatted ₪ still open (not decided)
  topSupplier?: string;
  dashboardUrl?: string;
  locale?: EmailLocale;
}): RenderedEmail {
  const l = loc(args.locale);
  const c = copyOf(l).weekly;
  const vars = { week: args.weekLabel, found: args.savedIls, open: args.leakedIls, supplier: args.topSupplier ?? '' };
  const html = renderEmail({
    locale: l,
    preview: txt(l, c.preview, vars),
    heading: txt(l, c.heading, vars),
    bodyHtml: `
      ${P}${htm(l, c.found, { amount: ilsSpan(args.savedIls) }, [], ['amount'])}<br>
         ${htm(l, c.open, { amount: ilsSpan(args.leakedIls) }, [], ['amount'])}</p>
      ${args.topSupplier ? `<p style="margin:0">${htm(l, c.topSupplier, vars, ['supplier'])}</p>` : ''}`,
    cta: args.dashboardUrl ? { label: c.cta, url: args.dashboardUrl } : undefined,
  });
  const text = lines(
    txt(l, c.heading, vars),
    '',
    txt(l, c.found, { amount: args.savedIls }),
    txt(l, c.open, { amount: args.leakedIls }),
    args.topSupplier && txt(l, c.topSupplier, vars),
    args.dashboardUrl && `\n${c.cta}: ${args.dashboardUrl}`,
  );
  return { subject: txt(l, c.subject, vars), html, text };
}

/* ─────────────────────── end-of-day digest ──────────────────────── */

function statRow(label: string, valueHtml: string, locale: EmailLocale = 'he'): string {
  const start = locale === 'en' ? 'left' : 'right';
  const end = locale === 'en' ? 'right' : 'left';
  return `<tr>
    <td style="padding:8px 0;border-bottom:1px solid ${COLORS.line};color:${COLORS.muted};font-size:14px;text-align:${start}">${escapeHtml(label)}</td>
    <td style="padding:8px 0;border-bottom:1px solid ${COLORS.line};font-size:15px;text-align:${end};white-space:nowrap">${valueHtml}</td>
  </tr>`;
}

export function endOfDayReportEmail(args: {
  dateLabel: string; // e.g. "21.6.2026"
  openCreditsCount: number; // open/escalated discrepancies awaiting recovery
  /** Formatted ₪ owed back; null when there is no ₪ to name (never '(₪0)', W2-04 R4-2). */
  openCreditsIls: string | null;
  /** Discrepancies detected today; 0 → no caught-today row at all (never a ₪0 figure, Train C r6). */
  todayCaughtCount: number;
  todayCaughtIls: string; // formatted ₪ flagged today
  pendingApprovals?: number; // items waiting for a manager decision
  /** Invoices whose claimable rows still wait for an order link: a count, never ₪ (W2-04 R4-2). */
  pendingLinkCount?: number;
  topSupplier?: string; // supplier with the most open credits
  approvalsUrl?: string;
  locale?: EmailLocale;
}): RenderedEmail {
  const l = loc(args.locale);
  const c = copyOf(l).endOfDay;
  const nf = new Intl.NumberFormat(l === 'en' ? 'en-GB' : 'he-IL');
  const vars = {
    count: args.openCreditsCount,
    amount: args.openCreditsIls ?? '',
    caught: args.todayCaughtCount,
    date: args.dateLabel,
  };
  const pendingLink = args.pendingLinkCount ?? 0;
  const caught = args.todayCaughtCount > 0;
  // No ₪ open but rows still waiting for an order link: not a clean day (T4 neutral) —
  // no "nothing open" subject or line; the pending-link row says what waits.
  const waitingSubject = `${txt(l, c.heading, vars)} · ${c.pendingLinkLabel}: ${nf.format(pendingLink)}`;
  const subject =
    args.openCreditsIls != null
      ? txt(l, c.subject, vars)
      : pendingLink > 0
        ? waitingSubject
        : txt(l, c.subjectNoAmount, vars);
  const rows = [
    args.openCreditsIls != null
      ? statRow(c.openLabel, `${ilsSpan(args.openCreditsIls)} · ${nf.format(args.openCreditsCount)}`, l)
      : '',
    pendingLink > 0 ? statRow(c.pendingLinkLabel, `<strong>${nf.format(pendingLink)}</strong>`, l) : '',
    caught ? statRow(c.caughtLabel, `${ilsSpan(args.todayCaughtIls)} · ${nf.format(args.todayCaughtCount)}`, l) : '',
    args.pendingApprovals != null
      ? statRow(c.pendingLabel, `<strong>${nf.format(args.pendingApprovals)}</strong>`, l)
      : '',
    args.topSupplier ? statRow(c.topLabel, `<strong><bdi>${escapeHtml(args.topSupplier)}</bdi></strong>`, l) : '',
  ].join('');

  const html = renderEmail({
    locale: l,
    // The preview names today's catch only when there is one (never "0 found today").
    preview: args.openCreditsIls != null ? txt(l, caught ? c.preview : c.subject, vars) : subject,
    heading: txt(l, c.heading, vars),
    bodyHtml: `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0">${rows}</table>
      ${
        args.openCreditsCount > 0
          ? `<p style="margin:12px 0 0;color:${COLORS.muted};font-size:13px">${htm(l, c.openNote)}</p>`
          : pendingLink > 0
            ? ''
            : `<p style="margin:12px 0 0">${htm(l, c.clean)}</p>`
      }`,
    cta: args.approvalsUrl ? { label: c.cta, url: args.approvalsUrl } : undefined,
  });

  const text = lines(
    txt(l, c.heading, vars),
    '',
    args.openCreditsIls != null &&
      `${c.openLabel}: ${txt(l, '{amount}', { amount: args.openCreditsIls })} (${nf.format(args.openCreditsCount)})`,
    pendingLink > 0 && `${c.pendingLinkLabel}: ${nf.format(pendingLink)}`,
    caught && `${c.caughtLabel}: ${txt(l, '{amount}', { amount: args.todayCaughtIls })} (${nf.format(args.todayCaughtCount)})`,
    args.pendingApprovals != null && `${c.pendingLabel}: ${nf.format(args.pendingApprovals)}`,
    args.topSupplier && `${c.topLabel}: ${txt(l, '{s}', { s: args.topSupplier })}`,
    args.approvalsUrl && `\n${c.cta}: ${args.approvalsUrl}`,
  );
  return { subject, html, text };
}

/* ─────────────────────── invoice could not be read (G-06) ───────── */

/**
 * A terminal OCR failure (G-06). Two audiences: `uploader` (what failed + what to do next)
 * and `managers` (who uploaded + what failed). Carries no ₪ at all, so it is safe for every
 * role. The supplier is named only when `showSupplier` is not false.
 */
export function invoiceOcrFailedEmail(args: {
  audience?: 'uploader' | 'managers';
  supplierName?: string | null;
  fileName?: string | null;
  /** The uploader's display name (managers version). */
  uploaderName?: string | null;
  /** Short, human reason (already localised by the caller), e.g. "הצילום מטושטש". */
  reason?: string | null;
  /** Default true. Pass false for a recipient who may not see the supplier. */
  showSupplier?: boolean;
  url?: string;
  locale?: EmailLocale;
}): RenderedEmail {
  const l = loc(args.locale);
  const c = copyOf(l).invoiceOcrFailed;
  const supplier = args.showSupplier === false ? null : args.supplierName;
  const vars = {
    supplier: supplier ?? '',
    file: args.fileName ?? '',
    reason: args.reason ?? '',
    uploader: args.uploaderName || c.someone,
  };
  const subject = supplier ? txt(l, c.subjectSupplier, vars) : c.subject;
  const body =
    args.audience === 'managers'
      ? args.fileName
        ? c.managersFile
        : c.managers
      : args.fileName
        ? c.uploaderFile
        : c.uploader;
  const html = renderEmail({
    locale: l,
    preview: txt(l, body, vars),
    heading: c.heading,
    bodyHtml: `${P}${htm(l, body, vars, ['file', 'uploader'])}</p>${args.reason ? `${NOTE}${htm(l, c.reason, vars)}</p>` : ''}`,
    cta: args.url ? { label: c.cta, url: args.url } : undefined,
  });
  const text = lines(
    subject,
    '',
    txt(l, body, vars),
    args.reason && txt(l, c.reason, vars),
    args.url && `\n${c.cta}: ${args.url}`,
  );
  return { subject, html, text };
}

/* ─────────────────────── generic task notice (G-06) ─────────────── */

/**
 * A generic act-now notice: the caller supplies the (already localised) title and
 * body. `amountIls` renders only when passed, so callers omit it for roles without
 * `money.view` (receiver, chef).
 */
export function taskNoticeEmail(args: {
  title: string;
  body?: string | null;
  amountIls?: string | null;
  url?: string;
  locale?: EmailLocale;
}): RenderedEmail {
  const l = loc(args.locale);
  const c = copyOf(l).taskNotice;
  const html = renderEmail({
    locale: l,
    preview: args.body ?? args.title,
    heading: args.title,
    bodyHtml: [
      args.body ? `${P}${escapeHtml(args.body)}</p>` : '',
      args.amountIls ? `${P}${htm(l, c.amount, { amount: ilsSpan(args.amountIls) }, [], ['amount'])}</p>` : '',
    ].join(''),
    cta: args.url ? { label: c.cta, url: args.url } : undefined,
  });
  const text = lines(
    args.title,
    args.body && `\n${args.body}`,
    args.amountIls && txt(l, c.amount, { amount: args.amountIls }),
    args.url && `\n${c.cta}: ${args.url}`,
  );
  return { subject: args.title, html, text };
}
