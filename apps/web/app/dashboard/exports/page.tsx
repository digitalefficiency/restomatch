import { SectionHeader } from '@/lib/components';
import { getT } from '@/lib/i18n/server';
import { accounting } from '@/lib/i18n/messages/accounting';
import { createServerCaller } from '@/lib/trpc/server';
import { opensOnLastMonth } from '../opening-month';
import { ExportsForm } from './form';
import { presetRange } from './range';

export default async function ExportsPage() {
  // The form is client-side (downloads need user-initiated requests). Role
  // visibility (owner / bookkeeper) is enforced by middleware + the procedures.
  const t = await getT(accounting);
  const now = new Date();
  const thisMonth = presetRange('thisMonth', now);
  // The count of the file itself. A gated plan has none: the form shows that.
  const checked = await createServerCaller()
    .then((caller) => caller.exports.summary(thisMonth))
    .then((s) => s.invoiceCount, () => null);
  const initial = opensOnLastMonth(checked, now) ? presetRange('lastMonth', now) : thisMonth;
  return (
    <div>
      <SectionHeader level={1} title={t('title')} subtitle={t('subtitle')} />
      <ExportsForm initial={initial} />
    </div>
  );
}
