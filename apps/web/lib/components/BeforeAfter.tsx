'use client';

import type { ReactNode } from 'react';
import { useDir } from '@/lib/i18n/client';

/**
 * An old value and the new one, read along the page: old ← new in Hebrew, old → new in English (as `PriceMove`).
 * The pair is isolated in the page's direction and each value by itself, so the marks inside ₪ and % strings
 * cannot turn it around. No screen draws this arrow by hand (lib/i18n/__tests__/old-to-new.test.ts).
 */
export function BeforeAfter({ from, to }: { from: ReactNode; to: ReactNode }) {
  const dir = useDir();
  return (
    <bdi dir={dir} className="tabular-nums">
      <bdi>{from}</bdi> {dir === 'rtl' ? '←' : '→'} <bdi>{to}</bdi>
    </bdi>
  );
}
