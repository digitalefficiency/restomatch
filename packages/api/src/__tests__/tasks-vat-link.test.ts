import { describe, expect, it } from 'vitest';
import { SOURCES_BY_ROLE } from '../tasks/collect';
import { vatTasks } from '../tasks/sources';

const row = (invoiceId: string) => ({ invoiceId, daysLeft: 12, deductionDeadline: '2027-01-13' });

/** DS3-09: the home page has no VAT list any more; it is the detail of its step in the month close. */
describe('the VAT task opens the list it counts', () => {
  it('several invoices → the VAT step of the month close, already open', () => {
    const [t] = vatTasks({ totalVatAtRisk: 300, rows: [row('a'), row('b')] });
    expect(t).toMatchObject({ type: 'allocation_missing', count: 2, deepLink: '/dashboard/close?open=vat' });
  });
  it('one invoice → that invoice', () => {
    expect(vatTasks({ totalVatAtRisk: 300, rows: [row('a')] })[0]!.deepLink).toBe('/dashboard/invoices/a');
  });
  it('only the roles that close the month get it', () => {
    const roles = Object.entries(SOURCES_BY_ROLE).filter(([, s]) => s.includes('vat')).map(([r]) => r);
    expect(roles.sort()).toEqual(['bookkeeper', 'owner']);
  });
});
