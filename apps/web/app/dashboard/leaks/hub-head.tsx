import { cn } from '@/lib/components/cn';

/**
 * One row at the top of every leak screen: the name, then its period, filter and actions. On a phone the controls
 * take the row under the name. The controls' own margin and the thin line that shows they are working stay out of the
 * flow, so the page under them never moves.
 */
export function HubHead({
  title,
  children,
  className,
  heading = true,
}: {
  title: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  /** false when the page has its `<h1>` elsewhere (the printed sheet). */
  heading?: boolean;
}) {
  const Title = heading ? 'h1' : 'p';
  return (
    <div className={cn('mb-2 flex flex-wrap items-center gap-x-5 gap-y-2', className)}>
      <Title
        tabIndex={heading ? -1 : undefined}
        className="text-title-lg text-fg focus:outline-none"
      >
        {title}
      </Title>
      {children ? (
        <div className="min-w-0 flex-1 print:hidden max-sm:basis-full [&>div>[aria-hidden=true]]:absolute [&>div>[aria-hidden=true]]:top-full [&>div]:relative [&>div]:mb-0">
          {children}
        </div>
      ) : null}
    </div>
  );
}
