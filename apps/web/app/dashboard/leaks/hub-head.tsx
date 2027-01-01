import { cn } from '@/lib/components/cn';

/**
 * One row at the top of every leak screen: the name, then its period, filter and actions. On a phone the controls
 * take the row under the name. The controls' own margin and the thin line that shows they are working stay out of the
 * flow, so the page under them never moves.
 */
export function HubHead({ title, children, className }: { title: React.ReactNode; children?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('mb-2 flex flex-wrap items-center gap-x-5 gap-y-2 print:hidden', className)}>
      <h1 tabIndex={-1} className="text-title-lg text-fg focus:outline-none">
        {title}
      </h1>
      {children ? (
        <div className="min-w-0 flex-1 max-sm:basis-full [&>div>[aria-hidden=true]]:absolute [&>div>[aria-hidden=true]]:top-full [&>div]:relative [&>div]:mb-0">
          {children}
        </div>
      ) : null}
    </div>
  );
}
