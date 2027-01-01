/**
 * Bookkeeper read tools (design §C.2): the pay run. The bookkeeper also has
 * the decision queue, VAT at risk and credit requests (owner.ts).
 */
import type { AgentTool } from '../registry';
import { counted, money } from '../render';
import { arr, obj, procedureTool } from './common';
import { z } from 'zod';

export const payRunMonth = procedureTool<{ previous?: boolean }>({
  name: 'pay_run_month',
  roles: ['bookkeeper'],
  source: 'payRun.month',
  description: "This month's (or last month's) pay run: what to pay, what to hold, and what to claim, per supplier.",
  input: z.object({ previous: z.boolean().optional() }).strict(),
  inputJson: {
    type: 'object',
    properties: { previous: { type: 'boolean', description: 'true = last month' } },
    additionalProperties: false,
  },
  toInput: (i) => ({ monthOffset: i.previous ? -1 : 0 }),
  post: (r) => {
    const o = obj(r);
    const t = obj(o.totals);
    return {
      enabled: o.enabled,
      // Only the figures the facts and the page use (no payIls / claimIls: those are not what
      // the page lets you pay, and the model must not quote them).
      totals: {
        invoices: t.invoices,
        payableIls: t.payableIls,
        payableCount: t.payableCount,
        holdIls: t.holdIls,
        creditIls: t.creditIls,
        pendingIls: t.pendingIls,
        linkIls: t.linkIls,
        linkCount: t.linkCount,
      },
      suppliers: arr(o.suppliers)
        .slice(0, 8)
        .map((s) => ({
          supplier: s.supplierName,
          // What the pay-run page lets you pay: pay + claim (a credit still asked for doesn't stop it).
          payableIls: Math.round(((Number(s.payIls) || 0) + (Number(s.claimIls) || 0)) * 100) / 100,
          holdIls: s.holdIls,
          creditIls: s.creditIls,
          invoiceCount: arr(s.invoices).length,
        })),
    };
  },
  // The page these figures are: the pay run filtered to the same invoice month.
  links: (i) => [i.previous ? '/dashboard/approvals/pay-run?m=-1' : '/dashboard/approvals/pay-run?m=0'],
  facts: (d, i) => {
    const p = obj(d);
    if (!p.enabled) return ['ריצת התשלומים אינה פעילה במסעדה הזו.'];
    const t = obj(p.totals);
    const month = i?.previous ? 'בחודש שעבר' : 'החודש';
    const linkCount = Number(t.linkCount) || 0;
    // ≤ 4 lines: a grounded answer keeps only the first four facts (agent/index.ts).
    const lines = [
      `${counted(t.invoices, 'חשבונית אחת', 'חשבוניות')} ${month}`,
      // Same words and figures as the pay-run page (payRun.list totals for this month).
      `ניתן לשלם: ${money(t.payableIls)}`,
      linkCount > 0
        ? `בהמתנה: ${money(t.holdIls)} · ועוד ${counted(linkCount, 'אחת ממתינה', 'ממתינות')} לקישור להזמנה: ${money(t.linkIls)}`
        : `בהמתנה: ${money(t.holdIls)}`,
      `זיכוי לבקש: ${money(t.creditIls)}`,
    ];
    return lines;
  },
});

export const BOOKKEEPER_TOOLS: AgentTool[] = [payRunMonth];
