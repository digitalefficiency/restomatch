import { ChevronDown } from 'lucide-react';
import type { ConsolidatedSetProposal, Residual, ResidualCause, ResidualLine, SetOption } from '@restomatch/api';
import { displayName } from '@/lib/components/displayName';
import { formatDay } from '@/lib/components/money/format';
import type { Locale } from '@/lib/i18n/config';
import { formatNumber } from '@/lib/i18n/format';
import type { he as consolidatedHe } from '@/lib/i18n/messages/consolidated/he';
import type { Translator } from '@/lib/i18n/translate';
import { roleWord } from '@/lib/invoices/words';
import { formatIls } from '@/lib/money';
import { translateUnit } from '@restomatch/translate/units';
import { ConsolidatedSetCheck } from './consolidated-set-check';

type T = Translator<typeof consolidatedHe>;

/** Already decided: the same words, and nothing left to mark. */
const SETTLED = new Set(['matched', 'approved', 'paid']);
const CAUSES: readonly ResidualCause[] = ['price', 'quantity', 'discount', 'otherMonth', 'billedTwice', 'unexplained'];

/**
 * AU-09 · which delivery notes a consolidated invoice covers, what its gap is made of, and the mark that
 * a person checked it. Neutral throughout: nothing here is a claim, and the mark pays and closes nothing.
 * On a phone it is read-only; in print it is left out (the page prints a letter to the supplier).
 */
export function ConsolidatedSet({ data, t, locale }: { data: ConsolidatedSetProposal; t: T; locale: Locale }) {
  const { shown, sets, result, mode, choice, flags, chosen } = data;
  const canMark = !SETTLED.has(chosen.invoiceStatus) && shown.grIds.length > 0;
  const checked = choice?.upToDate === true;
  const key = (o: SetOption) => o.grIds.join();
  // Two sets fit and nobody chose: the options are shown, and no gap of a set that is not known.
  const open = result === 'ambiguous' && !checked;
  const covered = result === 'exact' || (checked && sets.some((s) => key(s) === key(shown)));
  const words = covered
    ? t('set.covers', { count: shown.grIds.length })
    : open
      ? t('set.ambiguous', { count: sets.length })
      : result === 'none' && mode === 'search' && shown.grIds.length > 0
        ? t('set.none')
        : null;
  const showGap = !open && shown.grIds.length > 0 && shown.residual.gapAgorot !== 0;
  if (!words && !showGap && !choice && flags.notInSystem === 0 && !canMark) return null;

  return (
    <div className="mb-6 rounded-card border border-line-rule bg-surface p-5 shadow-e1 print:hidden" data-testid="consolidated-set">
      {words ? <p className="font-semibold text-ink" data-testid="set-words">{words}</p> : null}
      {flags.notInSystem > 0 ? (
        <p className="mt-1 text-sm text-ink" data-testid="set-not-in-system">{t('set.notInSystem', { count: flags.notInSystem })}</p>
      ) : null}
      {open ? <Options data={data} t={t} locale={locale} canMark={canMark} /> : null}
      {showGap ? <Gap residual={shown.residual} t={t} locale={locale} /> : null}
      {choice ? (
        <p className="mt-4 text-sm text-ink" data-testid="set-checked">
          <bdi>
            {choice.upToDate
              ? [t('set.checked'), roleOf(choice.role, locale), formatDay(choice.at, locale)].filter(Boolean).join(' · ')
              : t('set.outdated', { date: formatDay(choice.at, locale) })}
          </bdi>
        </p>
      ) : null}
      {canMark && !open && !checked ? (
        <ConsolidatedSetCheck invoiceId={chosen.invoiceId} grIds={shown.grIds} seen={shown.seen} label={t('set.check')} />
      ) : null}
    </div>
  );
}

const roleOf = (role: string | null, locale: Locale) =>
  role === 'owner' || role === 'manager' || role === 'bookkeeper' ? roleWord(role, 'bare', locale) : null;

/** The sets that fit, side by side: only the notes that differ between them. */
function Options({ data, t, locale, canMark }: { data: ConsolidatedSetProposal; t: T; locale: Locale; canMark: boolean }) {
  const common = new Set(data.sets[0]!.grIds.filter((id) => data.sets.every((s) => s.grIds.includes(id))));
  return (
    <>
      <ul className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3" data-testid="set-options">
        {data.sets.map((s, i) => {
          const own = s.notes.filter((n) => !common.has(n.grId));
          const name = t('set.option', { n: i + 1 });
          return (
            <li key={s.seen} className="flex min-w-0 flex-col rounded-control border border-line bg-surface p-4" data-testid="set-option">
              <p className="text-sm font-semibold text-ink" id={`set-option-${i}`}>
                {name} · {t('set.optionNotes', { count: s.grIds.length })}
              </p>
              {own.length > 0 ? (
                <ul className="mt-2 space-y-1 text-sm text-ink">
                  {own.map((n) => (
                    <li key={n.grId} className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <bdi>{[n.number ? t('finding.note', { number: n.number }) : null, formatDay(n.receivedAt, locale)].filter(Boolean).join(' · ')}</bdi>
                      <Money agorot={n.valueAgorot} locale={locale} />
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-sm text-muted">{t('set.onlyCommon')}</p>
              )}
              {s.residual.gapAgorot !== 0 ? (
                <p className="mt-2 text-sm text-muted">
                  <bdi>{t('set.gap', { amount: ils(s.residual.gapAgorot, locale) })}</bdi>
                </p>
              ) : null}
              {canMark ? (
                <div className="mt-auto">
                  <ConsolidatedSetCheck invoiceId={data.chosen.invoiceId} grIds={s.grIds} seen={s.seen} label={t('set.choose')} describedBy={`set-option-${i}`} />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {data.more ? <p className="mt-3 text-sm text-muted">{t('set.more')}</p> : null}
    </>
  );
}

/** The gap by cause: a row for each that is not zero, and its lines under it. */
function Gap({ residual, t, locale }: { residual: Residual; t: T; locale: Locale }) {
  const causes = CAUSES.filter((c) => residual.parts[c].agorot !== 0 || residual.parts[c].lines.length > 0);
  return (
    <div className="mt-4" data-testid="set-gap">
      <p className="text-sm font-semibold text-ink">
        <bdi>{t('set.gap', { amount: ils(residual.gapAgorot, locale) })}</bdi>
      </p>
      <ul className="mt-2 divide-y divide-line border-y border-line">
        {causes.map((cause) => {
          const part = residual.parts[cause];
          const rest = cause === 'unexplained' ? residual.parts.unexplained.restAgorot : 0;
          return (
            <li key={cause}>
              <details className="group" data-testid={`set-cause-${cause}`}>
                <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm text-ink [&::-webkit-details-marker]:hidden">
                  <ChevronDown className="h-4 w-4 shrink-0 text-muted transition-transform duration-micro group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
                  <span className="flex-1">{t(`set.cause.${cause}`)}</span>
                  <Money agorot={part.agorot} locale={locale} strong />
                </summary>
                <ul className="space-y-1 pb-3 ps-6 text-sm text-muted">
                  {part.lines.map((l, i) => (
                    <li key={i} className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <span className="min-w-0 break-words">{lineWords(cause, l, t, locale)}</span>
                      <Money agorot={l.agorot} locale={locale} />
                    </li>
                  ))}
                  {rest !== 0 ? (
                    <li className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <span>{t('set.rest')}</span>
                      <Money agorot={rest} locale={locale} />
                    </li>
                  ) : null}
                </ul>
              </details>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const ils = (agorot: number, locale: Locale) => formatIls(agorot / 100, { locale, maximumFractionDigits: 2 });

function Money({ agorot, locale, strong = false }: { agorot: number; locale: Locale; strong?: boolean }) {
  return <bdi className={`whitespace-nowrap font-mono tabular-nums text-ink ${strong ? 'font-semibold' : ''}`}>{ils(agorot, locale)}</bdi>;
}

/** "חלב · מחיר ממוצע בחשבונית ₪6.58 · מחיר הזמנה ₪6.40": a product's billed price is over all its lines. */
function lineWords(cause: ResidualCause, l: ResidualLine, t: T, locale: Locale): string {
  const price = (v: number) => formatIls(v, { locale, maximumFractionDigits: 4 });
  const unit = !l.unit ? '' : ` ${locale === 'he' ? l.unit : (translateUnit(l.unit) ?? l.unit)}`;
  const qty = (v: number) => `${formatNumber(v, locale, { maximumFractionDigits: 3 })}${unit}`;
  const parts: Array<string | null> = [
    l.noteNumber ? t('finding.note', { number: l.noteNumber }) : null,
    l.name ? displayName(l.name, l.nameEn, locale).primary : t('products.unnamed'),
  ];
  if (cause === 'price') {
    parts.push(l.billedPrice != null ? `${t('set.averagePrice')} ${price(l.billedPrice)}` : null);
    parts.push(l.orderPrice != null ? `${t('products.poPrice')} ${price(l.orderPrice)}` : null);
  } else if (cause !== 'discount') {
    parts.push(l.qtyBilled != null ? `${t('products.billed')} ${qty(l.qtyBilled)}` : null);
    parts.push(cause === 'quantity' && l.qtyReceived != null ? `${t('products.received')} ${qty(l.qtyReceived)}` : null);
  }
  return parts.filter(Boolean).join(' · ');
}
