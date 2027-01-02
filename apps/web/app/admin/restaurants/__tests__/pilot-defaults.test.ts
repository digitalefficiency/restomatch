import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * AU-01 · the pilot flag set lives in two places (the admin "pilot" button and
 * the pilot-setup script). They must never drift. AD1 (the owner's decision): price
 * alerts, VAT at risk, the pay run and consolidated invoices are in both. Each waited for
 * its own package (#219, W2-03, G-04), and a receiver gets no ₪ of any (automations.test.ts).
 */
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

function arrayAfter(src: string, name: string): string[] {
  const m = new RegExp(`${name}[^=]*=\\s*\\[([^\\]]*)\\]`).exec(src);
  if (!m) throw new Error(`${name} not found`);
  return [...m[1]!.matchAll(/'([A-Za-z]+)'/g)].map((x) => x[1]!);
}

const panel = arrayAfter(read('../[id]/FeaturesPanel.tsx'), 'PILOT_DEFAULTS');
const script = arrayAfter(read('../../../../../../packages/db/scripts/pilot-config.ts'), 'PILOT_FEATURES');

describe('pilot defaults parity', () => {
  it('FeaturesPanel PILOT_DEFAULTS === pilot-config PILOT_FEATURES (same keys, same order)', () => {
    expect(panel.length).toBeGreaterThanOrEqual(10);
    expect(panel).toEqual(script);
  });

  it('a first restaurant starts with the four AD1 added', () => {
    expect(panel).toEqual(expect.arrayContaining(['priceAlerts', 'vatAtRisk', 'payRun', 'consolidatedMatch']));
  });
});
