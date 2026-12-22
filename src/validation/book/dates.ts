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

/** The value when it is a real calendar date, otherwise `undefined`. */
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
