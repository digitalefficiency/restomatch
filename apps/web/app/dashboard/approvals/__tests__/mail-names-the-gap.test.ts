// UI-14 · the mail that asks for a decision names a gap as the approvals queue does: the same words for its kind, the
// same item, the same order. The mail is written by packages/api (no import of the web there), so the two are held
// together here.
import { describe, expect, it } from 'vitest';
import { createTranslator } from '@/lib/i18n/translate';
import { approvals } from '@/lib/i18n/messages/approvals';
import { inDeskOrder } from '../../../../../../packages/api/src/approvals/gapNames';
import { holderFor, waitingOnOf } from '../../../../../../packages/api/src/invoices/holders';
import { EMAIL_COPY } from '../../../../../../packages/api/src/notifications/copy';
import type { UserRole } from '@restomatch/db';
import { compareInDeskOrder, type OrderRow } from '../gap-decision/next-gap';
import { discrepancyLabel } from '../vocab';

describe("the mail's words for a gap are the queue's", () => {
  it.each(['he', 'en'] as const)('%s: every kind, letter for letter', (locale) => {
    const t = createTranslator(locale, approvals);
    const kinds = EMAIL_COPY[locale].approvalNeeded.kinds;
    expect(Object.keys(kinds).sort()).toEqual(Object.keys(approvals[locale].types).sort());
    for (const [type, words] of Object.entries(kinds)) expect(words, type).toBe(discrepancyLabel(t, type));
  });
});

describe("the mail's order of gaps is the desk's", () => {
  const ROUTED: Array<UserRole | null> = ['owner', 'manager', 'bookkeeper', null];
  const SEVERITIES = ['info', 'warn', 'block'] as const;
  const day = (n: number) => new Date(Date.UTC(2026, 11, 1 + n));
  // Every routing × severity × two waits, in an order that no rule would give, and an arrival that the owner and the
  // manager share.
  const rows = ROUTED.flatMap((requiredRole, r) =>
    SEVERITIES.flatMap((severity, s) =>
      [0, 1].map((w) => ({
        id: `${(r * 7 + s * 5 + w * 3) % 10}-${r}${s}${w}`,
        type: 'PRICE_HIGHER',
        severity: severity as string,
        status: 'open',
        ruleId: 'severity-block' as string | null,
        requiredRole,
        createdAt: day(w),
      })),
    ),
  );
  rows.push({ id: '5-shared', type: 'UNORDERED_ARRIVAL', severity: 'warn', status: 'open', ruleId: 'severity-block', requiredRole: 'owner', createdAt: day(0) });
  rows.reverse();

  it.each(['owner', 'manager', 'bookkeeper'] as const)('%s, whoever works in the restaurant', (viewer) => {
    for (const staff of [['owner', 'manager', 'bookkeeper'], ['owner'], ['owner', 'bookkeeper']] as UserRole[][]) {
      const held = new Set<UserRole>([...staff, viewer]);
      const desk = rows
        .map((g) => ({ id: g.id, severity: g.severity, since: g.createdAt, createdAt: g.createdAt, routing: holderFor(viewer, g, held), waitingOn: waitingOnOf(g.requiredRole, held) }) as OrderRow)
        .sort(compareInDeskOrder(viewer));
      expect([...rows].sort(inDeskOrder(viewer, held)).map((g) => g.id)).toEqual(desk.map((g) => g.id));
    }
  });
});
