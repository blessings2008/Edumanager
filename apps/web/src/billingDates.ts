/**
 * EduManager billing dates are interpreted in Malawi time (Africa/Blantyre, UTC+02:00).
 * Malawi does not observe daylight-saving time, so an explicit fixed offset keeps
 * date-only and datetime-local inputs independent of the browser's configured timezone.
 */
const MALAWI_OFFSET_MINUTES = 120;

function parts(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return { year, month, day };
}

/** Convert an HTML date input to the start/end instant of that calendar day in Malawi. */
export function malawiDayBoundary(value: string, end: boolean): Date {
  const date = parts(value);
  if (!date) return new Date(Number.NaN);
  const utcHour = end ? 21 : -2;
  return new Date(Date.UTC(date.year, date.month - 1, date.day, utcHour, end ? 59 : 0, end ? 59 : 0));
}

/** Convert an HTML datetime-local value as a Malawi wall-clock time to an absolute instant. */
export function malawiDateTime(value: string): Date {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  const date = match ? parts(match[1]) : null;
  if (!match || !date) return new Date(Number.NaN);
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  const second = Number(match[4] ?? 0);
  if (hour > 23 || minute > 59 || second > 59) return new Date(Number.NaN);
  return new Date(Date.UTC(date.year, date.month - 1, date.day, hour, minute - MALAWI_OFFSET_MINUTES, second));
}
