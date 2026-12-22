import { BadRequestException } from '@nestjs/common';
import { calendarDay, dateInZone } from '../common/calendar-date.util';

const DAY_MS = 86_400_000;
export const MAX_RANGE_DAYS = 366;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export interface WhatsAppRangeInput {
  from?: string;
  to?: string;
  timezone?: string;
}

export interface WhatsAppRange {
  start: Date;
  /** Exclusive. */
  end: Date;
  timezone: string;
}

/**
 * `from`/`to` as YYYY-MM-DD are calendar days in `timezone`, both inclusive
 * (the date filter). Full timestamps keep their old meaning: `from`
 * inclusive, `to` exclusive. `fallback` gives the range when both are omitted.
 */
export function resolveWhatsAppRange(
  input: WhatsAppRangeInput,
  fallback: (timezone: string, now: Date) => { start: Date; end: Date },
  now = new Date(),
): WhatsAppRange {
  const timezone = input.timezone || 'UTC';
  assertTimezone(timezone);

  let start: Date | undefined;
  let end: Date | undefined;
  if (input.to) {
    end = DATE_ONLY.test(input.to)
      ? dateInZone(addDays(input.to, 1), timezone)
      : parseInstant(input.to, 'to');
  }
  if (input.from) {
    start = DATE_ONLY.test(input.from)
      ? dateInZone(input.from, timezone)
      : parseInstant(input.from, 'from');
  }
  if (!start && !end) {
    ({ start, end } = fallback(timezone, now));
  } else if (!start) {
    start = new Date(end!.getTime() - 30 * DAY_MS);
  } else if (!end) {
    end = now > start ? now : new Date(start.getTime() + DAY_MS);
  }

  if (start >= end!) {
    throw new BadRequestException('from must be before to');
  }
  if (end!.getTime() - start.getTime() > (MAX_RANGE_DAYS + 1) * DAY_MS) {
    throw new BadRequestException(
      `The range can cover at most ${MAX_RANGE_DAYS} days`,
    );
  }
  return { start, end: end!, timezone };
}

/** The calendar day containing `now` in `timezone`. */
export function todayRange(timezone: string, now: Date) {
  const day = calendarDay(now, timezone).toISOString().slice(0, 10);
  return {
    start: dateInZone(day, timezone),
    end: dateInZone(addDays(day, 1), timezone),
  };
}

/** The last 30 days up to now (the analytics default). */
export function last30DaysRange(_timezone: string, now: Date) {
  return { start: new Date(now.getTime() - 30 * DAY_MS), end: now };
}

function assertTimezone(timezone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format();
  } catch {
    throw new BadRequestException('timezone must be a valid IANA timezone');
  }
}

function parseInstant(value: string, field: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException(`${field} must be an ISO 8601 date`);
  }
  return date;
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException(`${day} is not a valid calendar date`);
  }
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
