import '@/lib/components/__tests__/reactGlobal';
import { describe, expect, it } from 'vitest';
import { keyHelpLines } from '../sheets';

// INV-04 slice 10 review · the keys help lists only keys that act where it is opened (SPEC §5.2).
describe('keyHelpLines: Home / End and PageUp / PageDown only where the rows are on screen', () => {
  it('the desk from 1280 px: every key, the jumps among them, with single keys on and off', () => {
    expect(keyHelpLines(true, true)).toEqual(expect.arrayContaining(['desk.keyJump', 'desk.keyPage', 'desk.keyApprove']));
    expect(keyHelpLines(false, true)).toEqual(['desk.legend.keysOff', 'desk.keyJump', 'desk.keyPage', 'desk.keyEsc']);
  });

  it('narrow and the landing (no rows): never the jumps, the rest unchanged', () => {
    const on = keyHelpLines(true, false);
    expect(on).not.toContain('desk.keyJump');
    expect(on).not.toContain('desk.keyPage');
    expect(on).toEqual(keyHelpLines(true, true).filter((k) => k !== 'desk.keyJump' && k !== 'desk.keyPage'));
    expect(keyHelpLines(false, false)).toEqual(['desk.legend.keysOff', 'desk.keyEsc']);
  });
});
