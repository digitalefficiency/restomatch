import { describe, expect, it } from 'vitest';
import { he } from '@/lib/i18n/messages/leaks/he';
import { he as overviewHe } from '@/lib/i18n/messages/overview/he';
import { canFollowPath } from '@/lib/nav/visibility';
import { NO_DATA_CTA_HREF, noDataCtaFor } from '../states';

/**
 * The "no checked invoice yet" CTA on the leak pages (explorer, breakdown, report).
 * A fresh restaurant — the pilot starts empty, ingest flags off — must never land on a 404, or on
 * a page with nothing to press: the CTA goes to the inbox, where an invoice is uploaded with no
 * order and no delivery, the same place the HOME sends this state, and only for roles that may.
 */
describe('the leak pages’ "no data yet" CTA', () => {
  it.each(['owner', 'manager', 'bookkeeper'])('takes the %s to the page where an invoice is uploaded', (role) => {
    expect(noDataCtaFor(role, 'x')).toEqual({ label: 'x', href: '/dashboard/inbox' });
  });

  it('the target needs no feature flag, so it exists for a fresh tenant with every flag off', () => {
    expect(canFollowPath({ role: 'owner', features: [] }, NO_DATA_CTA_HREF)).toBe(true);
    // …unlike the credit requests, which 404 with their flag off.
    expect(canFollowPath({ role: 'owner', features: [] }, '/dashboard/recovery')).toBe(false);
  });

  it('a role that uploads no invoice gets no CTA (the hint alone)', () => {
    expect(noDataCtaFor('chef', 'x')).toBeUndefined();
    expect(noDataCtaFor('receiver', 'x')).toBeUndefined();
    expect(noDataCtaFor(undefined, 'x')).toBeUndefined();
  });

  it('says what the home says', () => {
    expect(he.states.noDataCta).toBe(overviewHe.hero.noData.cta);
  });
});
