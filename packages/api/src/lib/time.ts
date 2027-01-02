/**
 * Timezone-correct day/cutoff math.
 *
 * All day-boundary and calendar-day arithmetic in RestoMatch must anchor to the
 * RESTAURANT'S wall clock, not the server's local time (which on a deployed box
 * is UTC). These helpers take a reference UTC instant + an IANA timezone string
 * and return UTC instants that correspond to local wall-clock boundaries.
 *
 * DST correctness: we NEVER do `date.getTime() ± 86_400_000`. A day is not
 * always 86.4M ms — spring-forward days are 23h, fall-back days are 25h. Instead
 * we read the zone's actual UTC offset at the relevant instant via
 * Intl.DateTimeFormat#formatToParts and solve for the instant whose local
 * representation matches the target wall-clock fields. No new npm dependency.
 */

/** The local wall-clock fields of a UTC instant, as seen in a given timezone. */
interface LocalParts {
  year: number;
  month: number; // 1-12
  day: number; // 1-31
  hour: number; // 0-23
  minute: number; // 0-59
  second: number; // 0-59
}

/**
 * One formatter per zone. Building one reads the zone's tables and costs about as much as a small
 * query; using it costs next to nothing. It holds no data of a restaurant: a zone name and its rules.
 */
function perZone(options: Intl.DateTimeFormatOptions, locale: string): (tz: string) => Intl.DateTimeFormat {
  const known = new Map<string, Intl.DateTimeFormat>();
  return (tz) => {
    let fmt = known.get(tz);
    if (!fmt) known.set(tz, (fmt = new Intl.DateTimeFormat(locale, { ...options, timeZone: tz })));
    return fmt;
  };
}

const clockFormat = perZone(
  { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' },
  'en-US',
);

/** Formats an instant as its local calendar date 'YYYY-MM-DD' (en-CA writes dates so). */
export const dayFormat = perZone({ year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA');

/** The same few instants (the edges of days and months) are asked for again and again. */
const partsOf = new Map<string, Readonly<LocalParts>>();

/**
 * Decompose a UTC instant into the wall-clock fields shown in `tz`.
 * Uses the 24-hour `en-CA`-style formatting so parts are unambiguous.
 */
function getLocalParts(instant: Date, tz: string): LocalParts {
  const at = `${instant.getTime()} ${tz}`;
  const known = partsOf.get(at);
  if (known) return known;
  const parts = clockFormat(tz).formatToParts(instant);
  const grab = (type: Intl.DateTimeFormatPartTypes): number => {
    const p = parts.find((x) => x.type === type);
    return p ? Number(p.value) : 0;
  };
  const local: LocalParts = {
    year: grab('year'),
    month: grab('month'),
    day: grab('day'),
    hour: grab('hour'),
    minute: grab('minute'),
    second: grab('second'),
  };
  if (partsOf.size >= 5000) partsOf.clear();
  partsOf.set(at, local);
  return local;
}

/**
 * The signed UTC offset (in ms) of `tz` at the moment `instant`.
 * Positive east of UTC (e.g. Asia/Jerusalem winter = +2h = +7_200_000).
 */
function tzOffsetMs(instant: Date, tz: string): number {
  const lp = getLocalParts(instant, tz);
  // Interpret the local wall-clock fields AS IF they were UTC, then compare to
  // the real instant. The difference is the zone's offset at that instant.
  const asUtc = Date.UTC(lp.year, lp.month - 1, lp.day, lp.hour, lp.minute, lp.second);
  // instant truncated to whole seconds (formatToParts has no sub-second parts).
  const instantSec = Math.floor(instant.getTime() / 1000) * 1000;
  return asUtc - instantSec;
}

/**
 * Find the UTC instant corresponding to a specific local wall-clock time
 * (y/m/d h:m:s) in `tz`. Solves the offset fixed-point: the offset can differ
 * between the naive guess and the real instant across a DST transition, so we
 * iterate once (sufficient for all real-world IANA zones).
 */
function utcFromLocalFields(
  tz: string,
  year: number,
  month: number, // 1-12
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
): Date {
  const naiveUtc = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  // First guess: subtract the offset measured at the naive instant.
  let offset = tzOffsetMs(new Date(naiveUtc), tz);
  let candidate = naiveUtc - offset;
  // Re-measure at the candidate; if the offset changed (DST edge), correct once.
  const offset2 = tzOffsetMs(new Date(candidate), tz);
  if (offset2 !== offset) {
    offset = offset2;
    candidate = naiveUtc - offset;
  }
  return new Date(candidate);
}

/**
 * UTC instant of the START of the local day (00:00:00.000 wall clock in `tz`)
 * that CONTAINS `refUtc`.
 */
export function startOfDayInTz(refUtc: Date, tz: string): Date {
  const lp = getLocalParts(refUtc, tz);
  return utcFromLocalFields(tz, lp.year, lp.month, lp.day, 0, 0, 0, 0);
}

/**
 * UTC instant of the local wall-clock time `hour:minute` (in `tz`) on the local
 * day that CONTAINS `refUtc`. DST-safe: resolves the wall clock through the
 * zone's offset AT that time, so on a 25h fall-back or 23h spring-forward day
 * "14:00" is still 14:00 local (never local midnight + a fixed 14h).
 */
export function atLocalTimeInTz(refUtc: Date, tz: string, hour: number, minute: number): Date {
  const lp = getLocalParts(refUtc, tz);
  return utcFromLocalFields(tz, lp.year, lp.month, lp.day, hour, minute, 0, 0);
}

/** 'YYYY-MM-DD' of the local day (in `tz`) that CONTAINS `refUtc`. */
export function localDateKeyInTz(refUtc: Date, tz: string): string {
  const lp = getLocalParts(refUtc, tz);
  return `${lp.year}-${String(lp.month).padStart(2, '0')}-${String(lp.day).padStart(2, '0')}`;
}

/** UTC instant of local 00:00 in `tz` on the calendar date 'YYYY-MM-DD'. */
export function startOfLocalDateInTz(dateKey: string, tz: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  return utcFromLocalFields(tz, y!, m!, d!, 0, 0, 0, 0);
}

/**
 * UTC instant of the END of the local day (23:59:59.999 wall clock in `tz`)
 * that CONTAINS `refUtc`.
 */
export function endOfDayInTz(refUtc: Date, tz: string): Date {
  const lp = getLocalParts(refUtc, tz);
  return utcFromLocalFields(tz, lp.year, lp.month, lp.day, 23, 59, 59, 999);
}

/**
 * Add `n` CALENDAR days to `d`, preserving the local wall-clock time-of-day in
 * `tz`. DST-safe: a +1 across spring-forward is 23h, across fall-back is 25h,
 * but the local clock time is held constant. `n` may be negative.
 */
export function addCalendarDaysInTz(d: Date, n: number, tz: string): Date {
  const lp = getLocalParts(d, tz);
  // Normalise the target calendar date via UTC date arithmetic on the wall-clock
  // Y/M/D (no offset involved — this is pure calendar counting), then resolve
  // back to a UTC instant at the same local time-of-day.
  const shifted = new Date(Date.UTC(lp.year, lp.month - 1, lp.day + n));
  return utcFromLocalFields(
    tz,
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate(),
    lp.hour,
    lp.minute,
    lp.second,
    0,
  );
}
