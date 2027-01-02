// What comes late keeps its room (docs/ux/polish/5).
import './reactGlobal';
import { Fragment, createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { I18nProvider } from '../../i18n/client';
import { LateError, LatePart } from '../LatePart';
import { Skeleton } from '../Skeleton';

// Loosely typed createElement: two @types/react majors are hoisted in the workspace (STATE.md).
const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;
const part = (props: Record<string, unknown>, content: unknown) =>
  renderToStaticMarkup(h(I18nProvider, { locale: 'he' }, h(LatePart, { wait: h(Skeleton, { delayed: true, className: 'h-24' }), ...props }, content)));

describe('LatePart', () => {
  it('until the answer is there, the placeholder stands in its place and says so to a screen reader', () => {
    const html = part({}, null);
    expect(html).toContain('h-24');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('role="status" aria-label="טוען"');
    expect(part({ label: 'טוען סיכום' }, null)).toContain('aria-label="טוען סיכום"');
  });

  it('with the answer there is no trace of the wait, also when the answer has nothing to show', () => {
    for (const html of [part({}, h('p', null, '53 חשבוניות')), part({}, h(Fragment))]) {
      expect(html).not.toContain('h-24');
      expect(html).not.toContain('aria-busy');
      expect(html).not.toContain('role="status"');
      expect(html).not.toContain('invisible');
    }
  });

  it('an answer that failed stands in the same room, with one way to ask again', () => {
    const html = part({ error: h(LateError, { error: new Error('x'), retry: () => undefined }) }, null);
    // The room: the placeholder, unseen and unread.
    expect(html).toMatch(/class="[^"]*invisible[^"]*" aria-hidden="true"><div aria-hidden="true" class="[^"]*h-24/);
    expect(html).toContain('role="alert"');
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain('ניסיון נוסף');
    expect(html).not.toContain('aria-busy');
  });

  it('inside a card the message has no second frame', () => {
    const message = (props: Record<string, unknown>) =>
      renderToStaticMarkup(h(I18nProvider, { locale: 'he' }, h(LateError, { error: new Error('x'), retry: () => undefined, ...props })));
    expect(message({})).toContain('rounded-card border');
    expect(message({ inline: true })).not.toMatch(/rounded-card|shadow-/);
    expect(message({ inline: true })).toContain('role="alert"');
  });

  it('what is here stays when only a later refresh failed', () => {
    const html = part({ error: h(LateError, { error: new Error('x'), retry: () => undefined }) }, h('p', null, '53 חשבוניות'));
    expect(html).toContain('53 חשבוניות');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain('invisible');
  });
});
