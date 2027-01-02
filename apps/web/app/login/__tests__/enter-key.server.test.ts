import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTranslator } from '@/lib/i18n/translate';
import { FALLBACK_AFTER_FAILS } from '../hintCodec';

/**
 * Enter in a field presses the form's first submit button in page order, wherever that button stands (HTML, "implicit
 * submission"). After repeated wrong passwords /login offers an e-mail link ABOVE the form: Enter must still try the
 * password. The page is the real one; the session, the hint cookie and the frame around it are stubbed.
 */
const lab = vi.hoisted(() => ({ fails: 0 }));
vi.mock('next-auth', () => import('@auth/core/errors'));
vi.mock('@/auth', () => ({ auth: async () => null, signIn: vi.fn(), signOut: vi.fn() }));
vi.mock('../hint', () => ({
  readHint: async () => ({ email: 'someone@restomatch.test', fails: lab.fails, sentAt: null, next: null }),
  writeHint: vi.fn(),
  clearHint: vi.fn(),
}));
vi.mock('@/lib/i18n/server', () => ({ getT: async (messages: Parameters<typeof createTranslator>[1]) => createTranslator('he', messages) }));
vi.mock('../../(auth)/_components/AuthShell', () => ({ AuthShell: ({ children }: { children: React.ReactNode }) => children, authTitle: vi.fn() }));
vi.mock('next/navigation', async (importOriginal) => ({ ...(await importOriginal<object>()), useRouter: () => ({ refresh: () => undefined }) }));

(globalThis as unknown as { React?: unknown }).React = React;
const { default: LoginPage } = await import('../page');

/** The submit buttons in page order. Signed out, every one of them belongs to the sign-in form. */
async function submitButtons(): Promise<string[]> {
  const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ error: 'CredentialsSignin' }) }));
  return html.match(/<button[^>]*type="submit"[^>]*>/g) ?? [];
}
/** A button with an action of its own sends the form elsewhere: a link or a code by e-mail. */
const sendsMail = (button: string) => /formaction=/i.test(button);

describe('/login · Enter tries the password', () => {
  beforeEach(() => {
    lab.fails = 0;
  });

  it('after one wrong password', async () => {
    lab.fails = 1;
    const buttons = await submitButtons();
    expect(buttons.filter(sendsMail)).toHaveLength(2);
    expect(sendsMail(buttons[0]!)).toBe(false);
  });

  it('and when the e-mail link is offered above the form', async () => {
    lab.fails = FALLBACK_AFTER_FAILS;
    const buttons = await submitButtons();
    expect(buttons.filter(sendsMail)).toHaveLength(3);
    expect(sendsMail(buttons[0]!)).toBe(false);
    // The button that stands first for Enter is for Enter alone: no stop for Tab, nothing for a screen reader.
    expect(buttons[0]).toMatch(/tabindex="-1"/i);
    expect(buttons[0]).toMatch(/aria-hidden="true"/);
  });
});
