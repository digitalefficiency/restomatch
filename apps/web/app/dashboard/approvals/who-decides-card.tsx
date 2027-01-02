'use client';

/**
 * INV-04 slice 8 · the card "מי מחליט על מה" (SPEC §5.4), opened from the evidence's who line. A sheet (the desk's own
 * `Sheet`: a native dialog, so the focus stays inside it, Escape, a press outside and its close button close it, and the
 * focus returns to the link); on a wide screen it is the same panel, centred at the bottom, as the desk's pass-on sheet.
 * It is rendered into `<body>` (a portal, once hydrated), outside the desk's regions as DS3-04's sheets are: a dialog may
 * not sit inside the who line's paragraph, and the desk's key handlers act on their own region's DOM only, so no key
 * pressed in the card reaches them.
 * Its table follows the engine's order with the restaurant's numbers (`who-decides.ts`); the base of ₪ and of % is said
 * once, by the key `approvals:whoDecides.base` (the settings screen is asked to print that key, never a copy).
 */
import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { useHydrated } from '@/lib/prefs';
import { useLocale, useT } from '@/lib/i18n/client';
import { approvals } from '@/lib/i18n/messages/approvals';
import { roleWord } from '@/lib/invoices/words';
import { Sheet } from '@/lib/components/overlay/Sheet';
import { priceRiseText, whoDecidesRows, type WhoDecidesData } from './who-decides';

/** "מי מחליט על מה" in the who line: a 44 px link-styled button that opens the card. */
export function WhoDecidesLink({ data }: { data: WhoDecidesData }) {
  const t = useT(approvals);
  const [open, setOpen] = useState(false);
  const hydrated = useHydrated();
  return (
    <>
      <button
        type="button"
        data-testid="desk-who-decides"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-11 items-center rounded-control font-medium text-primary underline-offset-2 hover:underline"
      >
        {t('whoDecides.title')}
      </button>
      {hydrated
        ? createPortal(
            <Sheet
              open={open}
              onClose={() => setOpen(false)}
              title={t('whoDecides.title')}
              description={t('whoDecides.lede')}
              detent="auto"
            >
              <WhoDecidesBody data={data} />
            </Sheet>,
            document.body,
          )
        : null}
    </>
  );
}

/** The card's body: the base, the table in the engine's order, what blocks payment, what is information, two notes. */
export function WhoDecidesBody({ data }: { data: WhoDecidesData }) {
  const t = useT(approvals);
  const locale = useLocale();
  const blocksId = useId();
  const infoId = useId();
  const rows = whoDecidesRows(data, t, locale);
  const blocks = [
    t('whoDecides.blocks.overReceived'),
    priceRiseText(data, t, locale),
    t('whoDecides.blocks.noOrder'),
    t('whoDecides.blocks.total'),
    t('whoDecides.rows.duplicate'),
  ];
  return (
    <div data-testid="who-decides" className="space-y-4 overflow-y-auto px-4 pb-5 text-body-sm text-fg">
      <p data-testid="who-decides-base" className="font-medium">
        {t('whoDecides.base')}
      </p>
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b border-line-rule text-start text-caption text-fg-secondary">
            <th scope="col" className="py-1.5 pe-3 text-start font-medium">
              {t('whoDecides.colFound')}
            </th>
            <th scope="col" className="whitespace-nowrap py-1.5 text-start font-medium">
              {t('whoDecides.colWho')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} data-rule-id={r.id} className="border-b border-line-rule align-top last:border-b-0">
              <td className="py-2 pe-3">{r.found}</td>
              <td className="whitespace-nowrap py-2 text-fg-secondary">{r.who}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <section aria-labelledby={blocksId}>
        <h3 id={blocksId} className="mb-1 text-body-sm font-medium">
          {t('whoDecides.blocksTitle')}
        </h3>
        <ul data-testid="who-decides-blocks" className="list-disc space-y-0.5 ps-5 text-fg-secondary">
          {blocks.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      </section>
      <section aria-labelledby={infoId}>
        <h3 id={infoId} className="mb-1 text-body-sm font-medium">
          {t('whoDecides.infoTitle')}
        </h3>
        <ul className="list-disc space-y-0.5 ps-5 text-fg-secondary">
          <li>{t('types.PRICE_LOWER.label')}</li>
          <li>{t('whoDecides.info.qty')}</li>
          <li>{t('whoDecides.info.unbilled')}</li>
        </ul>
      </section>
      <p className="text-fg-secondary">
        {t('whoDecides.noteOwner', {
          owner: roleWord('owner', 'the', locale),
          manager: roleWord('manager', 'to', locale),
          bookkeeper: roleWord('bookkeeper', 'to', locale),
        })}
      </p>
      <p className="text-fg-secondary">{t('whoDecides.noteSettings', { owner: roleWord('owner', 'the', locale) })}</p>
    </div>
  );
}
