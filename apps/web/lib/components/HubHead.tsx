import { cn } from './cn';

/**
 * The head of a screen that shares its tabs with other screens: one row with the name and its controls, and the tabs
 * (`Tabs`) right under it, at the full width of the page. From a tablet up the row is as tall as the name alone, so
 * the name and the tabs stand in the same place on every screen of the area, whatever its controls are. On a phone
 * the controls take the row under the name.
 */
export function HubHead({
  title,
  context,
  children,
  className,
  heading = true,
}: {
  title: React.ReactNode;
  /** What the name is about, such as the month: quiet words beside it, outside the heading. */
  context?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  /** false when the page has its `<h1>` elsewhere (the printed sheet). */
  heading?: boolean;
}) {
  const Title = heading ? 'h1' : 'p';
  const name = (
    <Title tabIndex={heading ? -1 : undefined} className="text-title-lg text-fg focus:outline-none">
      {title}
    </Title>
  );
  return (
    <div className={cn('mb-2 flex flex-wrap items-center gap-x-5 gap-y-2', className)}>
      {context ? (
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
          {name}
          <p className="text-sm text-muted">{context}</p>
        </div>
      ) : (
        name
      )}
      {children ? (
        // The controls' own margin, and the thin line that shows they are working, stay out of the flow too.
        <div className="min-w-0 flex-1 print:hidden max-sm:basis-full sm:-my-2 [&>div>[aria-hidden=true]]:absolute [&>div>[aria-hidden=true]]:top-full [&>div]:relative [&>div]:mb-0">
          {children}
        </div>
      ) : null}
    </div>
  );
}
