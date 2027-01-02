'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Download } from 'lucide-react';
import { unitLabel } from '@restomatch/translate/units';
import { Button, displayName, friendlyError, LinkButton, Money, PriceMove, SegmentedControl, Sparkline, UntilGone, useToast } from '@/lib/components';
import { cn } from '@/lib/components/cn';
import { moneyText } from '@/lib/components/money/format';
import { formatDate, formatNumber, formatPercent } from '@/lib/i18n/format';
import { useLocale, useT } from '@/lib/i18n/client';
import { useTellTrail } from '@/lib/nav/trail';
import { components } from '@/lib/i18n/messages/components';
import { supplierPack } from '@/lib/i18n/messages/supplierPack';
import { trpc } from '@/lib/trpc/client';
import { beforeVatOnly, dayText, MONTHS, pdfHref, SHARED, type Months, type Pack, type Section } from './model';
import { ReplySheet, type Draft } from './reply-sheet';

const CARD = 'rounded-card border border-line-rule bg-surface shadow-e1';
const LINK = 'inline-flex min-h-6 items-center text-primary underline-offset-4 hover:underline max-lg:min-h-11 [@media(pointer:coarse)]:min-h-11';
/** Rows that stand on the page; the others open on request. */
const SHOWN = 5;

/** A unit price in the unit it is paid by, shown to the agora unless it is smaller than one. */
const decimalsOf = (...prices: number[]) => (prices.some((p) => p < 1) ? 4 : 2);

export function PackView({ pack }: { pack: Pack }) {
  const t = useT(supplierPack);
  const tc = useT(components);
  const locale = useLocale();
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [months, setMonths] = useState<Months>(pack.months);
  const [inPdf, setInPdf] = useState<ReadonlySet<Section>>(new Set(SHARED));
  const [draft, setDraft] = useState<Draft | null>(null);
  const reply = trpc.supplierPack.replyDraft.useMutation();

  const supplier = displayName(pack.supplier.name, pack.supplier.nameEn, locale).primary;
  useTellTrail({ name: supplier });
  const nameOf = (x: { name: string; nameEn: string | null }) => displayName(x.name, x.nameEn, locale).primary;
  const per = (unit: string | null) => (unit ? (locale === 'he' ? `ל${/^[\u0590-\u05ff]/.test(unit) ? '' : '-'}${unit}` : `per ${unitLabel(unit, locale)}`) : undefined);
  const change = (x: number | null) => (x === null ? t('unknown') : Math.abs(x) < 0.0005 ? t('same') : `${x > 0 ? '+' : '−'}${formatPercent(Math.abs(x), locale, 1)}`);

  function choose(value: string) {
    const next = MONTHS.find((m) => String(m) === value)!;
    setMonths(next);
    start(() => router.replace(`/dashboard/suppliers/${pack.supplier.id}/pack?m=${next}`, { scroll: false }));
  }
  async function onReply(productId: string) {
    try {
      setDraft(await reply.mutateAsync({ supplierId: pack.supplier.id, productId, months: pack.months, locale }));
    } catch (err) {
      toast.error(friendlyError(err, tc));
    }
  }
  const pdf = (section: Section) => ({
    checked: inPdf.has(section),
    onChange: (on: boolean) =>
      setInPdf((was) => {
        const next = new Set(was);
        if (on) next.add(section);
        else next.delete(section);
        return next;
      }),
  });

  const { spend, prices, risen, agreed, record, deliveries } = pack;
  const leaksHref = `/dashboard/leaks?p=custom&from=${pack.from}&to=${pack.to}&g=supplier&sup=${pack.supplier.id}`;
  const count = (x: { count: number; agorot: number }, green = false) =>
    x.count === 0 ? (
      t('record.none')
    ) : (
      <>
        {formatNumber(x.count, locale)} · <Money agorot={x.agorot} context="line" state={green ? 'credited' : undefined} />
      </>
    );

  return (
    <div className="space-y-4" aria-busy={pending || undefined} data-testid="supplier-pack" data-from={pack.from} data-to={pack.to}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 grow">
          <h1 tabIndex={-1} className="text-title-lg text-fg focus:outline-none">
            {t('title')}
          </h1>
          <p className="num text-body-sm text-fg-secondary">
            <Link href={`/dashboard/suppliers/${pack.supplier.id}`} className={LINK}>
              {supplier}
            </Link>
            {` · ${dayText(pack.from)}–${dayText(pack.to)}`}
          </p>
        </div>
        <SegmentedControl label={t('months.label')} size="sm" value={String(months)} onChange={choose} options={MONTHS.map((m) => ({ value: String(m), label: t('months.option', { count: m }) }))} />
        {inPdf.size > 0 ? (
          <LinkButton hard href={pdfHref(pack.supplier.id, pack.months, inPdf)} icon={<Download className="h-4 w-4" aria-hidden="true" />} className="max-lg:min-h-11" data-testid="pack-pdf">
            {t('download')}
          </LinkButton>
        ) : (
          <Button disabled icon={<Download className="h-4 w-4" aria-hidden="true" />}>
            {t('download')}
          </Button>
        )}
      </div>

      <dl aria-label={t('facts.label')} className={cn(CARD, 'grid grid-cols-2 lg:grid-cols-5')}>
        <Figure name={t('facts.spend')} note={t('beforeVat')} testId="fact-spend">
          {spend.totalAgorot === null ? null : <Money agorot={spend.totalAgorot} context="tile" />}
        </Figure>
        <Figure name={t('facts.risen')} note={t('facts.risenNote')} testId="fact-risen" none={prices.length > 0 && risen.items.length === 0 ? t('risen.none') : undefined}>
          {risen.totalAgorot === null ? null : (
            <>
              ≈<Money agorot={risen.totalAgorot} context="tile" />
            </>
          )}
        </Figure>
        <Figure name={t('facts.agreed')} note={agreed ? [t('lines', { count: agreed.lines }), t('beforeVat'), ...(agreed.lines > 0 ? [t('facts.agreedNote')] : [])].join(' · ') : undefined} testId="fact-agreed" none={agreed?.items.length === 0 ? t('agreed.none') : undefined}>
          {agreed && agreed.items.length > 0 ? <Money agorot={agreed.overAgorot} context="tile" /> : null}
        </Figure>
        <Figure name={t('facts.leak')} note={[t('gaps', { count: record.leakCount }), ...(beforeVatOnly(record.byType) ? [t('beforeVat')] : [])].join(' · ')} testId="fact-leak" agorot={record.leakAgorot}>
          {record.leakAgorot === null ? null : <Money agorot={record.leakAgorot} context="tile" />}
        </Figure>
        <Figure name={t('facts.full')} note={t('facts.fullNote', { full: deliveries.full, lines: deliveries.lines })} testId="fact-full">
          {deliveries.share === null ? null : formatPercent(deliveries.share, locale, 0)}
        </Figure>
      </dl>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <SectionCard section="risen" pdf={pdf('risen')}>
            {risen.items.length === 0 ? (
              <Quiet>{t('risen.none')}</Quiet>
            ) : (
              <Rows
                head={[t('col.product'), t('col.price'), t('col.monthly'), t('col.action')]}
                rows={risen.items.map((i) => ({
                  key: i.productId,
                  cells: [
                    nameOf(i),
                    <span key="p">
                      <PriceMove from={i.from} to={i.to} basis={per(i.unit)} context={decimalsOf(i.from, i.to) === 4 ? 'unit' : 'line'} /> <bdi className="whitespace-nowrap text-fg-secondary">{change(i.change)}</bdi>
                    </span>,
                    i.monthlyAgorot === null ? (
                      t('unknown')
                    ) : (
                      <span key="m" className="whitespace-nowrap">
                        ≈<Money agorot={i.monthlyAgorot} context="line" />
                      </span>
                    ),
                    <Button key="r" variant="ghost" size="sm" disabled={reply.isPending} onClick={() => void onReply(i.productId)} className="max-lg:min-h-11" data-testid="pack-reply">
                      {t('risen.reply')}
                    </Button>,
                  ],
                }))}
              />
            )}
          </SectionCard>

          <SectionCard section="prices" pdf={pdf('prices')}>
            {prices.length === 0 ? (
              <Quiet>{t('unknown')}</Quiet>
            ) : (
              <Rows
                head={[t('col.product'), `${t('col.price')}, ${t('beforeVat')}`, t('col.change'), t('col.trend')]}
                rows={prices.map((i) => ({
                  key: i.productId,
                  cells: [
                    nameOf(i),
                    i.first === null || i.change === 0 ? (
                      <span key="p" className="whitespace-nowrap">
                        <Money value={i.last} context="line" decimals={decimalsOf(i.last)} /> <span className="text-fg-secondary">{per(i.unit)}</span>
                      </span>
                    ) : (
                      <PriceMove key="p" from={i.first} to={i.last} basis={per(i.unit)} context={decimalsOf(i.first, i.last) === 4 ? 'unit' : 'line'} />
                    ),
                    <bdi key="c">{change(i.change)}</bdi>,
                    i.first === null ? (
                      '—'
                    ) : (
                      <Sparkline key="s" tone="muted" data={i.spark} className="h-5 w-16" label={t('spark', { product: nameOf(i), from: moneyText(i.first, 'line', locale, decimalsOf(i.first)), to: moneyText(i.last, 'line', locale, decimalsOf(i.last)) })} />
                    ),
                  ],
                }))}
              />
            )}
          </SectionCard>
        </div>

        <div className="space-y-4">
          {agreed ? (
            <SectionCard section="agreed" pdf={pdf('agreed')}>
              {agreed.items.length === 0 ? (
                <Quiet>
                  {t('agreed.none')} ·{' '}
                  <Link href="/dashboard/contracts?tab=contracts" className={LINK}>
                    {t('agreed.add')}
                  </Link>
                </Quiet>
              ) : (
                <Rows
                  head={[t('col.product'), t('col.agreed'), t('col.billed'), t('col.over')]}
                  rows={agreed.items.map((i) => ({
                    key: i.productId,
                    cells: [
                      <span key="n">
                        {nameOf(i)}
                        {i.endsOn ? <span className="num block text-sub text-fg-secondary">{t('agreed.ends', { date: dayText(i.endsOn) })}</span> : null}
                      </span>,
                      <span key="a" className="whitespace-nowrap">
                        <Money value={i.agreed} context="line" decimals={decimalsOf(i.agreed)} /> <span className="text-fg-secondary">{per(i.unit)}</span>
                      </span>,
                      i.lastPaid === null ? '—' : <Money key="l" value={i.lastPaid} context="line" decimals={decimalsOf(i.lastPaid)} />,
                      i.lines === 0 ? (
                        // Paid above the agreed price before it was in force, or in another unit: nothing to claim either way.
                        i.lastPaid !== null && i.lastPaid <= i.agreed ? t('agreed.kept') : '—'
                      ) : (
                        <span key="o">
                          <Money agorot={i.overAgorot} context="line" />
                          <span className="block text-sub text-fg-secondary">{t('lines', { count: i.lines })}</span>
                        </span>
                      ),
                    ],
                  }))}
                />
              )}
            </SectionCard>
          ) : null}

          <SectionCard section="record" pdf={pdf('record')}>
            <dl className="divide-y divide-line-rule">
              <Fact name={t('record.gaps')}>
                {record.leakAgorot === null ? t('unknown') : count({ count: record.leakCount, agorot: record.leakAgorot })}{' '}
                {record.leakCount > 0 ? (
                  <Link href={leaksHref} className={cn(LINK, 'ms-2')}>
                    {t('record.see')}
                  </Link>
                ) : null}
              </Fact>
              <Fact name={t('record.sent')}>{count(record.sent)}</Fact>
              <Fact name={t('record.credited')}>{count(record.credited, true)}</Fact>
              <Fact name={t('record.days')}>{record.medianDays === null ? t('unknown') : formatNumber(record.medianDays, locale)}</Fact>
              <Fact name={t('record.waiting')}>{count(record.waiting)}</Fact>
            </dl>
          </SectionCard>

          <SectionCard section="purchases" pdf={pdf('purchases')}>
            {spend.totalAgorot === null ? (
              <Quiet>{t('unknown')}</Quiet>
            ) : (
              <dl className="divide-y divide-line-rule">
                {spend.months.map((m) => (
                  <Fact key={m.month} name={formatDate(`${m.month}-01T12:00:00Z`, locale, { month: 'long', year: 'numeric' })}>
                    {m.agorot === null ? t('unknown') : <Money agorot={m.agorot} context="line" />}
                  </Fact>
                ))}
              </dl>
            )}
          </SectionCard>

          <SectionCard section="deliveries" pdf={pdf('deliveries')}>
            <Quiet>{deliveries.share === null ? t('unknown') : `${formatPercent(deliveries.share, locale, 0)} · ${t('facts.fullNote', { full: deliveries.full, lines: deliveries.lines })}`}</Quiet>
          </SectionCard>
        </div>
      </div>

      <UntilGone>{draft ? <ReplySheet draft={draft} onClose={() => setDraft(null)} /> : null}</UntilGone>
    </div>
  );
}

/** One number of the strip. Without children there is none (`none` says so) or it is not known, and that is said in words, never as 0. */
function Figure({ name, note, testId, agorot, none, children }: { name: string; note?: string; testId: string; agorot?: number | null; none?: string; children: React.ReactNode }) {
  const t = useT(supplierPack);
  return (
    <div className="flex min-w-0 flex-col gap-0.5 border-line-rule px-4 py-3 lg:border-s lg:first:border-s-0" data-testid={testId} data-agorot={agorot ?? undefined}>
      <dt className="text-sub text-fg-secondary">{name}</dt>
      {children === null ? (
        <dd className="text-body-sm text-fg-secondary">{none ?? t('unknown')}</dd>
      ) : (
        <>
          <dd className="num text-metric-lg text-fg">{children}</dd>
          {note ? <dd className="text-caption text-fg-secondary">{note}</dd> : null}
        </>
      )}
    </div>
  );
}

function SectionCard({ section, pdf, children }: { section: Section; pdf: { checked: boolean; onChange: (on: boolean) => void }; children: React.ReactNode }) {
  const t = useT(supplierPack);
  const name = t(`section.${section}`);
  return (
    <section aria-labelledby={`pack-${section}`} className={cn(CARD, 'px-4 pb-2 pt-1')} data-testid={`pack-${section}`}>
      <div className="flex items-center justify-between gap-3">
        <h2 id={`pack-${section}`} className="text-title-sm text-fg">
          {name}
        </h2>
        <label className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 text-sub text-fg-secondary">
          <input type="checkbox" className="size-4 accent-primary" aria-label={t('inPdfOf', { section: name })} checked={pdf.checked} onChange={(e) => pdf.onChange(e.target.checked)} />
          {t('inPdf')}
        </label>
      </div>
      {children}
    </section>
  );
}

const Quiet = ({ children }: { children: React.ReactNode }) => <p className="num pb-2 text-body-sm text-fg-secondary">{children}</p>;

function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-3">
      <dt className="text-body-sm text-fg-secondary">{name}</dt>
      <dd className="num text-body-sm font-medium text-fg">{children}</dd>
    </div>
  );
}

/** A compact table; on a phone each row is the product with its facts under it. */
function Rows({ head, rows }: { head: string[]; rows: Array<{ key: string; cells: React.ReactNode[] }> }) {
  const t = useT(supplierPack);
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, SHOWN);
  return (
    <>
      <table className="w-full text-body-sm text-fg max-sm:block">
        <thead className="max-sm:sr-only">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className="pb-1.5 pe-3 text-start text-caption font-medium text-fg-secondary">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="max-sm:block">
          {shown.map((r) => (
            <tr key={r.key} className="border-t border-line-rule max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-x-3 max-sm:py-2">
              {r.cells.map((c, i) =>
                i === 0 ? (
                  <th key={i} scope="row" className="py-2 pe-3 text-start font-medium max-sm:w-full max-sm:py-0">
                    {c}
                  </th>
                ) : (
                  <td key={i} className="num py-1.5 pe-3 last:pe-0 max-sm:p-0">
                    {c}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > SHOWN && !all ? (
        <Button variant="ghost" size="sm" className="max-lg:min-h-11" onClick={() => setAll(true)}>
          {t('more', { count: rows.length - SHOWN })}
        </Button>
      ) : null}
    </>
  );
}
