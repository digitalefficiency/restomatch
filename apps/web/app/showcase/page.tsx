import type { Metadata } from 'next';
import Link from 'next/link';
import { LinkButton } from '@/lib/components/Button';
import { showcase } from '@/lib/i18n/messages/showcase';
import { getT } from '@/lib/i18n/server';
import { alternatesFor, metadataBase } from '../(marketing)/_components/seo';
import { primaryCtaHref } from '../(marketing)/_components/cta';

const CARDS = [
  { id: 'receiver', href: '/showcase/receiver' },
  { id: 'dashboard', href: '/showcase/dashboard' },
  { id: 'invoices', href: '/showcase/dashboard/invoices' },
  { id: 'approvals', href: '/showcase/approvals' },
] as const;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT(showcase);
  return {
    title: t('meta.title'),
    description: t('meta.description'),
    metadataBase,
    alternates: alternatesFor('/showcase', t.locale),
  };
}

/**
 * The demo's opening page: one plain card per screen, named exactly as in the demo's menu, and the
 * way to a check on the visitor's own invoices.
 */
export default async function ShowcaseIndex() {
  const t = await getT(showcase);

  return (
    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
      <h1 className="text-title-lg text-fg">{t('index.title')}</h1>
      <p className="mt-2 max-w-2xl text-body text-fg-secondary">{t('index.lead')}</p>

      <ul className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-2">
        {CARDS.map((card) => (
          <li key={card.id} className="flex">
            <Link
              href={card.href}
              data-testid={`demo-card-${card.id}`}
              className="group flex w-full flex-col rounded-card border border-line-rule bg-surface p-5 shadow-e1 transition-colors duration-micro ease-standard hover:border-line-strong sm:p-6"
            >
              <h2 className="text-title-md text-fg">{t(`layout.nav.${card.id}`)}</h2>
              <p className="mt-1.5 flex-1 text-body text-fg-secondary">{t(`index.cards.${card.id}`)}</p>
              <span className="mt-4 text-body-sm font-medium text-primary underline-offset-2 group-hover:underline">
                {t('index.open')}
              </span>
            </Link>
          </li>
        ))}
      </ul>

      <section
        aria-labelledby="demo-cta-title"
        className="mt-10 flex flex-col gap-5 rounded-card border border-line-rule bg-surface p-5 shadow-e1 sm:flex-row sm:items-center sm:justify-between sm:p-6"
      >
        <div>
          <h2 id="demo-cta-title" className="text-title-md text-fg">
            {t('index.ctaTitle')}
          </h2>
          <p className="mt-1 max-w-xl text-body text-fg-secondary">{t('index.ctaBody')}</p>
        </div>
        <LinkButton href={primaryCtaHref()} size="lg" className="shrink-0" data-testid="demo-index-cta">
          {t('index.ctaButton')}
        </LinkButton>
      </section>
    </main>
  );
}
