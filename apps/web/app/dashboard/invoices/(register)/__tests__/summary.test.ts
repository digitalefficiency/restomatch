import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { classesOf, colouredMoney, control, ils, inside, lostSpaces, made, markupOf, nothing, one, only, parse, propsOf, tagged, tidy, withAttr, type El } from './markup';
import type { Locale } from '@/lib/i18n/config';
import type { Holding, InvoiceDetail, QueueRow } from '@/lib/invoices/types';
import type { RegisterRow, RowContext } from '../model';
import { SummaryPane, SummarySheet, type SummaryProps } from '../summary';
import { makeDetail, makeDuplicateGap, makeFinding, makeGap, makeLine, makePriceGap, makeVatGap, NEVER_PRINTED } from './make-gap';
import { agorot, context, daysAgo, makeDecision, makeOpenRow, makeRow } from './make-row';

/** What the summary's two reads answer, and what they were asked. */
const server = vi.hoisted(() => ({
  answers: {} as Record<string, unknown>,
  asked: {} as Record<string, { input: unknown; enabled: boolean }>,
  again: [] as string[],
}));
vi.mock('@/lib/trpc/client', () => {
  const read = (name: string) => ({
    useQuery: (input: unknown, { enabled }: { enabled: boolean }) => {
      server.asked[name] = { input, enabled };
      const answer = enabled ? server.answers[name] : 'loading';
      return {
        data: typeof answer === 'string' ? undefined : answer,
        isError: answer === 'failed',
        fetchStatus: answer === 'loading' ? 'fetching' : answer === 'paused' ? 'paused' : 'idle',
        refetch: () => server.again.push(name),
      };
    },
  });
  return { trpc: { invoices: { detail: read('detail') }, approvals: { myQueue: read('queue') } } };
});

/**
 * INV-02 · the summary of one invoice as it is drawn (SPEC §3.7): beside the table and in a sheet. What it says is
 * tested in `summary-view.test.ts` and `summary-lines.test.ts`. The clock is NOW, 31.12.2026.
 */

/* ── Drawing ──────────────────────────────────────────────────────────────────────────────────── */

type Form = 'pane' | 'sheet';
const FORMS = ['pane', 'sheet'] as const satisfies readonly Form[];
const LOCALES = ['he', 'en'] as const satisfies readonly Locale[];

/** One invoice and what the server says of it. */
interface Case {
  row?: RegisterRow;
  ctx?: Partial<RowContext>;
  queue?: readonly QueueRow[] | 'loading' | 'failed' | 'paused';
  detail?: InvoiceDetail | 'loading' | 'failed' | 'paused';
  read?: boolean;
  /** The list is being read again, or could not be read again. */
  reading?: boolean;
  older?: boolean;
  focus?: () => void;
  onRefresh?: () => void;
  onClose?: () => void;
}

const pageOf = (row: RegisterRow) => `/dashboard/invoices/${row.id}?from=register&month=-2`;

function part(form: Form, of: Case) {
  const { row = makeRow(), ctx, queue = [makeGap()], detail = THE_GAP, read = true, reading = false, older = false, ...on } = of;
  server.answers = { queue, detail };
  const props: SummaryProps = {
    row,
    ctx: context(ctx),
    invoiceHref: pageOf(row),
    read,
    reading,
    older,
    headingRef: { current: { focus: on.focus ?? nothing } as HTMLHeadingElement },
    onRefresh: on.onRefresh ?? nothing,
    onClose: on.onClose ?? nothing,
  };
  return form === 'pane' ? createElement(SummaryPane, props) : createElement(SummarySheet, { summary: props, onClose: props.onClose });
}
const draw = (of: Case, form: Form = 'pane') => parse(markupOf(part(form, of), of.ctx?.locale));

/* ── Reading it ───────────────────────────────────────────────────────────────────────────────── */

const BAR = '(bar)';
/** The text of an element, each block and each grey bar on a line of its own. `aloud`: with the words for a screen reader alone. */
function textOf(el: El, aloud: boolean): string {
  if (!aloud && classesOf(el).includes('sr-only')) return '';
  if (el.attrs['aria-busy'] === 'true') return `\n${BAR}`.repeat(el.children.length) + '\n';
  const text = el.children.map((child) => (typeof child === 'string' ? child : textOf(child, aloud))).join('');
  if (/^(section|dialog|div|dl|h2|p|a|button)$/.test(el.tag)) return `\n${text}\n`;
  // A gap of pixels stands after a fact's name and after the state.
  return el.tag === 'dt' || el.attrs['data-testid'] === 'invoice-state' ? `${text} ` : text;
}
const seen = (el: El) => tidy(textOf(el, false));
const heard = (el: El) => tidy(textOf(el, true));
const lines = (el: El) => textOf(el, false).split('\n').map(tidy).filter(Boolean);

const withClass = (el: El, name: string) => inside(el).filter((e) => classesOf(e).includes(name));
const statusOf = (el: El) => only(el, 'role', 'status');
/** Name and address of every link, in the order of the tab key. */
const links = (el: El) => tagged(el, 'a').map((a) => [seen(a), a.attrs.href]);
const WAY_ON = 'פתחו את החשבונית';

/* ── The invoices ─────────────────────────────────────────────────────────────────────────────── */

/** The detail of the open gap: billed 12 kg, and its line was counted, 7 kg. */
const THE_GAP = makeDetail({ lines: [makeLine({ qtyReceived: 7, findings: [makeFinding()] })] });

/** An open gap whose row says why, as the server's rows do. */
const openRow = (holding: Partial<Holding> = {}, over: Partial<RegisterRow> = {}) => makeOpenRow({ reason: makeGap().reason, ...holding }, over);
const credit = makeDecision();
const asBilled = makeDecision({ result: 'as_billed', reasonText: 'סוכם עם הספק' });
const decidedRow = (decision: typeof credit) => makeRow({ state: 'claim_open', gapAgorot: 10_000, lastDecision: decision });
const waiting = makeDetail({ payment: { status: 'held', reasons: ['pending_link'], onlyOpenGap: false } });
const waitingRow = (over: Partial<RegisterRow> = {}) => makeRow({ state: 'awaiting_link', tab: 'awaiting', place: 'wait', ...over });

/** The reason that names sums: "כי הפערים בחשבונית בין 50 ₪ ל־300 ₪ לפני מע״מ". */
const BETWEEN = { ruleId: 'cumulative-medium', kind: 'medium', blockPricePercent: null, bandAgorot: { min: 5_000, max: 30_000 } } as const;

/** Each kind of story: an open gap, what was decided, what the invoice waits for, nothing open. */
const STORIES: Record<string, Case> = {
  'an open gap': { row: openRow() },
  'a gap of a price': { row: makeOpenRow(), queue: [makePriceGap()] },
  'a gap of the VAT': { row: makeOpenRow({ openAgorot: agorot({ vat: 1_700 }) }), queue: [makeVatGap()] },
  'a gap sent by the sum of all the gaps': { row: makeOpenRow({ reason: BETWEEN }), queue: [makeGap({ reason: BETWEEN })] },
  'a possible duplicate': {
    row: openRow({ role: 'bookkeeper', reason: makeDuplicateGap().reason, openAgorot: agorot({ incl: 118_000 }) }, { state: 'held_duplicate', tab: 'held', gapAgorot: 118_000 }),
    queue: [makeDuplicateGap({ waitingOn: 'bookkeeper' })],
    ctx: { viewer: 'bookkeeper' },
  },
  "another role's gap": { row: makeOpenRow({ mine: false, decideGapId: null }), ctx: { viewer: 'manager' } },
  'two open gaps': { row: openRow({ openCount: 2, openAgorot: agorot({ excl: 15_000 }) }) },
  'an open gap beside a decided one': {
    row: openRow({}, { gapAgorot: 20_000, lastDecision: credit }),
    detail: makeDetail({ lines: [makeLine({ findings: [makeFinding(), makeFinding({ id: 'gap-2', decision: credit })] })] }),
  },
  'a decided gap': { row: decidedRow(credit), detail: makeDetail() },
  'a gap closed as billed': { row: decidedRow(asBilled), detail: makeDetail() },
  'a consolidated invoice that waits': { row: waitingRow({ consolidated: true }), detail: waiting },
  'an invoice that waits for its order': { row: waitingRow(), detail: waiting },
  'an invoice that nobody read': { row: waitingRow({ id: 'unread-1' }), ctx: { unread: { 'unread-1': 'ocr_failed' } } },
  'an invoice with no gap': { row: makeRow(), detail: makeDetail() },
  'no gap, and a missing allocation number': { row: makeRow({ allocationMissing: true, place: 'alloc' }), detail: makeDetail() },
  'a paid invoice': { row: makeRow({ state: 'paid', tab: 'paid', place: 'paid' }), detail: makeDetail() },
};
const story = (name: string): Case => {
  const found = STORIES[name];
  if (!found) throw new Error(`no story "${name}"`);
  return found;
};

beforeEach(() => {
  server.asked = {};
  server.again = [];
});

/* ── One story, two forms ─────────────────────────────────────────────────────────────────────── */

describe('an open gap', () => {
  const row = makeOpenRow({}, { invoiceNumber: 'T-1001', payBy: { date: '2027-01-30', source: 'agreed', late: false } });

  it.each(FORMS)('is told in one order, from its number to the way on: the %s', (form) => {
    expect(lines(draw({ row }, form))).toEqual([
      'T-1001 · ספק א',
      'פער פתוח 26.12.2026',
      `סכום, כולל מע״מ ${ils(1180)}`,
      'לתשלום עד 30.01.2027 · נותרו 30 ימים',
      'אצלכם 10 ימים, כי חיוב על יותר ממה שהתקבל חוסם תשלום.',
      'חיוב על יותר ממה שהתקבל · מוצר א',
      'חויבו 12 ק״ג, התקבלו 7 ק״ג',
      `5 ק״ג × ${ils(20)} = ${ils(100)} לפני מע״מ`,
      'להחלטה',
      WAY_ON,
    ]);
  });

  it('and in English', () => {
    const english = lines(draw({ row, ctx: { locale: 'en' } }));
    expect(english.slice(1, 4)).toEqual(['Open gap 26.12.2026', 'Total, incl. VAT ₪1,180.00', 'Due 30.01.2027 · 30 days left']);
    expect(english.slice(-4)).toEqual(['12 kg billed, 7 kg received', '5 kg × ₪20.00 = ₪100.00 before VAT', 'Decide', 'Open the invoice']);
  });

  it('the result of the calculation stands out, with the quiet ₪ of a split amount, and says its VAT basis', () => {
    const result = one(withClass(draw({ row }), 'text-metric-sm'));
    expect(seen(result)).toBe(ils(100));
    expect(inside(result).map((e) => [e.attrs['data-money'], tidy(textOf(e, false))])).toEqual([['dec', '.00'], ['cur', '₪']]);
    const line = one(tagged(draw({ row }), 'p').filter((p) => withClass(p, 'text-metric-sm').length > 0));
    expect(line.children.filter((child) => typeof child !== 'string').map((child) => seen(child as El))).toEqual([ils(100), 'לפני מע״מ']);
  });

  it.each<[string, Case, string]>([
    ['the VAT', story('a gap of the VAT'), `פער של ${ils(17)} מע״מ`],
    ['a claim that is not the whole gap', { row: openRow(), queue: [makeGap({ claimAgorot: 9_000 })] }, `פער של ${ils(90)} לפני מע״מ`],
  ])('%s: a line that is no calculation is drawn whole', (_what, of, words) => {
    const summary = draw(of);
    expect(withClass(summary, 'text-metric-sm')).toEqual([]);
    expect(one(tagged(summary, 'p').filter((p) => seen(p) === words)).children).toHaveLength(1);
  });

  it('says the ₪ of all the open gaps when there are more', () => {
    expect(lines(draw(story('two open gaps')))).toContain(`2 פערים פתוחים · ${ils(150)} לפני מע״מ`);
  });
});

describe('the way to a decision', () => {
  const id = 'invoice-7';
  const desk = `/dashboard/approvals?invoice=${id}&sel=gap-1`;
  it.each<[string, Case, string, string]>([
    ['a gap the viewer may decide', { row: makeOpenRow({}, { id }) }, 'להחלטה', desk],
    ['a gap that can only be linked', { row: makeOpenRow({}, { id, place: 'wait' }) }, 'למסך האישורים', desk],
    [
      'a page of the invoice that waits in the inbox',
      { row: makeOpenRow({}, { id, pageQuestionOpen: true }) },
      'להחלטה על העמוד',
      `/dashboard/inbox/compare?invoice=${id}`,
    ],
  ])('%s: one button with a line round it, before the way to the invoice', (_what, of, words, href) => {
    const pane = draw(of);
    expect(links(pane)).toEqual([[words, href], [WAY_ON, pageOf(makeRow({ id }))]]);
    expect(classesOf(only(pane, 'href', href))).toContain('border-line-strong');
  });

  it("another role's gap: who decides, and no way to a decision", () => {
    const row = makeOpenRow({ mine: false, decideGapId: null }, { id });
    const pane = draw({ row, ctx: { viewer: 'manager' } });
    expect(seen(one(withClass(pane, 'bg-surface-sunken')))).toBe('ההחלטה אצל הבעלים.');
    expect(links(pane)).toEqual([[WAY_ON, pageOf(row)]]);
  });
});

describe('an invoice with no gap to decide', () => {
  it.each<[string, string[]]>([
    ['a decided gap', [`נוסף לבקשת הזיכוי · ${ils(100)} לפני מע״מ`, 'הוחלט היום · בעלים']],
    ['a gap closed as billed', [`הפער נסגר, שולם כפי שחויב · פער של ${ils(100)} לפני מע״מ`, 'הוחלט היום · בעלים · סוכם עם הספק']],
    [
      'a consolidated invoice that waits',
      ['חשבונית מרכזת.', 'השיוך שלה לתעודות המשלוח עוד לא פעיל.', 'עד השיוך היא לא נספרת בדליפה או בהוצאה.'],
    ],
    ['an invoice that waits for its order', ['החשבונית מחכה לשיוך להזמנה.', 'עד השיוך היא לא נספרת בדליפה או בהוצאה.']],
    ['an invoice that nobody read', ['הקריאה נכשלה']],
    ['an invoice with no gap', ['הותאמה להזמנה ולקבלת הסחורה, בלי פער.']],
    ['no gap, and a missing allocation number', ['הותאמה להזמנה ולקבלת הסחורה, בלי פער.', 'חסר מספר הקצאה']],
    ['a paid invoice', []],
  ])('%s', (name, notes) => {
    for (const form of FORMS) {
      const summary = draw(story(name), form);
      // After the title, the state and the total; before the only link.
      expect(lines(summary).slice(3), form).toEqual([...notes, WAY_ON]);
      expect(links(summary).map(([words]) => words)).toEqual([WAY_ON]);
    }
  });

  it('a story with nothing to say takes no room', () => {
    expect(one(withClass(draw(story('a paid invoice')), 'empty:hidden')).children).toEqual([]);
  });

  it('a decision is two lines that stand together, its result in ink; each other thought stands apart', () => {
    const both = tagged(draw(story('an open gap beside a decided one')), 'p').filter((p) => classesOf(p).includes('num')).slice(-2);
    expect(both.map(seen)).toEqual([`נוסף לבקשת הזיכוי · ${ils(100)} לפני מע״מ`, 'הוחלט היום · בעלים']);
    expect(both.map((p) => classesOf(p).includes('mt-2'))).toEqual([true, false]);
    expect(both.map((p) => tagged(p, 'bdi').filter((e) => classesOf(e).includes('text-fg')).map(seen))).toEqual([['נוסף לבקשת הזיכוי'], []]);
    const sentences = tagged(draw(story('a consolidated invoice that waits')), 'p').filter((p) => classesOf(p).includes('num'));
    expect(sentences.map((p) => classesOf(p).includes('mt-2'))).toEqual([true, true, true]);
  });
});

/* ── What is not there yet, or could not be read ──────────────────────────────────────────────── */

const busy = (el: El) => withAttr(el, 'aria-busy', 'true');
const unread = (of: Case, how: 'loading' | 'failed' | 'paused'): Case => ({ ...of, queue: how, detail: how });
const FAILED = 'חלק מהנתונים לא נטען.';

describe('while the rest is read', () => {
  it('what the row knows stands at once: the facts, with whom the gap is and why, and the way to decide it', () => {
    const row = openRow({}, { invoiceNumber: 'T-1001' });
    expect(lines(draw(unread({ row }, 'loading')))).toEqual([
      'T-1001 · ספק א',
      'פער פתוח 26.12.2026',
      `סכום, כולל מע״מ ${ils(1180)}`,
      'אצלכם 10 ימים, כי חיוב על יותר ממה שהתקבל חוסם תשלום.',
      BAR,
      BAR,
      BAR,
      'להחלטה',
      WAY_ON,
    ]);
  });

  it.each([
    'an open gap',
    'a possible duplicate',
    'two open gaps',
    'an open gap beside a decided one',
    'a consolidated invoice that waits',
    'an invoice that waits for its order',
    'an invoice with no gap',
    'no gap, and a missing allocation number',
  ])('%s: a grey bar in the place of every line that is still to come, and nothing moves', (name) => {
    const [before, after] = [unread(story(name), 'loading'), story(name)].map((of) => lines(draw(of)));
    expect(before).toContain(BAR);
    expect(before).toEqual(after?.map((line, i) => (before?.[i] === BAR ? BAR : line)));
    expect(after).not.toContain(BAR);
  });

  it("the row's words are about another gap than the shown one: two bars more, for with whom that one is and why", () => {
    const waitsForAll = lines(draw(unread({ row: openRow({ leadingGapId: 'gap-2' }) }, 'loading')));
    expect(waitsForAll.slice(2)).toEqual([`סכום, כולל מע״מ ${ils(1180)}`, BAR, BAR, BAR, BAR, BAR, 'להחלטה', WAY_ON]);
  });

  it('nothing is announced', () => {
    for (const form of FORMS) expect(statusOf(draw(unread({ row: makeOpenRow() }, 'loading'), form)).children).toEqual([]);
  });

  it.each(['a paid invoice', 'a decided gap', 'an invoice that nobody read'])('%s waits for nothing: the row says it all', (name) => {
    expect(busy(draw(unread(story(name), 'loading')))).toEqual([]);
  });
});

describe('when the rest could not be read', () => {
  it.each(FORMS)('says so to the eye and to a screen reader, and offers to try again: the %s', (form) => {
    const summary = draw(unread({ row: makeOpenRow() }, 'failed'), form);
    expect(heard(statusOf(summary))).toBe(FAILED);
    expect(lines(summary).filter((line) => line === FAILED || line === 'נסו שוב')).toEqual([FAILED, 'נסו שוב']);
    expect(busy(summary)).toEqual([]);
    expect(links(summary).map(([words]) => words)).toEqual(['להחלטה', WAY_ON]);
  });

  it('the status line is there before it is filled, and empty once all was read', () => {
    expect(statusOf(draw({ row: makeOpenRow() })).children).toEqual([]);
    expect(lines(draw({ row: makeOpenRow() }))).not.toContain(FAILED);
  });

  it('"נסו שוב" reads again only what failed, and gives the focus to the title: the button goes away', () => {
    const [focus, onRefresh] = [vi.fn(), vi.fn()];
    control(part('pane', { row: makeOpenRow(), queue: 'failed', focus, onRefresh }), 'נסו שוב').onClick?.();
    expect(server.again).toEqual(['queue']);
    expect(focus).toHaveBeenCalledOnce();
    control(part('pane', { ...unread({ row: makeOpenRow() }, 'failed'), focus, onRefresh }), 'נסו שוב').onClick?.();
    expect(server.again.slice(1).sort()).toEqual(['detail', 'queue']);
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it('the gap is no longer in the queue, decided a moment ago: "נסו שוב" reads the list again', () => {
    const onRefresh = vi.fn();
    const decided: Case = { row: makeOpenRow(), queue: [makeGap({ id: 'gap-2' })], onRefresh };
    expect(lines(draw(decided))).toContain(FAILED);
    control(part('pane', decided), 'נסו שוב').onClick?.();
    expect(onRefresh).toHaveBeenCalledOnce();
    // The gap may be a new one, and the queue the older of the two.
    expect(server.again).toEqual(['queue']);
  });

  it('and while the list is read again by itself, it waits for the new row: no word of a failure', () => {
    for (const form of FORMS) {
      const summary = draw({ row: makeOpenRow(), queue: [makeGap({ id: 'gap-2' })], reading: true }, form);
      expect(lines(summary), form).not.toContain(FAILED);
      expect([busy(summary).length, heard(statusOf(summary))], form).toEqual([1, '']);
    }
  });

  it('with no network its reads only wait: it says so too, and the grey bars do not stay', () => {
    const summary = draw(unread({ row: makeOpenRow() }, 'paused'));
    expect([busy(summary), heard(statusOf(summary))]).toEqual([[], FAILED]);
    const onRefresh = vi.fn();
    control(part('pane', { ...unread({ row: makeOpenRow() }, 'paused'), onRefresh }), 'נסו שוב').onClick?.();
    expect([server.again.sort(), onRefresh.mock.calls]).toEqual([['detail', 'queue'], []]);
  });
});

describe('when the list itself could not be read again', () => {
  const OLDER = 'הרשימה לא התעדכנה.';
  const row = makeOpenRow();

  it('says so, with a way to try again, and only then', () => {
    for (const form of FORMS) {
      const summary = lines(draw({ row, older: true }, form));
      expect(summary[summary.indexOf(OLDER) + 1], form).toBe('נסו שוב');
      expect(lines(draw({ row }, form)), form).not.toContain(OLDER);
    }
  });

  it('a screen reader hears it from the sheet, under which the page is still; beside the table the page says it', () => {
    expect(FORMS.map((form) => heard(statusOf(draw({ row, older: true }, form))))).toEqual(['', OLDER]);
  });

  it('one line, also when a part of the invoice could not be read either', () => {
    for (const form of FORMS) {
      const summary = lines(draw({ ...unread({ row }, 'failed'), older: true }, form));
      expect(summary.filter((line) => [OLDER, FAILED].includes(line)), form).toEqual([OLDER]);
    }
  });

  it('"נסו שוב" reads the list and the queue again, and what else failed; the focus goes to the title, for the button goes away', () => {
    const [focus, onRefresh] = [vi.fn(), vi.fn()];
    control(part('pane', { row, older: true, focus, onRefresh }), 'נסו שוב').onClick?.();
    expect([focus.mock.calls.length, onRefresh.mock.calls.length, server.again]).toEqual([1, 1, ['queue']]);
    server.again.length = 0;
    control(part('pane', { ...unread({ row }, 'failed'), older: true, focus, onRefresh }), 'נסו שוב').onClick?.();
    expect([focus.mock.calls.length, onRefresh.mock.calls.length, server.again.sort()]).toEqual([2, 2, ['detail', 'queue']]);
  });
});

describe('what it asks of the server', () => {
  it('the detail of this invoice, and all its gaps, also those of other roles', () => {
    draw({ row: makeOpenRow({}, { id: 'invoice-7' }) });
    expect(server.asked).toEqual({
      detail: { input: { invoiceId: 'invoice-7' }, enabled: true },
      queue: { input: { scope: 'all', invoiceIds: ['invoice-7'] }, enabled: true },
    });
  });

  it('no gaps of an invoice that has none open', () => {
    draw({});
    expect([server.asked.detail?.enabled, server.asked.queue?.enabled]).toEqual([true, false]);
  });

  it('nothing for a row that a held arrow only passes: its own words and the bars', () => {
    const passed = draw({ row: makeOpenRow(), read: false });
    expect([server.asked.detail?.enabled, server.asked.queue?.enabled]).toEqual([false, false]);
    expect(busy(passed)).toHaveLength(1);
  });

  it('and not its page either: the link fetches it ahead of a press only once the arrow has come to rest', () => {
    const row = makeOpenRow();
    const ahead = (read: boolean) => made(part('pane', { row, read })).filter(({ props }) => props.href === pageOf(row)).map(({ props }) => props.prefetch);
    expect([ahead(false), ahead(true)]).toEqual([[false], [undefined]]);
  });
});

/* ── What is not known is not printed ─────────────────────────────────────────────────────────── */

describe('the facts of the invoice', () => {
  const facts = (over: Partial<RegisterRow>) => tagged(draw({ row: makeRow(over), detail: makeDetail() }), 'dl').map(lines);
  const payBy = (date: string, late = false): Partial<RegisterRow> => ({ payBy: { date, source: 'agreed', late } });

  it('a total that was not read is not there, and no 0 in its place', () => {
    expect(facts({ totalInclVatAgorot: 0, ...payBy('2027-01-30') })).toEqual([['לתשלום עד 30.01.2027 · נותרו 30 ימים']]);
  });

  it('no pay-by day: the total alone', () => {
    expect(facts({})).toEqual([[`סכום, כולל מע״מ ${ils(1180)}`]]);
  });

  it('neither of them: no two rules with nothing between them', () => {
    expect(facts({ totalInclVatAgorot: 0 })).toEqual([]);
  });

  it('a day that has passed: the quiet word, and nothing about how many days', () => {
    expect(facts({ totalInclVatAgorot: 0, ...payBy('2026-12-22', true) })).toEqual([['לתשלום עד 22.12.2026 · באיחור']]);
  });

  it('no number, no supplier, no date: said in words, or left out', () => {
    const row = makeRow({ invoiceNumber: null, supplierName: null, invoiceDate: null });
    for (const form of FORMS) {
      const summary = draw({ row, detail: makeDetail() }, form);
      expect(lines(summary).slice(0, 2), form).toEqual(['ללא מספר · ספק לא זוהה', 'תקינה']);
      expect(lines(draw({ row, detail: makeDetail(), ctx: { locale: 'en' } }, form))[0]).toBe('No number · Supplier not recognised');
    }
  });
});

describe('every summary', () => {
  const all = Object.entries(STORIES);

  it.each(all)('%s: no empty text, no ₪0 and no value that is not there, read, on its way or lost', (_name, of) => {
    for (const locale of LOCALES)
      for (const state of [of, unread(of, 'loading'), unread(of, 'failed')])
        for (const form of FORMS)
          for (const line of lines(draw({ ...state, ctx: { ...of.ctx, locale } }, form))) expect(line).not.toMatch(NEVER_PRINTED);
  });

  it.each(all)('%s: every ₪ says its VAT basis; the prices of a gap have it on the next line', (_name, of) => {
    for (const locale of LOCALES) {
      const said = lines(draw({ ...of, ctx: { ...of.ctx, locale } }));
      const bare = said.filter((line, i) => line.includes('₪') && !/מע״מ|VAT/.test(line) && !/₪.*(מע״מ|VAT)/.test(said[i + 1] ?? ''));
      expect(bare).toEqual([]);
    }
  });

  it('keeps each VAT basis on one line: "מע״מ" never stands on a line alone', () => {
    for (const [name, of] of all)
      for (const locale of LOCALES) {
        // The name of the total has a line of its own.
        const wrapping = inside(draw({ ...of, ctx: { ...of.ctx, locale } })).filter((el) => el.tag !== 'dt' && !classesOf(el).includes('whitespace-nowrap'));
        const cut = wrapping.flatMap((el) => el.children).filter((text) => typeof text === 'string' && /(?:לפני|כולל) מע״מ|(?:before|incl\.) VAT/.test(text));
        expect(cut, `${name}, ${locale}`).toEqual([]);
      }
  });

  it.each(all)('%s: every amount is ink, never in the colour of a status', (_name, of) => {
    for (const form of FORMS) expect(colouredMoney(draw(of, form))).toEqual([]);
  });

  it.each(LOCALES)('loses no space between two texts (%s)', (locale) => {
    const states = [...all.map(([, of]) => of), unread(story('an open gap'), 'failed'), { row: makeRow({ invoiceNumber: null, supplierName: null }) }];
    const drawn = states.flatMap((of) => FORMS.map((form) => part(form, { ...of, ctx: { ...of.ctx, locale } })));
    expect(drawn.flatMap((summary) => lostSpaces(summary, locale))).toEqual([]);
  });

  it('in English: Hebrew stands only in names and in what people wrote, marked as Hebrew', () => {
    const hebrew = (el: El): string[] =>
      el.attrs.lang === 'he' ? [] : el.children.flatMap((child) => (typeof child !== 'string' ? hebrew(child) : /[א-ת]/.test(child) ? [child] : []));
    for (const [name, of] of all) expect(hebrew(draw({ ...of, ctx: { ...of.ctx, locale: 'en' } })), name).toEqual([]);
    const typed = draw({ ...story('a gap closed as billed'), ctx: { locale: 'en' } });
    expect(withAttr(typed, 'lang', 'he').map(seen)).toEqual(['ספק א', 'סוכם עם הספק']);
    const item = draw({ row: openRow(), queue: [makeGap({ productNameEn: null, lineDescriptionEn: null })], ctx: { locale: 'en' } });
    expect(withAttr(item, 'lang', 'he').map(seen)).toEqual(['ספק א', 'מוצר א']);
  });

  it.each(all)('%s: its last link goes to the invoice, and it is the only one that does; no filled button', (_name, of) => {
    for (const form of FORMS) {
      const summary = draw(of, form);
      const toInvoice = links(summary).filter(([, href]) => href?.includes('/dashboard/invoices/') && href.includes('from=register'));
      expect(toInvoice, form).toEqual([links(summary).at(-1)]);
      const controls = [...tagged(summary, 'a'), ...tagged(summary, 'button')];
      expect(controls.filter((e) => classesOf(e).some((name) => /^bg-\w+-bold$/.test(name)))).toEqual([]);
    }
  });
});

/* ── The two forms ────────────────────────────────────────────────────────────────────────────── */

describe('beside the table', () => {
  const pane = () => draw({ row: makeOpenRow({}, { invoiceNumber: 'T-1001' }) });

  it('is a region of its own name; its title is where Enter puts the focus, and its cross comes next', () => {
    const region = one(tagged(pane(), 'section'));
    expect(region.attrs['aria-label']).toBe('תקציר החשבונית');
    const stops = inside(region).filter((e) => 'tabindex' in e.attrs || /^(a|button)$/.test(e.tag));
    expect(stops.map((e) => e.attrs['aria-label'] ?? seen(e))).toEqual(['T-1001 · ספק א', 'סגירת התקציר', 'להחלטה', WAY_ON]);
    expect([stops[0]?.tag, stops[0]?.attrs.tabindex]).toEqual(['h2', '-1']);
  });

  it('the cross closes it', () => {
    const onClose = vi.fn();
    control(part('pane', { onClose }), 'סגירת התקציר').onClick?.();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('a second press that began on the row leaves the focus there; a double click of its own selects a word', () => {
    /** Presses with the mouse in turn, by their number in a double click: which of them the browser is kept from acting on. */
    const held = (...details: number[]) => {
      const down = propsOf(part('pane', { row: makeOpenRow() }), 'aria-label', 'תקציר החשבונית').onMouseDownCapture as (press: unknown) => void;
      return details.map((detail) => {
        const press = { detail, preventDefault: vi.fn() };
        down(press);
        return press.preventDefault.mock.calls.length > 0;
      });
    };
    expect(held(2, 1, 2)).toEqual([true, false, false]);
    expect(held(1, 2, 3)).toEqual([false, false, false]);
  });

  it('is not there on a phone, where the sheet is, nor on paper, where the list needs the room', () => {
    expect(classesOf(one(tagged(pane(), 'section')))).toEqual(expect.arrayContaining(['max-lg:hidden', 'print:hidden']));
  });
});

describe('in a sheet', () => {
  it('is a dialog whose name says that it is the summary, and of which invoice', () => {
    const dialog = one(tagged(draw({ row: makeRow({ invoiceNumber: 'T-1001' }) }, 'sheet'), 'dialog'));
    const title = only(dialog, 'id', dialog.attrs['aria-labelledby'] ?? '');
    expect([title.tag, heard(title), seen(title)]).toEqual(['h2', 'תקציר החשבונית: T-1001 · ספק א', 'T-1001 · ספק א']);
  });

  it('keeps the height of its text, whatever a tap on its handle asks for', () => {
    expect(classesOf(one(tagged(draw({}, 'sheet'), 'dialog')))).toContain('!h-auto');
  });

  it('is closed and empty with no invoice', () => {
    const closed = parse(markupOf(createElement(SummarySheet, { summary: null, onClose: nothing })));
    expect(one(tagged(closed, 'dialog')).children).toEqual([]);
  });
});

it.each(FORMS)('the second press of a double click on a row, which comes down on the summary, presses nothing: the %s', (form) => {
  // Of a sheet also the dimmed ground around it, which would close it again: the guard stands around the whole dialog.
  const [name, value] = form === 'pane' ? ['aria-label', 'תקציר החשבונית'] : ['className', 'contents'];
  if (form === 'sheet') expect(tagged(only(draw({ row: makeOpenRow() }, form), 'class', value), 'dialog')).toHaveLength(1);
  const before = propsOf(part(form, { row: makeOpenRow() }), name, value).onClickCapture as (press: unknown) => void;
  const stops = (detail: number) => {
    const press = { detail, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    before(press);
    return [press.preventDefault, press.stopPropagation].map((stop) => stop.mock.calls.length);
  };
  // 0 is the key Enter on a link, 1 one press.
  expect([0, 1, 2, 3].map(stops)).toEqual([[0, 0], [0, 0], [1, 1], [1, 1]]);
});

it('other code finds the summary by one hook, in either form', () => {
  for (const form of FORMS) expect(withAttr(draw({ row: makeOpenRow({ since: daysAgo(3) }) }, form), 'data-testid', 'invoice-summary')).toHaveLength(1);
});
