import '@/lib/components/__tests__/reactGlobal';
import { createElement, type ComponentProps, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/lib/i18n/client';

/**
 * UI-14 (improvement 5) · beside missing bank details the list says who adds them: the owner has the link,
 * everyone else reads who. The printed list and the file keep the two words they had.
 */
const { trpc, files } = vi.hoisted(() => {
  const answer = () => ({ isPending: false, fetchStatus: 'idle', data: undefined, mutate: () => undefined, mutateAsync: async () => undefined });
  const node: unknown = new Proxy(() => node, { get: (_t, key) => (key === 'useMutation' || key === 'useQuery' ? answer : node) });
  return { trpc: node, files: [] as Array<Record<string, unknown>[]> };
});
vi.mock('@/lib/trpc/client', () => ({ trpc }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined, replace: () => undefined }) }));
vi.mock('../../mark-paid', () => ({ useMarkPaid: () => ({ openMark: () => undefined, dialogs: null }) }));
vi.mock('@/lib/components/views', () => ({ downloadCsv: (_name: string, _columns: unknown, rows: Record<string, unknown>[]) => files.push(rows) }));
const buttons = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('@/lib/components', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  Button: (p: Record<string, unknown>) => {
    buttons.push(p);
    return createElement('button', { 'data-testid': p['data-testid'] as string }, p.children as never);
  },
}));

const { Transfers } = await import('../transfers');

type Props = ComponentProps<typeof Transfers>;
const Provider = I18nProvider as ComponentType<{ locale: 'he' | 'en' }>;
const row = (supplierId: string, supplierName: string, bank: object | null, notInFile: string | null) => ({
  supplierId, supplierName, supplierNameEn: null, bank, notInFile, payAgorot: 123_456_789, deductions: [], creditInOtherFile: false,
  invoices: [{ invoiceId: `i-${supplierId}`, number: 'HK-1', payAgorot: 123_456_789 }],
});
const BANK = { bankCode: '12', branchCode: '601', last4: '3579', holderName: null };
const DATA = {
  enabled: true, today: '2027-01-02', rows: [row('a', 'תנובה', BANK, null), row('b', 'מאפיית לחם ארץ', null, 'detailsMissing'), row('c', 'דגי הים', null, 'detailsUnreadable')],
  leftOut: [], plan: [], files: [], mark: [], markPaidEnabled: false, totalAgorot: 370_370_367,
  file: { hasCodes: true, keyOk: true, count: 1, totalAgorot: 123_456_789, lastDay: '2027-02-01', again: [] },
};
const plain = (html: string) => html.replace(/<[^>]*>/g, '|').replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\u00a0/g, ' ');
const draw = (isOwner: boolean, locale: 'he' | 'en' = 'he', data: object = DATA) =>
  renderToStaticMarkup(createElement(Provider, { locale }, createElement(Transfers, { data, ids: ['x'], leaveOut: [], isOwner } as unknown as Props)));
/** What the printed page keeps of one supplier's "no details". */
const details = (html: string) => [...html.matchAll(/<span[^>]*data-testid="transfer-no-details"[^>]*>(.*?)<\/(?:td|span><\/li|span><div)/g)].map((m) => m[1]!);
const printed = (html: string) => plain(html.replace(/<(span|a)[^>]*print:hidden[^>]*>.*?<\/\1>/g, '')).replace(/\|/g, '').trim();
const times = (text: string, part: string) => text.split(part).length - 1;

beforeEach(() => {
  buttons.length = 0;
  files.length = 0;
});

describe('beside missing bank details', () => {
  it('bookkeeping and management read who adds them, once in each place, on the desk and on the phone', () => {
    const html = draw(false);
    const places = details(html);
    expect(places).toHaveLength(4); // two suppliers, in the table and in the cards
    for (const p of places) expect(plain(p)).toMatch(/^אין פרטי בנק\|* · הבעלים מוסיפים אותם\|*$/);
    expect(html).not.toContain('href="/dashboard/suppliers/');
  });

  it('the owner has the link as before, and no sentence about the owner', () => {
    const html = draw(true);
    for (const p of details(html)) expect(plain(p).replace(/\|/g, ' ').trim()).toMatch(/^אין פרטי בנק\s+הוסיפו$/);
    expect(html).toContain('href="/dashboard/suppliers/b?tab=details#bank"');
    expect(html).not.toContain('הבעלים');
  });

  it.each([true, false])('on paper the two words alone, as before (owner: %s)', (isOwner) => {
    for (const p of details(draw(isOwner))) expect(printed(p)).toBe('אין פרטי בנק');
  });

  it.each([true, false])('in the file the two words alone, as before (owner: %s)', (isOwner) => {
    draw(isOwner);
    (buttons.find((b) => b['data-testid'] === 'transfers-csv')!.onClick as () => void)();
    expect(files[0]!.map((r) => r.bank)).toEqual([expect.stringContaining('הפועלים'), 'אין פרטי בנק', 'אין פרטי בנק']);
  });

  it('in English the same', () => {
    for (const p of details(draw(false, 'en'))) expect(plain(p)).toMatch(/^No bank details\|* · The owner adds them\|*$/);
  });
});

describe('the suppliers that are not in the bank\'s file', () => {
  const out = (html: string) => plain(/data-testid="bank-file-out".*?<\/div>/.exec(html)![0]);
  it('who cannot type bank details is not told to type them again, and reads once who does', () => {
    const words = out(draw(false));
    expect(words).not.toContain('הזינו');
    expect(words).toContain('פרטי הבנק לא נקראים');
    expect(times(words, 'הבעלים')).toBe(1);
  });
  it('the owner reads what to do, as before', () => {
    const words = out(draw(true));
    expect(words).toContain('פרטי הבנק לא נקראים, הזינו אותם שוב');
    expect(words).not.toContain('הבעלים');
  });
});
