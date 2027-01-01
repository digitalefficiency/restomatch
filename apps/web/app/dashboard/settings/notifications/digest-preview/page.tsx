import type { Metadata } from 'next';
import Link from 'next/link';
import type { UserRole } from '@restomatch/db';
import { Card, LinkButton, SectionHeader, cn } from '@/lib/components';
import { automations as ns } from '@/lib/i18n/messages/automations';
import { getLocale, getT } from '@/lib/i18n/server';
import { labelForRole } from '@/lib/roles';
import { createServerCaller } from '@/lib/trpc/server';
import { settingsViewer } from '../../_lib/viewer';

export const dynamic = 'force-dynamic';

const BASE = '/dashboard/settings/notifications/digest-preview';
const ROLES = ['owner', 'manager', 'bookkeeper'] as const;
type PreviewRole = (typeof ROLES)[number];
interface Choice {
  kind: 'evening' | 'weekly';
  role: PreviewRole;
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT(ns);
  return { title: `${t('preview.title')} — RestoMatch` };
}

/** What this role may look at: the owner every message, the others only the ones they receive. */
function choicesFor(role: PreviewRole): Choice[] {
  const evening = (role === 'owner' ? ROLES : [role]).map((r): Choice => ({ kind: 'evening', role: r }));
  return role === 'manager' ? evening : [...evening, { kind: 'weekly', role: 'bookkeeper' }];
}

/**
 * AU-12 · "כך ייראו ההודעות שלכם": the evening message and the bookkeeper's week, built from live
 * data by the same code the jobs send with (`digests.preview`). Reading it sends and records
 * nothing. The mail is shown in a sandboxed frame: no script and no navigation from inside it.
 */
export default async function DigestPreviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [viewer, t, locale, params] = await Promise.all([settingsViewer(), getT(ns), getLocale(), searchParams]);
  const own = ROLES.find((r) => r === (viewer.role as UserRole | null));
  // The route's roles already turn the others away (lib/nav/routes/settings.ts); so does the procedure.
  if (!own) return null;

  const choices = choicesFor(own);
  const open = choices.find((c) => c.kind === params.kind && (c.kind === 'weekly' || c.role === params.as)) ?? choices[0]!;
  const caller = await createServerCaller();
  const { message, enabled } = await caller.digests.preview({ kind: open.kind, asRole: open.role, locale: locale === 'en' ? 'en' : 'he' });
  const hrefOf = (c: Choice) => (c.kind === 'weekly' ? `${BASE}?kind=weekly` : `${BASE}?kind=evening&as=${c.role}`);
  const labelOf = (c: Choice) =>
    c.kind === 'weekly' ? t('preview.weekly') : own === 'owner' ? t('preview.evening', { role: labelForRole(c.role, locale) }) : t('preview.eveningOwn');

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <SectionHeader title={t('preview.title')} subtitle={t('preview.subtitle')} />

      {choices.length > 1 ? (
        <nav aria-label={t('preview.which')}>
          <ul className="flex flex-wrap gap-2">
            {choices.map((c) => (
              <li key={`${c.kind}-${c.role}`}>
                <Link
                  href={hrefOf(c)}
                  aria-current={c === open ? 'page' : undefined}
                  className={cn(
                    'inline-flex min-h-11 items-center rounded-control border px-4 text-body text-ink',
                    c === open ? 'border-primary bg-primary-subtle font-semibold' : 'border-line-strong bg-surface hover:bg-surface-2',
                  )}
                >
                  {labelOf(c)}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      <Card elevated>
        <p className="text-body-sm text-muted">{open.kind === 'weekly' ? t('preview.weeklyWhen') : t('preview.eveningWhen')}</p>
        {!enabled ? (
          <div role="status" className="mt-3">
            <h3 className="text-heading-sm text-ink">{t('preview.offTitle')}</h3>
            <p className="text-body text-muted">{t('preview.offBody')}</p>
          </div>
        ) : null}
        {message ? (
          <>
            <dl className="mt-3 flex flex-wrap gap-x-2 text-body">
              <dt className="text-muted">{t('preview.subject')}</dt>
              <dd className="font-medium text-ink" dir="auto" data-testid="digest-subject">
                {message.subject}
              </dd>
            </dl>
            <iframe
              title={t('preview.frame')}
              srcDoc={message.html}
              sandbox=""
              data-testid="digest-frame"
              className="mt-4 h-[560px] w-full rounded-card border border-line bg-surface"
            />
            <details className="mt-4">
              <summary className="flex min-h-11 cursor-pointer items-center text-body font-medium text-ink">{t('preview.text')}</summary>
              <pre className="whitespace-pre-wrap break-words font-sans text-body-sm text-ink" dir="auto" data-testid="digest-text">
                {message.text}
              </pre>
            </details>
          </>
        ) : enabled ? (
          <div role="status" className="mt-3" data-testid="digest-quiet">
            <h3 className="text-heading-sm text-ink">{t('preview.quietTitle')}</h3>
            <p className="text-body text-muted">{t('preview.quietBody')}</p>
          </div>
        ) : null}
      </Card>

      <LinkButton href="/dashboard/settings/notifications" variant="secondary" size="lg" className="self-start">
        {t('preview.back')}
      </LinkButton>
    </div>
  );
}
