import { describe, expect, it } from 'vitest';
import { DEFAULT_APPROVAL_THRESHOLDS, evaluateApproval, type ApprovalContext } from '@restomatch/api';
import { formatDay } from '@/lib/i18n/format';
import { approvals } from '@/lib/i18n/messages/approvals';
import { showcase } from '@/lib/i18n/messages/showcase';
import { createTranslator } from '@/lib/i18n/translate';
import { DEFAULT_TOLERANCES } from '../../../../../packages/matching/src/tolerances';
import { whoDecidesRows } from '../../dashboard/approvals/who-decides';
import { recentDecisions, type DemoDecision } from '../approvals/_decisions';
import { demoWhoDecides } from '../approvals/_rules';
import { demoDate } from '../_lib/time';
import { mockText } from '../_lib/mockText';
import { invoiceAudits } from '../dashboard/invoices/_mock';

/** The demo's approvals page says what the product's engine does, with the engine's own defaults. */
describe('the demo\'s "who decides what" is the engine\'s', () => {
  const data = demoWhoDecides();

  it('carries the engine\'s default numbers', () => {
    expect(data.values).toEqual({
      largeInvoiceWithoutPo: DEFAULT_APPROVAL_THRESHOLDS.largeInvoiceWithoutPo,
      largeAmount: DEFAULT_APPROVAL_THRESHOLDS.cumulativeLargeAmount,
      largePct: DEFAULT_APPROVAL_THRESHOLDS.cumulativeLargePct,
      mediumAmount: DEFAULT_APPROVAL_THRESHOLDS.cumulativeMediumAmountMin,
      mediumPct: DEFAULT_APPROVAL_THRESHOLDS.cumulativeMediumPctMin,
      blockPricePct: DEFAULT_TOLERANCES.blockPricePercent,
    });
  });

  it('every decision falls in a row of the table, and the role that decided is that row\'s', () => {
    const rows = whoDecidesRows(data, createTranslator('he', approvals), 'he');
    const cherry = invoiceAudits().find((r) => r.invoiceNumber === 'INV-7821')!.lines.find((l) => l.status === 'price_higher')!;
    const rise = cherry.invoiceUnitPrice! / cherry.poUnitPrice! - 1;
    expect(rise).toBeGreaterThanOrEqual(DEFAULT_TOLERANCES.blockPricePercent);

    const gap = (
      type: ApprovalContext['discrepancy']['type'],
      severity: ApprovalContext['discrepancy']['severity'],
      d: DemoDecision,
      poExists = true,
    ): ApprovalContext => ({
      discrepancy: { type, severity, deltaAmount: d.amountIls },
      matchRun: { totalDiscrepancyAmount: d.amountIls, totalInvoiceAmount: poExists ? d.amountIls * 100 : d.amountIls, poExists },
    });
    const context: Partial<Record<DemoDecision['rule'], (d: DemoDecision) => ApprovalContext>> = {
      'duplicate-invoice': (d) => gap('DUPLICATE_INVOICE', 'block', d),
      'large-invoice-without-po': (d) => gap('UNORDERED_ARRIVAL', 'block', d, false),
      'unordered-item-significant': (d) => gap('UNORDERED_ITEM', 'block', d),
      'severity-block': (d) => gap('PRICE_HIGHER', 'block', d),
      fallback: (d) => gap('PRICE_HIGHER', 'warn', d),
      'minor-info': (d) => gap('QTY_OVER', 'info', d),
    };
    const decisions = recentDecisions();
    expect(decisions).toHaveLength(8);
    for (const d of decisions) {
      const label = `${d.rule} ${d.amountIls}`;
      expect(rows.map((r) => r.id), label).toContain(d.rule);
      const engine = evaluateApproval(context[d.rule]!(d));
      if (d.result === 'auto') {
        // An "info" gap is closed by `non-leak-acknowledge`, which the product's card leaves out: the row says the same.
        expect([d.by, engine.requiredRole, engine.action], label).toEqual([null, null, 'auto_approve']);
        expect(data.order.find((r) => r.id === d.rule)!.role, label).toBeNull();
        continue;
      }
      expect(engine.ruleId, label).toBe(d.rule);
      if (d.result === 'blocked') {
        // Blocked by the system and still undecided: its note names the role the table names.
        expect(d.by, label).toBeNull();
        expect(engine.requiredRole, label).toBe('bookkeeper');
        expect(d.note, label).toBe('approvals.note.duplicate');
      } else {
        expect(d.by, label).toBe(engine.requiredRole);
      }
    }
  });

  it('lists the newest first, with the ₪ of the invoices the demo shows', () => {
    const list = recentDecisions();
    expect(list.map((d) => d.at)).toEqual(list.map((d) => d.at).sort().reverse());
    const inv = (n: string) => invoiceAudits().find((r) => r.invoiceNumber === n)!;
    expect(list.find((d) => d.result === 'blocked')!.amountIls).toBe(inv('INV-4882').totalInvoiceIls);
    expect(list.find((d) => d.rule === 'severity-block')!.amountIls).toBe(
      inv('INV-7821').lines.find((l) => l.status === 'price_higher')!.variance,
    );
  });

  it('names roles, never the people of the demo', () => {
    const people = new Set(invoiceAudits().flatMap((r) => r.timeline.filter((e) => e.role !== 'system').map((e) => e.actor)));
    expect(people.size).toBeGreaterThan(0);
    for (const locale of ['he', 'en'] as const) {
      const t = createTranslator(locale, showcase);
      const text = recentDecisions().map((d) => `${t(d.what)} ${d.note ? t(d.note) : ''}`).join(' ');
      for (const p of people) expect(text).not.toContain(mockText(p, locale));
    }
  });
});

describe('the demo writes a day as the product does', () => {
  it('dots in Hebrew, slashes in English', () => {
    const noon = new Date();
    noon.setHours(12, 0, 0, 0);
    for (const locale of ['he', 'en'] as const) expect(demoDate(noon.toISOString(), locale)).toBe(formatDay(noon, locale));
    const filed = invoiceAudits().flatMap((r) => r.timeline).find((e) => e.detail?.startsWith('INV-4882'))!.detail!;
    expect(filed).toMatch(/\d{2}\.\d{2}\.\d{4}$/);
    expect(mockText(filed, 'en')).toMatch(/since \d{2}\/\d{2}\/\d{4}$/);
  });
});
