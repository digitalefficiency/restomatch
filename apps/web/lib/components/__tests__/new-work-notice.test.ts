import './reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({ default: (p: Record<string, unknown>) => createElement('a', p) }));

const { I18nProvider } = await import('../../i18n/client');
const { NewWorkNotice } = await import('../NewWorkNotice');
const { newWorkLine, newWorkStopped } = await import('../newWork');
type Notice = import('../newWork').NewWorkInput;

const day = (iso: string) => new Date(`${iso}T09:00:00Z`);
const owner = (p: Partial<Extract<Notice, { audience: 'owner' }>>): Notice => ({
  audience: 'owner', open: false, reason: 'trial_ended', since: null, until: null, ...p,
});
const html = (notice: Notice | null, locale = 'he') =>
  renderToStaticMarkup(
    createElement(I18nProvider as unknown as (p: Record<string, unknown>) => ReactElement, { locale }, createElement(NewWorkNotice, { notice })),
  );

const MONEY_OR_DEBT = /₪|חיוב|תשלום|מחיר|תוכנית|ניסיון|charge|plan|trial|price|href/;

describe('NewWorkNotice: one true line per role', () => {
  it('nothing to tell renders nothing', () => {
    expect(html(null)).toBe('');
  });

  it('owner, grace after a trial: since when, and until when new invoices are read', () => {
    const out = html(owner({ open: true, since: day('2026-12-20'), until: day('2027-01-03') }));
    expect(out).toContain('הניסיון הסתיים ב-20.12.2026, חשבוניות חדשות נקראות עד 03.01.2027');
    expect(out).toContain('href="/pricing"');
  });

  it('owner, stopped after a trial: what stopped, since when, what to do, and what stays open', () => {
    const out = html(owner({ since: day('2026-12-01') }));
    expect(out).toContain('חשבוניות חדשות לא נקראות, הניסיון הסתיים ב-01.12.2026');
    expect(out).toContain('כל מה שקיים פתוח לצפייה ולהורדה');
    expect(out).toContain('בחרו תוכנית');
  });

  it('owner, failed charge: new invoices are still read, and the way out is to talk', () => {
    const out = html(owner({ open: true, reason: 'payment_failed' }));
    expect(out).toContain('החיוב האחרון לא עבר, חשבוניות חדשות ממשיכות להיקרא');
    expect(out).toContain('href="/#lead"');
    expect(out).not.toContain('href="/pricing"');
  });

  it('owner, canceled: a date only when one is on record', () => {
    expect(html(owner({ open: true, reason: 'canceled', until: day('2027-02-01') }))).toContain('חשבוניות חדשות נקראות עד 01.02.2027');
    expect(html(owner({ reason: 'canceled', since: day('2026-11-05') }))).toContain('התוכנית הסתיימה ב-05.11.2026');
    const undated = html(owner({ reason: 'canceled' }));
    expect(undated).toContain('חשבוניות חדשות לא נקראות, התוכנית בוטלה');
    expect(undated).not.toMatch(/\d\d\.\d\d\.\d{4}/);
  });

  it.each(['he', 'en'])('management and floor get no reason, no debt and no link (%s)', (locale) => {
    for (const audience of ['management', 'floor'] as const) {
      const out = html({ audience, open: false }, locale);
      expect(out).not.toBe('');
      expect(out).not.toMatch(MONEY_OR_DEBT);
    }
    expect(html({ audience: 'floor', open: false })).toContain('חשבוניות חדשות ממתינות, דברו עם הבעלים');
  });

  it.each(['ru', 'th', 'ar', 'ti'])('the floor line is in the receiver language (%s)', (locale) => {
    const text = html({ audience: 'floor', open: false }, locale).split(/<[^>]*>/).join('');
    expect(text.length).toBeGreaterThan(5);
    expect(text).not.toMatch(/[֐-׿]|[A-Za-z]{4}/);
  });
});

describe('newWorkStopped / newWorkLine', () => {
  it('only a closed state counts as stopped: a grace notice never replaces the real quota text', () => {
    expect(newWorkStopped(null)).toBe(false);
    expect(newWorkStopped(undefined)).toBe(false);
    expect(newWorkStopped(owner({ open: true }))).toBe(false);
    expect(newWorkStopped(owner({}))).toBe(true);
    expect(newWorkStopped({ audience: 'floor', open: false })).toBe(true);
  });
  it('no reason on record: the owner line makes no claim about why', () => {
    expect(newWorkLine(owner({ reason: null, open: true }))).toBeNull();
  });
});
