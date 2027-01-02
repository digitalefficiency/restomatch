import type { Metadata } from 'next';
import { Mail } from 'lucide-react';
import { Card, LinkButton, SectionHeader } from '@/lib/components';
import { createPageSeed } from '@/lib/trpc/pageSeed';
import { getT } from '@/lib/i18n/server';
import { common } from '@/lib/i18n/messages/common';
import { automations } from '@/lib/i18n/messages/automations';
import { settingsViewer } from '../_lib/viewer';
import { NotificationsClient } from './notifications-client';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getT(common);
  return { title: `${t('pwa.notify.title')} — RestoMatch` };
}

/**
 * W3-03b · "התראות": this phone's push subscription and the per-event switches
 * for the caller's role (every role; the receiver sees field events only). The
 * data is the caller's own (push.* procedures scope to the session). Push
 * permission is asked only from the button. No ₪ on this page. AU-12: the three roles that
 * get the evening message also get a link to how it will look.
 */
export default async function NotificationsPage() {
  const [t, ta, viewer, { seed, Seeded }] = await Promise.all([getT(common), getT(automations), settingsViewer(), createPageSeed()]);
  await Promise.allSettled([seed.push.status()]);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <SectionHeader title={t('pwa.notify.title')} subtitle={t('pwa.notify.subtitle')} />
      <Seeded>
        <NotificationsClient>
          {viewer.seesRestaurant ? (
            <Card elevated>
              <h3 className="mb-1 text-heading-sm">{ta('preview.linkTitle')}</h3>
              <p className="mb-3 text-body text-muted">{ta('preview.linkHint')}</p>
              <LinkButton
                href="/dashboard/settings/notifications/digest-preview"
                variant="secondary"
                size="lg"
                icon={<Mail className="h-5 w-5" aria-hidden="true" />}
              >
                {ta('preview.link')}
              </LinkButton>
            </Card>
          ) : null}
        </NotificationsClient>
      </Seeded>
    </div>
  );
}
