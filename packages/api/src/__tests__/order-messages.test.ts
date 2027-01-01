import { describe, expect, it } from 'vitest';
import { ordersAutopilotEn, ordersAutopilotHe } from '../orders/messages';

/**
 * W3-09 / AU-11 · every autopilot notice is ₪-free and uses partner wording
 * (GLOSSARY §1–2). Renders every entry with sample arguments and scans it.
 */
function render(bundle: Record<string, unknown>): string[] {
  return Object.entries(bundle).map(([, v]) =>
    typeof v === 'function' ? (v as (...a: unknown[]) => string)('תנובה', 9, '14:00') : String(v),
  );
}

const he = render(ordersAutopilotHe);
const en = render(ordersAutopilotEn);

describe('order autopilot notices', () => {
  it('carry no ₪ and no 2-decimal amount', () => {
    for (const s of [...he, ...en]) {
      expect(s).not.toMatch(/₪|ILS|NIS/);
      expect(s).not.toMatch(/\d+\.\d{2}(?!\d)/);
    }
  });

  it('Hebrew uses partner wording only', () => {
    const banned = [/דריש|דרוש|נדרש/, /תביע|לתבוע|נתבע/, /מחלוק/, /(^|[^א-ת])חוב(?![א-ת])/, /איחור/, /דליפ|דלף/, /חריג/, /עליכם|לאלתר|יש להעביר/, /מכתבי? זיכוי/];
    for (const s of he) for (const re of banned) expect(s, s).not.toMatch(re);
    expect(ordersAutopilotHe.backorderBilledInFull('עגבניות')).toContain('בקשת זיכוי');
  });

  it('English uses partner wording only', () => {
    const banned = [/\bclaim/i, /\bdisput/i, /\bowe[sd]?\b/i, /\boverdue/i, /\bleak/i, /\bdemand/i];
    for (const s of en) for (const re of banned) expect(s, s).not.toMatch(re);
  });

  it('he and en have the same keys', () => {
    expect(Object.keys(ordersAutopilotEn).sort()).toEqual(Object.keys(ordersAutopilotHe).sort());
  });

  it('the prepared title names supplier, count and cut-off', () => {
    expect(ordersAutopilotHe.preparedTitle('תנובה', 9, '14:00')).toBe('טיוטת הזמנה מוכנה לתנובה · 9 פריטים · שלחו עד 14:00');
    expect(ordersAutopilotHe.preparedTitle('תנובה', 9, null)).toBe('טיוטת הזמנה מוכנה לתנובה · 9 פריטים');
  });

  it('the line beside the link says only a tap sends it', () => {
    expect(ordersAutopilotHe.preparedCta).toBe('נשלחת לספק רק בלחיצה שלכם · פתחו את הטיוטה');
    expect(ordersAutopilotEn.preparedCta).toBe('Sent to the supplier only on your tap · open the draft');
  });

  it('one item reads as one', () => {
    expect(ordersAutopilotHe.preparedTitle('תנובה', 1, null)).toBe('טיוטת הזמנה מוכנה לתנובה · פריט אחד');
    expect(ordersAutopilotHe.preparedTomorrowTitle('תנובה', 1, null, '2026-10-29')).toBe('טיוטת הזמנה מוכנה לתנובה · פריט אחד · שלחו עד יום חמישי 29/10');
    expect(ordersAutopilotHe.backorderTitle('תנובה', 1)).toBe('חסר פריט אחד מתנובה · הכנו טיוטת השלמה');
    expect(ordersAutopilotHe.backorderTitle('תנובה', 3)).toBe('חסרו 3 פריטים מתנובה · הכנו טיוטת השלמה');
    expect(ordersAutopilotEn.preparedTitle('Tnuva', 1, null)).toBe('Order draft ready for Tnuva · 1 item');
    expect(ordersAutopilotEn.backorderTitle('Tnuva', 1)).toBe('1 item was missing from Tnuva · a follow-up draft is ready');
  });

  it("tomorrow's title names the order day and date, never \"מחר\" (it may arrive on the day itself)", () => {
    const he = ordersAutopilotHe.preparedTomorrowTitle('תנובה', 9, '08:00', '2026-10-29');
    expect(he).toBe('טיוטת הזמנה מוכנה לתנובה · 9 פריטים · שלחו עד יום חמישי 29/10 ב-08:00');
    expect(he).not.toMatch(/\d+\.\d{2}(?!\d)/);
    expect(ordersAutopilotEn.preparedTomorrowTitle('Tnuva', 9, '08:00', '2026-10-29')).toBe('Order draft ready for Tnuva · 9 items · send by Thursday 29/10 at 08:00');
  });
});
