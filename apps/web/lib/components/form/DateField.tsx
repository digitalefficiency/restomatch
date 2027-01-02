'use client';

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { useDir, useLocale, useT } from '@/lib/i18n/client';
import { components } from '@/lib/i18n/messages/components';
import { cnMerge as cn } from '../cn';
import { useMediaQuery } from '../desk/useMediaQuery';
import { fieldBase } from '../Input';
import { UntilGone } from '../overlay/rise';
import { Sheet } from '../overlay/Sheet';
import { addDays, addMonths, dateProblem, formatDateField, monthGrid, parseDateInput } from './parse';

type NativeProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'value' | 'defaultValue' | 'onChange' | 'type' | 'min' | 'max'
>;

/** A narrow or a low screen: the calendar comes up from the bottom edge, under the thumb. */
const PHONE = '(max-width: 639px), (max-height: 479px)';
const TOUCH = '(pointer: coarse)';

/**
 * The app's one date field. It reads dd.mm.yyyy in every language and every browser: the browser's own date field
 * writes the month first on an English computer (design-system-12), so 1 December stood there as 12/01/2026.
 *
 * A date is typed (25.10.2026, 25/10/26, 25102026) or picked from a calendar that begins on Sunday. Under a finger a
 * tap anywhere on the field opens the calendar, and on a phone it is a sheet. The value is ISO 'yyyy-mm-dd' or null;
 * with `name`, a hidden input posts it. `required`, `min`, `max` and a text that is no date stop a form as they do
 * with the browser's own field; a form that checks itself asks `checkDateField`. It is never narrower than one date.
 */
export function DateField({
  value,
  defaultValue,
  onValueChange,
  name,
  min,
  max,
  softRange = false,
  className,
  inputClassName,
  onBlur,
  onClick,
  onFocus,
  onInvalid,
  onKeyDown,
  'aria-describedby': describedBy,
  'aria-invalid': ariaInvalid,
  ...rest
}: NativeProps & {
  /** ISO; an empty text is no date. */
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (iso: string | null) => void;
  /** ISO bounds: the calendar offers nothing outside them, and a typed date outside them is refused with a reason. */
  min?: string;
  max?: string;
  /** For a from and a to that bound each other: a typed date outside the bounds is handed on too, so that the form stops. */
  softRange?: boolean;
  /** Of the text field itself, for its height; `className` is of the whole. */
  inputClassName?: string;
}) {
  const t = useT(components);
  const phone = useMediaQuery(PHONE);
  const touch = useMediaQuery(TOUCH);
  const errorId = useId();
  const calendarId = useId();
  const given = value === undefined ? undefined : value || null;
  const initial = given ?? (defaultValue || null);
  const [iso, setIso] = useState<string | null>(initial);
  const [text, setText] = useState(initial ? formatDateField(initial) : '');
  /** What was wrong with the text when it was last finished. */
  const [refused, setRefused] = useState<ReturnType<typeof dateProblem>>(null);
  /** The name of the open calendar: the label of its field. */
  const [open, setOpen] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  const problem = dateProblem(text, { min, max });
  const reasonOf = (why: typeof problem) =>
    why === 'early' && min
      ? t('ds.dateField.early', { date: formatDateField(min) })
      : why === 'late' && max
        ? t('ds.dateField.late', { date: formatDateField(max) })
        : why && t('ds.dateField.invalid');
  // A date that was handed on is said to be wrong for as long as it is: the other one of the pair may have moved.
  const said = reasonOf(refused && softRange ? problem : refused);

  // The caller's date is the one that counts, also when it keeps its own after a text that held none.
  const seen = useRef(given);
  useEffect(() => {
    const fresh = seen.current !== given;
    seen.current = given;
    if (given === undefined || given === iso) return;
    setIso(given);
    setText(given ? formatDateField(given) : '');
    if (fresh) setRefused(null);
  }, [given, iso]);

  // The text stops a form as an unfinished date in the browser's own field does.
  const stop = reasonOf(problem) ?? '';
  useEffect(() => input.current?.setCustomValidity(stop), [stop]);

  function hold(next: string | null) {
    if (next === iso) return;
    setIso(next);
    onValueChange?.(next);
  }
  /** The text is finished: a short year becomes a whole one, and what is no date holds nothing and says why. */
  function settle() {
    const next = problem && !softRange ? null : parseDateInput(text);
    hold(next);
    if (next) setText(formatDateField(next));
    afterPress(() => setRefused(problem));
  }
  function show(from: HTMLElement) {
    if (rest.disabled || rest.readOnly) return;
    opener.current = from;
    setOpen(labelOf(input.current) || t('ds.dateField.open'));
  }
  function close(focusBack: boolean) {
    if (!focusBack) opener.current = null;
    setOpen(null);
  }

  // Opened: the keyboard stands on a day. Closed: it is back where it was.
  useEffect(() => {
    if (open) root.current?.querySelector<HTMLElement>('[data-day][tabindex="0"]')?.focus({ preventScroll: true });
    else {
      opener.current?.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [open, phone]);

  // Beside its field the calendar closes as a menu does: with a press, or a step of the keyboard, outside it.
  useEffect(() => {
    if (!open || phone) return;
    const leave = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener('pointerdown', leave, true);
    document.addEventListener('focusin', leave);
    return () => {
      document.removeEventListener('pointerdown', leave, true);
      document.removeEventListener('focusin', leave);
    };
  }, [open, phone]);

  const calendar = open ? (
    <Calendar
      id={calendarId}
      selected={iso}
      min={min}
      max={max}
      required={rest.required}
      roomy={phone || touch}
      onPick={(next) => {
        hold(next);
        setText(next ? formatDateField(next) : '');
        setRefused(null);
        close(true);
      }}
    />
  ) : null;

  return (
    <div
      ref={root}
      className={cn('w-full min-w-[8.55rem]', className)}
      onKeyDown={(e) => {
        // Only the calendar closes: not the menu, the sheet or the window its field stands in.
        if (!open || e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }}
    >
      <div ref={box} className="relative">
        <input
          {...rest}
          ref={input}
          type="text"
          // Under a finger the calendar opens, as the phone's own did: the keyboard would only cover it.
          inputMode={touch ? 'none' : 'numeric'}
          autoComplete="off"
          dir="ltr"
          placeholder={rest.placeholder ?? t('ds.dateField.placeholder')}
          value={text}
          aria-invalid={ariaInvalid || !!(said && problem) || undefined}
          aria-describedby={[describedBy, said && !ariaInvalid ? errorId : null].filter(Boolean).join(' ') || undefined}
          className={cn(fieldBase, 'num w-full min-w-0 pr-9 rtl:pl-9 rtl:pr-3 rtl:text-right', inputClassName)}
          onChange={(e) => {
            setText(e.target.value);
            // A whole date counts at once. A half-typed one does not empty the field: that is decided when it is left.
            const next = parseDateInput(e.target.value, { wholeYear: true });
            if (next && (softRange || !dateProblem(e.target.value, { min, max }))) {
              hold(next);
              setRefused(null);
            }
          }}
          onBlur={(e) => {
            settle();
            onBlur?.(e);
          }}
          onFocus={(e) => {
            // What is typed takes the place of the date that stands there, as in the browser's own field.
            if (!touch) e.currentTarget.select();
            onFocus?.(e);
          }}
          onInvalid={(e) => {
            onInvalid?.(e);
            if (!stop) return;
            // Its words stand under the field, not once more in a bubble of the browser. Of several the first takes the focus.
            e.preventDefault();
            setRefused(problem);
            if ((e.currentTarget.form?.querySelector('input:invalid') ?? e.currentTarget) === e.currentTarget) e.currentTarget.focus();
          }}
          onClick={(e) => {
            onClick?.(e);
            if (touch) show(e.currentTarget);
          }}
          onKeyDown={(e) => {
            onKeyDown?.(e);
            if (e.key === 'Enter') settle();
            if (e.key === 'ArrowDown' && e.altKey) {
              e.preventDefault();
              show(e.currentTarget);
            }
          }}
        />
        <button
          type="button"
          disabled={rest.disabled || rest.readOnly}
          aria-label={t('ds.dateField.open')}
          aria-haspopup="dialog"
          aria-expanded={!!open}
          aria-controls={open ? calendarId : undefined}
          onClick={(e) => (open ? close(true) : show(e.currentTarget))}
          data-focus="inset"
          className="absolute inset-y-0 end-0 inline-flex w-9 items-center justify-center rounded-control text-fg-secondary transition-colors duration-micro hover:text-fg disabled:cursor-not-allowed disabled:text-subtle"
        >
          <CalendarDays className="h-4 w-4 [@media(pointer:coarse)]:h-5 [@media(pointer:coarse)]:w-5" aria-hidden="true" />
        </button>
      </div>
      {name ? <input type="hidden" name={name} value={iso ?? ''} /> : null}
      {/* One message at a time: where the form says itself what is wrong with the field, its words stand alone. */}
      {said && !ariaInvalid ? (
        <p id={errorId} role="alert" className="mt-1.5 text-body-sm text-danger">
          {said}
        </p>
      ) : null}
      <UntilGone>
        {open && phone ? (
          <Sheet open onClose={() => close(true)} title={open} detent="auto">
            <div className="-mx-3 pb-[env(safe-area-inset-bottom)]">{calendar}</div>
          </Sheet>
        ) : null}
      </UntilGone>
      {open && !phone ? (
        <Beside field={box} label={open}>
          {calendar}
        </Beside>
      ) : null}
    </div>
  );
}

/** Now, or once the press that is going on has ended: a line that comes or goes under a pointer makes it miss its button. */
function afterPress(run: () => void) {
  if (!document.querySelector(':active')) return run();
  const press = new AbortController();
  for (const end of ['pointerup', 'pointercancel'])
    window.addEventListener(end, () => (press.abort(), setTimeout(run)), { capture: true, signal: press.signal });
}

/** For a form that checks itself: may what stands in the date field `id` be sent? If not, the field takes the focus and says why. */
export function checkDateField(id: string): boolean {
  return (document.getElementById(id) as HTMLInputElement).checkValidity();
}

/** The words of the field's label, with a space where the label only leaves one between its parts. */
function labelOf(field: HTMLInputElement | null): string {
  const label = field?.labels?.[0];
  if (!label) return field?.getAttribute('aria-label') ?? '';
  return Array.from(label.childNodes, (n) => n.textContent?.trim())
    .filter(Boolean)
    .join(' ');
}

/** The calendar under its field, or above it where there is no room: over everything, and cut by nothing it stands in. */
function Beside({
  field,
  label,
  children,
}: {
  field: React.RefObject<HTMLElement | null>;
  label: string;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const rtl = useDir() === 'rtl';

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    try {
      el.showPopover?.();
    } catch {
      // A browser without popovers shows it where it stands: fixed, on its own layer.
    }
    const EDGE = 8;
    let above: boolean | undefined;
    const place = () => {
      const at = field.current?.getBoundingClientRect();
      if (!at) return;
      const room = { w: document.documentElement.clientWidth, h: window.innerHeight };
      const [w, h] = [el.offsetWidth, el.offsetHeight];
      const within = (v: number, size: number, all: number) => Math.max(EDGE, Math.min(v, all - size - EDGE));
      // The side is chosen once: while the page scrolls the calendar goes with its field and never jumps over it.
      above ??= at.bottom + EDGE + h + EDGE > room.h && at.top - EDGE - h >= EDGE;
      el.style.top = `${within(above ? at.top - EDGE - h : at.bottom + EDGE, h, room.h)}px`;
      el.style.left = `${within(rtl ? at.right - w : at.left, w, room.w)}px`;
    };
    place();
    window.addEventListener('scroll', place, { capture: true, passive: true });
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, { capture: true });
      window.removeEventListener('resize', place);
    };
  }, [field, rtl]);

  return (
    <div
      ref={ref}
      popover="manual"
      role="dialog"
      aria-label={label}
      className="fixed inset-auto z-sheet m-0 w-max rounded-card border border-line bg-surface p-3 text-ink shadow-e2"
    >
      {children}
    </div>
  );
}

function todayIso(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
}

/**
 * One month, from Sunday, always six rows: nothing moves when the month changes. The name of the month opens the
 * twelve months, for a date that is far away. Arrow keys walk the days in the direction they are read, Home and End
 * the week, Page Up and Page Down the month and with Shift the year; Enter or Space picks. Exported for tests.
 */
export function Calendar({
  id,
  selected,
  min,
  max,
  required = false,
  roomy = false,
  onPick,
}: {
  id?: string;
  selected: string | null;
  min?: string;
  max?: string;
  /** A date that must be given is never cleared. */
  required?: boolean;
  /** Under a finger: every day is 44 px. */
  roomy?: boolean;
  /** Null: no date. */
  onPick: (iso: string | null) => void;
}) {
  const t = useT(components);
  const rtl = useDir() === 'rtl';
  const intl = useLocale() === 'he' ? 'he-IL' : 'en-GB';
  const today = todayIso();
  const clamp = (d: string) => (min && d < min ? min : max && d > max ? max : d);
  const allowed = (d: string) => clamp(d) === d;
  /** The day the keyboard stands on; its month is the one that shows. */
  const [day, setDay] = useState(() => clamp(selected ?? today));
  const [months, setMonths] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  const follow = useRef(false);

  useEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-${months ? 'month' : 'day'}][tabindex="0"]`)?.focus({ preventScroll: true });
  }, [day, months]);

  /** `walked`: by the keyboard inside the days, which goes along. The arrows over the month keep it. */
  function go(next: string, walked = false) {
    const to = clamp(next);
    if (to === day) return;
    follow.current = walked;
    setDay(to);
  }
  function showMonths(next: boolean) {
    follow.current = true;
    setMonths(next);
  }
  function onKeyDown(e: React.KeyboardEvent) {
    const ahead = rtl ? -1 : 1;
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    const steps: Record<string, string> = months
      ? {
          ArrowRight: addMonths(day, ahead),
          ArrowLeft: addMonths(day, -ahead),
          ArrowDown: addMonths(day, 3),
          ArrowUp: addMonths(day, -3),
          PageDown: addMonths(day, 12),
          PageUp: addMonths(day, -12),
        }
      : {
          ArrowRight: addDays(day, ahead),
          ArrowLeft: addDays(day, -ahead),
          ArrowDown: addDays(day, 7),
          ArrowUp: addDays(day, -7),
          Home: addDays(day, -weekday),
          End: addDays(day, 6 - weekday),
          PageDown: addMonths(day, e.shiftKey ? 12 : 1),
          PageUp: addMonths(day, e.shiftKey ? -12 : -1),
        };
    const next = steps[e.key];
    if (!next) return;
    e.preventDefault();
    go(next, true);
  }

  const write = (d: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(intl, { timeZone: 'UTC', ...options }).format(new Date(`${d}T00:00:00Z`));
  const [year, month] = [Number(day.slice(0, 4)), Number(day.slice(5, 7))];
  const days = monthGrid(year, month - 1);
  const title = write(day, { month: 'long', year: 'numeric' });
  /** One step of the arrows, of a month or of a year; none when nothing can be picked there. */
  const shown = months ? 4 : 7;
  const step = (n: number) => {
    const to = clamp(addMonths(day, months ? 12 * n : n));
    return to.slice(0, shown) === day.slice(0, shown) ? null : to;
  };
  const arrow = (n: 1 | -1) => {
    const to = step(n);
    const Icon = (n === 1) === rtl ? ChevronLeft : ChevronRight;
    return (
      <button
        type="button"
        aria-label={t(`ds.dateField.${n === 1 ? (months ? 'nextYear' : 'next') : months ? 'prevYear' : 'prev'}`)}
        aria-disabled={!to || undefined}
        onClick={() => to && go(to)}
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-control text-fg-secondary transition-colors duration-micro hover:bg-surface-hover hover:text-fg aria-disabled:cursor-not-allowed aria-disabled:bg-transparent aria-disabled:text-line-strong',
          roomy ? 'h-11 w-11' : 'h-9 w-9',
        )}
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
      </button>
    );
  };
  const cell =
    'num inline-flex items-center justify-center rounded-control text-body-sm text-fg transition-colors duration-micro hover:bg-surface-hover disabled:cursor-not-allowed disabled:bg-transparent disabled:text-line-strong';
  const picked = 'bg-primary-bold font-semibold text-on-bold hover:bg-primary-bold';
  const word = cn(
    'rounded-control px-2 text-body-sm font-semibold text-primary hover:underline disabled:cursor-not-allowed disabled:text-subtle disabled:no-underline',
    roomy ? 'min-h-11 min-w-11' : 'min-h-8',
  );

  return (
    <div id={id} className={roomy ? 'sm:w-80' : 'w-[17rem]'}>
      <div className="mb-1 flex items-center justify-between">
        {arrow(-1)}
        <button
          type="button"
          aria-expanded={months}
          aria-label={`${months ? year : title}, ${t('ds.dateField.months')}`}
          onClick={() => showMonths(!months)}
          className={cn(
            'inline-flex items-center gap-1 rounded-control px-2 text-body-sm font-semibold text-fg transition-colors duration-micro hover:bg-surface-hover',
            roomy ? 'min-h-11' : 'min-h-9',
          )}
        >
          <span aria-live="polite">{months ? year : title}</span>
          <ChevronDown className={cn('h-4 w-4 text-fg-secondary', months && 'rotate-180')} aria-hidden="true" />
        </button>
        {arrow(1)}
      </div>
      <div ref={grid} className="relative" onKeyDown={onKeyDown}>
        <div role="grid" aria-label={title} className={cn('grid grid-cols-7 justify-items-center', months && 'invisible')}>
          <div role="row" className="contents">
            {days.slice(0, 7).map((d) => (
              <span
                role="columnheader"
                key={d}
                aria-label={write(d, { weekday: 'long' })}
                className="flex h-7 items-center text-caption font-semibold text-fg-secondary"
              >
                {write(d, { weekday: 'narrow' })}
              </span>
            ))}
          </div>
          {Array.from({ length: 6 }, (_, r) => (
            <div role="row" key={r} className="contents">
              {days.slice(r * 7, r * 7 + 7).map((d) => (
                <span role="gridcell" key={d} aria-selected={d === selected || undefined} className={cn(roomy && 'w-full')}>
                  <button
                    type="button"
                    data-day={d}
                    tabIndex={d === day ? 0 : -1}
                    disabled={!allowed(d)}
                    aria-label={formatDateField(d)}
                    aria-current={d === today ? 'date' : undefined}
                    onClick={() => onPick(d)}
                    className={cn(
                      cell,
                      roomy ? 'h-11 w-full min-w-11' : 'h-9 w-9',
                      Number(d.slice(5, 7)) !== month && 'text-subtle',
                      d === today && 'border border-primary',
                      d === selected && picked,
                    )}
                  >
                    {Number(d.slice(8, 10))}
                  </button>
                </span>
              ))}
            </div>
          ))}
        </div>
        {months ? (
          <div role="group" aria-label={String(year)} className="absolute inset-0 grid grid-cols-3 grid-rows-4 gap-1">
            {Array.from({ length: 12 }, (_, i) => {
              const to = clamp(addMonths(day, i + 1 - month));
              const here = i + 1 === month;
              return (
                <button
                  key={i}
                  type="button"
                  data-month={i + 1}
                  tabIndex={here ? 0 : -1}
                  disabled={to.slice(0, 7) !== `${day.slice(0, 5)}${String(i + 1).padStart(2, '0')}`}
                  aria-current={here ? 'true' : undefined}
                  onClick={() => {
                    setDay(to);
                    showMonths(false);
                  }}
                  className={cn(cell, here && picked)}
                >
                  {write(`2027-${String(i + 1).padStart(2, '0')}-01`, { month: 'long' })}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      <div className="mt-1 flex items-center justify-between">
        {selected && !required ? (
          <button type="button" onClick={() => onPick(null)} className={word}>
            {t('ds.dateField.clear')}
          </button>
        ) : (
          <span />
        )}
        {/* "Today" obeys min and max as every other day does. */}
        <button type="button" disabled={!allowed(today)} onClick={() => onPick(today)} className={word}>
          {t('ds.dateField.today')}
        </button>
      </div>
    </div>
  );
}
