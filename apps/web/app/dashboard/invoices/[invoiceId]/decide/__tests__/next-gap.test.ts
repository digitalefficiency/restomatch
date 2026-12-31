// INV-05 · "the next gap" (slice 5; acceptance 7): which gap, its address, its words.
import '@/lib/components/__tests__/reactGlobal';
import { describe, expect, it, vi } from 'vitest';
import { createTranslator } from '@/lib/i18n/translate';
import { invoices } from '@/lib/i18n/messages/invoices';
import { mayReadQueue, nextGapHref, nextGapLabel, nextGapOf } from '../next-gap';
import { OTHER_INVOICE, routedTo, row } from './rows';

vi.mock('@/lib/trpc/client', () => ({ trpc: {} }));

const day = (d: number) => new Date(Date.UTC(2026, 9, d, 8));

describe('which gap is next', () => {
  it('the viewer\'s own first, then blocking before warning, then the longest wait, whatever the server\'s order is', () => {
    const rows = [
      routedTo('manager', { id: 'm-block', severity: 'block', since: day(1), createdAt: day(1) }),
      routedTo('owner', { id: 'o-warn-old', severity: 'warn', since: day(2), createdAt: day(2) }),
      routedTo('owner', { id: 'o-block-new', severity: 'block', since: day(20), createdAt: day(20) }),
      routedTo('owner', { id: 'o-block-old', severity: 'block', since: day(9), createdAt: day(9) }),
    ];
    expect(nextGapOf(rows, 'owner')?.id).toBe('o-block-old');
    expect(nextGapOf(rows, 'owner', ['o-block-old'])?.id).toBe('o-block-new');
    expect(nextGapOf(rows, 'owner', ['o-block-old', 'o-block-new', 'o-warn-old'])).toEqual({
      id: 'm-block',
      invoiceId: rows[0]!.invoiceId,
      routing: 'manager',
    });
  });

  it('only a gap the viewer may decide now, on an invoice that can be opened', () => {
    expect(nextGapOf([row({ canAct: false })], 'manager')).toBeNull();
    expect(nextGapOf([row({ pageQuestion: true })], 'owner')).toBeNull();
    expect(nextGapOf([row({ invoiceId: null })], 'owner')).toBeNull();
    expect(nextGapOf([], 'owner')).toBeNull();
  });

  it('a role that decides no gap has no next gap, whatever rows it is given', () => {
    for (const role of ['receiver', 'chef', null]) expect(nextGapOf([row()], role), String(role)).toBeNull();
  });
});

describe('who is asked about it', () => {
  it('the three roles the server lets read the queue, and no other', () => {
    for (const role of ['owner', 'manager', 'bookkeeper']) expect(mayReadQueue(role), role).toBe(true);
    for (const role of ['receiver', 'chef', '', null]) expect(mayReadQueue(role), String(role)).toBe(false);
  });
});

describe('its address', () => {
  it('carries the origin the person came from and neither the list\'s view nor its month', () => {
    expect(nextGapHref({ invoiceId: OTHER_INVOICE }, 'register')).toBe(`/dashboard/invoices/${OTHER_INVOICE}?from=register`);
    expect(nextGapHref({ invoiceId: OTHER_INVOICE }, null)).toBe(`/dashboard/invoices/${OTHER_INVOICE}`);
    expect(nextGapHref({ invoiceId: OTHER_INVOICE }, 'a&view=x')).toBe(`/dashboard/invoices/${OTHER_INVOICE}?from=a%26view%3Dx`);
  });
});

describe('its words', () => {
  const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
  const label = (routing: 'owner' | 'manager' | 'bookkeeper', viewer: string | null, locale: 'he' | 'en') =>
    nextGapLabel({ routing }, viewer, createTranslator(locale, invoices), locale);

  it('says whose gap it is, by role, in both languages', () => {
    expect(label('owner', 'owner', 'he')).toBe('לפער הבא שמחכה לכם');
    expect(label('manager', 'manager', 'he')).toBe('לפער הבא שמחכה לכם');
    expect(label('bookkeeper', 'bookkeeper', 'he')).toBe('לפער הבא שמחכה לכם');
    expect(label('manager', 'owner', 'he')).toBe('לפער הבא, אצל הניהול');
    expect(label('manager', 'owner', 'en')).toBe('Next gap: management');
    expect(label('owner', 'manager', 'en')).toBe('Next gap: the owner');
    expect(label('owner', 'owner', 'en')).toBe('Your next gap');
  });

  it('never ships the five words of the bookkeeper\'s gap (SPEC §8, point 19)', () => {
    expect(label('bookkeeper', 'owner', 'he')).toBe('לפער הבא');
    expect(label('bookkeeper', 'owner', 'en')).toBe('Next gap');
  });

  it('holds a button\'s length as drawn, for every pair of roles', () => {
    for (const viewer of ['owner', 'manager', 'bookkeeper']) {
      for (const routing of ['owner', 'manager', 'bookkeeper'] as const) {
        for (const locale of ['he', 'en'] as const) {
          expect(words(label(routing, viewer, locale)), `${locale} ${viewer} ${routing}`).toBeLessThanOrEqual(4);
        }
      }
    }
  });
});
