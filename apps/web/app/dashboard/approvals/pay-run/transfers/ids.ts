import { TRANSFERS_MAX } from '@restomatch/api/bank';

/** The chosen invoices in the address of the transfer list, so a reload and "back" keep them. */
const PATH = '/dashboard/approvals/pay-run/transfers';

/** 32 hex digits each, with no separator: 200 of them stay under any address limit. */
export const transfersHref = (ids: readonly string[]): string => `${PATH}?i=${ids.map((id) => id.replaceAll('-', '')).join('')}`;

/** The ids back, without repeats; an address that is not one of ours has none. */
export function idsFrom(param: string | string[] | undefined): string[] {
  if (typeof param !== 'string' || !/^([0-9a-f]{32})+$/.test(param)) return [];
  const ids = param.match(/.{32}/g)!.map((h) => h.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'));
  return [...new Set(ids)].slice(0, TRANSFERS_MAX);
}
