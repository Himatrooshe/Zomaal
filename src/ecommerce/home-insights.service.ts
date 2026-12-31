import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StoreAccessService } from '../access/store-access.service';
import { dateInZone } from '../common/calendar-date.util';
import { CurrencyService } from '../currency/currency.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  AdPlatformInsightDto,
  HomeInsightsResponseDto,
  InsightMetricDto,
  InsightUnconvertedDto,
} from './dto/home-insights.dto';
import { RevenueRangeQueryDto } from './dto/revenue-query.dto';
import {
  addUtcDays,
  buildDateFilter,
  EcommerceService,
  toCourierBillingDto,
  validateRange,
} from './ecommerce.service';
import {
  courierParcelCte,
  type CourierBillingSummary,
} from './courier-billing.util';
import {
  compare,
  type InsightRange,
  PACKAGING_COST,
  previousPeriod,
  SIGNED_SHIPPING_COST,
} from './home-insights.util';
import {
  CONFIRMATION_BUCKET_SQL,
  type ConfirmationBucket,
} from './order-confirmation.util';

const ZERO = new Prisma.Decimal(0);
const AD_PLATFORMS = ['META', 'TIKTOK', 'GOOGLE', 'SNAPCHAT'] as const;
const CONFIRMATION_BUCKETS: ConfirmationBucket[] = [
  'aiConfirmed',
  'manualConfirmed',
  'pending',
  'cancelled',
  'failed',
];

interface Figure {
  amount: Prisma.Decimal;
  count: number;
}

interface Snapshot {
  totalIncome: Figure;
  revenue: Figure;
  profit: Prisma.Decimal;
  billing: CourierBillingSummary;
  ordersPlaced: Figure;
  confirmation: Record<ConfirmationBucket, Figure>;
  status: Record<'delivered' | 'inDelivery' | 'refused' | 'cancelled', Figure>;
  shippingCost: Record<'delivery' | 'refused' | 'cancelled', Figure>;
  shippingParcels: number;
  packaging: { amount: Prisma.Decimal; pieces: number };
  shippingUnconverted: Map<string, Prisma.Decimal>;
  ads: {
    spend: Prisma.Decimal;
    results: number;
    costPerResult: Prisma.Decimal | null;
    platforms: Map<string, { spend: Prisma.Decimal; results: number }>;
    unconverted: { currency: string; amount: Prisma.Decimal }[];
    dataUpdatedAt: Date | null;
  };
  expenses: {
    total: Prisma.Decimal;
    operational: Prisma.Decimal;
    purchases: Prisma.Decimal;
    advertising: Prisma.Decimal;
    shipping: Prisma.Decimal;
    refunds: Figure;
  };
  returns: Record<'received' | 'pending' | 'damaged' | 'missing', Figure>;
}

/**
 * Figures for every Home tab (Overview, Confirmation, Shipping, Advertising,
 * Expenses, Returns) with the change from the previous period of the same
 * length. Reuses the revenue, order-status, returns and profit logic of the
 * other Home endpoints so the screens never disagree.
 */
@Injectable()
export class HomeInsightsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storeAccess: StoreAccessService,
    private readonly ecommerce: EcommerceService,
    private readonly currency: CurrencyService,
  ) {}

  async get(
    userId: string,
    query: RevenueRangeQueryDto,
  ): Promise<HomeInsightsResponseDto> {
    const store = await this.storeAccess.requireStore(userId);
    const range = validateRange(query);
    const previous = previousPeriod(range);
    const [current, before] = await Promise.all([
      this.snapshot(userId, store, range),
      previous
        ? this.snapshot(userId, store, {
            ...previous,
            timezone: range.timezone,
          })
        : Promise.resolve(null),
    ]);

    const metric = (
      pick: (s: Snapshot) => Figure,
      goodWhenUp: boolean,
      withCount = true,
    ): InsightMetricDto => {
      const now = pick(current);
      return {
        amount: now.amount.toFixed(2),
        count: withCount ? now.count : null,
        available: true,
        change: before
          ? compare(now.amount, pick(before).amount, goodWhenUp)
          : null,
      };
    };
    const amountOnly = (
      pick: (s: Snapshot) => Prisma.Decimal | null,
      goodWhenUp: boolean,
    ): InsightMetricDto => {
      const now = pick(current);
      return {
        amount: now?.toFixed(2) ?? null,
        count: null,
        available: true,
        change: before ? compare(now, pick(before), goodWhenUp) : null,
      };
    };
    const unavailable: InsightMetricDto = {
      amount: null,
      count: null,
      available: false,
      change: null,
    };

    const shippingTotal = (s: Snapshot): Figure => ({
      amount: s.shippingCost.delivery.amount
        .plus(s.shippingCost.refused.amount)
        .plus(s.shippingCost.cancelled.amount),
      count: s.shippingParcels,
    });
    const avgShipping = (s: Snapshot) => {
      const total = shippingTotal(s);
      return total.count > 0 ? total.amount.dividedBy(total.count) : null;
    };
    const avgExpense = (s: Snapshot) =>
      s.ordersPlaced.count > 0
        ? s.expenses.total.dividedBy(s.ordersPlaced.count)
        : null;

    return {
      currency: store.baseCurrency,
      period: range,
      comparisonPeriod: previous,
      overview: {
        totalIncome: metric((s) => s.totalIncome, true),
        revenue: metric((s) => s.revenue, true),
        profit: amountOnly((s) => s.profit, true),
        billing: metric(
          (s) => ({
            amount: s.billing.netPayable,
            count: s.billing.deliveredParcels,
          }),
          true,
        ),
        billingCollected: metric(
          (s) => ({
            amount: s.billing.collected,
            count: s.billing.deliveredParcels,
          }),
          true,
        ),
        billingFees: metric(
          (s) => ({
            amount: s.billing.deliveryFees.plus(s.billing.returnFees),
            count: s.billing.deliveredParcels + s.billing.returnedParcels,
          }),
          false,
        ),
        billingPaidOut: metric(
          (s) => ({
            amount: s.billing.paidOut,
            count: s.billing.paidOutParcels,
          }),
          true,
        ),
        billingOutstanding: amountOnly((s) => s.billing.outstanding, false),
        billingStatement: toCourierBillingDto(current.billing),
      },
      confirmation: {
        total: metric((s) => s.ordersPlaced, true),
        aiConfirmed: metric((s) => s.confirmation.aiConfirmed, true),
        manualConfirmed: metric((s) => s.confirmation.manualConfirmed, true),
        pending: metric((s) => s.confirmation.pending, false),
        cancelled: metric((s) => s.confirmation.cancelled, false),
        failed: metric((s) => s.confirmation.failed, false),
      },
      shipping: {
        totalCost: metric(shippingTotal, false),
        avgCostPerOrder: amountOnly(avgShipping, false),
        delivered: metric((s) => s.status.delivered, true),
        inDelivery: metric((s) => s.status.inDelivery, true),
        refused: metric((s) => s.status.refused, false),
        cancelled: metric((s) => s.status.cancelled, false),
        deliveryCost: metric((s) => s.shippingCost.delivery, false),
        refusedCost: metric((s) => s.shippingCost.refused, false),
        cancelledCost: metric((s) => s.shippingCost.cancelled, false),
        packagingCost: metric(
          (s) => ({ amount: s.packaging.amount, count: s.packaging.pieces }),
          false,
        ),
        pickupCost: unavailable,
        otherFees: unavailable,
        unconverted: toUnconvertedDto(current.shippingUnconverted),
      },
      advertising: {
        spend: metric(
          (s) => ({ amount: s.ads.spend, count: s.ads.results }),
          false,
        ),
        costPerResult: amountOnly((s) => s.ads.costPerResult, false),
        platforms: AD_PLATFORMS.map((platform): AdPlatformInsightDto => {
          const pick = (s: Snapshot) =>
            s.ads.platforms.get(platform) ?? { spend: ZERO, results: 0 };
          const now = pick(current);
          return {
            platform,
            amount: now.spend.toFixed(2),
            count: now.results,
            available: true,
            costPerResult:
              now.results > 0
                ? now.spend.dividedBy(now.results).toFixed(2)
                : null,
            change: before
              ? compare(now.spend, pick(before).spend, false)
              : null,
          };
        }),
        unconverted: current.ads.unconverted.map((row) => ({
          currency: row.currency,
          amount: new Prisma.Decimal(row.amount).toFixed(2),
        })),
        dataUpdatedAt: current.ads.dataUpdatedAt?.toISOString() ?? null,
      },
      expenses: {
        total: amountOnly((s) => s.expenses.total, false),
        avgCostPerOrder: amountOnly(avgExpense, false),
        operational: amountOnly((s) => s.expenses.operational, false),
        purchases: amountOnly((s) => s.expenses.purchases, false),
        advertising: amountOnly((s) => s.expenses.advertising, false),
        shipping: amountOnly((s) => s.expenses.shipping, false),
        packaging: metric(
          (s) => ({ amount: s.packaging.amount, count: s.packaging.pieces }),
          false,
        ),
        refunds: metric((s) => s.expenses.refunds, false),
      },
      returns: {
        received: metric((s) => s.returns.received, true),
        pending: metric((s) => s.returns.pending, false),
        damaged: metric((s) => s.returns.damaged, false),
        missing: metric((s) => s.returns.missing, false),
      },
    };
  }

  private async snapshot(
    userId: string,
    store: { id: string; baseCurrency: string },
    range: InsightRange,
  ): Promise<Snapshot> {
    const query = {
      from: range.from ?? undefined,
      to: range.to ?? undefined,
      timezone: range.timezone,
    } as RevenueRangeQueryDto;
    const [
      revenue,
      statuses,
      returns,
      financials,
      orders,
      costs,
      billing,
      pieces,
    ] = await Promise.all([
      this.ecommerce.getRevenueSummary(userId, query),
      this.ecommerce.getOrderStatusSummary(userId, query),
      this.ecommerce.getReturnsSummary(userId, query),
      this.ecommerce.getHomeFinancials(store, range),
      this.orderFigures(store, range),
      this.courierCostFigures(store, range),
      this.ecommerce.getCourierBilling(store, range),
      this.packagingPieces(store.id, range),
    ]);

    const base = revenue.totalsByCurrency.find(
      (row) => row.currency === store.baseCurrency,
    );
    const figure = (bucket: {
      orders?: number;
      items?: number;
      value: string;
    }) => ({
      amount: new Prisma.Decimal(bucket.value),
      count: bucket.orders ?? bucket.items ?? 0,
    });

    return {
      totalIncome: {
        amount: new Prisma.Decimal(base?.totalCollected ?? 0),
        count: base?.orderCount ?? 0,
      },
      revenue: {
        amount: new Prisma.Decimal(base?.netSales ?? 0),
        count: base?.orderCount ?? 0,
      },
      profit: financials.netProfit,
      billing,
      ordersPlaced: orders.placed,
      confirmation: orders.confirmation,
      status: {
        delivered: figure(statuses.delivered),
        inDelivery: figure(statuses.inDelivery),
        refused: figure(statuses.refused),
        cancelled: figure(statuses.cancelled),
      },
      shippingCost: costs.byKind,
      shippingParcels: costs.parcels,
      shippingUnconverted: costs.unconverted,
      packaging: { amount: costs.packaging, pieces },
      ads: {
        spend: financials.adSpend.spend,
        results: financials.adSpend.results,
        costPerResult: financials.adSpend.costPerResult,
        platforms: new Map(
          financials.adSpend.byPlatform.map((row) => [
            row.platform,
            { spend: row.spend, results: row.results },
          ]),
        ),
        unconverted: financials.adSpend.unconverted,
        dataUpdatedAt: financials.adSpend.dataUpdatedAt,
      },
      expenses: {
        total: financials.expensesTotal,
        operational: financials.operatingExpenses,
        purchases: financials.recordedPurchases,
        advertising: financials.recordedAds.plus(financials.adSpend.spend),
        shipping: financials.recordedShipping.plus(
          financials.courierCosts.total,
        ),
        refunds: orders.refunds,
      },
      returns: {
        received: figure(returns.received),
        pending: figure(returns.pending),
        damaged: figure(returns.damaged),
        missing: figure(returns.missing),
      },
    };
  }

  /** Orders placed in the period by confirmation bucket, plus refunds. */
  private async orderFigures(
    store: { id: string; baseCurrency: string },
    range: InsightRange,
  ) {
    const rows = await this.prisma.$queryRaw<
      {
        bucket: ConfirmationBucket;
        currency: string;
        orders: number;
        netSales: Prisma.Decimal;
        refunds: Prisma.Decimal;
        refundedOrders: number;
      }[]
    >(Prisma.sql`
      SELECT
        ${CONFIRMATION_BUCKET_SQL} AS "bucket",
        orders."currency",
        COUNT(*)::int AS "orders",
        COALESCE(SUM(orders."netSales"), 0) AS "netSales",
        COALESCE(SUM(orders."refunds"), 0) AS "refunds",
        COUNT(*) FILTER (WHERE orders."refunds" > 0)::int AS "refundedOrders"
      FROM "EcommerceOrder" orders
      INNER JOIN "EcommerceConnection" connection
        ON connection."id" = orders."connectionId"
      LEFT JOIN "EcommerceOrderDispatch" dispatch
        ON dispatch."orderId" = orders."id"
      WHERE connection."storeId" = ${store.id}
        ${buildDateFilter(range)}
      GROUP BY 1, 2
    `);

    const confirmation = Object.fromEntries(
      CONFIRMATION_BUCKETS.map((bucket) => [
        bucket,
        { amount: ZERO, count: 0 },
      ]),
    ) as Record<ConfirmationBucket, Figure>;
    const placed: Figure = { amount: ZERO, count: 0 };
    const refunds: Figure = { amount: ZERO, count: 0 };
    for (const row of rows) {
      const orders = Number(row.orders);
      const sales = await this.toBase(row.netSales, row.currency, store);
      const refunded = await this.toBase(row.refunds, row.currency, store);
      const target = confirmation[row.bucket];
      target.count += orders;
      placed.count += orders;
      refunds.count += Number(row.refundedOrders);
      if (sales) {
        target.amount = target.amount.plus(sales);
        placed.amount = placed.amount.plus(sales);
      }
      if (refunded) refunds.amount = refunds.amount.plus(refunded);
    }
    return { confirmation, placed, refunds };
  }

  /**
   * Courier fees from the order financial ledger, split by outcome. Uses the
   * same events and dates as the courier costs in Expenses, so totalCost
   * matches the shipping part of expenses.
   */
  private async courierCostFigures(
    store: { id: string; baseCurrency: string },
    range: InsightRange,
  ) {
    const rows = await this.prisma.$queryRaw<
      {
        kind: 'delivery' | 'refused' | 'cancelled' | 'packaging';
        currency: string;
        amount: Prisma.Decimal;
        parcels: number;
      }[]
    >(Prisma.sql`
      ${courierParcelCte({ storeId: store.id })},
      per_order AS (
        SELECT
          e."orderId",
          e.currency,
          CASE
            WHEN e.type = 'SHIPPING_LOSS' AND cp."normalizedStatus" = 'REFUSED' THEN 'refused'
            WHEN e.type = 'SHIPPING_LOSS' THEN 'cancelled'
            ELSE 'delivery'
          END AS kind,
          SUM(${SIGNED_SHIPPING_COST}) AS shipping,
          SUM(${PACKAGING_COST}) AS packaging
        FROM "EcommerceOrderFinancialEvent" e
        JOIN "EcommerceOrder" o ON o.id = e."orderId"
        JOIN "EcommerceConnection" c ON c.id = o."connectionId"
        LEFT JOIN courier_parcel cp ON cp."orderId" = e."orderId"
        WHERE c."storeId" = ${store.id}
          AND e.type IN ('REVENUE_RECOGNIZED', 'REVENUE_REINSTATED', 'REVENUE_REVERSED', 'SHIPPING_LOSS')
          ${eventDateFilter(range)}
        GROUP BY 1, 2, 3
      )
      SELECT kind, currency, COALESCE(SUM(shipping), 0) AS amount,
        COUNT(*) FILTER (WHERE shipping > 0)::int AS parcels
      FROM per_order GROUP BY 1, 2
      UNION ALL
      SELECT 'packaging', currency, COALESCE(SUM(packaging), 0),
        COUNT(*) FILTER (WHERE packaging > 0)::int
      FROM per_order GROUP BY 2
    `);

    const byKind = {
      delivery: { amount: ZERO, count: 0 },
      refused: { amount: ZERO, count: 0 },
      cancelled: { amount: ZERO, count: 0 },
    };
    let packaging = ZERO;
    let parcels = 0;
    const unconverted = new Map<string, Prisma.Decimal>();
    for (const row of rows) {
      const amount = new Prisma.Decimal(row.amount);
      if (amount.isZero() && Number(row.parcels) === 0) continue;
      const converted = await this.toBase(amount, row.currency, store);
      if (row.kind === 'packaging') {
        if (converted) packaging = packaging.plus(converted);
        continue;
      }
      byKind[row.kind].count += Number(row.parcels);
      parcels += Number(row.parcels);
      if (converted) {
        byKind[row.kind].amount = byKind[row.kind].amount.plus(converted);
      } else {
        unconverted.set(
          row.currency,
          (unconverted.get(row.currency) ?? ZERO).plus(amount),
        );
      }
    }
    return { byKind, parcels, packaging, unconverted };
  }

  /** Packaging pieces consumed by delivered orders in the period. */
  private async packagingPieces(
    storeId: string,
    range: InsightRange,
  ): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ pieces: number }[]>(Prisma.sql`
      SELECT COALESCE(-SUM(m."quantityDelta"), 0)::int AS pieces
      FROM "InventoryMovement" m
      INNER JOIN "InventoryItem" item ON item."id" = m."inventoryItemId"
      WHERE item."storeId" = ${storeId}
        AND m."type" = 'PACKAGING_CONSUMED'::"InventoryMovementType"
        ${movementDateFilter(range)}
    `);
    return Number(rows[0]?.pieces ?? 0);
  }

  private async toBase(
    amount: Prisma.Decimal | string | number,
    currency: string,
    store: { baseCurrency: string },
  ): Promise<Prisma.Decimal | null> {
    return this.currency.convertOrNull(amount, currency, store.baseCurrency);
  }
}

function rangeBounds(range: InsightRange): { from?: Date; to?: Date } {
  return {
    from: range.from ? dateInZone(range.from, range.timezone) : undefined,
    to: range.to
      ? dateInZone(addUtcDays(range.to, 1), range.timezone)
      : undefined,
  };
}

function eventDateFilter(range: InsightRange): Prisma.Sql {
  const { from, to } = rangeBounds(range);
  return Prisma.sql`
    ${from ? Prisma.sql`AND e."createdAt" >= ${from}` : Prisma.empty}
    ${to ? Prisma.sql`AND e."createdAt" < ${to}` : Prisma.empty}
  `;
}

function movementDateFilter(range: InsightRange): Prisma.Sql {
  const { from, to } = rangeBounds(range);
  return Prisma.sql`
    ${from ? Prisma.sql`AND m."createdAt" >= ${from}` : Prisma.empty}
    ${to ? Prisma.sql`AND m."createdAt" < ${to}` : Prisma.empty}
  `;
}

function toUnconvertedDto(
  map: Map<string, Prisma.Decimal>,
): InsightUnconvertedDto[] {
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amount]) => ({ currency, amount: amount.toFixed(2) }));
}
