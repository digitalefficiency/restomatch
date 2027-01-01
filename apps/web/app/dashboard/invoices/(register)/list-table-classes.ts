import { cn } from '@/lib/components/cn';

/**
 * INV-02 · the classes of the invoices table, in one place: a table at a desk, six-line rows on a phone,
 * from the same cells. `open` = a summary is open.
 *
 * The table gives way by its own width, not the window's: the same window is 230 px narrower with the
 * side menu open and 336 px narrower beside a summary. The steps (container queries at 560, 700, 950,
 * 1050 and 1250 px, in rem as the columns are: a larger text in the browser's settings moves both) set
 * three variables once, on the table, and the cells read them:
 *   --cx  a cell's side · --sup  the supplier's least width · --who  the least width of "with whom".
 * Beside a summary the dates and the reasons go, and from 950 px (a window of about 1570) there is room for them again.
 * Tailwind writes these utilities in the order that must win: base, `max-lg:`, `lg:`, `lg:[@container(…)]:`.
 */
export const T = {
  wrap: '[container-type:inline-size] lg:mt-2',
  table: (open: boolean, dense: boolean) =>
    cn(
      'w-full border-separate border-spacing-0 text-body-sm max-lg:block',
      'lg:[--supw:8.5rem] lg:[@container(min-width:78.125rem)]:[--supw:auto]',
      open
        ? 'lg:[--cx:5px] lg:[--sup:6.5rem] lg:[--who:6.25rem] lg:[@container(min-width:43.75rem)]:[--cx:7px] lg:[@container(min-width:43.75rem)]:[--sup:6.875rem] lg:[@container(min-width:43.75rem)]:[--who:6.75rem]'
        : 'lg:[--cx:6px] lg:[--sup:6.875rem] lg:[--who:6.75rem]',
      'lg:[@container(min-width:59.375rem)]:[--cx:7px] lg:[@container(min-width:59.375rem)]:[--who:8.5rem] lg:[@container(min-width:65.625rem)]:[--cx:8px] lg:[@container(min-width:65.625rem)]:[--sup:7.75rem] lg:[@container(min-width:65.625rem)]:[--who:9.5rem]',
      dense && 'lg:text-sub',
    ),
  thead: 'max-lg:hidden',
  /** Not sticky on paper: a wide sheet (a small print scale) is a desk too, and the head and the foot would stand over its rows. */
  th: 'transition-none print:static sticky top-[calc(var(--rm-header-h,0px)/var(--text-zoom,1))] z-20 whitespace-nowrap border-b border-line bg-canvas px-[var(--cx)] pb-2 pt-3 text-start align-bottom text-caption font-medium text-fg-tertiary',
  thNum: 'text-right',
  /** The second half of a money head: under the first half until the row has room for one line. */
  headBasis: 'block lg:[@container(min-width:65.625rem)]:inline',
  /** Where the reasons go, the head says "with whom" and not "and why". */
  headShort: 'lg:[@container(min-width:59.375rem)]:hidden',
  headLong: 'hidden lg:[@container(min-width:59.375rem)]:inline',

  tbody: 'max-lg:block',
  /** Another month is on its way. On the rows only: on the table or its block the sticky head and foot would let the rows show through. */
  busy: 'opacity-60',
  row: (current: boolean) =>
    cn(
      // Under the sticky head (53 px with its heads on two lines) and above the sticky foot (up to 111 px).
      // On a phone it has no room at its sides, and a ring inside it would cut the first letters.
      'cursor-pointer lg:scroll-mb-32 lg:scroll-mt-12 print:break-inside-avoid max-lg:[--focus-offset:2px] max-lg:grid max-lg:grid-cols-[minmax(0,1fr)_auto] max-lg:gap-x-3 max-lg:border-b max-lg:border-line-rule max-lg:py-2.5',
      // High contrast drops the tint: the same outline as the approvals queue's row, where the focus ring stands.
      current
        ? 'bg-surface-selected forced-colors:[outline:var(--focus-width)_solid_Highlight] forced-colors:[outline-offset:var(--focus-offset)]'
        : 'hover:bg-surface-sunken',
    ),
  /** The first eight rows of a phone, until "show all". */
  rowCut: '[@media_screen_and_(max-width:1023.98px)]:[&:nth-child(n+9)]:hidden',

  /**
   * `transition-none`: with motion reduced, globals.css gives every element a transition of .01 ms, so new paddings and widths
   * come one frame late, after the row that was pressed has been put back in its place.
   */
  td: (density: 'compact' | 'default' | 'touch') =>
    cn(
      'transition-none border-b border-line-rule px-[var(--cx)] py-2 max-lg:block max-lg:border-0 max-lg:p-0 max-lg:empty:hidden',
      // A finger never gets a row below the touch height, whatever the density (as DataTable's COARSE).
      'lg:[@media(pointer:coarse)]:h-[var(--row-touch,56px)]',
      density === 'compact' && 'lg:py-1',
      density === 'touch' && 'lg:h-[var(--row-touch,56px)]',
    ),

  /** A preferred width, so that only "with whom" gives way first; a long name wraps, and has the whole row from 1250 px. */
  supplier: 'max-lg:col-start-1 max-lg:row-start-1 lg:w-[var(--supw)] lg:min-w-[var(--sup)] [overflow-wrap:anywhere]',
  /**
   * The name's button (outside the tab order). globals.css gives every button 44 px under a finger, which would add 21-24 px to
   * each row. The box keeps its 44 px and gives them back with a negative margin, never beyond its own row: a phone's row has
   * 10 px above the name, a touch row of a desk (56 px) has more.
   */
  supplierName:
    'text-start [overflow-wrap:anywhere] max-lg:-mb-3.5 max-lg:-mt-2.5 max-lg:min-h-11 max-lg:min-w-11 max-lg:pb-3.5 max-lg:pt-2.5 lg:[@media(pointer:coarse)]:-mb-3.5 lg:[@media(pointer:coarse)]:-mt-2.5 lg:[@media(pointer:coarse)]:pb-3.5 lg:[@media(pointer:coarse)]:pt-2.5',
  supplierWeight: (calm: boolean) => (calm ? 'max-lg:font-medium' : 'font-medium'),
  /** The number under the supplier, where its own column has no room. */
  numberFold: (open: boolean) =>
    cn('hidden text-caption text-fg-secondary lg:block', open ? 'lg:[@container(min-width:43.75rem)]:hidden' : 'lg:[@container(min-width:59.375rem)]:hidden'),
  number: (open: boolean) =>
    cn(
      'hidden text-fg-secondary [overflow-wrap:anywhere] lg:w-[7rem] lg:min-w-[6.75rem] max-lg:col-start-1 max-lg:row-start-2 max-lg:block max-lg:pt-0.5',
      open ? 'lg:[@container(min-width:43.75rem)]:table-cell' : 'lg:[@container(min-width:59.375rem)]:table-cell',
    ),
  date: (open: boolean) => cn('whitespace-nowrap text-fg-secondary max-lg:col-start-2 max-lg:row-start-2 max-lg:justify-self-end max-lg:pt-0.5', open && T.ifWideCell),
  /** Beside a summary: only where the table has room for all of it. */
  ifWideCell: 'lg:hidden lg:[@container(min-width:59.375rem)]:table-cell',
  total: 'whitespace-nowrap text-right max-lg:col-span-2 max-lg:row-start-3 max-lg:pt-0.5 max-lg:text-start',
  phoneLabel: 'text-caption font-normal text-fg-secondary lg:hidden',
  due: (open: boolean) =>
    cn('whitespace-nowrap text-fg-secondary max-lg:col-span-2 max-lg:row-start-4 max-lg:pt-0.5 max-lg:text-sub', open && T.ifWideCell),
  dueLeft: 'text-caption text-fg-tertiary max-lg:ms-1 lg:block lg:[@container(min-width:65.625rem)]:ms-1 lg:[@container(min-width:65.625rem)]:inline',
  status: (open: boolean) =>
    cn('whitespace-nowrap max-lg:col-start-2 max-lg:row-start-1 max-lg:justify-self-end', open && 'lg:whitespace-normal lg:[@container(min-width:35rem)]:whitespace-nowrap'),
  who: 'max-lg:col-span-2 max-lg:row-start-5 max-lg:pt-0.5 lg:min-w-[var(--who)]',
  whoLine: (mine: boolean) => cn('block text-sub', mine ? 'font-semibold text-fg' : 'text-fg-secondary'),
  whoName: (mine: boolean) => (mine ? 'font-semibold' : 'font-medium'),
  whoWait: 'whitespace-nowrap text-caption font-normal text-fg-tertiary',
  whoReason: (open: boolean) => cn('block text-caption text-fg-tertiary', open && 'lg:hidden lg:[@container(min-width:59.375rem)]:block'),
  whoCalm: 'block text-sub text-fg-tertiary',
  gap: (calm: boolean) =>
    cn(
      'whitespace-nowrap text-right max-lg:col-span-2 max-lg:row-start-6 max-lg:pt-0.5 max-lg:text-start',
      calm ? T.gapCalm : 'font-semibold text-fg',
    ),
  /** Nothing is open: the amount and the words beside it. */
  gapCalm: 'text-fg-tertiary',
  /** Another VAT basis, under the amount; a phone says it before the amount ("פער כולל מע״מ"). */
  gapBasis: 'block text-caption font-normal text-fg-secondary max-lg:hidden',
  /** The bookkeeper's dense rows: the sign is in the head. */
  figuresOnly: 'lg:[&_[data-money=cur]]:hidden',

  tfoot: 'max-lg:block',
  footRow: 'max-lg:grid max-lg:grid-cols-[minmax(0,1fr)_auto] max-lg:gap-x-3 max-lg:border-t-4 max-lg:border-double max-lg:border-fg max-lg:pt-2.5',
  footCell: (dense: boolean) =>
    cn(
      'transition-none print:static sticky bottom-[calc(var(--consent-h,0px)/var(--text-zoom,1))] z-20 border-t-4 border-double border-fg bg-canvas px-[var(--cx)] pb-3 pt-2.5 align-top font-semibold text-fg max-lg:static max-lg:block max-lg:border-0 max-lg:p-0',
      dense && 'lg:pb-1.5 lg:pt-1',
    ),
  /**
   * The label must not hold the supplier column open: it takes no part in the column's width. It stays on one line only
   * when the cell beside it is an empty one (the number's or the date's); beside the total it wraps in its own cell.
   */
  footLabel: (open: boolean, shown: { number: boolean; date: boolean }) =>
    cn(
      'block lg:w-0 lg:min-w-full',
      shown.number && (open ? 'lg:[@container(min-width:43.75rem)]:whitespace-nowrap' : 'lg:[@container(min-width:59.375rem)]:whitespace-nowrap'),
      shown.date && (open ? 'lg:[@container(min-width:59.375rem)]:whitespace-nowrap' : 'lg:whitespace-nowrap'),
    ),
  /** The label may run over the empty cells beside it, so its cell stands above theirs. */
  footFirst: 'lg:z-[21]',
  /**
   * Under the sum of the gaps: a sum on another VAT basis. It asks for no width of its own, and breaks before its basis where the
   * column is narrow: its words would widen the column by 10-25 px, and up to a window of 1440 the reasons beside it would take a
   * line more, in every row that has one.
   */
  footSmall: 'block whitespace-normal text-caption font-normal text-fg-secondary lg:w-min lg:min-w-full',
  /** "פתוח ₪296.00", under the sum of the gaps: one short line. */
  footOpen: 'block whitespace-nowrap text-caption font-normal text-fg-secondary max-lg:whitespace-normal',
  /**
   * Something is open on another basis too (a suspected duplicate is, by its total): the sentence names each basis and is long.
   * Under the sum it made the table 135-235 px too wide (`nowrap`) or the sticky foot 128-160 px high (wrapped). It stands in the
   * empty cell beside the sum, "with whom", at its end edge.
   */
  footWho: (dense: boolean) => cn('text-end text-caption font-normal text-fg-secondary lg:pt-3', dense && 'lg:pt-1.5'),
  footNum: 'whitespace-nowrap text-right',
  footGap: 'max-lg:col-span-2 max-lg:pt-0.5 max-lg:text-start',

  pager: 'mt-2.5 flex items-center justify-end gap-3 text-sub text-fg-secondary max-lg:hidden print:hidden',
  /** The kit's disabled look: the step keeps its place and its focus. */
  pagerOff: 'cursor-default border-line bg-surface-2 text-subtle hover:bg-surface-2 active:bg-surface-2',

  showAll: 'mt-3 w-full max-lg:min-h-11 lg:hidden print:hidden',
} as const;
