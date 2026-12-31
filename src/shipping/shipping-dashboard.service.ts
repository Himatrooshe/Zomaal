import { Injectable } from '@nestjs/common';
import { Prisma, ShippingShipmentStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { ShippingHomeQueryDto } from './dto/shipping-home.dto';
import type { ShippingCompanyCode } from './dto/shipping-integration.dto';

type CostGroup = {
  normalizedStatus: ShippingShipmentStatus;
  _count: { _all: number; fee: number };
  _sum: { fee: Prisma.Decimal | null };
};

type CourierDelegate = {
  groupBy(args: unknown): Promise<unknown>;
  findFirst(args: unknown): Promise<unknown>;
};

const PICKUP_STATUSES = [
  ShippingShipmentStatus.PICKUP_PENDING,
  ShippingShipmentStatus.PICKED_UP,
] as const;

@Injectable()
export class ShippingDashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getHome(storeId: string, query: ShippingHomeQueryDto) {
    const days = query.days ?? 1;
    const now = new Date();
    const from = startOfUtcDay(
      new Date(now.getTime() - (days - 1) * 86_400_000),
    );
    const dateWhere = {
      OR: [
        { providerCreatedAt: { gte: from, lte: now } },
        {
          providerCreatedAt: null,
          createdAt: { gte: from, lte: now },
        },
      ],
    };

    const results = await Promise.all(
      this.couriers().map(async ([provider, delegate]) => {
        const where = { storeId, ...dateWhere };
        const [groups, latest] = await Promise.all([
          delegate.groupBy({
            by: ['normalizedStatus'],
            where,
            _count: { _all: true, fee: true },
            _sum: { fee: true },
          }) as Promise<CostGroup[]>,
          delegate.findFirst({
            where,
            orderBy: { updatedAt: 'desc' },
            select: { updatedAt: true },
          }) as Promise<{ updatedAt: Date } | null>,
        ]);
        return { provider, groups, updatedAt: latest?.updatedAt ?? null };
      }),
    );
    const groups = results.flatMap((result) => result.groups);
    const total = costMetric(groups);
    const latest = latestDate(...results.map((result) => result.updatedAt));

    return {
      period: {
        days,
        from: from.toISOString(),
        to: now.toISOString(),
        timezone: 'UTC' as const,
      },
      currency: 'MAD' as const,
      totalShippingCost: total.cost,
      averageShippingCostPerPricedShipment: total.pricedShipments
        ? money(new Prisma.Decimal(total.cost).dividedBy(total.pricedShipments))
        : null,
      totalShipments: total.shipments,
      pricedShipments: total.pricedShipments,
      costCoveragePercentage: percentage(
        total.pricedShipments,
        total.shipments,
      ),
      delivery: costMetric(groups, [ShippingShipmentStatus.DELIVERED]),
      cancelled: costMetric(groups, [ShippingShipmentStatus.CANCELLED]),
      refused: costMetric(groups, [ShippingShipmentStatus.REFUSED]),
      pickup: costMetric(groups, [...PICKUP_STATUSES]),
      providers: results.map((result) => ({
        provider: result.provider,
        ...costMetric(result.groups),
      })),
      dataUpdatedAt: latest?.toISOString() ?? null,
    };
  }

  private couriers(): Array<[ShippingCompanyCode, CourierDelegate]> {
    return [
      ['sendit', this.prisma.senditShipment],
      ['quicklivraison', this.prisma.quickLivraisonShipment],
      ['forcelog', this.prisma.forceLogShipment],
      ['ozoneexpress', this.prisma.ozoneExpressShipment],
      ['ameex', this.prisma.ameexShipment],
      ['olivraison', this.prisma.olivraisonShipment],
      ['cathedis', this.prisma.cathedisShipment],
      ['digylog', this.prisma.digylogShipment],
    ];
  }
}

function costMetric(groups: CostGroup[], statuses?: ShippingShipmentStatus[]) {
  const selected = statuses
    ? groups.filter((group) => statuses.includes(group.normalizedStatus))
    : groups;
  const cost = selected.reduce(
    (total, group) => total.plus(group._sum.fee ?? 0),
    new Prisma.Decimal(0),
  );
  return {
    cost: money(cost),
    shipments: selected.reduce((total, group) => total + group._count._all, 0),
    pricedShipments: selected.reduce(
      (total, group) => total + group._count.fee,
      0,
    ),
  };
}

function startOfUtcDay(value: Date) {
  return new Date(
    Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()),
  );
}

function latestDate(...values: Array<Date | null>) {
  return values.reduce<Date | null>(
    (latest, value) => (value && (!latest || value > latest) ? value : latest),
    null,
  );
}

function money(value: Prisma.Decimal) {
  return value.toDecimalPlaces(4).toFixed(4);
}

function percentage(numerator: number, denominator: number) {
  return denominator
    ? Math.round(((numerator / denominator) * 100 + Number.EPSILON) * 100) / 100
    : 0;
}
