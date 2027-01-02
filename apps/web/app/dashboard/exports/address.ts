import { rangeError } from './range';

/** The files this screen makes: the two of `exports`, then the three of the accounting packages. */
export const PACKAGE_KINDS = ['hashavshevet', 'priority', 'rivhit'] as const;
export const FILE_KINDS = ['csv', 'uniform1000', ...PACKAGE_KINDS] as const;
export type PackageKind = (typeof PACKAGE_KINDS)[number];
export type FileKind = (typeof FILE_KINDS)[number];

export const isPackageKind = (k: FileKind): k is PackageKind => (PACKAGE_KINDS as readonly string[]).includes(k);

type Param = string | string[] | undefined;
const one = (v: Param) => (Array.isArray(v) ? v[0] : v) ?? '';

/** A calendar day that exists ("2026-02-31" does not). */
function isDay(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** `?from=&to=` when both are days in order, else null (the screen picks the month itself). */
export function rangeFromAddress(sp: Record<string, Param>): { from: string; to: string } | null {
  const from = one(sp.from);
  const to = one(sp.to);
  return isDay(from) && isDay(to) && !rangeError(from, to) ? { from, to } : null;
}

export function fileKind(v: Param): FileKind {
  const k = one(v);
  return (FILE_KINDS as readonly string[]).includes(k) ? (k as FileKind) : 'csv';
}
