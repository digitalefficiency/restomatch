import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { failedReadNotice, isErrorNotice, onRegisterError } from '../_capture';
import { he } from '@/lib/i18n/messages/receiving/delivery.he';

// The components are compiled with the classic JSX runtime in vitest (as in read-only.test).
(globalThis as unknown as { React?: typeof React }).React = React;
const { InvoiceScan } = await import('@/app/showcase/receiver/_steps/InvoiceScan');

describe('after the photo: registration and the OCR read (pilot)', () => {
  it('a registration error is an explicit retry state — never a silent count without the invoice', () => {
    const photo = { url: 'blob:x', filename: 'inv.jpg', publicUrl: 'https://scans/inv.jpg?token=1' };
    const s = onRegisterError(photo);
    expect(s.step).toBe('SCAN_INVOICE');
    expect(s.retry).toBe(photo); // one tap re-sends the same scan (registerInvoice is idempotent, M8)
    expect(he.delivery.scan.registerFailed).toBe('החשבונית לא נשמרה — צלמו שוב');
  });

  it("'ocr_disabled' is calm receiver copy, not an error", () => {
    expect(failedReadNotice('ocr_disabled')).toBe('disabled');
    expect(isErrorNotice('disabled')).toBe(false);
    expect(he.delivery.processing.ocrDisabled).toBe('קריאה אוטומטית אינה פעילה בחשבון זה — המשיכו מול ההזמנה');
    expect(failedReadNotice('quota_exceeded')).toBe('quota');
    expect(failedReadNotice('extraction_failed')).toBe('failed');
    expect(failedReadNotice(null)).toBe('failed');
    expect(isErrorNotice('failed')).toBe(true);
  });
});

describe('the photo step: one input, and the demo keeps its own (UI-12)', () => {
  const step = (props: Partial<Parameters<typeof InvoiceScan>[0]>) =>
    renderToStaticMarkup(createElement(InvoiceScan, { supplierName: 'ספק', image: null, onCapture: () => undefined, ...props }));
  const inputs = (html: string) => html.match(/<input[^>]*>/g) ?? [];

  it('the demo draws its own, at rest the rear camera', () => {
    const [input, ...rest] = inputs(step({ onBack: () => undefined }));
    expect(rest).toEqual([]);
    expect(input).toMatch(/type="file"/);
    expect(input).toMatch(/capture="environment"/);
    expect(input).toMatch(/accept="image\/\*"/);
  });

  it('the live flow keeps the input, so that the first press opens the camera: the step draws none', () => {
    const html = step({ input: { element: createElement('input'), pick: () => undefined }, onNoInvoice: () => undefined });
    expect(inputs(html)).toEqual([]);
    // Whoever closes the camera stands here, with every way of the step.
    for (const id of ['scan-capture', 'scan-upload-file', 'scan-no-invoice']) expect(html).toContain(`data-testid="${id}"`);
  });

  it('a photo that was chosen before the step was drawn is there with its first frame', () => {
    const html = step({ input: { element: createElement('input'), pick: () => undefined }, picked: { file: new File(['x'], 'a.jpg', { type: 'image/jpeg' }), n: 1 } });
    expect(html).toContain(he.delivery.scan.checking);
    expect(html).not.toContain('data-testid="scan-capture"');
  });
});
