import type { Metadata } from 'next';
import Link from 'next/link';
import { getT } from '@/lib/i18n/server';
import { marketing } from '@/lib/i18n/messages/marketing';
import { primaryCtaHref } from '../_components/cta';
import { alternatesFor, metadataBase, socialFor } from '../_components/seo';
import { AboutHashForward } from './AboutHashForward';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT(marketing);
  return {
    title: t('about.metaTitle'),
    description: t('about.metaDescription'),
    metadataBase,
    alternates: alternatesFor('/about', t.locale),
    ...socialFor(t.locale, { title: t('about.metaTitle'), description: t('about.metaDescription'), path: '/about' }),
  };
}

export default async function AboutPage() {
  const t = await getT(marketing);

  // W3-06b: About is the story; the product detail (problem in ₪,
  // features, calculator, trust) moved to /product, unchanged in substance.
  return (
    <>
      <AboutHashForward />
      <div className="mx-auto max-w-3xl px-4 pt-16 sm:px-6 sm:pt-20">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-ink sm:text-4xl">
            {t('about.title')}
          </h1>
          <p className="mt-5 text-lg leading-relaxed text-muted">{t('about.p1')}</p>
          <p className="mt-4 text-lg leading-relaxed text-muted">{t('about.p2')}</p>
          <p className="mt-4 text-lg leading-relaxed text-muted">{t('about.p3')}</p>
        </div>
      </div>

      <div className="mx-auto max-w-3xl px-4 pb-16 sm:px-6 sm:pb-20">
        <div className="mt-14 rounded-3xl border border-line bg-surface p-8 text-center shadow-card">
          <h2 className="text-xl font-bold tracking-tight text-ink">{t('about.ctaTitle')}</h2>
          <p className="mt-2 text-sm text-muted">{t('about.ctaBody')}</p>
          <div className="mt-5 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link
              href={primaryCtaHref()}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-6 py-3 text-sm font-semibold text-on-primary transition hover:brightness-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
            >
              {t('about.cta')}
            </Link>
            <Link href="/showcase" className="text-sm font-medium text-primary hover:underline">
              {t('about.demo')}
            </Link>
          </div>
        </div>
      </div>
    </>
  );
}
