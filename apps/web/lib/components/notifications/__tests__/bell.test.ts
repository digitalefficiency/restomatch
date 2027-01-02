import { describe, expect, it } from 'vitest';
import { badgeAria, cappedCount, carrySeen, readSeen, taskSig, toRouteBadges, unseenCount, writeSeen, type Task } from '../model';

const words = { items: (c: string) => `${c} פריטים`, atRisk: (a: string) => `${a} בסיכון`, owed: (a: string) => `${a} זיכויים פתוחים`, unchecked: (a: string) => `${a} עוד לא נבדקו`, blocking: 'חוסם תשלום' };
const t = (entityId: string, count = 1, ilsAgorot: number | null = 100, scope: 'mine' | 'others' = 'mine') => ({ entityId, count, ilsAgorot, scope });

describe('bell seen-state (W2-08 §5.4)', () => {
  it('counts unseen mine-tasks; a grown queue is new again; others never count', () => {
    const seen = new Set([taskSig(t('a')), taskSig(t('b', 2))]);
    expect(unseenCount([t('a'), t('b', 3), t('c'), t('o', 1, 1, 'others')], seen)).toBe(2);
  });

  it('a throwing storage reads as nothing seen and never throws on write', () => {
    const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('quota'); } };
    expect(readSeen(throwing).size).toBe(0);
    expect(() => writeSeen(throwing, ['x'])).not.toThrow();
    expect(readSeen(null).size).toBe(0);
    expect(readSeen({ getItem: () => '{not json', setItem: () => {} }).size).toBe(0);
  });

  it('round-trips through a working storage', () => {
    const m = new Map<string, string>();
    const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    writeSeen(s, ['a:1:100']);
    expect([...readSeen(s)]).toEqual(['a:1:100']);
  });
});

describe('one’s own decision is not news (UI-13)', () => {
  const task = (type: Task['type'], entityId: string, count: number, ilsAgorot: number | null = count * 100, scope: 'mine' | 'others' = 'mine') => ({ type, entityId, count, ilsAgorot, scope });
  const gaps = (n: number) => task('decision', 'decision:mine', n);
  const toSend = (n: number) => task('claim_to_send', 'claims:unsent', n);
  const late = (n: number) => task('credit_to_match', 'claims:waiting', n);
  const seenOf = (...tasks: Parameters<typeof taskSig>[0][]) => new Set(tasks.map(taskSig));

  it('what was seen stays seen after the decision moved it, and after its undo', () => {
    const seen = carrySeen([gaps(5), toSend(57)], [gaps(4), toSend(58)], seenOf(gaps(5), toSend(57)));
    expect(unseenCount([gaps(4), toSend(58)], seen)).toBe(0);
    expect(unseenCount([gaps(5), toSend(57)], carrySeen([gaps(4), toSend(58)], [gaps(5), toSend(57)], seen))).toBe(0);
  });

  it('what was not seen stays unseen: a decision does not read the list for you', () => {
    const none = new Set<string>();
    expect(carrySeen([gaps(5), toSend(57)], [gaps(4), toSend(58)], none)).toBe(none);
  });

  it('the last gap is decided: the bell counts one less, and the request it made is not announced to its maker', () => {
    const before = [gaps(1)];
    const after = [toSend(1)];
    const seen = carrySeen(before, after, new Set());
    expect(unseenCount(before, new Set())).toBe(1);
    expect(unseenCount(after, seen)).toBe(0);
    expect(unseenCount(before, carrySeen(after, before, seen)), 'the undo brings the gap back as it was').toBe(1);
  });

  it('what came meanwhile stays news, and so does what waits for others', () => {
    const answer = task('supplier_disputed', 'claims:supplierCheck', 1, null);
    const seen = carrySeen([gaps(2)], [gaps(1), late(1), answer], seenOf(gaps(2)));
    expect(unseenCount([gaps(1), late(1), answer], seen)).toBe(2);
    expect(carrySeen([], [task('decision', 'decision:owner', 3, 300, 'others')], new Set()).size).toBe(0);
  });
});

describe('nav badge aria and caps (W2-08 §5.3)', () => {
  it('names count, ₪ at risk and the block', () => {
    const aria = badgeAria('אישורים', { count: 4, ilsAgorot: 29_600, block: true, tone: 'danger' }, 'he', words);
    expect(aria).toMatch(/^אישורים, 4 פריטים, .*296.*₪ בסיכון, חוסם תשלום$/);
  });
  it('a count-only badge (staff) has no ₪; hidden at 0 = the bare label', () => {
    expect(badgeAria('קבלה', { count: 2, ilsAgorot: null, block: false, tone: 'neutral' }, 'he', words)).toBe('קבלה, 2 פריטים');
    expect(badgeAria('קבלה', { count: 0, ilsAgorot: null, block: false, tone: 'neutral' }, 'he', words)).toBe('קבלה');
    // Claims name their ₪ as the recovery page does ("זיכויים פתוחים"), never "בסיכון".
    const claims = badgeAria('זיכויים', { count: 3, ilsAgorot: 142_300, block: false, tone: 'neutral', money: 'owed' }, 'he', words);
    expect(claims).toContain('זיכויים פתוחים');
    expect(claims).not.toContain('בסיכון');
    // The pay-run badge names its ₪ as the desk does ("ניתן לשלם"), never "בסיכון" (#384).
    const pay = badgeAria(
      'ריצת תשלומים',
      { count: 2, ilsAgorot: 118_000, block: false, tone: 'neutral', money: 'payable' },
      'he',
      { ...words, payable: (a: string) => `${a} ניתן לשלם` },
    );
    expect(pay).toContain('ניתן לשלם');
    expect(pay).not.toContain('בסיכון');
  });
  it('caps at 99+', () => {
    expect(cappedCount(150, 'en')).toBe('99+');
    expect(cappedCount(7, 'en')).toBe('7');
  });
  it('maps server badges onto route keys, dropping zeros', () => {
    const r = toRouteBadges(
      { approvals: { count: 4, ilsAgorot: 1, block: false, tone: 'warn' }, receiving: { count: 0, ilsAgorot: null, block: false, tone: 'neutral' } },
      { approvals: 'approvals', receiving: 'receiving', inventory: 'count' },
    );
    expect(Object.keys(r)).toEqual(['approvals']);
  });
});
