import { getT } from '@/lib/i18n/server';
import { accounting } from '@/lib/i18n/messages/accounting';
import { createPageSeed } from '@/lib/trpc/pageSeed';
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
  const [t, sp, { seed, Seeded }] = await Promise.all([getT(accounting), searchParams, createPageSeed()]);
  const now = new Date();
  const thisMonth = presetRange('thisMonth', now);
  const asked = rangeFromAddress(sp);
  // The count of the file itself. A gated plan has none: the form shows that.
  const checked = asked ? null : await seed.exports.summary(thisMonth).then((s) => s.invoiceCount, () => null);
  const initial = asked ?? (opensOnLastMonth(checked, now) ? presetRange('lastMonth', now) : thisMonth);
  // What the form asks first comes with the page: on a phone all of it stands above the download button.
  await Promise.allSettled([seed.exports.summary(initial), seed.exports.contents(initial), seed.exports.preview(initial), seed.integrations.status()]);
  return (
    <Seeded>
      <div>
        <h1 tabIndex={-1} className="text-title-lg text-fg outline-none">
          {t('title')}
        </h1>
        <ExportsForm initial={initial} initialKind={fileKind(sp.type)} />
      </div>
    </Seeded>
  );
}
