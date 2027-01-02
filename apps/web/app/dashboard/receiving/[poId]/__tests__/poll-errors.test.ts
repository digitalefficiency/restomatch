import { TRPCClientError } from '@trpc/client';
import { describe, expect, it } from 'vitest';
import { createTranslator } from '@/lib/i18n/translate';
import { receiving } from '@/lib/i18n/messages/receiving';
import { receivingErrorText } from '../_errors';
import { DEFAULT_POLL_MS, pollDelay, pollInvoiceUntilRead, pressOnce } from '../_poll';

function fakeClock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
}

describe('pollInvoiceUntilRead (EN-4)', () => {
  it('a dropped request does not end the wait — it keeps polling and finds the result', async () => {
    let calls = 0;
    const r = await pollInvoiceUntilRead({
      fetch: async () => {
        calls += 1;
        if (calls === 2) throw new TypeError('Failed to fetch');
        return { status: calls < 4 ? 'ocr_pending' : 'parsed' };
      },
      ...fakeClock(),
    });
    expect(r.outcome).toBe('ready');
  });

  it('a request that keeps failing ends as a timeout (background re-poll / Refresh), never a throw', async () => {
    const r = await pollInvoiceUntilRead({
      fetch: async () => {
        throw new TypeError('Failed to fetch');
      },
      maxMs: 20_000,
      ...fakeClock(),
    });
    expect(r.outcome).toBe('timeout');
  });

  it('waits up to ~120 s by default — far beyond the old 30 s', async () => {
    const clock = fakeClock();
    let calls = 0;
    const r = await pollInvoiceUntilRead({
      fetch: async () => {
        calls += 1;
        return { status: clock.now() >= 90_000 ? 'parsed' : 'ocr_pending' };
      },
      ...clock,
    });
    expect(r.outcome).toBe('ready');
    expect(clock.now()).toBeGreaterThanOrEqual(90_000);
    expect(calls).toBeLessThan(60); // backs off, doesn't hammer
  });

  it('times out after maxMs and reports progress', async () => {
    const clock = fakeClock();
    const ticks: number[] = [];
    const r = await pollInvoiceUntilRead({
      fetch: async () => ({ status: 'ocr_pending' }),
      onTick: (ms) => ticks.push(ms),
      ...clock,
    });
    expect(r.outcome).toBe('timeout');
    expect(ticks.at(-1)).toBeGreaterThanOrEqual(DEFAULT_POLL_MS);
  });

  it('stops immediately on a terminal OCR failure', async () => {
    const r = await pollInvoiceUntilRead({
      fetch: async () => ({ status: 'parsed', ocrFailed: true }),
      ...fakeClock(),
    });
    expect(r.outcome).toBe('failed');
  });

  it('can be cancelled (retake / "continue with the order")', async () => {
    let cancel = false;
    const clock = fakeClock();
    const r = await pollInvoiceUntilRead({
      fetch: async () => {
        if (clock.now() > 5_000) cancel = true;
        return { status: 'ocr_pending' };
      },
      isCancelled: () => cancel,
      ...clock,
    });
    expect(r.outcome).toBe('cancelled');
  });

  it('backs off 1 s → 2 s → 4 s', () => {
    expect([pollDelay(0), pollDelay(15_000), pollDelay(70_000)]).toEqual([1000, 2000, 4000]);
  });
});

describe('pressOnce: the way to the count is there from the first second (UI-12)', () => {
  it('a press ends the wait, also one that came before anybody listened', async () => {
    const go = pressOnce();
    const waited = go.start();
    go.press();
    go.press(); // a double tap
    await expect(Promise.race([waited.then(() => 'pressed'), new Promise((r) => setTimeout(r, 50, 'still waiting'))])).resolves.toBe('pressed');
  });

  it('a press before the wait, or of an earlier one, does not end this one', async () => {
    const go = pressOnce();
    go.press();
    const first = go.start();
    go.press();
    await first;
    const second = go.start();
    await expect(Promise.race([second.then(() => 'pressed'), new Promise((r) => setTimeout(r, 20, 'still waiting'))])).resolves.toBe('still waiting');
  });

  it('whoever does not press gets the invoice by itself', async () => {
    const waited = pressOnce().start().then(() => 'pressed' as const);
    const read = pollInvoiceUntilRead({ fetch: async () => ({ status: 'parsed' }), ...fakeClock() }).then((r) => r.outcome);
    await expect(Promise.race([waited, read])).resolves.toBe('ready');
  });
});

describe('receivingErrorText (WIZ-ERR-1)', () => {
  const he = createTranslator('he', receiving);
  const en = createTranslator('en', receiving);
  const trpcErr = (data: Record<string, unknown>, message = 'Internal server error') =>
    Object.assign(new TRPCClientError(message), { data });

  it('never shows raw server / fetch text', () => {
    expect(receivingErrorText(trpcErr({ code: 'INTERNAL_SERVER_ERROR' }), en, 'en')).toBe(en('errors.generic'));
    expect(receivingErrorText(new Error('Internal server error'), en, 'en')).toBe(en('errors.generic'));
    expect(receivingErrorText(new TypeError('Failed to fetch'), en, 'en')).toBe(en('errors.network'));
    expect(receivingErrorText(trpcErr({}, 'Failed to fetch'), he, 'he')).toBe(he('errors.generic'));
    // What tRPC really throws offline (QA F): the fetch TypeError rides on .cause.
    const offline = new TRPCClientError('Failed to fetch', { cause: new TypeError('Failed to fetch') });
    expect(receivingErrorText(offline, en, 'en')).toBe(en('errors.network'));
  });

  it('keeps meaningful errors: NOT_FOUND, mapped codes, coded domain errors', () => {
    expect(receivingErrorText(trpcErr({ code: 'NOT_FOUND' }), en, 'en')).toBe(en('errors.notFound'));
    const forbidden = receivingErrorText(trpcErr({ code: 'FORBIDDEN' }, 'Required role: owner, got: chef'), en, 'en');
    expect(forbidden).not.toContain('Required role');
    expect(forbidden).not.toBe(en('errors.generic'));
    const quota = receivingErrorText(trpcErr({ code: 'FORBIDDEN', appCode: 'quota.exceeded' }), en, 'en');
    expect(quota).not.toBe(en('errors.generic'));
    expect(/[֐-׿]/.test(quota)).toBe(false);
  });
});
