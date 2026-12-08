import { Prisma } from '@prisma/client';
import { ExchangeRateHistoryService } from './exchange-rate-history.service';

type Snapshot = { date: Date; rates: Record<string, number> };

// Synthetic rates relative to USD.
const TODAY_RATES = { USD: 1, MAD: 10 };

function build(snapshots: Snapshot[], current = TODAY_RATES) {
  const findFirst = jest.fn(
    (args: {
      where: { date: { lte?: Date; gt?: Date } };
      orderBy: { date: 'asc' | 'desc' };
    }) => {
      const { lte, gt } = args.where.date;
      const matches = snapshots
        .filter((s) => (lte ? s.date <= lte : s.date > gt!))
        .sort((a, b) =>
          args.orderBy.date === 'desc'
            ? b.date.getTime() - a.date.getTime()
            : a.date.getTime() - b.date.getTime(),
        );
      return Promise.resolve(matches[0] ?? null);
    },
  );
  const upsert = jest.fn().mockResolvedValue({});
  const prisma = { exchangeRateSnapshot: { findFirst, upsert } };
  const currency = { getExchangeRates: jest.fn().mockResolvedValue(current) };
  const service = new ExchangeRateHistoryService(
    prisma as never,
    currency as never,
  );
  return { service, findFirst, upsert, currency };
}

const day = (value: string) => new Date(`${value}T00:00:00Z`);

describe('ExchangeRateHistoryService', () => {
  it('converts at the closest stored day on or before the date', async () => {
    const { service } = build([
      { date: day('2026-11-01'), rates: { USD: 1, MAD: 9 } },
      { date: day('2026-11-20'), rates: { USD: 1, MAD: 9.5 } },
    ]);
    const convert = service.converter();

    const value = await convert.convert(10, 'USD', 'MAD', '2026-11-25');

    expect(value?.toFixed(2)).toBe('95.00');
  });

  it('uses the closest later day when nothing older is stored', async () => {
    const { service } = build([
      { date: day('2026-11-20'), rates: { USD: 1, MAD: 9.5 } },
    ]);

    const value = await service
      .converter()
      .convert(new Prisma.Decimal(10), 'USD', 'MAD', '2026-01-01');

    expect(value?.toFixed(2)).toBe('95.00');
  });

  it("falls back to today's rates when nothing is stored", async () => {
    const { service } = build([]);

    const value = await service
      .converter()
      .convert(10, 'USD', 'MAD', '2026-11-25');

    expect(value?.toFixed(2)).toBe('100.00');
  });

  it('returns null for an unknown currency', async () => {
    const { service } = build([]);

    await expect(
      service.converter().convert(10, 'XYZ', 'MAD', '2026-11-25'),
    ).resolves.toBeNull();
  });

  it('stores today once and looks each day up once per converter', async () => {
    const { service, upsert, findFirst } = build([
      { date: day('2026-11-01'), rates: { USD: 1, MAD: 9 } },
    ]);
    const convert = service.converter();

    await convert.convert(1, 'USD', 'MAD', '2026-11-02');
    await convert.convert(2, 'USD', 'MAD', '2026-11-02');
    await service.converter().convert(1, 'USD', 'MAD', '2026-11-03');

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0]).toMatchObject({ update: {} });
    expect(findFirst).toHaveBeenCalledTimes(2);
  });

  it('skips the lookup for the same currency', async () => {
    const { service, findFirst } = build([]);

    const value = await service
      .converter()
      .convert(7, 'MAD', 'mad', '2026-11-02');

    expect(value?.toFixed(2)).toBe('7.00');
    expect(findFirst).not.toHaveBeenCalled();
  });
});
