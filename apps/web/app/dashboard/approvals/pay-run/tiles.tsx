import { Fragment } from 'react';
import { Money, cn } from '@/lib/components';
import { NUM_ALIGN } from '@/lib/components/money/format';
import { formatNumber } from '@/lib/i18n/format';
import type { Locale } from '@/lib/i18n/config';
import type { SentenceText } from './text';

/**
 * INV-03 · the two tiles and the sentence beside them (SPEC §6.2). The tiles print `payRun.list`'s
 * own totals and counts (never a count of rows: an invoice included in another is listed and in
 * neither tile); the home's "to pay" row, the menu's badge and the chain's strip print the same
 * payable figure.
 */
export function PayRunTiles({
  locale,
  payable,
  held,
  basis,
  unknown,
  sentence,
}: {
  locale: Locale;
  /**
   * `allUnknown`: every invoice of the tile has no total (the server sends 0), so the figure reads
   * `unknown`, never ₪0; `plus`: "+ N ללא סכום ידוע" when only some have none. The figure stays `payRun.list`'s.
   */
  payable: { label: string; count: number; agorot: number; allUnknown: boolean; plus: string | null };
  held: { label: string; count: number; agorot: number; allUnknown: boolean; plus: string | null };
  /** "כולל מע״מ". */
  basis: string;
  /** "לא זמין". */
  unknown: string;
  sentence: SentenceText;
}) {
  return (
    <div
      data-testid="payrun-kpis"
      className="mb-2 grid grid-cols-2 gap-3 lg:grid-cols-[minmax(0,15rem)_minmax(0,15rem)_minmax(0,1fr)] lg:items-center"
    >
      <Tile testId="payrun-tile-payable" locale={locale} {...payable} basis={basis} unknown={unknown} />
      <Tile testId="payrun-tile-held" locale={locale} {...held} basis={basis} unknown={unknown} />
      <p data-testid="payrun-sentence" className="col-span-full text-body text-fg lg:col-span-1 lg:ps-3">
        <Emphasized text={sentence.text} parts={sentence.amounts} />
      </p>
    </div>
  );
}

function Tile({
  testId,
  locale,
  label,
  count,
  agorot,
  allUnknown,
  plus,
  basis,
  unknown,
}: {
  testId: string;
  locale: Locale;
  label: string;
  count: number;
  agorot: number;
  allUnknown: boolean;
  plus: string | null;
  basis: string;
  unknown: string;
}) {
  return (
    <div data-testid={testId} className="flex min-w-0 flex-col gap-0.5 rounded-card border border-line-rule bg-surface px-4 py-3 shadow-e1">
      <span className="flex items-baseline gap-1.5 text-sub font-medium text-fg-secondary">
        {label}
        <span className="num font-normal text-fg-tertiary">{formatNumber(count, locale)}</span>
      </span>
      {/* Two decimals: the home compares this figure's digits with its own "to pay" row (W1-05). */}
      <span className={cn('block text-title-lg text-fg max-lg:text-title-md', NUM_ALIGN)}>
        {allUnknown ? <span className="text-fg-tertiary">{unknown}</span> : <Money agorot={agorot} context="line" decimals={2} locale={locale} />}
      </span>
      <span className="text-caption text-fg-tertiary">{basis}</span>
      {plus ? <span className="text-caption text-fg-tertiary">{plus}</span> : null}
    </div>
  );
}

/** The sentence with its figures set in weight 600 (the reference's bold), the words around them untouched. */
function Emphasized({ text, parts }: { text: string; parts: string[] }) {
  const out: React.ReactNode[] = [];
  let rest = text;
  for (const part of parts) {
    const at = rest.indexOf(part);
    if (at < 0) continue;
    if (at > 0) out.push(rest.slice(0, at));
    out.push(
      <bdi key={out.length} className="num whitespace-nowrap font-semibold">
        {part}
      </bdi>,
    );
    rest = rest.slice(at + part.length);
  }
  out.push(rest);
  return (
    <>
      {out.map((node, i) => (
        <Fragment key={i}>{node}</Fragment>
      ))}
    </>
  );
}
