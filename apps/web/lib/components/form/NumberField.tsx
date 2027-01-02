'use client';

import { useEffect, useId, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useLocale, useT } from '@/lib/i18n/client';
import { formatNumber } from '@/lib/i18n/format';
import { components } from '@/lib/i18n/messages/components';
import { cnMerge as cn } from '../cn';
import { parseQuantityInput } from './parse';

/** The number the field holds now: what is typed when it parses, else the value. */
export function fieldNumber(text: string, value: number, decimals: number): number {
  return parseQuantityInput(text, decimals) ?? value;
}

/**
 * What leaving the field does. Nothing when the text is the value as shown: an unedited field never
 * saves a change nobody made (a stored 2.5 shown as "3", a stored 25 above `max`). An edit that parses
 * is committed (rounded and held to the limits); one that does not is put back.
 */
export function blurAction(text: string, shownValue: string, decimals: number): { kind: 'none' } | { kind: 'reset' } | { kind: 'commit'; n: number } {
  if (text === shownValue) return { kind: 'none' };
  const n = parseQuantityInput(text, decimals);
  return n === null ? { kind: 'reset' } : { kind: 'commit', n };
}

/** The slot of ₪ and of the unit, on either side of the digits. */
const SIGN = 'min-w-3.5 shrink-0 text-center text-caption text-fg-secondary';
/** The widest value the field makes room for, in characters ("100000000.00"). */
const MAX_ROOM = 12;

/**
 * The number field with steppers (DS3 SPEC §5 `.numf`): ONE frame holding "less", the value and
 * "more"; 36 px at the desk, 44 px on coarse pointers. It holds its limits and says them: the
 * steppers stop at the limits, a typed value is brought back inside them on blur, and the limits
 * are written under the field and linked to it ("בין 0 ל־20"). Typing accepts a decimal comma or
 * point, like every number field of the product (form/parse). The value posts as a number.
 *
 * Every field has one width, whatever it counts: ₪ stands before the digits and the unit after them,
 * inside the frame, each in a slot that is there also when it is empty, so the digits stand in the
 * middle. Only a value longer than the room (seven digits) widens its field, so it is never cut.
 */
export function NumberField({
  value,
  onValueChange,
  min,
  max,
  step = 1,
  decimals = 0,
  unit,
  currency = false,
  label,
  id: idProp,
  disabled = false,
  showLimits = true,
  className,
  'aria-describedby': describedBy,
}: {
  value: number;
  onValueChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  /** Decimals a typed value keeps. */
  decimals?: number;
  /** The unit after the value ("%", "יח׳"). */
  unit?: string;
  /** An amount of money: ₪ at the physical left of the digits, in both languages (DoD-4). */
  currency?: boolean;
  /** Accessible name when no <Field> labels it. */
  label?: string;
  id?: string;
  disabled?: boolean;
  /** Write the limits under the field (default). Turn off only where the screen states them. */
  showLimits?: boolean;
  className?: string;
  'aria-describedby'?: string;
}) {
  const t = useT(components);
  const locale = useLocale();
  const auto = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const id = idProp ?? `nf-${auto}`;
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const shown = (n: number) => formatNumber(n, locale, { maximumFractionDigits: decimals, useGrouping: false });
  const [text, setText] = useState(shown(value));
  useEffect(() => setText(shown(value)), [value]); // eslint-disable-line react-hooks/exhaustive-deps

  const commit = (n: number) => {
    const next = clamp(Math.round(n * 10 ** decimals) / 10 ** decimals);
    setText(shown(next));
    if (next !== value) onValueChange(next);
  };
  // The arrows and the steppers start from what is typed, when it parses (else the value).
  const base = () => fieldNumber(text, value, decimals);
  const limitsId = `${id}-limits`;
  const described = [describedBy, showLimits ? limitsId : null].filter(Boolean).join(' ') || undefined;
  const stepBtn =
    'inline-flex h-9 w-9 shrink-0 items-center justify-center text-fg-secondary transition-colors duration-micro ease-standard hover:bg-surface-sunken hover:text-fg disabled:cursor-not-allowed disabled:text-fg-tertiary disabled:hover:bg-transparent [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11';

  return (
    <span className={cn('inline-flex flex-col items-start gap-1', className)} data-number-field="">
      <span
        role="group"
        aria-label={label}
        className="inline-flex items-stretch overflow-hidden rounded-control border border-line-strong bg-surface [direction:ltr]"
      >
        <button
          type="button"
          className={stepBtn}
          onClick={() => commit(base() - step)}
          disabled={disabled || value <= min}
          aria-label={t('ds.quantity.decrease')}
          aria-controls={id}
        >
          <Minus className="h-4 w-4" aria-hidden="true" />
        </button>
        <span className="inline-flex min-w-24 items-center border-x border-line px-1.5">
          <span aria-hidden="true" data-currency={currency ? '' : undefined} className={SIGN}>
            {currency ? '₪' : null}
          </span>
          <input
            id={id}
            type="text"
            inputMode={decimals > 0 ? 'decimal' : 'numeric'}
            autoComplete="off"
            value={text}
            disabled={disabled}
            // Without a <Field>, `label` names the input itself, not only the group around it.
            aria-label={label}
            aria-describedby={described}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
              const act = blurAction(text, shown(value), decimals);
              if (act.kind === 'reset') setText(shown(value));
              else if (act.kind === 'commit') commit(act.n);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                commit(base() + step);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                commit(base() - step);
              } else if (e.key === 'Enter') {
                const n = parseQuantityInput(text, decimals);
                if (n !== null) commit(n);
              }
            }}
            className="num w-0 grow bg-transparent text-center text-body-sm font-medium text-fg outline-none [@media(pointer:coarse)]:text-body"
            style={{ minWidth: `${Math.min(text.length, MAX_ROOM)}ch` }}
          />
          <span aria-hidden="true" className={SIGN}>
            {unit}
          </span>
        </span>
        <button
          type="button"
          className={stepBtn}
          onClick={() => commit(base() + step)}
          disabled={disabled || value >= max}
          aria-label={t('ds.quantity.increase')}
          aria-controls={id}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
        </button>
      </span>
      {showLimits ? (
        <span id={limitsId} className="text-caption text-fg-secondary">
          {t('ds.numberField.limits', { min: shown(min), max: shown(max) })}
        </span>
      ) : null}
    </span>
  );
}
