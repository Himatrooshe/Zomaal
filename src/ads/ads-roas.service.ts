import { Injectable, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CurrencyService } from '../currency/currency.service';
import {
  DatedConverter,
  ExchangeRateHistoryService,
} from '../currency/exchange-rate-history.service';
import { dateInZone } from '../common/calendar-date.util';

/** Inclusive calendar dates in `timezone`; null = unbounded. */
export interface AdsDateRange {
  from: string | null;
  to: string | null;
  timezone: string;
}

export interface CampaignReturn {
  /** Spend in the store currency; null when a day has no exchange rate. */
  spend: Prisma.Decimal | null;
  /** Attributed delivered revenue in the store currency; null when unknown. */
  revenue: Prisma.Decimal | null;
  /** revenue ÷ spend; null without spend, product or exchange rate. */
  roas: Prisma.Decimal | null;
}

// Same rule as Home revenue: an order is delivered while its recognized
// (or reinstated) revenue outnumbers its reversals in the financial ledger.
const DELIVERED = Prisma.sql`
  COALESCE((SELECT SUM(CASE WHEN outcome."type" IN ('REVENUE_RECOGNIZED','REVENUE_REINSTATED') THEN 1 WHEN outcome."type"='REVENUE_REVERSED' THEN -1 ELSE 0 END)
    FROM "EcommerceOrderFinancialEvent" outcome WHERE outcome."orderId"=orders."id"),0)>0
`;

interface AmountRow {
  key: string;
  currency: string;
  day: string;
  amount: Prisma.Decimal;
}

// ROAS for campaigns linked to a product:
// - Revenue is the linked product's share of delivered orders, counted by
//   order date like Home: full order lines of that product's variants, plus
//   units the customer kept on a partially delivered order ("Mark as Sold").
//   Lines are taken at their line total; order-level discounts are not spread
//   onto lines. Packs count only toward the pack product itself.
// - Order and ad amounts are converted to the store currency at the rate of
//   their own day.
// - When several campaigns advertise the same product, its revenue is split
//   between them by spend, so totals never count the same sale twice.
@Injectable()
export class AdsRoasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly currency: CurrencyService,
    @Optional() private readonly rateHistory?: ExchangeRateHistoryService,
  ) {}

  /** ROAS for each campaign id, keyed by campaign id. */
  async forCampaigns(
    store: { id: string; baseCurrency: string },
    campaignIds: string[],
    range: AdsDateRange,
  ): Promise<Map<string, CampaignReturn>> {
    const result = new Map<string, CampaignReturn>();
    if (campaignIds.length === 0) return result;
    const requested = await this.prisma.adsCampaign.findMany({
      where: { id: { in: campaignIds }, connection: { storeId: store.id } },
      select: { id: true, productId: true },
    });
    const productIds = [
      ...new Set(
        requested
          .map((c) => c.productId)
          .filter((id): id is string => id !== null),
      ),
    ];
    // Every campaign that shares a product takes part in the split, even
    // when it is on another platform or account than the ones requested.
    const siblings = productIds.length
      ? await this.prisma.adsCampaign.findMany({
          where: {
            productId: { in: productIds },
            connection: { storeId: store.id },
          },
          select: { id: true, productId: true },
        })
      : [];
    const allIds = [...new Set([...campaignIds, ...siblings.map((c) => c.id)])];
    const [spend, revenue] = await Promise.all([
      this.spendByCampaign(store, allIds, range),
      this.revenueByProduct(store, productIds, range),
    ]);

    const byProduct = new Map<string, string[]>();
    for (const campaign of siblings) {
      const list = byProduct.get(campaign.productId!) ?? [];
      list.push(campaign.id);
      byProduct.set(campaign.productId!, list);
    }

    for (const campaign of requested) {
      const own = amountOrZero(spend, campaign.id);
      if (!campaign.productId) {
        result.set(campaign.id, { spend: own, revenue: null, roas: null });
        continue;
      }
      const productRevenue = amountOrZero(revenue, campaign.productId);
      const shared = byProduct.get(campaign.productId) ?? [campaign.id];
      const spends = shared.map((id) => amountOrZero(spend, id));
      if (own === null || productRevenue === null || spends.includes(null)) {
        result.set(campaign.id, { spend: own, revenue: null, roas: null });
        continue;
      }
      const total = (spends as Prisma.Decimal[]).reduce(
        (sum, value) => sum.plus(value),
        new Prisma.Decimal(0),
      );
      const attributed = total.isZero()
        ? productRevenue.dividedBy(shared.length)
        : productRevenue.times(own).dividedBy(total);
      result.set(campaign.id, {
        spend: own,
        revenue: attributed,
        roas: own.isZero() ? null : attributed.dividedBy(own),
      });
    }
    return result;
  }

  private converter(): DatedConverter {
    if (this.rateHistory) return this.rateHistory.converter();
    return {
      convert: (amount, from, to) =>
        this.currency.convertOrNull(amount, from, to),
    };
  }

  /** Spend per campaign in store currency; null if any day is unconverted. */
  private async spendByCampaign(
    store: { id: string; baseCurrency: string },
    campaignIds: string[],
    range: AdsDateRange,
  ): Promise<Map<string, Prisma.Decimal | null>> {
    const rows = await this.prisma.$queryRaw<AmountRow[]>(Prisma.sql`
      SELECT s."campaignId" AS "key", s."currency",
        to_char(s."date", 'YYYY-MM-DD') AS "day",
        COALESCE(SUM(s."spend"), 0) AS "amount"
      FROM "AdsMetricSnapshot" s
      WHERE s."campaignId" IN (${Prisma.join(campaignIds)})
        ${range.from ? Prisma.sql`AND s."date" >= ${range.from}::date` : Prisma.empty}
        ${range.to ? Prisma.sql`AND s."date" <= ${range.to}::date` : Prisma.empty}
      GROUP BY s."campaignId", s."currency", "day"
    `);
    return this.sumConverted(store, rows);
  }

  /** Delivered revenue per product in store currency; null if unconverted. */
  async revenueByProduct(
    store: { id: string; baseCurrency: string },
    productIds: string[],
    range: AdsDateRange,
  ): Promise<Map<string, Prisma.Decimal | null>> {
    if (productIds.length === 0) return new Map();
    const tz = range.timezone;
    const from = range.from
      ? Prisma.sql`AND orders."processedAt" >= ${dateInZone(range.from, tz)}`
      : Prisma.empty;
    const to = range.to
      ? Prisma.sql`AND orders."processedAt" < ${dateInZone(nextDay(range.to), tz)}`
      : Prisma.empty;
    const day = Prisma.sql`to_char((orders."processedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${tz})::date, 'YYYY-MM-DD')`;
    const rows = await this.prisma.$queryRaw<AmountRow[]>(Prisma.sql`
      SELECT sold."key", sold."currency", sold."day", SUM(sold."amount") AS "amount"
      FROM (
        SELECT variant."productId" AS "key", line."currency", ${day} AS "day",
          line."totalPrice" AS "amount"
        FROM "EcommerceOrderLine" line
        INNER JOIN "WarehouseVariant" variant ON variant."id" = line."warehouseVariantId"
        INNER JOIN "EcommerceOrder" orders ON orders."id" = line."orderId"
        INNER JOIN "EcommerceConnection" connection ON connection."id" = orders."connectionId"
        WHERE connection."storeId" = ${store.id}
          AND variant."productId" IN (${Prisma.join(productIds)})
          AND ${DELIVERED}
          ${from} ${to}
        UNION ALL
        SELECT variant."productId", kept."currency", ${day}, kept."revenue"
        FROM "EcommerceOrderFinancialEvent" kept
        INNER JOIN "EcommerceOrderLine" line
          ON line."orderId" = kept."orderId"
          AND kept."idempotencyKey" = 'partial-sale:' || line."id"
        INNER JOIN "WarehouseVariant" variant ON variant."id" = line."warehouseVariantId"
        INNER JOIN "EcommerceOrder" orders ON orders."id" = kept."orderId"
        INNER JOIN "EcommerceConnection" connection ON connection."id" = orders."connectionId"
        WHERE kept."type" = 'PARTIAL_SALE'
          AND connection."storeId" = ${store.id}
          AND variant."productId" IN (${Prisma.join(productIds)})
          AND NOT (${DELIVERED})
          ${from} ${to}
      ) sold
      GROUP BY sold."key", sold."currency", sold."day"
    `);
    return this.sumConverted(store, rows);
  }

  private async sumConverted(
    store: { baseCurrency: string },
    rows: AmountRow[],
  ): Promise<Map<string, Prisma.Decimal | null>> {
    const convert = this.converter();
    const totals = new Map<string, Prisma.Decimal | null>();
    for (const row of rows) {
      const amount = new Prisma.Decimal(row.amount);
      if (amount.isZero()) {
        if (!totals.has(row.key)) totals.set(row.key, new Prisma.Decimal(0));
        continue; // a zero needs no exchange rate
      }
      const converted = await convert.convert(
        amount,
        row.currency,
        store.baseCurrency,
        row.day,
      );
      const current = amountOrZero(totals, row.key);
      totals.set(
        row.key,
        current === null || converted === null ? null : current.plus(converted),
      );
    }
    return totals;
  }
}

/** Missing = nothing in range (0); null = present but unconverted. */
function amountOrZero(
  map: Map<string, Prisma.Decimal | null>,
  key: string,
): Prisma.Decimal | null {
  const value = map.get(key);
  return value === undefined ? new Prisma.Decimal(0) : value;
}

function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}
