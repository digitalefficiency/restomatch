/**
 * W3-06 · pure rules behind /pricing (no React), shared with the unit tests.
 */

/** Plan-aware CTA: lands on the lead form with the plan in the query (attribution reads it). */
export function planCtaHref(planKey: string): string {
  return `/?plan=${encodeURIComponent(planKey)}#lead`;
}

/**
 * Phone order of the plan cards: the recommended plan first (it reads as the
 * preselected choice), the rest in their ladder order. md+ ignores this.
 */
export function planDisplayOrder(keys: readonly string[], highlightKey: string | undefined): string[] {
  if (!highlightKey || !keys.includes(highlightKey)) return [...keys];
  return [highlightKey, ...keys.filter((k) => k !== highlightKey)];
}

interface PlanFeatures {
  key: string;
  features: readonly string[];
}

/**
 * What a ladder card (md+) lists beyond its limits; the compare table under the
 * cards has the full list. A trial with everything Pro has lists nothing (its
 * tagline says so), any other plan with everything Pro has says it in one line
 * plus its extras, and every other plan lists its own features.
 */
export function planDifferences(
  plan: PlanFeatures,
  plans: readonly PlanFeatures[],
): { allOfPro: boolean; features: string[] } {
  const pro = plans.find((p) => p.key === 'pro')?.features ?? [];
  const hasAllOfPro = plan.key !== 'pro' && pro.length > 0 && pro.every((f) => plan.features.includes(f));
  if (!hasAllOfPro) return { allOfPro: false, features: [...plan.features] };
  return { allOfPro: plan.key !== 'trial', features: plan.features.filter((f) => !pro.includes(f)) };
}
