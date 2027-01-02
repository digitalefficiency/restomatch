import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { createTranslator } from '@/lib/i18n/translate';
import { overview } from '@/lib/i18n/messages/overview';

vi.mock('../reopen-receipt', () => ({ ReopenReceipt: () => null }));
(globalThis as unknown as { React?: unknown }).React = React;
const { ReceiptView } = await import('../receipt-view');

type Props = Parameters<typeof ReceiptView>[0];

it('a closed receipt: a weighed line inside the tolerance is not marked as short, a missing unit is', () => {
  const line = (grLineId: string, orderedQty: string, qtyReceived: string) => ({ grLineId, productName: grLineId, productNameEn: null, unit: 'ק״ג', orderedQty, qtyReceived, qtyRejected: '0' });
  const receipt = {
    status: 'partial',
    receivedAt: new Date('2027-01-02T08:00:00.000Z'),
    lines: [line('עגבניות', '10', '9.86'), line('בצל', '10', '9'), line('חסה', '4', '4')],
  } as unknown as Props['receipt'];
  const html = renderToStaticMarkup(
    React.createElement(ReceiptView, { receipt, poId: 'po', canReopen: false, supplierName: 'ספק', tolerance: { qtyPercent: 0.03, qtyAbsolute: 1 }, t: createTranslator('he', overview), locale: 'he' }),
  );
  const marked = html.split('<tr').filter((row) => row.includes('text-warn'));
  expect(marked).toHaveLength(1);
  expect(marked[0]).toContain('בצל');
});
