'use client';

import { periodHref } from './period-nav';
import { StageNav } from './stage-nav';
import type { Period, Stage, StageTotal } from './logic';

/** The stages above "מה קרה": plain links back to the desk. */
export function StageNavLinks({
  totals,
  period,
  unsent,
}: {
  totals: Record<Stage, StageTotal>;
  period: Period;
  unsent: { count: number; agorot: number };
}) {
  return <StageNav totals={totals} current={null} history hrefOf={(tab) => periodHref(period, tab)} unsent={unsent} />;
}
