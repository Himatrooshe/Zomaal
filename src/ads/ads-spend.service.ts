import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CurrencyService } from '../currency/currency.service';
import {
  DatedConverter,
  ExchangeRateHistoryService,
} from '../currency/exchange-rate-history.service';

/** Inclusive calendar dates (YYYY-MM-DD). null = unbounded. */
export interface AdSpendRange {
  from: string | null;
  to: string | null;
}

export interface AdSpendStore {
  id: string;
  baseCurrency: string;
}

export interface UnconvertedAmount {
  currency: string;
  amount: Prisma.Decimal;
}

export interface AdSpendAccount {
  connectionId: string;
  platform: string;
  accountName: string | null;
  accountCurrency: string;
  spendInAccountCurrency: Prisma.Decimal;
  /** In the store base currency; null when no exchange rate is available. */
  spend: Prisma.Decimal | null;
  results: number;
}

export interface AdSpendTotals {
  currency: string;
  spend: Prisma.Decimal;
  results: number;
  /** Converted spend ÷ results of converted accounts; null with no results. */
  costPerResult: Prisma.Decimal | null;
  byPlatform: { platform: string; spend: Prisma.Decimal; results: number }[];
  accounts: AdSpendAccount[];
  unconverted: UnconvertedAmount[];
  dataUpdatedAt: Date | null;
}

interface AccountRow {
  connectionId: string;
  platform: string;
  accountName: string | null;
  currency: string;
  /** YYYY-MM-DD of the spend, used to pick that day's exchange rate. */
  day: string;
  spend: Prisma.Decimal;
  results: bigint | number;
  lastSyncedAt: Date | null;
}

interface MonthRow {
  month: string;
  day: string;
  currency: string;
  spend: Prisma.Decimal;
}

// Ad spend is read live from synced snapshots, never copied into Expense
// rows: platforms revise recent days, and a copy would drift. Only selected
// campaigns are synced, so only they create snapshots. Removing a campaign
// or disconnecting an account stops the sync but keeps the history already
// synced, because that money was really spent. Spend in another
// currency is converted at the rate of the day it was spent, so past totals
// do not move with today's exchange rate.
@Injectable()
export class AdsSpendService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly currency: CurrencyService,
    @Optional() private readonly rateHistory?: ExchangeRateHistoryService,
  ) {}

  private converter(): DatedConverter {
    if (this.rateHistory) return this.rateHistory.converter();
    return {
      convert: (amount, from, to) =>
        this.currency.convertOrNull(amount, from, to),
    };
  }

  async getTotals(
    store: AdSpendStore,
    range: AdSpendRange,
  ): Promise<AdSpendTotals> {
    const rows = await this.prisma.$queryRaw<AccountRow[]>(Prisma.sql`
      SELECT
        c."id" AS "connectionId",
        c."platform"::text AS "platform",
        c."displayName" AS "accountName",
        s."currency",
        to_char(s."date", 'YYYY-MM-DD') AS "day",
        COALESCE(SUM(s."spend"), 0) AS "spend",
        COALESCE(SUM(s."results"), 0) AS "results",
        MAX(c."lastSyncedAt") AS "lastSyncedAt"
      FROM "AdsMetricSnapshot" s
      INNER JOIN "AdsCampaign" cp ON cp."id" = s."campaignId"
      INNER JOIN "AdsConnection" c ON c."id" = cp."connectionId"
      WHERE c."storeId" = ${store.id}
        ${dateFilter(range)}
      GROUP BY c."id", c."platform", c."displayName", s."currency", "day"
      ORDER BY c."platform", c."displayName", s."currency", "day"
    `);
    const convert = this.converter();

    let spend = new Prisma.Decimal(0);
    let results = 0;
    let convertedResults = 0;
    let dataUpdatedAt: Date | null = null;
    const byPlatform = new Map<
      string,
      { spend: Prisma.Decimal; results: number }
    >();
    const unconverted = new Map<string, Prisma.Decimal>();
    const accounts = new Map<
      string,
      AdSpendAccount & { unconvertedDays: number }
    >();

    for (const row of rows) {
      const rowSpend = new Prisma.Decimal(row.spend);
      const rowResults = Number(row.results);
      const converted = await convert.convert(
        rowSpend,
        row.currency,
        store.baseCurrency,
        row.day,
      );
      results += rowResults;
      const platform = byPlatform.get(row.platform) ?? {
        spend: new Prisma.Decimal(0),
        results: 0,
      };
      platform.results += rowResults;
      if (converted) {
        spend = spend.plus(converted);
        convertedResults += rowResults;
        platform.spend = platform.spend.plus(converted);
      } else {
        unconverted.set(
          row.currency,
          (unconverted.get(row.currency) ?? new Prisma.Decimal(0)).plus(
            rowSpend,
          ),
        );
      }
      byPlatform.set(row.platform, platform);

      const key = `${row.connectionId}:${row.currency}`;
      const account = accounts.get(key) ?? {
        connectionId: row.connectionId,
        platform: row.platform,
        accountName: row.accountName,
        accountCurrency: row.currency,
        spendInAccountCurrency: new Prisma.Decimal(0),
        spend: new Prisma.Decimal(0),
        results: 0,
        unconvertedDays: 0,
      };
      account.spendInAccountCurrency =
        account.spendInAccountCurrency.plus(rowSpend);
      account.results += rowResults;
      if (converted && account.spend) {
        account.spend = account.spend.plus(converted);
      } else if (!converted && !rowSpend.isZero()) {
        account.unconvertedDays += 1;
      }
      accounts.set(key, account);
      if (
        row.lastSyncedAt &&
        (!dataUpdatedAt || row.lastSyncedAt > dataUpdatedAt)
      ) {
        dataUpdatedAt = row.lastSyncedAt;
      }
    }

    return {
      currency: store.baseCurrency,
      spend,
      results,
      costPerResult:
        convertedResults > 0 ? spend.dividedBy(convertedResults) : null,
      byPlatform: [...byPlatform.entries()].map(([platform, value]) => ({
        platform,
        ...value,
      })),
      accounts: [...accounts.values()].map(
        ({ unconvertedDays, ...account }) => ({
          ...account,
          spend: unconvertedDays > 0 ? null : account.spend,
        }),
      ),
      unconverted: toUnconverted(unconverted),
      dataUpdatedAt,
    };
  }

  /** Spend per UTC month key (YYYY-MM) since the given date, base currency. */
  async getMonthly(
    store: AdSpendStore,
    since: Date,
    calendarFrom?: string,
  ): Promise<{
    byMonth: Map<string, Prisma.Decimal>;
    unconverted: UnconvertedAmount[];
  }> {
    const rows = await this.prisma.$queryRaw<MonthRow[]>(Prisma.sql`
      SELECT
        to_char(s."date", 'YYYY-MM') AS "month",
        to_char(s."date", 'YYYY-MM-DD') AS "day",
        s."currency",
        COALESCE(SUM(s."spend"), 0) AS "spend"
      FROM "AdsMetricSnapshot" s
      INNER JOIN "AdsCampaign" cp ON cp."id" = s."campaignId"
      INNER JOIN "AdsConnection" c ON c."id" = cp."connectionId"
      WHERE c."storeId" = ${store.id}
        AND s."date" >= ${calendarFrom ?? since.toISOString().slice(0, 10)}::date
      GROUP BY "month", "day", s."currency"
    `);
    const convert = this.converter();

    const byMonth = new Map<string, Prisma.Decimal>();
    const unconverted = new Map<string, Prisma.Decimal>();
    for (const row of rows) {
      const converted = await convert.convert(
        row.spend,
        row.currency,
        store.baseCurrency,
        row.day,
      );
      if (converted) {
        byMonth.set(
          row.month,
          (byMonth.get(row.month) ?? new Prisma.Decimal(0)).plus(converted),
        );
      } else {
        unconverted.set(
          row.currency,
          (unconverted.get(row.currency) ?? new Prisma.Decimal(0)).plus(
            row.spend,
          ),
        );
      }
    }
    return { byMonth, unconverted: toUnconverted(unconverted) };
  }
}

function dateFilter(range: AdSpendRange): Prisma.Sql {
  const from = range.from
    ? Prisma.sql`AND s."date" >= ${range.from}::date`
    : Prisma.empty;
  const to = range.to
    ? Prisma.sql`AND s."date" <= ${range.to}::date`
    : Prisma.empty;
  return Prisma.sql`${from} ${to}`;
}

function toUnconverted(map: Map<string, Prisma.Decimal>): UnconvertedAmount[] {
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amount]) => ({ currency, amount }));
}
