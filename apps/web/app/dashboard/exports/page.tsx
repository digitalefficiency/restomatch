import { getT } from '@/lib/i18n/server';
import { accounting } from '@/lib/i18n/messages/accounting';
import { createServerCaller } from '@/lib/trpc/server';
import { opensOnLastMonth } from '../opening-month';
import { ExportsForm } from './form';
import { fileKind, rangeFromAddress } from './address';
import { presetRange } from './range';

export default async function ExportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // The form is client-side (downloads need user-initiated requests). Role
  // visibility (owner / bookkeeper) is enforced by middleware + the procedures.
  const [t, sp] = await Promise.all([getT(accounting), searchParams]);
  const now = new Date();
  const thisMonth = presetRange('thisMonth', now);
  const asked = rangeFromAddress(sp);
  // The count of the file itself. A gated plan has none: the form shows that.
  const checked = asked
    ? null
    : await createServerCaller()
        .then((caller) => caller.exports.summary(thisMonth))
        .then((s) => s.invoiceCount, () => null);
  const initial = asked ?? (opensOnLastMonth(checked, now) ? presetRange('lastMonth', now) : thisMonth);
  return (
    <div>
      <h1 tabIndex={-1} className="text-title-lg text-fg outline-none">
        {t('title')}
      </h1>
      <p className="mt-1 text-body-sm text-fg-secondary">{t('subtitle')}</p>
      <ExportsForm initial={initial} initialKind={fileKind(sp.type)} />
    </div>
  );
}
