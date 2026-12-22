import { BadRequestException } from '@nestjs/common';
import {
  last30DaysRange,
  resolveWhatsAppRange,
  todayRange,
} from './whatsapp-range.util';

// Asia/Dubai is UTC+4 all year (no DST), so expected instants are fixed.
const NOW = new Date('2026-02-12T21:30:00.000Z'); // 2026-02-13 01:30 in Dubai

describe('resolveWhatsAppRange', () => {
  it('treats date-only from/to as whole calendar days in the timezone', () => {
    const range = resolveWhatsAppRange(
      { from: '2026-02-01', to: '2026-02-07', timezone: 'Asia/Dubai' },
      todayRange,
      NOW,
    );
    expect(range.start.toISOString()).toBe('2026-01-31T20:00:00.000Z');
    expect(range.end.toISOString()).toBe('2026-02-07T20:00:00.000Z');
    expect(range.timezone).toBe('Asia/Dubai');
  });

  it('defaults the dashboard to today in the phone timezone', () => {
    const range = resolveWhatsAppRange(
      { timezone: 'Asia/Dubai' },
      todayRange,
      NOW,
    );
    expect(range.start.toISOString()).toBe('2026-02-12T20:00:00.000Z');
    expect(range.end.toISOString()).toBe('2026-02-13T20:00:00.000Z');
  });

  it('defaults analytics to the last 30 days, UTC', () => {
    const range = resolveWhatsAppRange({}, last30DaysRange, NOW);
    expect(range.end).toEqual(NOW);
    expect(range.start.toISOString()).toBe('2026-01-13T21:30:00.000Z');
    expect(range.timezone).toBe('UTC');
  });

  it('keeps full timestamps as before: from inclusive, to exclusive', () => {
    const range = resolveWhatsAppRange(
      { from: '2026-02-01T10:00:00Z', to: '2026-02-02T10:00:00Z' },
      last30DaysRange,
      NOW,
    );
    expect(range.start.toISOString()).toBe('2026-02-01T10:00:00.000Z');
    expect(range.end.toISOString()).toBe('2026-02-02T10:00:00.000Z');
  });

  it('accepts a single day (from = to)', () => {
    const range = resolveWhatsAppRange(
      { from: '2026-02-12', to: '2026-02-12', timezone: 'Asia/Dubai' },
      todayRange,
      NOW,
    );
    expect(range.end.getTime() - range.start.getTime()).toBe(86_400_000);
  });

  it.each([
    [{ from: '2026-02-07', to: '2026-02-01' }, 'from must be before to'],
    [{ from: '2024-01-01', to: '2026-01-01' }, 'at most 366 days'],
    [{ timezone: 'Mars/Olympus' }, 'valid IANA timezone'],
  ])('rejects %p', (input, message) => {
    expect(() => resolveWhatsAppRange(input, todayRange, NOW)).toThrow(
      BadRequestException,
    );
    expect(() => resolveWhatsAppRange(input, todayRange, NOW)).toThrow(message);
  });
});
