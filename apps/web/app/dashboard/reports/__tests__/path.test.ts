import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { THIN_BASE_INVOICES } from '@/lib/components/hero/model';
import { closedPathParts, pathParts } from '../monthly/path';

const states = { undecided: 40130, to_offset: 30000, to_send: 20000, requested: 10000, disputed: 5000, credited: 3000, recovered: 2000, waived: 0 };
const total = 110130;
const sum = (parts: { agorot: number }[]) => parts.reduce((s, p) => s + p.agorot, 0);

describe('"מה קרה לכסף" as one path (DS3-08)', () => {
  it('four parts in order add up to the number, and each leads to its list', () => {
    const parts = pathParts({ states, heroAgorot: total }, { tracked: true });
    expect(parts.map((p) => [p.key, p.agorot, p.href])).toEqual([
      ['undecided', 40130, '/dashboard/approvals'],
      ['decided', 50000, '/dashboard/recovery?tab=send'],
      ['sent', 18000, '/dashboard/recovery?tab=track'],
      ['returned', 2000, '/dashboard/recovery?tab=history'],
    ]);
    expect(sum(parts)).toBe(total);
  });
  it('money given up, and money no part explains, are named and still add up', () => {
    const parts = pathParts({ states: { ...states, waived: 700 }, heroAgorot: total + 750 }, { tracked: true });
    expect(parts.slice(4).map((p) => [p.key, p.agorot])).toEqual([['waived', 700], ['other', 50]]);
    expect(sum(parts)).toBe(total + 750);
  });
  it('without the tracking of credits, sent and returned are unknown and not shown as 0', () => {
    const none = { ...states, requested: 0, disputed: 0, credited: 0, recovered: 0 };
    const parts = pathParts({ states: none, heroAgorot: 90130 }, { tracked: false });
    expect(parts.map((p) => [p.key, p.href])).toEqual([['undecided', '/dashboard/approvals'], ['decided', '/dashboard/leaks/claims']]);
    expect(sum(parts)).toBe(90130);
  });
});

it('the e-mail, the WhatsApp text and the PDF leave the percent out under the same number of invoices as the screen', () => {
  const src = readFileSync(join(__dirname, '../../../../../../packages/api/src/reports/monthly.ts'), 'utf8');
  expect(Number(/REPORT_PCT_MIN_INVOICES = (\d+)/.exec(src)?.[1])).toBe(THIN_BASE_INVOICES);
});

describe('the parts of a closed month', () => {
  const closing = { states, heroAgorot: total };
  it('stay as they were at the closing, each with today beside it only where it moved', () => {
    const today = { states: { ...states, undecided: 0, recovered: 2000 + 40130 - 500 }, heroAgorot: total - 500 };
    const parts = closedPathParts(closing, today, { tracked: true });
    expect(sum(parts)).toBe(total);
    expect(parts.map((p) => [p.key, p.agorot, p.todayAgorot])).toEqual([
      ['undecided', 40130, 0],
      ['decided', 50000, null],
      ['sent', 18000, null],
      ['returned', 2000, 41630],
    ]);
  });
  it('a part that came up only later stands at 0 at the closing', () => {
    const parts = closedPathParts(closing, { states: { ...states, undecided: 40000, waived: 130 }, heroAgorot: total }, { tracked: true });
    expect(parts.find((p) => p.key === 'waived')).toMatchObject({ agorot: 0, todayAgorot: 130 });
    expect(sum(parts)).toBe(total);
  });
});
