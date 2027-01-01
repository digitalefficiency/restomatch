export interface LeakGroup {
  key: string;
  label: string | null;
  labelEn: string | null;
  leakIls: number;
  count: number;
}

export interface LeakGrouped {
  /** The groups with a leak now, largest first (the shown page of them). */
  rows: readonly LeakGroup[];
  /** The same groups in the comparison period; null when nothing is compared. */
  previous: readonly LeakGroup[] | null;
  /** What the groups past the shown page add up to. */
  otherIls: number;
  otherCount: number;
}

export interface LeakRow extends LeakGroup {
  /** The same group before, in shekels; null when there is no base to compare with. */
  previousIls: number | null;
}

const agorot = (ils: number) => Math.round(ils * 100);

/**
 * The rows of "דליפה לפי" (UNSLOP-04, item 11). After the groups that leak now come those whose leak fell
 * to zero ("חד״פ מהיר, ירידה של 156 ₪"), so every change is in the list. Groups past the shown page are one
 * last row (`hasOther`), and it carries their earlier leak too: Σ rows is always the groups' total.
 */
export function leakRows(grouped: LeakGrouped, hasBase: boolean): { rows: LeakRow[]; hasOther: boolean } {
  const previous = hasBase ? grouped.previous : null;
  const before = new Map((previous ?? []).map((r) => [r.key, r.leakIls]));
  const shown = new Set(grouped.rows.map((r) => r.key));
  const rows: LeakRow[] = grouped.rows.map((r) => ({ ...r, previousIls: previous ? (before.get(r.key) ?? 0) : null }));
  const gone = (previous ?? []).filter((r) => !shown.has(r.key) && agorot(r.leakIls) > 0);
  const hasOther = agorot(grouped.otherIls) > 0;
  if (hasOther) {
    // A group missing from the page may still leak inside the remainder: never called "fell to zero".
    const previousIls = previous ? gone.reduce((sum, r) => sum + agorot(r.leakIls), 0) / 100 : null;
    rows.push({ key: '__other', label: null, labelEn: null, leakIls: grouped.otherIls, count: grouped.otherCount, previousIls });
  } else {
    for (const r of [...gone].sort((a, b) => b.leakIls - a.leakIls)) rows.push({ ...r, leakIls: 0, count: 0, previousIls: r.leakIls });
  }
  return { rows, hasOther };
}
