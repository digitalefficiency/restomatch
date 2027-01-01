'use client';

import { periodHref } from './period-nav';
import { StageNav } from './stage-nav';
import type { Period, Stage } from './logic';

/** The stages above "מה קרה": plain links back to the desk. */
export function StageNavLinks({
  totals,
  period,
  unsent,
}: {
  totals: Record<Stage, { count: number; agorot: number }>;
  period: Period;
  unsent: { count: number; agorot: number };
}) {
  return <StageNav totals={totals} current={null} history hrefOf={(tab) => periodHref(period, tab)} unsent={unsent} />;
}
