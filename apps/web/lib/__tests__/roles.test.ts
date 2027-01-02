import { describe, expect, it } from 'vitest';
import { RECEIVER_LOCALES } from '../i18n/config';
import { common } from '../i18n/messages/common';
import { createTranslator } from '../i18n/translate';
import { ALL_ROLES, ROUTE_ROLES, allowedRolesForPath, canSeeRoute, labelForRole } from '../roles';

/** The role matrix the nav, middleware and page guards all share. */
describe('roles matrix', () => {
  it('every role can reach Settings (personal password / 2FA / language / DSR)', () => {
    for (const role of ALL_ROLES) {
      expect(canSeeRoute(role, '/dashboard/settings')).toBe(true);
      expect(allowedRolesForPath('/dashboard/settings')).toContain(role);
    }
  });

  it('Team is owner + manager only', () => {
    expect(allowedRolesForPath('/dashboard/team')).toEqual(['owner', 'manager']);
    for (const role of ['receiver', 'bookkeeper', 'chef'] as const) {
      expect(canSeeRoute(role, '/dashboard/team')).toBe(false);
    }
  });

  it('receiver stays least-privilege (overview + receiving + settings)', () => {
    expect(canSeeRoute('receiver', '/dashboard/receiving')).toBe(true);
    expect(canSeeRoute('receiver', '/dashboard/approvals')).toBe(false);
    expect(canSeeRoute('receiver', '/dashboard/exports')).toBe(false);
    expect(allowedRolesForPath('/dashboard/receiving/abc')).toContain('receiver');
  });

  it('product pages follow the catalog (owner + manager only)', () => {
    expect(allowedRolesForPath('/dashboard/products')).toEqual(['owner', 'manager']);
    expect(allowedRolesForPath('/dashboard/products/abc')).toEqual(['owner', 'manager']);
    for (const role of ['receiver', 'bookkeeper', 'chef'] as const) {
      expect(canSeeRoute(role, '/dashboard/products')).toBe(false);
    }
  });

  it('integrations hub: owner, manager, bookkeeper (sections scoped inside); never receiver/chef', () => {
    expect(allowedRolesForPath('/dashboard/integrations')).toEqual(['owner', 'manager', 'bookkeeper']);
    expect(canSeeRoute('receiver', '/dashboard/integrations')).toBe(false);
    expect(canSeeRoute('chef', '/dashboard/integrations')).toBe(false);
  });

  it('bookkeeper can open the approvals queue (duplicate invoices are routed to them)', () => {
    expect(canSeeRoute('bookkeeper', '/dashboard/approvals')).toBe(true);
    expect(canSeeRoute('chef', '/dashboard/approvals')).toBe(false);
  });

  it('the pay run (/dashboard/approvals/pay-run) is owner / manager / bookkeeper only', () => {
    expect(allowedRolesForPath('/dashboard/approvals/pay-run')).toEqual(['owner', 'manager', 'bookkeeper']);
    expect(allowedRolesForPath('/dashboard/approvals/pay-run')).not.toContain('receiver');
    expect(allowedRolesForPath('/dashboard/approvals/pay-run')).not.toContain('chef');
  });

  it('an invoice page is for the roles that reach it (approvals, inbox, leaks) — never the chef or the receiver (no ₪)', () => {
    for (const r of ['owner', 'manager', 'bookkeeper'] as const) {
      expect(canSeeRoute(r, '/dashboard/invoices')).toBe(true);
    }
    // Owner decision: the receiver and the chef see no ₪ (unit prices, line totals, VAT).
    for (const r of ['chef', 'receiver'] as const) {
      expect(canSeeRoute(r, '/dashboard/invoices')).toBe(false);
      // The detail route inherits it (middleware gate + global-search links).
      expect(allowedRolesForPath('/dashboard/invoices/3f1c0e3e-0000-4000-8000-000000000000')).not.toContain(r);
    }
  });

  it('labels roles in both languages', () => {
    expect(ALL_ROLES.map((r) => labelForRole(r))).toEqual(['בעלים', 'ניהול', 'קבלת סחורה', 'הנהלת חשבונות', 'מטבח']);
    expect(labelForRole('receiver', 'en')).toBe('Receiver');
    expect(labelForRole('unknown', 'en')).toBe('unknown');
  });

  it("names every role in the receiver's four languages, never in English", () => {
    const script = { ar: /^[\u0600-\u06ff ]+$/, ru: /^[\u0400-\u04ff ]+$/, th: /^[\u0e00-\u0e7f ]+$/, ti: /^[\u1200-\u139f\u2d80-\u2ddf ]+$/ };
    for (const locale of RECEIVER_LOCALES) {
      for (const role of ALL_ROLES) expect(labelForRole(role, locale), `${locale} ${role}`).toMatch(script[locale]);
      // The role is the area, so it is called what its screen is called.
      expect(labelForRole('receiver', locale)).toBe(createTranslator(locale, common)('shell.screens.receiving'));
    }
  });
});

describe('wave 1 · S12 routes (₪-back tracker, monthly report)', () => {
  it('nav visibility (exact path) and middleware gating (prefix) agree', () => {
    for (const role of ['owner', 'manager', 'bookkeeper', 'receiver', 'chef'] as const) {
      const finance = ['owner', 'manager', 'bookkeeper'].includes(role);
      expect(canSeeRoute(role, '/dashboard/recovery')).toBe(finance);
      // Owner decision I3, 7.11 (W3-08): the bookkeeper reads the month report and its PDF.
      expect(canSeeRoute(role, '/dashboard/reports/monthly')).toBe(finance);
      expect(allowedRolesForPath('/dashboard/reports/monthly/pdf')?.includes(role)).toBe(finance);
    }
  });
});

describe('W1-03 · ROUTE_ROLES from the nav registry', () => {
  it('the printable leak report inherits the /leaks gate (the bookkeeper sees its role card, not a bounce)', () => {
    expect(ROUTE_ROLES['/dashboard/leaks/report']).toBeUndefined();
    expect(allowedRolesForPath('/dashboard/leaks/report')).toEqual(['owner', 'manager', 'bookkeeper']);
  });

  it('the supplier ledger: owner, manager, bookkeeper — never the receiver (owner decision) or the chef', () => {
    expect(allowedRolesForPath('/dashboard/suppliers/ledger')).toEqual(['owner', 'manager', 'bookkeeper']);
    expect(canSeeRoute('receiver', '/dashboard/suppliers/ledger')).toBe(false);
    expect(canSeeRoute('chef', '/dashboard/suppliers/ledger')).toBe(false);
  });
});
