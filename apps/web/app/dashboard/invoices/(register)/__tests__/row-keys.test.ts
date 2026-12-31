import { describe, expect, it } from 'vitest';
import type { KeyLike } from '@/lib/components/desk/keys';
import { rowActionOf, type RowAction } from '../row-keys';

/**
 * INV-02 · the keys of the list's rows (SPEC §2.6 and §3.6): read by the physical key, J and K only
 * while single keys are on, no key while a person types, and no key that decides anything.
 */

const press = (code: string, over: Partial<KeyLike> = {}, singleKeys = true) => rowActionOf({ code, ...over }, singleKeys);

/** What the handler reads of an element; the environment has no DOM. */
const element = (over: { tagName: string; type?: string; isContentEditable?: boolean }) => over as unknown as EventTarget;

describe('the keys of a row', () => {
  it.each<[string, RowAction]>([
    ['ArrowDown', 'next'],
    ['ArrowUp', 'prev'],
    ['Home', 'first'],
    ['End', 'last'],
    ['Enter', 'open'],
    ['NumpadEnter', 'open'],
    ['Space', 'open'],
    ['Escape', 'close'],
  ])('%s: %s, with single keys on or off', (code, action) => {
    expect(press(code, {}, true)).toBe(action);
    expect(press(code, {}, false)).toBe(action);
  });

  it.each<[string, RowAction]>([
    ['KeyJ', 'next'],
    ['KeyK', 'prev'],
  ])('%s: %s, only while single keys are on', (code, action) => {
    expect(press(code, {}, true)).toBe(action);
    expect(press(code, {}, false)).toBeNull();
  });

  it('are read by the physical key, whatever letter the layout writes', () => {
    expect(press('KeyJ', { key: 'ח' })).toBe('next');
    expect(press('KeyK', { key: 'ל' })).toBe('prev');
    expect(press('KeyH', { key: 'j' })).toBeNull();
  });
});

describe('Enter with Ctrl or ⌘', () => {
  it.each<[string, string, Partial<KeyLike>]>([
    ['Ctrl+Enter', 'Enter', { ctrlKey: true }],
    ['⌘+Enter', 'Enter', { metaKey: true }],
    ['Ctrl+Enter of the number pad', 'NumpadEnter', { ctrlKey: true }],
    ['⌘+Enter of the number pad', 'NumpadEnter', { metaKey: true }],
  ])('%s opens the invoice in a new tab, with single keys on or off', (_name, code, over) => {
    expect(press(code, over, true)).toBe('openTab');
    expect(press(code, over, false)).toBe('openTab');
  });
});

describe('any other key with a modifier', () => {
  it.each<[string, string, Partial<KeyLike>]>([
    ['Ctrl+ArrowDown', 'ArrowDown', { ctrlKey: true }],
    ['Shift+ArrowUp', 'ArrowUp', { shiftKey: true }],
    ['Ctrl+J', 'KeyJ', { ctrlKey: true }],
    ['⌘+K', 'KeyK', { metaKey: true }],
    ['Ctrl+Home', 'Home', { ctrlKey: true }],
    ['Alt+Home', 'Home', { altKey: true }],
    ['⌘+Space', 'Space', { metaKey: true }],
    ['Shift+Space', 'Space', { shiftKey: true }],
    ['Alt+Enter', 'Enter', { altKey: true }],
    ['Shift+Enter', 'Enter', { shiftKey: true }],
    ['Ctrl+Alt+Enter', 'Enter', { ctrlKey: true, altKey: true }],
    ['Ctrl+Shift+Enter', 'Enter', { ctrlKey: true, shiftKey: true }],
  ])('%s is left to the browser', (_name, code, over) => {
    expect(press(code, over)).toBeNull();
  });
});

describe('a key that is held down', () => {
  it.each<[string, RowAction]>([
    ['ArrowDown', 'next'],
    ['KeyK', 'prev'],
  ])('%s keeps moving', (code, action) => {
    expect(press(code, { repeat: true })).toBe(action);
  });

  it.each<[string, string, Partial<KeyLike>]>([
    ['Enter', 'Enter', {}],
    ['Space', 'Space', {}],
    ['Escape', 'Escape', {}],
    ['Ctrl+Enter', 'Enter', { ctrlKey: true }],
  ])('%s acts once', (_name, code, over) => {
    expect(press(code, { ...over, repeat: true })).toBeNull();
  });
});

describe('while a person types', () => {
  it.each<[string, string, Partial<KeyLike>]>([
    ['ArrowDown', 'ArrowDown', {}],
    ['J', 'KeyJ', {}],
    ['Home', 'Home', {}],
    ['Space', 'Space', {}],
    ['Enter', 'Enter', {}],
    ['Ctrl+Enter', 'Enter', { ctrlKey: true }],
    ['Escape', 'Escape', {}],
  ])('%s in the search belongs to the search', (_name, code, over) => {
    expect(press(code, { ...over, target: element({ tagName: 'INPUT', type: 'search' }) })).toBeNull();
  });

  it.each<[string, EventTarget]>([
    ['a text field', element({ tagName: 'INPUT' })],
    ['a text area', element({ tagName: 'TEXTAREA' })],
    ['the supplier select', element({ tagName: 'SELECT' })],
    ['an editable element', element({ tagName: 'DIV', isContentEditable: true })],
  ])('no key acts in %s', (_field, target) => {
    expect(press('KeyJ', { target })).toBeNull();
    expect(press('Enter', { ctrlKey: true, target })).toBeNull();
  });

  it.each<[string, EventTarget]>([
    ['the row itself', element({ tagName: 'TR' })],
    ['a check box', element({ tagName: 'INPUT', type: 'checkbox' })],
  ])('%s is no place to type: the keys act', (_place, target) => {
    expect(press('KeyJ', { target })).toBe('next');
  });
});

describe('a key the rows do not know', () => {
  it.each([
    // The approvals desk decides, takes back, picks and opens with these; here nothing is decided.
    'Digit1',
    'Digit2',
    'Digit3',
    'KeyZ',
    'KeyX',
    'KeyO',
    'ArrowLeft',
    'ArrowRight',
    'BracketLeft',
    'Tab',
  ])('%s does nothing', (code) => {
    expect(press(code)).toBeNull();
  });

  it('nor does the desk’s help key, Shift with the slash', () => {
    expect(press('Slash', { shiftKey: true })).toBeNull();
  });
});
