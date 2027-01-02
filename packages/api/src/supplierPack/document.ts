import { isolated } from '../orders/document/bidi';
import type { SupplierPack } from './load';
import { dayText, perUnit, priceText, sumText } from './text';

/**
 * AU-22 · the copy that may leave the restaurant, as plain blocks: the sections the owner
 * chose, in Hebrew (it goes to an Israeli supplier). The PDF draws exactly these strings; a name keeps its own direction (`isolated`).
 */
export const PACK_SECTIONS = ['purchases', 'prices', 'risen', 'agreed', 'record', 'deliveries'] as const;
export type PackSection = (typeof PACK_SECTIONS)[number];
/** Owner decision OD-C8: price history, agreed against billed, and our record. */
export const SHARED_BY_DEFAULT: readonly PackSection[] = ['prices', 'agreed', 'record'];

const UNKNOWN = 'אין מספיק נתונים';
const BASIS = 'לפני מע״מ';

export type PackBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'line'; text: string }
  | { kind: 'fact'; label: string; value: string }
  /** `widths` are shares of the page, from the right. */
  | { kind: 'table'; widths: number[]; head: string[]; rows: string[][] };

export interface PackDocument {
  title: string;
  meta: string[];
  footer: string;
  blocks: PackBlock[];
}

const percent = (x: number) => `${Math.abs(Math.round(x * 1000) / 10)}%`;
const changeText = (x: number | null) => (x === null ? UNKNOWN : Math.abs(x) < 0.0005 ? 'ללא שינוי' : `${x > 0 ? 'עלה' : 'ירד'} ${percent(x)}`);
const unitPrice = (ils: number, unit: string | null) => [priceText(ils), perUnit(unit)].filter(Boolean).join(' ');
const linesText = (n: number) => (n === 1 ? 'שורה אחת' : `${n} שורות`);
const monthText = (month: string) => month.split('-').reverse().join('.');

const SECTION: Record<PackSection, (p: SupplierPack) => PackBlock[]> = {
  purchases: (p) => [
    { kind: 'heading', text: 'מה נקנה' },
    { kind: 'fact', label: `רכש בתקופה, ${BASIS}`, value: p.spend.totalAgorot === null ? UNKNOWN : sumText(p.spend.totalAgorot) },
    ...(p.spend.totalAgorot === null ? [] : [{ kind: 'table' as const, widths: [0.5, 0.5], head: ['חודש', `רכש, ${BASIS}`], rows: p.spend.months.map((m) => [monthText(m.month), m.agorot === null ? UNKNOWN : sumText(m.agorot)]) }]),
  ],
  prices: (p) => [
    { kind: 'heading', text: 'מחירים שחויבו, אז ועכשיו' },
    p.prices.length === 0
      ? { kind: 'line', text: UNKNOWN }
      : {
          kind: 'table',
          widths: [0.4, 0.2, 0.22, 0.18],
          head: ['מוצר', 'בתחילת התקופה', 'בסוף התקופה', 'שינוי'],
          rows: p.prices.map((i) => [isolated(i.name), i.first === null ? '—' : priceText(i.first), unitPrice(i.last, i.unit), changeText(i.change)]),
        },
    { kind: 'line', text: `המחירים ${BASIS}.` },
  ],
  risen: (p) => [
    { kind: 'heading', text: 'מחירים שעלו' },
    ...(p.risen.items.length === 0
      ? [{ kind: 'line' as const, text: 'לא נמצאה עלייה שנשמרה.' }]
      : [
          {
            kind: 'table' as const,
            widths: [0.34, 0.15, 0.2, 0.13, 0.18],
            head: ['מוצר', 'לפני', 'עכשיו', 'שינוי', 'הערכה לחודש'],
            rows: p.risen.items.map((i) => [isolated(i.name), priceText(i.from), unitPrice(i.to, i.unit), changeText(i.change), i.monthlyAgorot === null ? UNKNOWN : sumText(i.monthlyAgorot)]),
          },
          { kind: 'fact' as const, label: `סך הכול בחודש (הערכה), ${BASIS}`, value: p.risen.totalAgorot === null ? UNKNOWN : sumText(p.risen.totalAgorot) },
          { kind: 'line' as const, text: 'ההערכה אינה חלק מהפערים שבחשבוניות.' },
        ]),
  ],
  agreed: (p) => [
    { kind: 'heading', text: 'המחיר שסוכם מול המחיר שחויב' },
    ...(!p.agreed || p.agreed.items.length === 0
      ? [{ kind: 'line' as const, text: 'עדיין אין מחיר שסוכם.' }]
      : [
          {
            kind: 'table' as const,
            widths: [0.32, 0.2, 0.16, 0.14, 0.18],
            head: ['מוצר', 'המחיר שסוכם', 'חויב לאחרונה', 'מעל הסיכום', `פער, ${BASIS}`],
            rows: p.agreed.items.map((i) => [
              i.endsOn ? `${isolated(i.name)} (עד ${dayText(i.endsOn)})` : isolated(i.name),
              unitPrice(i.agreed, i.unit),
              i.lastPaid === null ? '—' : priceText(i.lastPaid),
              i.lines === 0 ? '—' : linesText(i.lines),
              i.lines === 0 ? '—' : sumText(i.overAgorot),
            ]),
          },
          { kind: 'fact' as const, label: `חויב מעל המחיר שסוכם, ${BASIS}`, value: sumText(p.agreed.overAgorot) },
          // The same line can be in both sums; the supplier's copy calls the leak by its name here, "פערים בחשבוניות".
          ...(p.agreed.lines > 0 ? [{ kind: 'line' as const, text: 'יכול להופיע גם בפערים בחשבוניות.' }] : []),
        ]),
  ],
  record: (p) => {
    const counted = (x: { count: number; agorot: number }) => (x.count === 0 ? 'אין' : `${x.count} · ${sumText(x.agorot)}`);
    const r = p.record;
    return [
      { kind: 'heading', text: 'הרישום שלנו' },
      { kind: 'fact', label: 'פערים בחשבוניות', value: r.leakAgorot === null ? UNKNOWN : r.leakCount === 0 ? 'אין' : `${r.leakCount} · ${sumText(r.leakAgorot)}` },
      { kind: 'fact', label: 'בקשות זיכוי שנשלחו', value: counted(r.sent) },
      { kind: 'fact', label: 'זיכויים שהתקבלו', value: counted(r.credited) },
      { kind: 'fact', label: 'ימים עד זיכוי, חציון', value: r.medianDays === null ? UNKNOWN : String(r.medianDays) },
      { kind: 'fact', label: 'מחכות לתשובה יותר משבוע', value: counted(r.waiting) },
    ];
  },
  deliveries: (p) => [
    { kind: 'heading', text: 'אספקות מלאות' },
    { kind: 'line', text: p.deliveries.share === null ? UNKNOWN : `${percent(p.deliveries.share)} משורות ההזמנה הגיעו מלאות (${p.deliveries.full} מתוך ${p.deliveries.lines}).` },
  ],
};

export function packDocument(pack: SupplierPack, sections: readonly PackSection[] = SHARED_BY_DEFAULT): PackDocument {
  const chosen = PACK_SECTIONS.filter((s) => sections.includes(s) && !(s === 'agreed' && pack.agreed === null));
  return {
    title: `סיכום לפגישה: ${isolated(pack.supplier.name)}`,
    meta: [isolated(pack.restaurant), `${dayText(pack.from)}–${dayText(pack.to)} · הוכן ב-${dayText(pack.preparedOn)}`],
    footer: `הוכן על ידי RestoMatch עבור ${isolated(pack.restaurant)}`,
    blocks: chosen.flatMap((s) => SECTION[s](pack)),
  };
}
