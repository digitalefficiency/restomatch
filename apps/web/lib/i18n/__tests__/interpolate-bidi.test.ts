import { describe, expect, it } from 'vitest';
import {
  createTranslator,
  defineMessages,
  FSI,
  interpolate,
  joinParts,
  needsIsolation,
  PDI,
  stripIsolates,
} from '../translate';

const iso = (s: string) => `${FSI}${s}${PDI}`;

describe('interpolate: direction-aware bidi isolation (copy-rtl-13)', () => {
  it.each([
    // [value, sentence rtl?, isolated?]
    ['Coca-Cola Ltd.', true, true], // Latin + neutrals in a Hebrew sentence
    ['Tnuva 24', true, true], // a number at the edge
    ['someone-else@restomatch.test', true, false], // inner neutrals between Latin letters: one run (W1-09)
    ['Coca Cola', true, false], // inner space between Latin words: one run
    ['"Acme"', true, true], // quotes around Latin
    ['תנובה בע״מ.', false, true], // Hebrew with a trailing period in an English sentence
    ['תנובה בע״מ', false, false], // inner neutrals between Hebrew letters: one run
    ['תנובה', true, false], // same script
    ['Tnuva', true, false], // a single other-script word cannot reorder
    ['X', true, false],
    ['1,234', true, false], // pure numerals
    ['₪ 1,234.50', true, false], // formatted money (no letters)
    ['12%', true, false],
    ['Coca-Cola Ltd.', false, false], // same direction as an English sentence
  ])('%s in rtl=%s → isolated=%s', (value, rtl, expected) => {
    expect(needsIsolation(value, rtl)).toBe(expected);
  });

  it('Lab I: a Latin supplier keeps its trailing period inside the isolate', () => {
    const out = interpolate('בהזמנה מ-{supplier} הפריט לא הגיע.', { supplier: 'Coca-Cola Ltd.' });
    expect(out).toBe(`בהזמנה מ-${iso('Coca-Cola Ltd.')} הפריט לא הגיע.`);
    expect(out).toContain('Coca-Cola Ltd.'); // contiguous, period attached
    expect(stripIsolates(out)).toBe('בהזמנה מ-Coca-Cola Ltd. הפריט לא הגיע.');
  });

  it('a Hebrew name in an English sentence is isolated', () => {
    expect(interpolate('Order from {s}', { s: 'ירקות השרון (צפון)' }, 'en-GB')).toBe(`Order from ${iso('ירקות השרון (צפון)')}`);
    expect(interpolate('Order from {s}', { s: 'ירקות השרון' }, 'en-GB')).toBe('Order from ירקות השרון');
  });

  it('a name that a number follows is isolated: the number would join it on its other side', () => {
    const he = (tpl: string, vars: Record<string, string | number>) => interpolate(tpl, vars);
    expect(he('{s} · {count, plural, one {בקשה אחת} other {# בקשות}}', { s: 'Coca-Cola', count: 3 })).toBe(`${iso('Coca-Cola')} · 3 בקשות`);
    expect(he('{s} · {count, plural, one {בקשה אחת} other {# בקשות}}', { s: 'Coca-Cola', count: 1 })).toBe('Coca-Cola · בקשה אחת');
    expect(he('טיוטה ל{s} ({n})', { s: 'Tnuva', n: '4471' })).toBe(`טיוטה ל${iso('Tnuva')} (4471)`);
    expect(he('{s} · {n} פריטים', { s: 'תנובה', n: 3 })).toBe('תנובה · 3 פריטים');
    // Formatted ₪ carries its own mark before the digits, so it stays where it is.
    expect(he('{s} · {ils}', { s: 'Coca-Cola', ils: '\u200f1,240 \u200f₪' })).toBe('Coca-Cola · \u200f1,240 \u200f₪');
    // Another name in between does not separate them: both are isolated.
    expect(he('{a} · {b} · {n}', { a: 'Acme', b: 'Coca-Cola', n: 3 })).toBe(`${iso('Acme')} · ${iso('Coca-Cola')} · 3`);
    expect(interpolate('{s} (2 lines)', { s: 'ירקות השרון' }, 'en-GB')).toBe(`${iso('ירקות השרון')} (2 lines)`);
    expect(he('{s} · {n}', { s: '{s}', n: 3 })).toBe('{s} · 3'); // a slot that is filled later
  });

  it('a line that code joins follows the same rule', () => {
    expect(joinParts(['חשבונית SH-24088', '12.10.2026'], 'he')).toBe(`${iso('חשבונית SH-24088')} · 12.10.2026`);
    expect(joinParts(['Coca-Cola', null, '3 פערים'], 'he')).toBe(`${iso('Coca-Cola')} · 3 פערים`);
    expect(joinParts(['חשבונית 4471', '12.10.2026'], 'he')).toBe('חשבונית 4471 · 12.10.2026');
    expect(joinParts(['Coca-Cola', 'כל השורות נבדקו'], 'he')).toBe('Coca-Cola · כל השורות נבדקו');
    expect(joinParts(['Invoice SH-24088', '12/10/2026'], 'en')).toBe('Invoice SH-24088 · 12/10/2026');
    expect(joinParts(['ירקות השרון', '4471'], 'en', ', ')).toBe(`${iso('ירקות השרון')}, 4471`);
    expect(joinParts([null, '', false], 'he')).toBe('');
  });

  it('pure numerals and same-script values pass through byte-identical', () => {
    expect(interpolate('{n} פריטים אצל {s}', { n: 1234, s: 'תנובה' })).toBe('1234 פריטים אצל תנובה');
    expect(interpolate('{a} {b}', { a: 1 })).toBe('1 {b}');
  });

  it('the raw opt-out splices the value verbatim', () => {
    const out = interpolate('קובץ: {file}', { file: 'invoice 12.pdf' }, 'he-IL', { raw: ['file'] });
    expect(out).toBe('קובץ: invoice 12.pdf');
  });

  it('plurals are unchanged and isolation applies to the other vars', () => {
    const tpl = '{count, plural, one {פריט אחד} two {שני פריטים} other {# פריטים}} מ-{s}';
    expect(interpolate(tpl, { count: 2, s: 'Coca-Cola Ltd.' })).toBe(`שני פריטים מ-${iso('Coca-Cola Ltd.')}`);
    expect(interpolate(tpl, { count: 3, s: 'תנובה' })).toBe('3 פריטים מ-תנובה');
  });

  it('createTranslator isolates by the rendered locale and honours raw', () => {
    const ns = defineMessages('bidiProbe', { m: 'מ-{s}' }, { m: 'from {s}' });
    expect(createTranslator('he', ns)('m', { s: 'Coca-Cola Ltd.' })).toBe(`מ-${iso('Coca-Cola Ltd.')}`);
    expect(createTranslator('en', ns)('m', { s: 'Coca-Cola Ltd.' })).toBe('from Coca-Cola Ltd.');
    expect(createTranslator('he', ns)('m', { s: 'Coca-Cola Ltd.' }, { raw: ['s'] })).toBe('מ-Coca-Cola Ltd.');
  });

  it('W1-09: an e-mail address in a Hebrew button name is not isolated (accessible name unchanged)', () => {
    expect(interpolate('התנתקות וכניסה עם {email}', { email: 'someone-else@restomatch.test' })).toBe(
      'התנתקות וכניסה עם someone-else@restomatch.test',
    );
    expect(interpolate('שלחנו קישור כניסה ל-{email}.', { email: 'e2•••@restomatch.test' })).toBe(
      'שלחנו קישור כניסה ל-e2•••@restomatch.test.',
    );
  });

  it('a literal {slot} passed as a value (filled later by a client countdown) is never isolated', () => {
    const tpl = interpolate('שליחה חוזרת בעוד {seconds} שניות', { seconds: '{seconds}' });
    expect(tpl).toBe('שליחה חוזרת בעוד {seconds} שניות');
    expect(tpl.replace('{seconds}', '15')).toBe('שליחה חוזרת בעוד 15 שניות'); // W1-09 countdown
    expect(needsIsolation('{seconds}', true)).toBe(false);
  });

  it('an already-isolated value is not double-wrapped; stripIsolates removes every isolate mark', () => {
    expect(interpolate('מ-{s}', { s: iso('A B.') })).toBe(`מ-${iso('A B.')}`);
    expect(stripIsolates('⁦a⁧b⁨c⁩')).toBe('abc');
  });
});
