import { localWallToInstant, staffAlertWindow } from '../notifications/sendWindow';

/** The evening message's hour in Israel. */
const EVENING_HOUR = 19;

/** The 19:00 slot, `offset` days from an Israel day key. */
function slotOf(dayKey: string, offset: number): Date {
  const [y, m, d] = dayKey.split('-').map(Number) as [number, number, number];
  return localWallToInstant(y, m, d + offset, EVENING_HOUR, 0);
}

/** An evening that may not be sent before the next one: a Friday, which Shabbat holds until Saturday 19:00. */
function isHeld(dayKey: string, offset: number): boolean {
  const w = staffAlertWindow(slotOf(dayKey, offset));
  return !w.open && w.nextAllowedAt.getTime() >= slotOf(dayKey, offset + 1).getTime();
}

/**
 * How many days the evening message of an Israel day is about: its own, and the held evenings right before it.
 * 0 = this evening is held itself, and the next one tells it. Without this, Friday's message and Saturday's went
 * out in the same minute on Saturday night, and Friday's called yesterday "today".
 */
export function eveningDays(dayKey: string): number {
  if (isHeld(dayKey, 0)) return 0;
  let days = 1;
  while (days < 7 && isHeld(dayKey, -days)) days += 1;
  return days;
}
