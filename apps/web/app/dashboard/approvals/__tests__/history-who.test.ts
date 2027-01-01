import '@/lib/components/__tests__/reactGlobal';
import { describe, expect, it, vi } from 'vitest';
import { historyWho } from '../history';

// history.tsx keeps its own read (a tRPC hook): nothing on the network here.
vi.mock('@/lib/trpc/client', () => ({ trpc: {} }));

/** INV-04 slice 9 (decision 4, roles never names): the history line says the role that acted, INV-00's words. */
describe('historyWho: the role that acted, never a name', () => {
  it('the owner, management, bookkeeping: their words, from the row\'s role or a pass-on\'s fromRole', () => {
    expect(historyWho({ role: 'owner' }, 'he')).toBe('בעלים');
    expect(historyWho({ role: 'manager' }, 'he')).toBe('ניהול');
    expect(historyWho({ fromRole: 'bookkeeper' }, 'he')).toBe('הנהלת חשבונות');
    expect(historyWho({ role: 'manager' }, 'en')).toBe('Management');
  });

  it('no role of the three recorded: nothing (no name, no "משתמש אחר")', () => {
    expect(historyWho({}, 'he')).toBeNull();
    expect(historyWho(null, 'he')).toBeNull();
    expect(historyWho({ role: 'chef' }, 'he')).toBeNull();
    expect(historyWho(undefined, 'en')).toBeNull();
  });
});
