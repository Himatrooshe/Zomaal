import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CurrencyService } from './currency.service';

type Rates = Record<string, number>;

/**
 * Converts amounts at the exchange rate of a given calendar day.
 *
 * The rate provider only serves the latest rates, so a USD-based copy is
 * stored the first time rates are used on each UTC day. A date uses the
 * closest stored day on or before it, then the closest one after it, and only
 * falls back to today's rates when nothing is stored yet.
 */
@Injectable()
export class ExchangeRateHistoryService {
  private readonly logger = new Logger(ExchangeRateHistoryService.name);
  private recordedDay: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly currency: CurrencyService,
  ) {}

  /** Returns a converter that caches rates per day for one request. */
  converter(): DatedConverter {
    const cache = new Map<string, Promise<Rates | null>>();
    return {
      convert: async (amount, fromCurrency, toCurrency, day) => {
        const value = new Prisma.Decimal(amount);
        const from = fromCurrency.toUpperCase();
        const to = toCurrency.toUpperCase();
        if (from === to) return value;
        let rates = cache.get(day);
        if (!rates) {
          rates = this.ratesFor(day);
          cache.set(day, rates);
        }
        return convertWith(await rates, value, from, to);
      },
    };
  }

  private async ratesFor(day: string): Promise<Rates | null> {
    await this.recordToday();
    const date = new Date(`${day}T00:00:00Z`);
    const before = await this.prisma.exchangeRateSnapshot.findFirst({
      where: { date: { lte: date } },
      orderBy: { date: 'desc' },
    });
    const snapshot =
      before ??
      (await this.prisma.exchangeRateSnapshot.findFirst({
        where: { date: { gt: date } },
        orderBy: { date: 'asc' },
      }));
    if (snapshot && isRates(snapshot.rates)) return snapshot.rates;
    return this.currency.getExchangeRates();
  }

  /** Stores today's rates once per UTC day; failures never block a read. */
  private async recordToday(): Promise<void> {
    const today = new Date().toISOString().slice(0, 10);
    if (this.recordedDay === today) return;
    try {
      const rates = await this.currency.getExchangeRates();
      if (!rates) return;
      await this.prisma.exchangeRateSnapshot.upsert({
        where: { date: new Date(`${today}T00:00:00Z`) },
        create: {
          date: new Date(`${today}T00:00:00Z`),
          rates,
        },
        update: {},
      });
      this.recordedDay = today;
    } catch (error) {
      this.logger.warn(
        `Could not record today's exchange rates: ${(error as Error).message}`,
      );
    }
  }
}

export interface DatedConverter {
  /** null when either currency has no known rate for that day. */
  convert(
    amount: Prisma.Decimal | number | string,
    fromCurrency: string,
    toCurrency: string,
    day: string,
  ): Promise<Prisma.Decimal | null>;
}

function convertWith(
  rates: Rates | null,
  amount: Prisma.Decimal,
  from: string,
  to: string,
): Prisma.Decimal | null {
  const rateFrom = rates?.[from];
  const rateTo = rates?.[to];
  if (!rateFrom || !rateTo) return null;
  // Rates are relative to USD, so 1 `from` = rateTo / rateFrom `to`.
  return amount.times(
    new Prisma.Decimal(rateTo).dividedBy(new Prisma.Decimal(rateFrom)),
  );
}

function isRates(value: unknown): value is Rates {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((rate) => typeof rate === 'number')
  );
}
