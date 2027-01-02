import '@/lib/components/__tests__/reactGlobal';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConsolidatedReleaseView } from '@restomatch/api';

/** Owner decision 01.01.2027 · what the release block of a consolidated invoice shows, to whom, and what its press sends. */
const sent = vi.hoisted(() => ({ release: [] as unknown[], undo: [] as unknown[] }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock('@/lib/trpc/client', () => ({
  trpc: {
    consolidated: {
      release: { useMutation: () => ({ isPending: false, mutate: (v: unknown) => sent.release.push(v) }) },
      undoRelease: { useMutation: () => ({ isPending: false, mutate: (v: unknown) => sent.undo.push(v) }) },
    },
  },
}));
const buttons = vi.hoisted(() => [] as Array<{ 'data-testid'?: string; onClick?: () => void }>);
vi.mock('@/lib/components', () => ({
  Button: ({ loading: _loading, variant, size: _size, ...p }: Record<string, unknown>) => {
    buttons.push(p);
    return createElement('button', { ...p, 'data-variant': variant });
  },
  friendlyError: () => '',
  useToast: () => ({ success: () => undefined, info: () => undefined, error: () => undefined }),
}));

const { ConsolidatedRelease } = await import('../consolidated-release');
const { RELEASE_REASONS, releaseState } = await import('../release-state');
const { waiveReasons } = await import('../../../approvals/vocab');

const view = (over: Partial<ConsolidatedReleaseView> = {}): ConsolidatedReleaseView => ({
  waiting: true, canRelease: true, fits: true, seen: 's'.repeat(64), release: null, canUndo: false, ...over,
});
const STANDING = { releaseId: 'r-1', role: 'manager', at: '2027-01-01T09:00:00.000Z', reasonCode: 'negligible', reason: 'סכום זניח', upToDate: true } as const;
const plain = (v: string) => v.replace(/[\u200e\u200f\u2066-\u2069]/g, '').replace(/\u00a0/g, ' ');
const draw = (v: ConsolidatedReleaseView, compared = true, totalAgorot: number | null = 118_000) => {
  const html = renderToStaticMarkup(createElement(ConsolidatedRelease, { invoiceId: 'inv', view: v, supplierName: 'תנובה', totalAgorot, compared }));
  return { html, words: plain(html.replace(/<[^>]*>/g, '|')) };
};

beforeEach(() => {
  buttons.length = 0;
  sent.release.length = 0;
  sent.undo.length = 0;
});

describe('releaseState', () => {
  it.each<[string, Partial<ConsolidatedReleaseView>, ReturnType<typeof releaseState>]>([
    ['everything fits', {}, 'press'],
    ['a gap, a missing note or no comparison', { fits: false }, 'ask'],
    ['the bookkeeper', { canRelease: false }, 'others'],
    ['a release that stands', { waiting: false, canRelease: false, release: STANDING }, 'released'],
    ['a release that something changed after', { release: { ...STANDING, upToDate: false } }, 'press'],
    ['another hold, or paid', { waiting: false, canRelease: false }, null],
    ['paid after a release: never "something changed"', { waiting: false, canRelease: false, release: { ...STANDING, upToDate: false } }, null],
  ])('%s', (_what, over, state) => {
    expect(releaseState(view(over))).toBe(state);
  });
});

describe('ConsolidatedRelease', () => {
  it('everything fits: one filled button, no reason asked, and the press says what was seen', () => {
    const { html, words } = draw(view());
    expect(words).toContain('|שחררו לתשלום|');
    expect(html.match(/data-variant="primary"/g)).toHaveLength(1);
    expect(words).not.toContain('שלמו כפי שחויב');
    buttons.find((b) => b['data-testid'] === 'release-press')!.onClick!();
    expect(sent.release).toEqual([{ invoiceId: 'inv', seen: 's'.repeat(64), clientMutationId: expect.any(String) }]);
  });

  it('a gap: "שלמו כפי שחויב", not filled, and nothing is sent before a reason', () => {
    const { html, words } = draw(view({ fits: false }));
    expect(words).toContain('|שלמו כפי שחויב|');
    expect(html).not.toContain('data-variant="primary"');
    expect(words).not.toContain('שחררו לתשלום');
    buttons.find((b) => b['data-testid'] === 'release-as-billed')!.onClick!();
    expect(sent.release).toEqual([]);
  });

  it('the sum stands above either button, with its VAT; none without a total, or when nothing is to be pressed', () => {
    const said = (v: ConsolidatedReleaseView, total: number | null = 118_000) => draw(v, true, total).words.replace(/\|+/g, '');
    const cost = /תשלמו לתנובה 1,180\.00 ?₪ כולל מע״מ\./;
    expect(said(view())).toMatch(cost);
    expect(said(view({ fits: false }))).toMatch(cost);
    expect(said(view()).search(cost)).toBeLessThan(said(view()).indexOf('שחררו לתשלום'));
    expect(said(view(), null)).not.toContain('תשלמו');
    for (const v of [view({ canRelease: false }), view({ waiting: false, canRelease: false, release: STANDING })]) expect(said(v)).not.toContain('תשלמו');
  });

  it('nothing to compare with is said in words', () => {
    expect(draw(view({ fits: false }), false).words).toContain('לא הצלחנו להשוות את החשבונית לתעודות המשלוח.');
    expect(draw(view({ fits: false })).words).not.toContain('לא הצלחנו');
  });

  it('the bookkeeper reads who releases it, and has no button', () => {
    const { html, words } = draw(view({ canRelease: false, fits: false }));
    expect(words).toContain('בעלים או ניהול משחררים לתשלום.');
    expect(html).not.toContain('<button');
  });

  it('a release that stands: the role, the day and the reason, never a name; taken back by who may', () => {
    const shown = view({ waiting: false, canRelease: false, release: STANDING, canUndo: true });
    const { words } = draw(shown);
    expect(words).toContain('שוחררה לתשלום · ניהול · 01.01.2027 · סכום זניח');
    buttons.find((b) => b['data-testid'] === 'release-undo')!.onClick!();
    expect(sent.undo).toEqual([{ invoiceId: 'inv', releaseId: 'r-1' }]);
    expect(draw({ ...shown, canUndo: false }).html).not.toContain('<button');
  });

  it('something changed after: one sentence, and the button again', () => {
    const { html, words } = draw(view({ release: { ...STANDING, upToDate: false } }));
    expect(words).toContain('השחרור מ-01.01.2027 כבר לא תקף, כי משהו השתנה מאז.');
    expect(html).toContain('release-press');
    expect(html).not.toContain('release-undo');
  });

  it('paid, or held for something else: not drawn', () => {
    expect(draw(view({ waiting: false, canRelease: false })).html).toBe('');
  });

  it('the reasons are codes the desk has too, "אחר" last', () => {
    expect(RELEASE_REASONS.at(-1)).toBe('other');
    const known = new Set(['PRICE_HIGHER', 'QTY_OVER', 'MISSING_ON_GR', 'TOTAL_MISMATCH', 'DUPLICATE_INVOICE'].flatMap((type) => waiveReasons(type)));
    for (const code of RELEASE_REASONS) expect(known.has(code), code).toBe(true);
  });
});
