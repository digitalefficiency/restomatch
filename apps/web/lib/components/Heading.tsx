import { cn } from './cn';

const levelStyles: Record<1 | 2 | 3 | 4, string> = {
  // One scale for every screen (DS3 SPEC §3; weights stop at 600). UNSLOP-07 (item 16 of the report):
  // every page title is 24/32 and a section title 20/28, the same roles `PageHeader` and settings read.
  1: 'text-title-lg',
  2: 'text-title-md',
  3: 'text-base font-semibold',
  4: 'text-sm font-semibold',
};

/** Typed heading that enforces a consistent size/weight scale across screens. */
export function Heading({
  level = 2,
  children,
  className,
}: {
  level?: 1 | 2 | 3 | 4;
  children: React.ReactNode;
  className?: string;
}) {
  const Tag = `h${level}` as React.ElementType;
  return <Tag className={cn(levelStyles[level], 'text-ink', className)}>{children}</Tag>;
}

/** Section title + optional subtitle + optional trailing action. No decorative
 *  accent bar above the title: the title alone carries the section. */
export function SectionHeader({
  title,
  subtitle,
  action,
  level = 2,
  className,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  action?: React.ReactNode;
  level?: 1 | 2 | 3 | 4;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4',
        className,
      )}
    >
      <div className="min-w-0">
        <Heading level={level}>{title}</Heading>
        {subtitle ? <p className="mt-1 text-sm text-muted">{subtitle}</p> : null}
      </div>
      {/* Stacks under the title on phones so wide action rows never scroll sideways. */}
      {action ? <div className="sm:shrink-0">{action}</div> : null}
    </div>
  );
}
