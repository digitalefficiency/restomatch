// UI-1 · adjustment 13: a rule's field says something only when there is something to say. At its default it carries no
// tag; a changed one carries "הותאם" and the way back; and every control has one width, whatever it counts.
import '@/lib/components/__tests__/reactGlobal';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/lib/i18n/client';
import { he } from '@/lib/i18n/messages/settings/he';
import { stripTags } from '@/test/stripTags';
import { RulesForm } from '../RulesForm';
import { ALL_FIELDS, type Defaults, type StoredKnobs } from '../model';

// The form reads its history and the preview itself: quiet stand-ins, nothing on the network.
vi.mock('@/lib/trpc/client', () => {
  const idle = { isLoading: false, isError: false, isPlaceholderData: false, data: undefined };
  return {
    trpc: {
      useUtils: () => ({}),
      settings: {
        history: { useQuery: (_: unknown, o: { initialData: unknown }) => ({ ...idle, data: o.initialData }) },
        previewThresholds: { useQuery: () => idle },
        update: { useMutation: () => ({ isPending: false, mutate: () => undefined }) },
      },
    },
  };
});

const h = createElement as unknown as (type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]) => ReactElement;

/** The engines' defaults (as in model.test.ts). */
const D: Defaults = {
  pricePercent: 0.02,
  priceAbsolute: 5,
  qtyPercent: 0.03,
  qtyAbsolute: 1,
  blockPricePercent: 0.1,
  largeInvoiceWithoutPo: 5000,
  unorderedItemSignificant: 100,
  cumulativeLargeAmount: 300,
  cumulativeLargePct: 0.05,
  cumulativeMediumAmountMin: 50,
  cumulativeMediumPctMin: 0.02,
  payApprovalOverAmount: 5000,
  ocrReviewThreshold: 0.85,
};
const form = (initial: StoredKnobs, canEdit = true) =>
  renderToStaticMarkup(h(I18nProvider, { locale: 'he' }, h(RulesForm, { initial, defaults: D, history: [], canEdit })));
const times = (html: string, word: string) => stripTags(html).split(word).length - 1;
/** One rule's row, from its anchor to the next one's. */
const row = (html: string, id: string) => html.split('data-setting-row="').find((part) => part.startsWith(`${id}"`)) ?? '';

const AT_DEFAULT: StoredKnobs = { tolerances: {}, approvalThresholds: {} };

describe('a field of the rules', () => {
  it('at its default says nothing: no tag and no way back, for whoever edits and whoever reads', () => {
    for (const canEdit of [true, false]) {
      const html = form(AT_DEFAULT, canEdit);
      expect(html.match(/data-number-field/g), 'every field is drawn').toHaveLength(ALL_FIELDS.length);
      expect(times(html, he.thresholds.default)).toBe(0);
      expect(times(html, he.thresholds.custom)).toBe(0);
      expect(times(html, he.thresholds.restoreDefault)).toBe(0);
    }
  });

  it('stored with the default’s own value is at its default too', () => {
    const html = form({ tolerances: { pricePercent: 0.02 }, approvalThresholds: {} });
    expect(times(html, he.thresholds.default)).toBe(0);
    expect(times(html, he.thresholds.custom)).toBe(0);
  });

  it('changed says so, and offers the way back to the one who edits', () => {
    const changed: StoredKnobs = { tolerances: { qtyPercent: 0.08 }, approvalThresholds: { cumulativeLargeAmount: 450 } };
    const html = form(changed);
    expect(times(html, he.thresholds.custom)).toBe(2);
    expect(times(html, he.thresholds.restoreDefault)).toBe(2);
    for (const id of ['qtyPercent', 'rule-cumulativeLarge']) {
      expect(stripTags(row(html, id)), id).toContain(he.thresholds.custom);
      expect(stripTags(row(html, id)), id).toContain(he.thresholds.restoreDefault);
    }
    const reader = form(changed, false);
    expect(times(reader, he.thresholds.custom)).toBe(2);
    expect(times(reader, he.thresholds.restoreDefault)).toBe(0);
  });
});

describe('the controls of the rules have one width', () => {
  const html = form(AT_DEFAULT);
  /** Each frame from its group to its end, without what differs by rule: ids, names, values. */
  const frames = html.split('<span role="group"').slice(1);

  it('₪, percent and units are drawn in one frame: the same cells, the same two slots beside the digits', () => {
    expect(frames).toHaveLength(ALL_FIELDS.length);
    const shape = (f: string) => (f.slice(0, f.indexOf('</span></span>')).match(/<(?:span|input|button)[^>]*?class="[^"]*"/g) ?? []).map((t) => /class="([^"]*)"/.exec(t)![1]);
    const first = shape(frames[0]!);
    expect(first.length).toBeGreaterThan(4);
    for (const f of frames) expect(shape(f)).toEqual(first);
  });

  it('₪ stands inside the frame, before the digits (the physical left in both languages), and nothing stands outside it', () => {
    const money = frames.filter((f) => f.includes('data-currency'));
    expect(money).toHaveLength(6);
    for (const f of money) {
      expect(f.indexOf('₪')).toBeGreaterThan(-1);
      expect(f.indexOf('₪')).toBeLessThan(f.indexOf('<input'));
    }
    expect(html.split('<span role="group"')[0]).not.toContain('data-currency');
  });
});
