import { describe, expect, it } from 'vitest';
import { fileKind, rangeFromAddress } from '../address';
import { dayFirst } from '../range';

describe('DS3-09 · the export address', () => {
  it('opens a range only when both days exist and are in order', () => {
    expect(rangeFromAddress({ from: '2026-12-01', to: '2026-12-31' })).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(rangeFromAddress({ from: '2026-12-31', to: '2026-12-01' })).toBeNull();
    expect(rangeFromAddress({ from: '2026-02-31', to: '2026-12-01' })).toBeNull();
    expect(rangeFromAddress({ from: '2026-12-01' })).toBeNull();
    expect(rangeFromAddress({ from: "2026-12-01' or 1", to: '2026-12-31' })).toBeNull();
  });
  it('an unknown file is the CSV', () => {
    expect(fileKind('uniform1000')).toBe('uniform1000');
    expect(fileKind(['rivhit', 'csv'])).toBe('rivhit');
    expect(fileKind('exe')).toBe('csv');
    expect(fileKind(undefined)).toBe('csv');
  });
  it('the range in words is day first', () => {
    expect(dayFirst('2026-12-01')).toBe('01.12.2026');
  });
});
