'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronRight } from 'lucide-react';
import { useT } from '@/lib/i18n/client';
import { nav } from '@/lib/i18n/messages/nav';
import { navShell } from '@/lib/i18n/messages/nav/shell';
import { useNavViewer } from '@/lib/nav/NavProvider';
import { trailFor, useTellTrail, type TrailStep, type TrailWords } from '@/lib/nav/trail';

/**
 * Where the page stands, drawn by the page above its title. There is one trail: at a desk it is the top bar's
 * (`TopCrumbs`), and this only hands it the page's own words; on a phone, where the top bar has no room for it, this
 * is one link back to the parent. So the title starts at the same place as on a page with no parent.
 */
export function Breadcrumbs(words: TrailWords) {
  useTellTrail(words);
  const viewer = useNavViewer();
  const pathname = usePathname() ?? '';
  return <UpLink step={viewer ? trailFor(pathname, viewer, words).at(-2) : undefined} />;
}

/**
 * The link back. Its text starts where the title of other pages does (the 44 px target reaches into the margin above),
 * and the element after it takes no margin of its own, also where it stands in a `space-y-*` list. A person who may
 * not open the parent gets its name without a link.
 */
export function UpLink({ step }: { step: TrailStep | undefined }) {
  const t = useT(nav) as unknown as (key: string) => string;
  const ts = useT(navShell);
  if (!step) return null;
  const place = '-mt-3 mb-1 w-fit max-w-full text-sm text-muted print:hidden lg:hidden [&+*]:!mt-0';
  const line = 'flex min-h-11 items-center gap-1';
  const words = (
    <span dir={step.name ? 'auto' : undefined} className="truncate">
      {step.name ?? t(`links.${step.key}`)}
    </span>
  );
  return step.href ? (
    <nav aria-label={ts('crumbs')} className={place}>
      <Link href={step.href} data-testid="page-up-link" className={`${line} min-w-11 rounded hover:text-ink`}>
        <ChevronRight className="h-4 w-4 shrink-0 ltr:rotate-180" aria-hidden="true" />
        {words}
      </Link>
    </nav>
  ) : (
    <p data-testid="page-up-link" className={`${place} ${line}`}>
      {words}
    </p>
  );
}
