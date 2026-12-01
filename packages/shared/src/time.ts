export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };

/** Half-open: start is included, end is not. */
export interface TimeRange {
  readonly start: Date;
  readonly end: Date;
}

export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
export const addMinutes = (date: Date, minutes: number) =>
  new Date(date.getTime() + minutes * MINUTE);
export const overlaps = (a: TimeRange, b: TimeRange) => a.start < b.end && b.start < a.end;

/** A calendar date in some timezone, as YYYY-MM-DD. */
export type LocalDate = string;

function wallClock(instant: Date, timeZone: string): string {
  // sv-SE formats as "YYYY-MM-DD HH:mm".
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(instant);
}

export const localDate = (instant: Date, timeZone: string): LocalDate =>
  wallClock(instant, timeZone).slice(0, 10);

export function nextDate(date: LocalDate): LocalDate {
  return new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
}

/** 0 is Sunday. */
export const weekday = (date: LocalDate): number => new Date(`${date}T00:00:00Z`).getUTCDay();

/** Local wall time to an instant, or undefined if that time is skipped by a clock change. */
export function zonedInstant(date: LocalDate, time: string, timeZone: string): Date | undefined {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(wanted)) return undefined;
  let guess = wanted;
  for (let i = 0; i < 3; i++) {
    const shown = Date.parse(`${wallClock(new Date(guess), timeZone).replace(' ', 'T')}:00Z`);
    if (shown === wanted) return new Date(guess);
    guess += wanted - shown;
  }
  return undefined;
}
