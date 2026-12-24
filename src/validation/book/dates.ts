/** Calendar dates as `YYYY-MM-DD` text, which sorts in date order. No clock and no time zone is involved. */

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function parts(value: string): { year: number; month: number; day: number } | undefined {
  const match = DATE_PATTERN.exec(value);
  if (match === null) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month) ? { year, month, day } : undefined;
}

/**
 * The value when it is a real calendar date, otherwise `undefined`. Unlike `tryIsoDateToDateString`, which reads ledger
 * data too, it takes no date-time: OCF allows none, and `asOf` with a time zone would be ambiguous.
 */
export function parseDate(value: unknown): string | undefined {
  return typeof value === 'string' && parts(value) !== undefined ? value : undefined;
}

/** Days since a fixed epoch in the proleptic Gregorian calendar, for differences between two dates. */
export function dayNumber(date: string): number {
  const parsed = parts(date);
  if (parsed === undefined) return Number.NaN;
  // Years run from March, so the leap day is the last day of a year.
  const year = parsed.month <= 2 ? parsed.year - 1 : parsed.year;
  const month = (parsed.month + 9) % 12;
  const leapDays = Math.floor(year / 4) - Math.floor(year / 100) + Math.floor(year / 400);
  return year * 365 + leapDays + Math.floor((month * 153 + 2) / 5) + parsed.day;
}

export function laterDate(a: string, b: string): string {
  return a > b ? a : b;
}

export type PeriodUnit = 'DAYS' | 'MONTHS' | 'YEARS';

/** The date of a day number. */
function dateOfDay(day: number): string {
  // Count from 1 March of year 0 in eras of 400 years, which all have the same number of days.
  const days = day - 1;
  const era = Math.floor(days / 146_097);
  const dayOfEra = days - era * 146_097;
  const yearOfEra = Math.floor(
    (dayOfEra - Math.floor(dayOfEra / 1_460) + Math.floor(dayOfEra / 36_524) - Math.floor(dayOfEra / 146_096)) / 365
  );
  const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
  const shifted = Math.floor((5 * dayOfYear + 2) / 153);
  const month = shifted < 10 ? shifted + 3 : shifted - 9;
  return dateText(
    yearOfEra + era * 400 + (month <= 2 ? 1 : 0),
    month,
    dayOfYear - Math.floor((153 * shifted + 2) / 5) + 1
  );
}

function dateText(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * The date a period after another one. A month without the day gives its last day. `undefined` when the result is not a
 * date with a four-digit year, which would not sort as text.
 */
export function addPeriod(date: string, length: number, unit: PeriodUnit): string | undefined {
  const start = parts(date);
  if (start === undefined || !Number.isSafeInteger(length)) return undefined;
  if (unit === 'DAYS') {
    // Out of range long before the arithmetic of `dateOfDay` stops being exact.
    return Math.abs(length) > 4_000_000 ? undefined : parseDate(dateOfDay(dayNumber(date) + length));
  }
  const months = start.year * 12 + start.month - 1 + (unit === 'YEARS' ? length * 12 : length);
  const year = Math.floor(months / 12);
  if (year < 0 || year > 9999) return undefined;
  const month = months - year * 12 + 1;
  return dateText(year, month, Math.min(start.day, daysInMonth(year, month)));
}
