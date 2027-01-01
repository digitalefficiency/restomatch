import { describe, expect, it } from 'vitest';
import type { PlaceId } from '@/lib/invoices/types';
import type { ViewParam } from '@/lib/invoices/places';
import { parseTableState } from '@/lib/components/table/urlState';
import { DESK_HREF, deskHref, INBOX_HREF, invoiceHref, LIST_HREF, monthHref, pageQuestionHref, unreadHref } from '../links';

/** INV-02 · every address the list writes (acceptance 8 and 12, seams S4 and S8). */

describe('the list’s own address', () => {
  it('is the invoices list', () => {
    expect(LIST_HREF).toBe('/dashboard/invoices');
  });

  it('names an older month by its offset', () => {
    expect(monthHref(-1)).toBe('/dashboard/invoices?month=-1');
  });

  it('names the current month too: an address with no month may open the previous one', () => {
    expect(monthHref(0)).toBe('/dashboard/invoices?month=0');
  });

  it('keeps the columns and the density of the table, and nothing else of what the list has on screen', () => {
    const now = parseTableState(new URLSearchParams('view=r-owner&sel=invoice-1&page=2&cols=supplier,gap&d=compact'));
    expect(monthHref(-3, now)).toBe('/dashboard/invoices?month=-3&cols=supplier%2Cgap&d=compact');
    expect(monthHref(-3, parseTableState(new URLSearchParams('view=paid&sel=invoice-1')))).toBe('/dashboard/invoices?month=-3');
  });
});

describe('the link to an invoice', () => {
  it('from a pressed place carries where it came from, the place and the current month', () => {
    expect(invoiceHref({ id: 'invoice-1', place: 'ok' }, 'ok', 0)).toBe(
      '/dashboard/invoices/invoice-1?from=register&view=ok&month=0',
    );
  });

  it('from an older month carries that month', () => {
    expect(invoiceHref({ id: 'invoice-1', place: 'r-manager' }, 'r-manager', -2)).toBe(
      '/dashboard/invoices/invoice-1?from=register&view=r-manager&month=-2',
    );
  });

  it('from the whole month carries no place: the way back is the whole month', () => {
    expect(invoiceHref({ id: 'invoice-1', place: 'r-owner' }, null, -1)).toBe('/dashboard/invoices/invoice-1?from=register&month=-1');
  });

  it.each<[ViewParam, PlaceId]>([
    ['review', 'r-manager'],
    ['matched', 'alloc'],
    ['awaiting', 'wait'],
    ['held', 'dup'],
    ['noAllocation', 'ok'],
  ])('from the old view "%s" carries the place of the invoice, "%s", never the old value', (view, place) => {
    expect(invoiceHref({ id: 'invoice-1', place }, view, -1)).toBe(
      `/dashboard/invoices/invoice-1?from=register&view=${place}&month=-1`,
    );
  });

  it('writes no view for an invoice that is in no place (included in another one)', () => {
    expect(invoiceHref({ id: 'invoice-1', place: null }, 'review', 0)).toBe(
      '/dashboard/invoices/invoice-1?from=register&month=0',
    );
  });

  it('from the invoices to complete returns to them: their rows are of every month', () => {
    expect(unreadHref('invoice-1')).toBe('/dashboard/invoices/invoice-1?from=register&view=lines');
  });
});

describe('the links to where a person decides', () => {
  it('the approvals desk, with nothing picked', () => {
    expect(DESK_HREF).toBe('/dashboard/approvals');
  });

  it('the approvals desk on one gap: the invoice and the gap', () => {
    expect(deskHref('invoice-1', 'gap-1')).toBe('/dashboard/approvals?invoice=invoice-1&sel=gap-1');
  });

  it('the page of an invoice that is open in the inbox', () => {
    expect(pageQuestionHref('invoice-1')).toBe('/dashboard/inbox/compare?invoice=invoice-1');
  });

  it('the documents to check in the inbox', () => {
    expect(INBOX_HREF).toBe('/dashboard/inbox?filter=needs_review');
  });
});
