import { LinkButton, Money, StatusDot, cn } from '@/lib/components';
import { NUM_ALIGN } from '@/lib/components/money/format';
import { formatNumber } from '@/lib/i18n/format';
import type { GapRole } from '@/lib/invoices/types';
import { countInvoicesText, levelText, readOnlyText } from '@/lib/invoices/words';
import { allUnknown, type Group, type GroupDot, type HeldRow } from './model';
import { DueCell, InvoiceNumber, SupplierName } from './rows';
import { dueText, groupTitle, rowActionOf, rowWhy, type Ctx } from './text';

const DOT: Readonly<Record<GroupDot, 'leak' | 'warn' | 'neutral'>> = { block: 'leak', warn: 'warn', neutral: 'neutral' };

/**
 * INV-03 · "למה חשבוניות בהשהיה": one card per group, the viewer's own decisions first, each with
 * its count and its sum incl. VAT, adding up to the held tile (SPEC §6.3). A group's rows are
 * data (`data-record`: the copy meter counts the head's words only). Desk at ≥1024 px: one grid
 * row per invoice (supplier · number · due · why · amount); below it the row stacks.
 */
export function HeldGroups({
  groups,
  viewer,
  ctx,
  supplierOf,
  canAnswer,
}: {
  groups: Group[];
  viewer: GapRole;
  ctx: Ctx;
  supplierOf: (row: HeldRow) => string;
  canAnswer: boolean;
}) {
  if (groups.length === 0) return null;
  const { t } = ctx;
  return (
    <section aria-labelledby="payrun-held-title" data-testid="payrun-held" className="mt-8">
      <h2 id="payrun-held-title" className="mb-2 text-title-sm text-fg">
        {t('groups.heading')}
      </h2>
      <div className="grid gap-2">
        {groups.map((g) => {
          const title = groupTitle(g, viewer, ctx);
          // Every row without a total (the server sends 0): "לא זמין" in place of the sum and its basis.
          const unknown = allUnknown(g.rows);
          return (
            // Not named: seven named sections would be seven region landmarks; the h3 gives the structure.
            <section
              key={g.id}
              data-testid="payrun-group"
              data-group={g.id}
              data-dot={g.dot}
              className="rounded-card border border-line-rule bg-surface shadow-e1"
            >
              <div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2 group-data-[density=compact]/payrun:[@media(pointer:fine)]:py-1">
                <StatusDot tone={DOT[g.dot]} />
                {/* The dot is never the only sign: a decision group says its level in words (INV-00's). */}
                {g.kind === 'decision' ? <span className="sr-only">{levelText(g.dot === 'block' ? 'block' : 'warn', ctx.locale)}</span> : null}
                <h3 id={`payrun-group-${g.id}`} className="text-body-sm font-semibold text-fg">
                  {title}
                </h3>
                {g.count > 0 ? (
                  <>
                    <span className="num text-body-sm text-fg-tertiary">
                      <span aria-hidden="true" data-testid="payrun-group-count">
                        {formatNumber(g.count, ctx.locale)}
                      </span>
                      <span className="sr-only">{countInvoicesText(g.count, ctx.locale)}</span>
                    </span>
                    <span className="inline-flex items-baseline gap-1 text-body-sm font-medium text-fg" data-testid="payrun-group-sum">
                      {unknown ? (
                        <span className="font-normal text-fg-tertiary">{t('payable.unknown')}</span>
                      ) : (
                        <>
                          <Money agorot={g.sumAgorot} context="line" decimals={2} locale={ctx.locale} />
                          <span className="text-caption font-normal text-fg-tertiary">{t('basis.incl')}</span>
                        </>
                      )}
                    </span>
                  </>
                ) : null}
                <span className="ms-auto flex items-center">
                  <GroupActionView group={g} ctx={ctx} />
                </span>
              </div>
              <ul data-record="" className="divide-y divide-line-rule border-t border-line-rule px-4">
                {g.rows.map((r) => (
                  <HeldRowView key={r.row.invoiceId} row={r} group={g} ctx={ctx} supplier={supplierOf(r)} canAnswer={canAnswer} />
                ))}
                {g.included.map((r) => (
                  <HeldRowView key={r.row.invoiceId} row={r} group={g} ctx={ctx} supplier={supplierOf(r)} canAnswer={canAnswer} included />
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </section>
  );
}

/**
 * "להחלטה" (filled on the first group the viewer may decide, secondary on another), "להחלטה על
 * העמוד" when every invoice the viewer may decide waits for its page (secondary, to the inbox), or
 * "לקריאה בלבד".
 */
function GroupActionView({ group, ctx }: { group: Group; ctx: Ctx }) {
  const a = group.action;
  if (!a) return null;
  if (a.kind === 'page') {
    return (
      <LinkButton
        href={`/dashboard/inbox/compare?invoice=${a.invoiceId}`}
        variant="secondary"
        size="sm"
        className="touch-target"
        data-testid="payrun-decide-page"
      >
        {ctx.t('table.toInbox')}
      </LinkButton>
    );
  }
  if (a.kind === 'readOnly') {
    return (
      <span data-testid="payrun-readonly" className="text-sub text-fg-secondary">
        {readOnlyText(ctx.locale)}
      </span>
    );
  }
  return (
    <LinkButton
      href={`/dashboard/approvals?invoice=${a.invoiceId}&sel=${a.gapId}`}
      variant={a.filled ? 'primary' : 'secondary'}
      size="sm"
      className="touch-target"
      data-testid="payrun-decide"
      data-filled={a.filled ? 'true' : 'false'}
    >
      {ctx.t('groups.decide')}
    </LinkButton>
  );
}

/**
 * The one action a held row keeps, in any group, chosen over all its reasons in main's order
 * (`rowActionOf`): the carrier, the open page, the questions, the reading. Always secondary: the
 * one filled button is a decision group's "להחלטה", in its head.
 */
function RowAction({ row, ctx, canAnswer }: { row: HeldRow; ctx: Ctx; canAnswer: boolean }) {
  const r = row.row;
  const link = (href: string, label: string, testId: string) => (
    <LinkButton href={href} variant="secondary" size="sm" className="touch-target" data-testid={testId}>
      {label}
    </LinkButton>
  );
  switch (rowActionOf(row, canAnswer, ctx.mayRelease)) {
    case 'carrier':
      return row.first.kind === 'included_in' ? link(`/dashboard/invoices/${row.first.invoiceId}`, ctx.t('table.openCarrier'), 'payrun-carrier') : null;
    case 'inbox':
      // Main draws it filled; here the one filled button is a decision group's "להחלטה" (SPEC §6.3).
      return link(`/dashboard/inbox/compare?invoice=${r.invoiceId}`, ctx.t('table.toInbox'), 'payrun-to-inbox');
    case 'questions':
      return link('/dashboard/catalog/mapping', ctx.t('table.toQuestions'), 'payrun-to-questions');
    case 'invoice':
      return link(`/dashboard/invoices/${r.invoiceId}`, ctx.t('table.openInvoice'), 'payrun-open-invoice');
    case 'release':
      // The notes and the gap are read there, and the button stands under them.
      return link(`/dashboard/invoices/${r.invoiceId}#consolidated-release`, ctx.t('table.toRelease'), 'payrun-to-release');
    default:
      return null;
  }
}

function HeldRowView({
  row,
  group,
  ctx,
  supplier,
  canAnswer,
  included = false,
}: {
  row: HeldRow;
  group: Group;
  ctx: Ctx;
  supplier: string;
  canAnswer: boolean;
  included?: boolean;
}) {
  const why = rowWhy(row, group, ctx);
  const due = dueText(row.row, ctx);
  const action = RowAction({ row, ctx, canAnswer });
  return (
    <li
      data-row=""
      data-testid={included ? 'payrun-included' : 'payrun-invoice'}
      data-status="hold"
      data-invoice={row.row.invoiceId}
      className={cn(
        'grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 py-2 text-row-title group-data-[density=compact]/payrun:[@media(pointer:fine)]:py-1',
        'lg:grid-cols-[minmax(0,1.3fr)_minmax(0,0.9fr)_minmax(0,1.4fr)_minmax(0,2.6fr)_minmax(0,1fr)] lg:items-baseline',
        included && 'border-t border-dashed border-line-rule',
      )}
    >
      <SupplierName name={supplier} className="font-medium text-fg" />
      {/* The amount: last at a desk; beside the supplier, with its basis, on a phone; physically
          right-aligned in every language (owner decision R-1). An included invoice's ₪ is its
          carrier's; an unknown total is never ₪0. */}
      <span className={cn('whitespace-nowrap text-fg lg:order-last', NUM_ALIGN)}>
        {included ? null : row.agorot === 0 ? (
          <span className="text-fg-tertiary">{ctx.t('payable.unknown')}</span>
        ) : (
          <>
            <Money agorot={row.agorot} context="line" locale={ctx.locale} />
            {/* At a desk the group head's "כולל מע״מ" stands for its rows (SPEC §6.3); a screen reader hears it on every row. */}
            <span className="ms-1 text-caption text-fg-secondary lg:sr-only">{ctx.t('basis.incl')}</span>
          </>
        )}
      </span>
      <span className="col-span-2 text-row-sub lg:col-span-1">
        <InvoiceNumber row={row.row} />
      </span>
      <span className="col-span-2 text-row-sub text-fg-secondary lg:col-span-1">
        <DueCell due={due} row={row.row} unknownLabel={ctx.t('due.unknown')} />
      </span>
      <span className="col-span-2 min-w-0 text-row-sub text-fg-secondary lg:col-span-1" data-testid="payrun-status">
        <span className="block">{why.line}</span>
        {why.sub ? <span className="block text-caption text-fg-tertiary">{why.sub}</span> : null}
        {why.also ? <span className="block text-caption text-fg-tertiary">{why.also}</span> : null}
        {action ? <span className="mt-1 block">{action}</span> : null}
      </span>
    </li>
  );
}
