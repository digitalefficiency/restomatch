import { marketing } from '@/lib/i18n/messages/marketing';
import { getT } from '@/lib/i18n/server';
import { LegalLinks } from '@/lib/legal/LegalLinks';

/**
 * Shared chrome for the legal pages (privacy / terms / cookies). While a document
 * is a draft, ONE box above its title says so (UNSLOP-10, 31.12.2026; it replaces
 * the review tag that stood after every clause since 07.11.2026). The clauses
 * counsel has to check are listed, word for word, in
 * `docs/legal/SITE-PAGES-REVIEW.he.md`. Copy lives in `marketing.legal.*`; layout
 * uses logical (start/end) utilities so it works in RTL Hebrew and LTR English.
 *
 * IMPORTANT (engineering note, not legal advice): the page bodies contain NO
 * invented statutory citations, deadlines, or guarantees — only structure and
 * neutral descriptions, for a lawyer to verify or replace.
 */
export type LegalDocStatus = 'draft' | 'approved';

export async function LegalShell({
  title,
  intro,
  lastUpdated,
  status = 'draft',
  children,
}: {
  title: string;
  intro?: string;
  /** Pre-formatted date (use `formatDate(value, locale)`); omit while unset. */
  lastUpdated?: string;
  /**
   * Counsel sign-off (G-11; H-02 flips it). While `draft` (the default) the page
   * opens with the draft box; `approved` drops it.
   */
  status?: LegalDocStatus;
  children: React.ReactNode;
}) {
  const t = await getT(marketing);
  return (
    <div className="mx-auto max-w-3xl px-6 py-16" data-legal-status={status}>
      {status === 'draft' ? (
        <p
          role="note"
          className="mb-8 rounded-xl border border-line bg-surface-2 px-4 py-3 font-medium text-ink"
        >
          {t('legal.shell.draftNotice')}
        </p>
      ) : null}

      <h1 className="text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">{title}</h1>
      {intro ? <p className="mt-4 text-lg leading-relaxed text-muted">{intro}</p> : null}
      {t.locale === 'en' ? (
        <p className="mt-3 text-sm text-muted">{t('legal.shell.prevailingVersion')}</p>
      ) : null}
      {lastUpdated ? (
        <p className="num mt-3 text-xs text-muted">{t('legal.shell.lastUpdated', { date: lastUpdated })}</p>
      ) : null}

      <div className="legal-body mt-10 space-y-8 text-[15px] leading-relaxed text-muted">
        {children}
      </div>

      <nav
        aria-labelledby="legal-related"
        className="mt-12 flex flex-wrap items-center gap-x-1 border-t border-line pt-6 text-sm text-muted"
      >
        <span id="legal-related">{t('legal.shell.related')}</span>
        <LegalLinks locale={t.locale} variant="inline-row" align="start" />
      </nav>
    </div>
  );
}

/**
 * A substantive legal clause: a sentence counsel has to check. It reads like any
 * paragraph; what the component marks is a duty. Every clause stands word for word
 * in `docs/legal/SITE-PAGES-REVIEW.he.md`, and `lib/legal/__tests__/counsel-list.test.ts`
 * fails when the two differ. Text outside a clause (tables, pointers to another page)
 * is not in that list and never had a tag, so a new sentence belongs in a clause.
 */
export function LegalClause({ children }: { children: React.ReactNode }) {
  return <p>{children}</p>;
}

/** A titled legal section. With an `id` it is a link's target, so it stops clear of the sticky header. */
export function LegalSection({
  id,
  heading,
  children,
}: {
  id?: string;
  heading: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="scroll-mt-24 space-y-3">
      <h2 className="text-xl font-bold text-ink">{heading}</h2>
      {children}
    </section>
  );
}
