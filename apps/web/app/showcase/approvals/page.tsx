import { approvals } from '@/lib/i18n/messages/approvals';
import { showcase } from '@/lib/i18n/messages/showcase';
import { getT } from '@/lib/i18n/server';
import { levelText, resultText, roleWord } from '@/lib/invoices/words';
import { priceRiseText, whoDecidesRows } from '../../dashboard/approvals/who-decides';
import { SAMPLE_CAUGHT_THIS_MONTH_ILS, ShowcaseEndCard } from '../_components/ShowcaseEndCard';
import { DecisionLog, type DecisionWords } from './DecisionLog';
import { demoWhoDecides } from './_rules';

const CARD = 'rounded-card border border-line-rule bg-surface shadow-e1';

/**
 * UNSLOP-02 · the demo's approvals: the product's card "מי מחליט על מה" as a page (its rows, its order, its words, the
 * engine's default numbers), "מה חוסם תשלום" beside it, and the sample's latest decisions in one list under them.
 */
export default async function ApprovalsShowcase() {
  const t = await getT(showcase);
  const a = await getT(approvals);
  const { locale } = t;
  const data = demoWhoDecides();
  const rows = whoDecidesRows(data, a, locale);
  // The product card's own list, in its order (who-decides-card.tsx).
  const blocks = [
    a('whoDecides.blocks.overReceived'),
    priceRiseText(data, a, locale),
    a('whoDecides.blocks.noOrder'),
    a('whoDecides.blocks.total'),
    a('whoDecides.rows.duplicate'),
  ];
  const words: DecisionWords = {
    role: {
      owner: roleWord('owner', 'bare', locale),
      manager: roleWord('manager', 'bare', locale),
      bookkeeper: roleWord('bookkeeper', 'bare', locale),
    },
    result: {
      credit: resultText('credit', locale) ?? '',
      as_billed: resultText('as_billed', locale) ?? '',
      duplicate_held: resultText('duplicate_held', locale) ?? '',
      blocked: levelText('block', locale),
      auto: a('whoDecides.auto'),
    },
  };

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10">
      <h1 className="text-title-lg text-fg">{a('whoDecides.title')}</h1>
      <p className="mt-1 max-w-3xl text-body text-fg-secondary">{a('whoDecides.lede')}</p>

      <div className="mt-6 grid gap-4 lg:grid-cols-12 lg:items-start lg:gap-6">
        <div className={`${CARD} px-4 pb-4 pt-2 sm:px-5 lg:col-span-8`}>
          <table data-testid="demo-who-decides" className="w-full border-collapse text-body text-fg">
            <thead>
              <tr className="border-b border-line-rule text-body-sm text-fg-secondary">
                <th scope="col" className="py-2.5 pe-4 text-start font-medium">
                  {a('whoDecides.colFound')}
                </th>
                <th scope="col" className="w-[32%] py-2.5 text-start font-medium">
                  {a('whoDecides.colWho')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} data-rule-id={r.id} className="border-b border-line-rule align-top">
                  <td className="py-2.5 pe-4">{r.found}</td>
                  <td className="py-2.5 text-fg-secondary">{r.who}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-3 text-body-sm text-fg-secondary">{a('whoDecides.base')}</p>
        </div>

        <section aria-labelledby="demo-blocks" className={`${CARD} p-4 sm:p-5 lg:col-span-4`}>
          <h2 id="demo-blocks" className="text-title-sm text-fg">
            {a('whoDecides.blocksTitle')}
          </h2>
          <ul data-testid="demo-blocks-list" className="mt-3 space-y-2.5 text-body text-fg-secondary">
            {blocks.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </section>
      </div>

      <DecisionLog words={words} />
      <ShowcaseEndCard kind="dashboard" amountIls={SAMPLE_CAUGHT_THIS_MONTH_ILS} />
    </main>
  );
}
