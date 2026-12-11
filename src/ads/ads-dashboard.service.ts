import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { AdsConnectionStatus, AdsPlatform, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StoreAccessService } from '../access/store-access.service';
import { CurrencyService } from '../currency/currency.service';
import {
  DatedConverter,
  ExchangeRateHistoryService,
} from '../currency/exchange-rate-history.service';
import { calendarDay } from '../common/calendar-date.util';
import { isRunningStatus } from './ads-status.util';
import {
  AdsDateRange,
  AdsRoasService,
  CampaignReturn,
} from './ads-roas.service';
import {
  AdsCampaignListResponseDto,
  AdsCampaignsQueryDto,
  AdsMetricKey,
  AdsStatisticsPeriod,
  AdsStatisticsQueryDto,
  AdsStatisticsResponseDto,
} from './dto/ads-dashboard.dto';

// Platform-agnostic: reads AdsCampaign/AdsMetricSnapshot through
// AdsConnection for store ownership. Snapshot dates are the provider's own
// daily dates (ad account timezone) and are compared to the requested
// calendar dates as-is, the same way Home and Expenses read ad spend.
const ALL_PLATFORMS: AdsPlatform[] = [
  AdsPlatform.META,
  AdsPlatform.TIKTOK,
  AdsPlatform.GOOGLE,
  AdsPlatform.SNAPCHAT,
];

const PERIOD_DAYS: Record<Exclude<AdsStatisticsPeriod, 'max'>, number> = {
  today: 1,
  week: 7,
  month: 30,
  quarter: 90,
};

@Injectable()
export class AdsDashboardService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storeAccess: StoreAccessService,
    private readonly roas: AdsRoasService,
    private readonly currency: CurrencyService,
    @Optional() private readonly rateHistory?: ExchangeRateHistoryService,
  ) {}

  async getCampaigns(
    userId: string,
    query: AdsCampaignsQueryDto,
    now: Date = new Date(),
  ): Promise<AdsCampaignListResponseDto> {
    assertSingleDateFilter(query);
    const store = await this.storeAccess.requireStore(userId);
    const { platform } = query;
    const status = query.status ?? 'all';
    const range = resolveRange(query, query.days ?? null, now);
    const period = { days: query.days ?? null, ...range };
    const connections = await this.prisma.adsConnection.findMany({
      where: {
        storeId: store.id,
        platform,
        status: AdsConnectionStatus.ACTIVE,
        ...(query.connectionId ? { id: query.connectionId } : {}),
      },
      orderBy: { installedAt: 'asc' },
      include: {
        campaigns: {
          where: { tracked: true },
          orderBy: { name: 'asc' },
          include: {
            product: { select: { id: true, name: true } },
            metrics: { where: snapshotDates(range) },
          },
        },
      },
    });
    if (connections.length === 0) {
      return {
        platform,
        available: false,
        currency: store.baseCurrency,
        storeCurrency: store.baseCurrency,
        period,
        campaigns: [],
        dataUpdatedAt: null,
      };
    }

    const listed = connections
      .flatMap((connection) =>
        connection.campaigns.map((campaign) => ({ connection, campaign })),
      )
      .filter(({ campaign }) =>
        status === 'all'
          ? true
          : isRunningStatus(campaign.status) === (status === 'active'),
      );
    const returns = await this.roas.forCampaigns(
      store,
      listed.map(({ campaign }) => campaign.id),
      range,
    );

    const campaigns = listed.map(({ connection, campaign }) => {
      const agg = aggregateSnapshots(campaign.metrics, isSingleDay(range));
      const result: CampaignReturn = returns.get(campaign.id) ?? {
        spend: null,
        revenue: null,
        roas: null,
      };
      return {
        id: campaign.id,
        name: campaign.name,
        status: campaign.status,
        active: isRunningStatus(campaign.status),
        connectionId: connection.id,
        accountName: connection.displayName,
        currency:
          campaign.currency ?? connection.currency ?? store.baseCurrency,
        linkedProduct: campaign.product,
        metrics: {
          spent: agg.spend.toFixed(4),
          clicks: agg.clicks,
          results: agg.results,
          costPerResult: agg.results
            ? agg.spend.dividedBy(agg.results).toFixed(4)
            : null,
          cpm: agg.impressions
            ? agg.spend.dividedBy(agg.impressions).times(1000).toFixed(4)
            : null,
          ctr: agg.impressions
            ? new Prisma.Decimal(agg.clicks)
                .dividedBy(agg.impressions)
                .times(100)
                .toFixed(4)
            : null,
          frequency: agg.frequency?.toFixed(4) ?? null,
          budget: campaign.budget?.toFixed(4) ?? null,
          reach: agg.reach,
          impressions: agg.impressions,
          conversionRate: agg.clicks
            ? new Prisma.Decimal(agg.results)
                .dividedBy(agg.clicks)
                .times(100)
                .toFixed(4)
            : null,
          spentInStoreCurrency: result.spend?.toFixed(2) ?? null,
          revenue: result.revenue?.toFixed(2) ?? null,
          roas: result.roas?.toFixed(2) ?? null,
        },
      };
    });

    return {
      platform,
      available: true,
      currency: connections[0].currency ?? store.baseCurrency,
      storeCurrency: store.baseCurrency,
      period,
      campaigns,
      dataUpdatedAt: latest(connections.map((c) => c.lastSyncedAt)),
    };
  }

  async getStatistics(
    userId: string,
    query: AdsStatisticsQueryDto,
    now: Date = new Date(),
  ): Promise<AdsStatisticsResponseDto> {
    const store = await this.storeAccess.requireStore(userId);
    const metric: AdsMetricKey = query.metric ?? 'spent';
    const explicit = query.from !== undefined || query.to !== undefined;
    const period = explicit ? null : (query.period ?? 'month');
    const days =
      period === null || period === 'max' ? null : PERIOD_DAYS[period];
    const range = resolveRange(query, days, now);

    const connections = await this.prisma.adsConnection.findMany({
      where: { storeId: store.id, status: AdsConnectionStatus.ACTIVE },
      include: {
        campaigns: {
          where: { tracked: true },
          include: { metrics: { where: snapshotDates(range) } },
        },
      },
    });

    const convert = this.converter();
    const unconverted = new Map<string, Prisma.Decimal>();
    const byPlatform = new Map<AdsPlatform, PlatformTotals>();
    for (const connection of connections) {
      const totals = byPlatform.get(connection.platform) ?? emptyTotals();
      for (const campaign of connection.campaigns) {
        for (const s of campaign.metrics) {
          totals.clicks += s.clicks;
          totals.impressions += s.impressions;
          totals.results += s.results;
          totals.snapshots.push(s);
          const spend = new Prisma.Decimal(s.spend);
          const converted = spend.isZero()
            ? spend
            : await convert.convert(
                spend,
                s.currency,
                store.baseCurrency,
                s.date.toISOString().slice(0, 10),
              );
          if (converted) {
            totals.spend = totals.spend.plus(converted);
            totals.convertedResults += s.results;
            totals.convertedImpressions += s.impressions;
          } else {
            unconverted.set(
              s.currency,
              (unconverted.get(s.currency) ?? new Prisma.Decimal(0)).plus(
                spend,
              ),
            );
          }
        }
      }
      byPlatform.set(connection.platform, totals);
    }

    if (metric === 'roas') {
      const returns = await this.roas.forCampaigns(
        store,
        connections.flatMap((c) => c.campaigns.map((campaign) => campaign.id)),
        range,
      );
      for (const connection of connections) {
        const totals = byPlatform.get(connection.platform)!;
        for (const campaign of connection.campaigns) {
          const r = returns.get(campaign.id);
          if (!r?.revenue || !r.spend) continue;
          totals.roasRevenue = totals.roasRevenue.plus(r.revenue);
          totals.roasSpend = totals.roasSpend.plus(r.spend);
        }
      }
    }

    const values = new Map<AdsPlatform, number>();
    for (const [platform, totals] of byPlatform) {
      values.set(platform, metricValue(metric, totals, isSingleDay(range)));
    }
    let total: number;
    let shareBase: Map<AdsPlatform, number>;
    if (metric === 'roas') {
      const revenue = sum(byPlatform, (t) => t.roasRevenue);
      const spend = sum(byPlatform, (t) => t.roasSpend);
      total = spend.isZero() ? 0 : revenue.dividedBy(spend).toNumber();
      shareBase = new Map(
        [...byPlatform].map(([p, t]) => [p, t.roasRevenue.toNumber()]),
      );
    } else {
      total = [...values.values()].reduce((a, b) => a + b, 0);
      shareBase = values;
    }
    const shareTotal = [...shareBase.values()].reduce((a, b) => a + b, 0);
    const connected = new Set(connections.map((c) => c.platform));

    return {
      period,
      range,
      metric,
      currency: store.baseCurrency,
      total: round2(total),
      unconverted: [...unconverted.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, amount]) => ({
          currency,
          amount: amount.toFixed(2),
        })),
      byPlatform: ALL_PLATFORMS.map((platform) => {
        const value = values.get(platform) ?? 0;
        const base = shareBase.get(platform) ?? 0;
        return {
          platform,
          value: round2(value),
          sharePercentage:
            shareTotal > 0 ? round2((base / shareTotal) * 100) : 0,
          available: connected.has(platform),
        };
      }),
      dataUpdatedAt: latest(connections.map((c) => c.lastSyncedAt)),
    };
  }

  private converter(): DatedConverter {
    if (this.rateHistory) return this.rateHistory.converter();
    return {
      convert: (amount, from, to) =>
        this.currency.convertOrNull(amount, from, to),
    };
  }
}

/**
 * from/to win; otherwise `days` is a rolling window ending today in the
 * timezone; otherwise all time (MAX).
 */
export function resolveRange(
  query: { from?: string; to?: string; timezone?: string },
  days: number | null,
  now: Date,
): AdsDateRange {
  const timezone = query.timezone || 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format();
  } catch {
    throw new BadRequestException('timezone must be a valid IANA timezone');
  }
  if (query.from !== undefined || query.to !== undefined) {
    const from = query.from ?? null;
    const to = query.to ?? null;
    if (from && !isRealDate(from)) {
      throw new BadRequestException('from must be a real calendar date');
    }
    if (to && !isRealDate(to)) {
      throw new BadRequestException('to must be a real calendar date');
    }
    if (from && to && from > to) {
      throw new BadRequestException('from must be on or before to');
    }
    return { from, to, timezone };
  }
  if (days === null) return { from: null, to: null, timezone };
  const today = calendarDay(now, timezone);
  const start = new Date(today.getTime() - (days - 1) * 86_400_000);
  return {
    from: start.toISOString().slice(0, 10),
    to: today.toISOString().slice(0, 10),
    timezone,
  };
}

/** The legacy days filter and from/to together are ambiguous. */
function assertSingleDateFilter(query: {
  days?: number;
  from?: string;
  to?: string;
}) {
  if (
    query.days !== undefined &&
    (query.from !== undefined || query.to !== undefined)
  ) {
    throw new BadRequestException('Use either days or from/to, not both');
  }
}

function snapshotDates(range: AdsDateRange) {
  if (!range.from && !range.to) return undefined;
  return {
    date: {
      ...(range.from ? { gte: new Date(`${range.from}T00:00:00Z`) } : {}),
      ...(range.to ? { lte: new Date(`${range.to}T00:00:00Z`) } : {}),
    },
  };
}

function isSingleDay(range: AdsDateRange): boolean {
  return range.from !== null && range.from === range.to;
}

function isRealDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

interface SnapshotLike {
  spend: Prisma.Decimal;
  clicks: number;
  impressions: number;
  results: number;
  reach: number | null;
  frequency: Prisma.Decimal | null;
}

interface PlatformTotals {
  /** Store currency; only rows with an exchange rate. */
  spend: Prisma.Decimal;
  convertedResults: number;
  convertedImpressions: number;
  clicks: number;
  impressions: number;
  results: number;
  snapshots: SnapshotLike[];
  roasRevenue: Prisma.Decimal;
  roasSpend: Prisma.Decimal;
}

function emptyTotals(): PlatformTotals {
  return {
    spend: new Prisma.Decimal(0),
    convertedResults: 0,
    convertedImpressions: 0,
    clicks: 0,
    impressions: 0,
    results: 0,
    snapshots: [],
    roasRevenue: new Prisma.Decimal(0),
    roasSpend: new Prisma.Decimal(0),
  };
}

// Sums the additive metrics across every day in range. reach/frequency are
// not additive across days or campaigns (the same person can be reached
// several times), so they are reported only for one snapshot on one day.
function aggregateSnapshots(snapshots: SnapshotLike[], singleDay: boolean) {
  let spend = new Prisma.Decimal(0);
  let clicks = 0;
  let impressions = 0;
  let results = 0;
  for (const s of snapshots) {
    spend = spend.plus(s.spend);
    clicks += s.clicks;
    impressions += s.impressions;
    results += s.results;
  }
  const one = singleDay ? (snapshots[0] ?? null) : null;
  return {
    spend,
    clicks,
    impressions,
    results,
    reach: one?.reach ?? null,
    frequency: one?.frequency ?? null,
  };
}

function metricValue(
  metric: AdsMetricKey,
  t: PlatformTotals,
  singleDay: boolean,
): number {
  switch (metric) {
    case 'linkClicks':
      return t.clicks;
    case 'spent':
      return t.spend.toNumber();
    case 'results':
      return t.results;
    case 'costPerResult':
      return t.convertedResults
        ? t.spend.dividedBy(t.convertedResults).toNumber()
        : 0;
    case 'cpm':
      return t.convertedImpressions
        ? t.spend.dividedBy(t.convertedImpressions).times(1000).toNumber()
        : 0;
    case 'ctr':
      return t.impressions ? (t.clicks / t.impressions) * 100 : 0;
    case 'frequency':
      return (
        aggregateSnapshots(t.snapshots, singleDay).frequency?.toNumber() ?? 0
      );
    case 'reach':
      return aggregateSnapshots(t.snapshots, singleDay).reach ?? 0;
    case 'impressions':
      return t.impressions;
    case 'conversionRate':
      return t.clicks ? (t.results / t.clicks) * 100 : 0;
    case 'roas':
      return t.roasSpend.isZero()
        ? 0
        : t.roasRevenue.dividedBy(t.roasSpend).toNumber();
    default:
      return 0;
  }
}

function sum(
  map: Map<AdsPlatform, PlatformTotals>,
  pick: (t: PlatformTotals) => Prisma.Decimal,
): Prisma.Decimal {
  let total = new Prisma.Decimal(0);
  for (const t of map.values()) total = total.plus(pick(t));
  return total;
}

function latest(dates: (Date | null)[]): string | null {
  const sorted = dates
    .filter((d): d is Date => d !== null)
    .sort((a, b) => b.getTime() - a.getTime());
  return sorted[0]?.toISOString() ?? null;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
