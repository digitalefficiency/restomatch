import { LEAK_EXCLUDED_TYPES } from '@restomatch/charts';
import type { approvals } from '@/lib/i18n/messages/approvals';
import type { overview } from '@/lib/i18n/messages/overview';
import type { Translator } from '@/lib/i18n/translate';
import { discrepancyLabel } from '../approvals/vocab';

/** Two kinds of gap and one thing to a reader: an ordered line that was not billed, and units that did not come and were not billed. */
const NOT_BILLED: ReadonlySet<string> = new Set(['MISSING_ON_INVOICE', 'QTY_SHORT']);

/** What is not counted, under "how we got to this sum": the ONE exclusion list behind the leak, and a duplicate the team marked "not a duplicate". */
export function notCounted(ta: Translator<(typeof approvals)['he']>, th: Translator<(typeof overview)['he']>): string[] {
  const kinds = LEAK_EXCLUDED_TYPES.map((type) => (NOT_BILLED.has(type) ? th('hero.calcNotBilled') : discrepancyLabel(ta, type)));
  return [...new Set(kinds), th('hero.calcNotDuplicate')];
}
