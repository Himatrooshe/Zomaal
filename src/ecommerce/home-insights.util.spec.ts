import { Prisma } from '@prisma/client';
import { compare, previousPeriod } from './home-insights.util';

describe('previousPeriod', () => {
  it('returns the same number of days right before from', () => {
    expect(
      previousPeriod({ from: '2026-12-01', to: '2026-12-07', timezone: 'UTC' }),
    ).toEqual({ from: '2026-11-24', to: '2026-11-30' });
  });

  it('compares a single day (Today) with the day before', () => {
    expect(
      previousPeriod({ from: '2026-12-09', to: '2026-12-09', timezone: 'UTC' }),
    ).toEqual({ from: '2026-12-08', to: '2026-12-08' });
  });

  it('crosses month and year boundaries', () => {
    expect(
      previousPeriod({ from: '2026-01-01', to: '2026-01-31', timezone: 'UTC' }),
    ).toEqual({ from: '2025-12-01', to: '2025-12-31' });
  });

  it('treats an open end as today in the request timezone', () => {
    // Fixed-offset zone (UTC+4, no DST) so the test does not depend on the
    // machine's timezone data: 21:30 UTC is already Dec 10 in Dubai.
    const now = new Date('2026-12-09T21:30:00Z');
    expect(
      previousPeriod(
        { from: '2026-12-01', to: null, timezone: 'Asia/Dubai' },
        now,
      ),
    ).toEqual({ from: '2026-11-21', to: '2026-11-30' });
  });

  it('has nothing to compare for all time (MAX)', () => {
    expect(
      previousPeriod({ from: null, to: null, timezone: 'UTC' }),
    ).toBeNull();
    expect(
      previousPeriod({ from: null, to: '2026-12-09', timezone: 'UTC' }),
    ).toBeNull();
  });
});

describe('compare', () => {
  it('marks revenue going up as good', () => {
    expect(compare(new Prisma.Decimal('101.76'), 100, true)).toEqual({
      percent: 1.76,
      trend: 'UP',
      positive: true,
    });
  });

  it('marks a cost going up as bad and a cost going down as good', () => {
    expect(compare(150, 100, false)).toEqual({
      percent: 50,
      trend: 'UP',
      positive: false,
    });
    expect(compare(50, 100, false)).toEqual({
      percent: -50,
      trend: 'DOWN',
      positive: true,
    });
  });

  it('has no percent when the previous value was 0', () => {
    expect(compare(10, 0, true)).toEqual({
      percent: null,
      trend: 'UP',
      positive: true,
    });
  });

  it('is flat and neutral when nothing changed', () => {
    expect(compare(0, 0, true)).toEqual({
      percent: null,
      trend: 'FLAT',
      positive: null,
    });
    expect(compare(5, 5, false)).toEqual({
      percent: 0,
      trend: 'FLAT',
      positive: null,
    });
  });

  it('measures change against the size of a negative previous value', () => {
    // Profit from -100 to -50 improved by half.
    expect(compare(-50, -100, true)).toEqual({
      percent: 50,
      trend: 'UP',
      positive: true,
    });
  });

  it('returns null when either side is unknown', () => {
    expect(compare(null, 10, true)).toBeNull();
    expect(compare(10, null, true)).toBeNull();
  });
});
