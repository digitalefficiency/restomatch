import { TRANSFERS_MAX } from '@restomatch/api/bank';

/** The chosen invoices in the address of the transfer list, so a reload and "back" keep them. */
const PATH = '/dashboard/approvals/pay-run/transfers';
const bare = (id: string) => id.replaceAll('-', '');
const dashed = (h: string) => h.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

/** 32 hex digits each, with no separator: 200 of them stay under any address limit. */
export const transfersHref = (ids: readonly string[], leaveOut: readonly string[] = []): string =>
  `${PATH}?i=${ids.map(bare).join('')}${leaveOut.length > 0 ? `&o=${leaveOut.map((k) => `${k[0]}${bare(k.slice(k.indexOf(':') + 1))}`).join('')}` : ''}`;

/** The ids back, without repeats; an address that is not one of ours has none. */
export function idsFrom(param: string | string[] | undefined): string[] {
  if (typeof param !== 'string' || !/^([0-9a-f]{32})+$/.test(param)) return [];
  const ids = param.match(/.{32}/g)!.map(dashed);
  return [...new Set(ids)].slice(0, TRANSFERS_MAX);
}

/** What the person took out of this payment (`credit:<id>` / `gap:<id>`), from the same address. */
export function leaveOutFrom(param: string | string[] | undefined): string[] {
  if (typeof param !== 'string' || !/^([cg][0-9a-f]{32})+$/.test(param)) return [];
  return [...new Set(param.match(/.{33}/g)!.map((k) => `${k[0] === 'c' ? 'credit' : 'gap'}:${dashed(k.slice(1))}`))];
}
