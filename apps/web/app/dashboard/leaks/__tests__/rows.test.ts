import { describe, expect, it } from 'vitest';
import { leakRows, type LeakGroup } from '../rows';

const g = (key: string, leakIls: number, count = 1): LeakGroup => ({ key, label: key, labelEn: null, leakIls, count });
const agorot = (rows: { leakIls: number }[]) => rows.reduce((s, r) => s + Math.round(r.leakIls * 100), 0);

describe('leakRows ("דליפה לפי", UNSLOP-04)', () => {
  it('a supplier whose leak fell to zero joins the list, after the ones that leak now', () => {
    const { rows, hasOther } = leakRows(
      { rows: [g('a', 311.94), g('b', 77.36)], previous: [g('a', 47.0), g('gone-small', 3.5), g('gone', 156.2)], otherIls: 0, otherCount: 0 },
      true,
    );
    expect(hasOther).toBe(false);
    expect(rows.map((r) => [r.key, r.leakIls, r.previousIls])).toEqual([
      ['a', 311.94, 47.0],
      ['b', 77.36, 0],
      ['gone', 0, 156.2],
      ['gone-small', 0, 3.5],
    ]);
    // The added rows are zero: the total is the leak's own.
    expect(agorot(rows)).toBe(38930);
  });

  it('no base: no row is compared and none is added', () => {
    const { rows } = leakRows({ rows: [g('a', 10)], previous: [g('gone', 5)], otherIls: 0, otherCount: 0 }, false);
    expect(rows).toEqual([{ ...g('a', 10), previousIls: null }]);
    expect(leakRows({ rows: [g('a', 10)], previous: null, otherIls: 0, otherCount: 0 }, true).rows[0]!.previousIls).toBeNull();
  });

  it('with groups past the shown page, the missing ones are in the remainder and never called zero', () => {
    const { rows, hasOther } = leakRows({ rows: [g('a', 10)], previous: [g('a', 4), g('hidden', 2.25), g('gone', 1)], otherIls: 3.1, otherCount: 7 }, true);
    expect(hasOther).toBe(true);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ key: '__other', leakIls: 3.1, count: 7, previousIls: 3.25 });
    expect(agorot(rows)).toBe(1310);
  });
});
