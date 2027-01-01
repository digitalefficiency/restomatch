import { describe, expect, it } from 'vitest';
import { legacyAnchor, resolveSupplierTab, supplierTabs } from '../[id]/tab-model';
import { formatLeft, rhythmParts } from '../[id]/rhythm';
import { fromFirstPurchase } from '../[id]/spend';

describe('W2-11 · 5 supplier tabs, every old ?tab= resolves', () => {
  it('has 5 tabs with the ledger, 4 without', () => {
    expect(supplierTabs({ ledger: true })).toEqual(['overview', 'prices', 'orders', 'ledger', 'details']);
    expect(supplierTabs({ ledger: false })).toEqual(['overview', 'prices', 'orders', 'details']);
  });

  it.each([
    [undefined, 'overview'],
    ['bogus', 'overview'],
    ['leak', 'overview'],
    ['catalog', 'prices'],
    ['contract', 'prices'],
    ['schedule', 'details'],
    ['details', 'details'],
    ['orders', 'orders'],
    ['ledger', 'ledger'],
  ])('?tab=%s → %s', (raw, tab) => {
    expect(resolveSupplierTab(raw, { ledger: true })).toBe(tab);
  });

  it('the ledger falls back to the overview when it is off', () => {
    expect(resolveSupplierTab('ledger', { ledger: false })).toBe('overview');
  });

  it('legacy tabs scroll to their section', () => {
    expect(legacyAnchor('schedule')).toBe('days-and-times');
    expect(legacyAnchor('leak')).toBe('leak-card');
    expect(legacyAnchor('orders')).toBeNull();
  });
});

describe('W2-11 · the order-rhythm line (Asia/Jerusalem, 24 h)', () => {
  it('"הזמנה עד ב׳ 12:00 (בעוד 2:10) · משלוח ג׳ 27.10.2026 · 09:30"', () => {
    // Mon 26.10.2026 12:00 IL (UTC+2) = 10:00Z; delivery Tue 27.10, local midnight = 26.10 22:00Z.
    const parts = rhythmParts(
      { cutoffAt: '2026-10-26T10:00:00.000Z', minutesLeft: 130, deliveryAt: '2026-10-26T22:00:00.000Z', deliveryTime: '09:30', tz: 'Asia/Jerusalem' },
      'he',
    );
    expect(parts).toEqual({ cutoff: 'ב׳ 12:00', left: '2:10', delivery: 'ג׳ 27.10.2026 · 09:30' });
  });

  it('a delivery without a saved time is the day alone', () => {
    const parts = rhythmParts(
      { cutoffAt: '2026-10-26T10:00:00.000Z', minutesLeft: 130, deliveryAt: '2026-10-26T22:00:00.000Z', deliveryTime: null, tz: 'Asia/Jerusalem' },
      'en',
    );
    expect(parts.delivery).toBe('Tue 27/10/2026');
  });

  it('long waits read in days', () => {
    expect(formatLeft(3 * 24 * 60 + 5, 'he')).toBe('3 ימים');
    expect(formatLeft(59, 'en')).toBe('0:59');
  });
});

describe('W2-11 · deterministic delivery-day label (no ICU hydration mismatch)', () => {
  it('builds the same string from numeric parts on any runtime', async () => {
    const { deliveryDayLabel } = await import('../delivery-label');
    // Wed 11.11.2026, local midnight Asia/Jerusalem = 10.11 22:00Z.
    expect(deliveryDayLabel('2026-11-10T22:00:00.000Z', 'en')).toBe('Wed 11/11/2026');
    expect(deliveryDayLabel('2026-11-10T22:00:00.000Z', 'he')).toBe('ד׳ 11.11.2026');
  });

  it('a saved arrival time follows "·"; without one the day stands alone (UNSLOP item 22)', async () => {
    const { deliveryLabel } = await import('../delivery-label');
    // Sun 03.01.2027, local midnight Asia/Jerusalem = 02.01 22:00Z: the year turns with the local day.
    expect(deliveryLabel({ at: '2027-01-02T22:00:00.000Z', time: '06:00' }, 'he')).toBe('א׳ 03.01.2027 · 06:00');
    expect(deliveryLabel({ at: '2027-01-02T22:00:00.000Z', time: null }, 'he')).toBe('א׳ 03.01.2027');
    expect(deliveryLabel({ at: '2027-01-02T22:00:00.000Z', time: '06:00' }, 'en')).toBe('Sun 03/01/2027 · 06:00');
  });
});

describe('UNSLOP-06 · the purchases chart starts at the first month with purchases', () => {
  const months = (...agorot: number[]) => agorot.map((a, i) => ({ month: `2026-${String(i + 7).padStart(2, '0')}`, agorot: a }));

  it('drops the empty months before the first purchase, and only those', () => {
    expect(fromFirstPurchase(months(0, 0, 1453600, 0, 1808100, 1465900)).map((m) => m.month)).toEqual(['2026-09', '2026-10', '2026-11', '2026-12']);
  });

  it('leaves a full period as it is', () => {
    expect(fromFirstPurchase(months(1, 2, 3, 4, 5, 6))).toHaveLength(6);
  });

  it('no purchases at all is an empty chart, not six empty bars', () => {
    expect(fromFirstPurchase(months(0, 0, 0, 0, 0, 0))).toEqual([]);
    expect(fromFirstPurchase([])).toEqual([]);
  });
});
