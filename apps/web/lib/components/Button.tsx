import { useId } from 'react';
import Link from 'next/link';
import { Check } from 'lucide-react';
import { cnMerge as cn } from './cn';
import { Kbd } from './Kbd';
import { Spinner } from './Spinner';

/**
 * v2 variants: `primary | secondary | tertiary | danger`. `ghost` is the quiet
 * toolbar action. `accent` (= primary) and `gold` are deprecated aliases kept
 * until W4 — gold is a money state, not a button colour. One primary per region.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'tertiary' | 'danger' | 'ghost' | 'accent' | 'gold';
/**
 * Heights (DS3 SPEC §5): sm 32 (desk tables) · md 36 (default) · lg 44 (desk large, the phone floor) ·
 * xl 56 full width (field primary). Coarse pointers keep 44 for sm/md.
 */
export type ButtonSize = 'sm' | 'md' | 'lg' | 'xl';

// Focus is the global :focus-visible outline (globals.css) — no per-variant rings.
// Forced colours: fills and shadows are dropped, so every button keeps a 1 px ButtonText edge (the reference's rule).
const base =
  'relative inline-flex select-none items-center justify-center gap-1.5 rounded-control font-medium transition-colors duration-micro ease-standard disabled:cursor-not-allowed forced-colors:border forced-colors:border-[color:ButtonText]';

const variants: Record<ButtonVariant, string> = {
  primary: 'bg-primary-bold text-on-bold hover:bg-primary-bold-hover active:bg-primary-bold-hover aria-pressed:bg-primary-bold-hover',
  accent: 'bg-primary-bold text-on-bold hover:bg-primary-bold-hover active:bg-primary-bold-hover aria-pressed:bg-primary-bold-hover',
  gold: 'bg-gold-bold text-on-bold hover:bg-gold-bold-hover active:bg-gold-bold-hover',
  danger: 'bg-danger-bold text-on-bold hover:bg-danger-bold-hover active:bg-danger-bold-hover',
  secondary:
    'border border-line-strong bg-surface text-ink hover:bg-surface-2 active:bg-neutral-subtle-hover aria-pressed:border-primary aria-pressed:bg-primary-subtle aria-pressed:text-primary',
  tertiary: 'text-primary underline-offset-2 hover:underline active:text-primary-bold-hover aria-pressed:underline',
  ghost: 'text-muted hover:bg-surface-hover hover:text-ink active:bg-neutral-subtle-hover aria-pressed:bg-primary-subtle aria-pressed:text-primary',
};

/** Disabled is its own token set (never an opacity), applied only when truly disabled (not loading). */
const disabledLook: Record<ButtonVariant, string> = {
  primary: 'bg-surface-2 text-subtle hover:bg-surface-2',
  accent: 'bg-surface-2 text-subtle hover:bg-surface-2',
  gold: 'bg-surface-2 text-subtle hover:bg-surface-2',
  danger: 'bg-surface-2 text-subtle hover:bg-surface-2',
  secondary: 'border-line bg-surface-2 text-subtle hover:bg-surface-2',
  tertiary: 'text-subtle hover:no-underline',
  ghost: 'text-subtle hover:bg-transparent hover:text-subtle',
};

// Coarse pointers keep the 44 px floor even for sm/md (the utility would otherwise beat the base rule).
const sizes: Record<ButtonSize, string> = {
  // SPEC §5 small button: 32 px, 13 px text at 500 (DS3-00's `sub` role, 13/18 in every density).
  sm: 'min-h-8 px-3 py-1 text-sub [@media(pointer:coarse)]:min-h-11',
  md: 'min-h-9 px-3.5 py-1.5 text-body-sm [@media(pointer:coarse)]:min-h-11',
  lg: 'min-h-11 px-5 py-2 text-body',
  // The phone flow's full-width action: every control of the phone flow has 12 px corners (SPEC §4, CHANGES.md 14.11).
  // SPEC §5 "Phone primary button": 60 px high, 12 px radius; the reference's 18 px text at 500 (`lead`).
  xl: 'min-h-[3.75rem] w-full rounded-card px-6 py-3 text-lead',
};

/** Filled variants carry a light key cap; the rest the sunken one. */
const FILLED: ReadonlySet<ButtonVariant> = new Set(['primary', 'accent', 'gold', 'danger']);

const iconSize: Record<ButtonSize, string> = { sm: 'h-4 w-4', md: 'h-4 w-4', lg: 'h-5 w-5', xl: 'h-5 w-5' };

interface CommonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Leading icon. While loading, the spinner takes its place. */
  icon?: React.ReactNode;
  iconEnd?: React.ReactNode;
  fullWidth?: boolean;
  /**
   * DS3 (kit "כפתורים ומקשים"): the shortcut written on the button itself, as a key cap after the
   * label ("בקשת זיכוי [1]"). Sets `aria-keyshortcuts`; the handler stays with the screen.
   */
  kbd?: string;
}

interface ButtonProps extends CommonProps, React.ButtonHTMLAttributes<HTMLButtonElement> {
  /** In flight: disabled (the double-post guard), width locked, spinner instead of the icon. */
  loading?: boolean;
  /** Just succeeded: ✓ + `successLabel` (callers clear it after ~1.5 s). */
  success?: boolean;
  successLabel?: React.ReactNode;
  /** Toggle buttons: sets `aria-pressed` and the pressed look. */
  pressed?: boolean;
  /** Why it is disabled — shown under the button and linked by `aria-describedby` (C12). */
  disabledReason?: React.ReactNode;
  children: React.ReactNode;
}

function Content({
  size,
  icon,
  iconEnd,
  loading,
  success,
  successLabel,
  kbd,
  children,
}: Pick<ButtonProps, 'icon' | 'iconEnd' | 'loading' | 'success' | 'successLabel' | 'children'> & { size: ButtonSize; kbd?: React.ReactNode }) {
  if (success) {
    return (
      <>
        <Check className={iconSize[size]} aria-hidden="true" />
        {successLabel ?? children}
      </>
    );
  }
  if (loading && icon) {
    // The spinner takes the icon's slot: same width, label stays.
    return (
      <>
        <Spinner decorative className={iconSize[size]} />
        {children}
        {iconEnd}
        {kbd}
      </>
    );
  }
  if (loading) {
    // No icon slot: keep the label in layout (width locked), spinner on top.
    return (
      <>
        <span className="inline-flex items-center gap-1.5 opacity-0">{children}{iconEnd}{kbd}</span>
        <span className="absolute inset-0 flex items-center justify-center">
          <Spinner decorative className={iconSize[size]} />
        </span>
      </>
    );
  }
  return (
    <>
      {icon}
      {children}
      {iconEnd}
      {kbd}
    </>
  );
}

/**
 * Button v2 (design-system-08). Server- and client-safe (no state). Focus is
 * the global outline; hover/pressed are colour state layers (≤100 ms).
 */
export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  success = false,
  successLabel,
  pressed,
  disabledReason,
  icon,
  iconEnd,
  fullWidth = false,
  kbd,
  disabled,
  className,
  children,
  ...rest
}: ButtonProps) {
  const reasonId = useId();
  const isDisabled = Boolean(disabled) && !loading;
  const describedBy = [rest['aria-describedby'], isDisabled && disabledReason ? reasonId : null].filter(Boolean).join(' ') || undefined;
  const button = (
    <button
      className={cn(
        base,
        variants[variant],
        sizes[size],
        isDisabled && disabledLook[variant],
        loading && 'cursor-wait',
        fullWidth && 'w-full',
        className,
      )}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      aria-pressed={pressed}
      aria-keyshortcuts={kbd}
      {...rest}
      aria-describedby={describedBy}
    >
      <Content
        size={size}
        icon={icon}
        iconEnd={iconEnd}
        loading={loading}
        success={success}
        successLabel={successLabel}
        kbd={kbd && !success ? <Kbd tone={FILLED.has(variant) && !isDisabled ? 'onBold' : 'default'}>{kbd}</Kbd> : null}
      >
        {children}
      </Content>
    </button>
  );
  if (!(isDisabled && disabledReason)) return button;
  return (
    <span className={cn('inline-flex flex-col items-start gap-1', fullWidth && 'w-full')}>
      {button}
      <span id={reasonId} className="text-caption text-muted">
        {disabledReason}
      </span>
    </span>
  );
}

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);

/**
 * Only same-origin paths ("/…", "?…", "#…") and http(s)/mailto/tel URLs are
 * rendered; anything else (e.g. a `javascript:` URL built from user input)
 * becomes "#". Hrefs are often assembled from form values.
 */
export function safeHref(href: string): string {
  // Browsers drop tabs/newlines inside URLs and trim spaces/controls, so judge the href as they will.
  const h = href.replace(/[\u0000-\u0020\u007f]+/g, '');
  // "//host" and "/\\host" (and "\\\\host") are protocol-relative: another origin, not a path.
  if (/^[/\\][/\\]/.test(h)) return '#';
  if (/^[/?#]/.test(h)) return href.trim();
  try {
    return SAFE_PROTOCOLS.has(new URL(h).protocol) ? href.trim() : '#';
  } catch {
    return '#';
  }
}

/**
 * A navigation link styled as a Button. Use instead of `<Link><Button/></Link>`
 * (a button nested in a link is two interactive elements — invalid HTML and a
 * double tab stop for keyboard users).
 */
export function LinkButton({
  href: rawHref,
  variant = 'primary',
  size = 'md',
  icon,
  iconEnd,
  fullWidth = false,
  kbd,
  hard = false,
  className: extraClassName,
  children,
  ...rest
}: CommonProps & {
  href: string;
  /**
   * A plain link: the browser opens the address when it is pressed, and not before. For an address
   * whose GET changes something (`/dashboard/go` changes the branch), which Next would fetch ahead.
   */
  hard?: boolean;
  className?: string;
  children: React.ReactNode;
} & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>) {
  const href = safeHref(rawHref);
  const className = cn(base, variants[variant], sizes[size], fullWidth && 'w-full', extraClassName);
  const inside = (
    <>
      {icon}
      {children}
      {iconEnd}
      {kbd ? <Kbd tone={FILLED.has(variant) ? 'onBold' : 'default'}>{kbd}</Kbd> : null}
    </>
  );
  if (hard) {
    return (
      <a href={href} className={className} aria-keyshortcuts={kbd} {...rest}>
        {inside}
      </a>
    );
  }
  return (
    <Link href={href} className={className} aria-keyshortcuts={kbd} {...rest}>
      {inside}
    </Link>
  );
}

/**
 * Icon-only button. `label` is required: it is the accessible name and the
 * tooltip. 32 / 36 / 44 on desk (DS3 SPEC §5), 44 on coarse pointers, 48 in field mode.
 */
export function IconButton({
  label,
  icon,
  size = 'md',
  tone = 'neutral',
  className,
  ...rest
}: {
  label: string;
  icon: React.ReactNode;
  size?: 'sm' | 'md' | 'lg';
  tone?: 'neutral' | 'danger';
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'>) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-control transition-colors duration-micro ease-standard disabled:cursor-not-allowed disabled:text-subtle',
        size === 'sm' ? 'h-8 w-8' : size === 'md' ? 'h-9 w-9' : 'h-11 w-11',
        '[@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 [[data-mode=field]_&]:min-h-12 [[data-mode=field]_&]:min-w-12',
        tone === 'danger' ? 'text-danger hover:bg-danger-subtle' : 'text-muted hover:bg-surface-hover hover:text-ink',
        className,
      )}
      {...rest}
    >
      {icon}
    </button>
  );
}
