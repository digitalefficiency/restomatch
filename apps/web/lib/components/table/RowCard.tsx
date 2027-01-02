import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { cn, cnMerge } from '../cn';

/** One value of a row with its name: a card has no header line to name it. */
export interface CardFact {
  id: string;
  name: string;
  value: React.ReactNode;
}

export interface RowCardProps extends Omit<React.ComponentPropsWithoutRef<'li'>, 'title'> {
  /** The row's name. It wraps and is never cut. */
  title: React.ReactNode;
  /** Where the row leads. The name is the link, and the whole card answers for it. */
  href?: string;
  /** `false`: the page stays where it is, the row opens beside the list. */
  scroll?: boolean;
  /** `name`: only the name answers a touch, for a card with things of its own to press or fill in. */
  reach?: 'card' | 'name';
  /** The same for a row that opens in place (a quick view, its details). With neither, the name is plain text. */
  onOpen?: () => void;
  /** For a row whose details open inside the card: are they open now? */
  expanded?: boolean;
  /** Read out instead of the name, when the row's link says more. */
  openLabel?: string;
  /** At the end of the first line: the state, or the one sum that is the point of the row. */
  end?: React.ReactNode;
  /** Small, under the name: what kind of row it is, what is missing in it. */
  note?: React.ReactNode;
  /** Amounts and numbers, each under its name. */
  figures?: readonly CardFact[];
  /** How many of them stand in a line on a phone. A longer one takes the room it needs and never lies on its neighbour. */
  perLine?: 2 | 3;
  /** `top` when one figure has more lines than its neighbour. Otherwise they stand on one line, also under a name of two. */
  align?: 'end' | 'top';
  /** Words and dates: "name: value", a line each. */
  lines?: readonly CardFact[];
  /** The one quiet action of a row, at the end of its lines: its 44 px take no room of their own. */
  lineEnd?: React.ReactNode;
  /** What else can be done with the row. Each has its own 44 px and lies above the card's link. */
  actions?: React.ReactNode;
}

/**
 * A value at the end of a card's first line. It is known by its look (the sum, the state), so its name is for a screen
 * reader; a value that is not, such as a percentage, shows the name it was given.
 */
export function BesideName({ name, seen, figure, children }: { name: string; seen?: boolean; figure?: boolean; children: React.ReactNode }) {
  return (
    <>
      <span className={seen ? 'text-xs text-muted' : 'sr-only'}>
        {name}
        {seen ? '' : ': '}
      </span>
      <span className={cn('tabular-nums', figure && 'text-base font-medium text-ink')}>{children}</span>
    </>
  );
}

const FIGURE = {
  2: 'basis-[min(10rem,calc((100%-0.75rem)/2))]',
  3: 'basis-[min(6.5rem,calc((100%-1.5rem)/3))]',
} as const;

/** The list that holds the cards, below 768 px. `caption` names it where the page does not. */
export function CardList({ caption, className, children }: { caption?: string; className?: string; children: React.ReactNode }) {
  return (
    <ul aria-label={caption} data-mobile-cards="" className={cn('space-y-2 md:hidden', className)}>
      {children}
    </ul>
  );
}

/**
 * A row of a table on a phone (SPEC §4: a white card, 12 px corners). One form for every list: the name, which opens the
 * row; what is most wanted beside it; then every other fact of the row with its name, and its actions. Nothing of the
 * row is left out because there is less room.
 *
 * It has no hooks, so a page drawn on the server can use it as well as `DataTable`.
 */
export function RowCard({
  title,
  href,
  scroll,
  reach = 'card',
  onOpen,
  expanded,
  openLabel,
  end,
  note,
  figures = [],
  perLine = figures.length === 2 || figures.length === 4 ? 2 : 3,
  align = 'end',
  lines = [],
  lineEnd,
  actions,
  children,
  className,
  ...rest
}: RowCardProps) {
  const name = <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>;
  const nameClass = 'min-w-0 flex-[1_1_9rem] text-start text-base font-semibold text-ink';
  // 44 px to press in the room of one line of text: the margin gives the rest back. `after` carries it over the whole card;
  // without it the name lies above the text that follows, so the 44 px stay its own.
  const press = cn(nameClass, '-my-2.5 flex min-h-11 items-center py-2.5', reach === 'card' ? 'after:absolute after:inset-0' : 'relative');
  const facts = (
    <>
      {/* A long name wraps; a long state goes to the next line when the name has less than 9rem left. */}
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        {href !== undefined ? (
          <Link href={href} scroll={scroll} aria-label={openLabel} data-card-open="" className={press}>
            {name}
          </Link>
        ) : onOpen ? (
          <button type="button" onClick={onOpen} aria-label={openLabel} aria-expanded={expanded} data-card-open="" className={press}>
            {name}
          </button>
        ) : (
          <div className={nameClass}>{name}</div>
        )}
        {end != null || expanded !== undefined ? (
          <div className="flex min-h-6 max-w-full items-center gap-2">
            {end}
            {expanded !== undefined ? <ChevronDown aria-hidden className={cn('h-4 w-4 shrink-0 text-muted transition-transform', expanded && 'rotate-180')} /> : null}
          </div>
        ) : null}
      </div>
      {note != null ? <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted [overflow-wrap:anywhere]">{note}</div> : null}
      {figures.length > 0 ? (
        <dl className={cn('mt-3 flex flex-wrap gap-x-3 gap-y-2', align === 'top' ? 'items-start' : 'items-end')}>
          {figures.map((f) => (
            <div key={f.id} data-fact={f.id} className={FIGURE[perLine]}>
              <dt className="text-xs text-muted">{f.name}</dt>
              <dd className="mt-0.5 whitespace-nowrap text-base font-medium tabular-nums text-ink">{f.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {lines.length > 0 || lineEnd != null ? (
        // 10 px: here the 44 px of the name end, so nothing in the first line lies on them.
        <div className="mt-2.5 flex min-h-5 items-end gap-3">
          {lines.length > 0 ? (
            <dl className="min-w-0 flex-1 space-y-1 tabular-nums [overflow-wrap:anywhere]">
              {lines.map((f) => (
                <div key={f.id} data-fact={f.id}>
                  <dt className="inline text-muted">{f.name}:</dt> <dd className="inline text-ink">{f.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {lineEnd != null ? <div className="relative -my-3 -me-2.5 ms-auto shrink-0">{lineEnd}</div> : null}
        </div>
      ) : null}
    </>
  );
  return (
    <li {...rest} data-row-card="" className={cnMerge('relative rounded-card border border-line-rule bg-surface p-4 text-sm shadow-e1', className)}>
      {/* Details that opened inside the card are read: a touch on them does not close them again. */}
      {expanded === undefined ? facts : <div className="relative">{facts}</div>}
      {children}
      {actions}
    </li>
  );
}
