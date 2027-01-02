'use client';

import { useLocale, useT } from '@/lib/i18n/client';
import { showcase } from '@/lib/i18n/messages/showcase';
import { formatIls } from '@/lib/money';
import type { WhoDecidesRole } from '../../dashboard/approvals/who-decides';
import { demoDate, demoDateTime } from '../_lib/time';
import { inv4882FirstSeen } from '../dashboard/invoices/_mock';
import { recentDecisions, type DemoDecision, type DemoResult } from './_decisions';

/** The product's words, read on the server so that its messages stay out of this page's bundle. */
export interface DecisionWords {
  role: Record<NonNullable<WhoDecidesRole>, string>;
  result: Record<DemoResult, string>;
}

/** "החלטות אחרונות": one list, newest first; a table on a wide screen, one block per decision on a phone. */
export function DecisionLog({ words }: { words: DecisionWords }) {
  const t = useT(showcase);
  const locale = useLocale();
  const view = (d: DemoDecision) => ({
    when: demoDateTime(d.at, locale),
    who: d.by ? words.role[d.by] : t('approvals.log.system'),
    what: t(d.what),
    note: d.note ? t(d.note, { date: demoDate(inv4882FirstSeen(), locale) }) : null,
    result: words.result[d.result],
    amount: formatIls(d.amountIls, { locale }),
  });
  const rows = recentDecisions().map(view);
  const head = 'py-2.5 pe-4 text-start font-medium';
  const cell = 'py-3 pe-4';

  return (
    <section aria-labelledby="demo-decisions" data-testid="demo-decisions" className="mt-10">
      <h2 id="demo-decisions" className="text-title-md text-fg">
        {t('approvals.log.title')}
      </h2>

      <div className="mt-4 hidden rounded-card border border-line-rule bg-surface px-5 pb-1 pt-2 shadow-e1 md:block">
        <table className="w-full border-collapse text-body text-fg">
          <thead>
            <tr className="border-b border-line-rule text-body-sm text-fg-secondary">
              <th scope="col" className={head}>{t('approvals.log.when')}</th>
              <th scope="col" className={head}>{t('approvals.log.who')}</th>
              <th scope="col" className={head}>{t('approvals.log.what')}</th>
              <th scope="col" className={head}>{t('approvals.log.decision')}</th>
              <th scope="col" className="py-2.5 text-end font-medium">{t('approvals.log.amount')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.when} data-testid="demo-decision" className="border-b border-line-rule align-top last:border-b-0">
                <td className={`${cell} num whitespace-nowrap text-fg-secondary`}>{r.when}</td>
                <td className={cell}>{r.who}</td>
                <td className={cell}>
                  {r.what}
                  {r.note ? <span className="block text-body-sm text-fg-secondary">{r.note}</span> : null}
                </td>
                <td className={cell}>{r.result}</td>
                <td className="num whitespace-nowrap py-3 text-end">{r.amount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="mt-4 rounded-card border border-line-rule bg-surface px-4 shadow-e1 md:hidden">
        {rows.map((r) => (
          <li key={r.when} data-testid="demo-decision-phone" className="border-b border-line-rule py-3.5 last:border-b-0">
            <span className="flex items-baseline justify-between gap-4 text-body font-medium text-fg">
              <span>{r.what}</span>
              <span className="num whitespace-nowrap">{r.amount}</span>
            </span>
            {r.note ? <span className="mt-0.5 block text-body-sm text-fg-secondary">{r.note}</span> : null}
            <span className="mt-1 block text-body-sm text-fg">{t('approvals.log.by', { result: r.result, who: r.who })}</span>
            <span className="num mt-0.5 block text-body-sm text-fg-secondary">{r.when}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
