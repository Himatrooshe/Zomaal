import { BadRequestException } from '@nestjs/common';
import { ShippingShipmentStatus } from '@prisma/client';
import { calendarDay, dateInZone } from '../common/calendar-date.util';
import type {
  CourierDateRangeQueryDto,
  CourierOverviewQueryDto,
  CourierOverviewResponseDto,
} from './dto/courier-range.dto';

export const COURIER_RETURN_STATUSES: ShippingShipmentStatus[] = [
  ShippingShipmentStatus.REFUSED,
  ShippingShipmentStatus.RETURN_PENDING,
  ShippingShipmentStatus.RETURN_IN_TRANSIT,
  ShippingShipmentStatus.RETURNED_TO_WAREHOUSE,
  ShippingShipmentStatus.RETURN_INSPECTION,
  ShippingShipmentStatus.RETURNED_TO_STOCK,
  ShippingShipmentStatus.RETURNED_TO_SELLER,
];

export const COURIER_RESOLVED_STATUSES: ShippingShipmentStatus[] = [
  ShippingShipmentStatus.DELIVERED,
  ShippingShipmentStatus.CANCELLED,
  ...COURIER_RETURN_STATUSES,
];

export type CourierRange = {
  from: string | null;
  to: string | null;
  timezone: string;
  /** Inclusive lower instant. */
  start: Date | null;
  /** Exclusive upper instant. */
  end: Date | null;
};

function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function dayString(instant: Date, timezone: string): string {
  return calendarDay(instant, timezone).toISOString().slice(0, 10);
}

function isRealDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

export function resolveCourierRange(
  query: CourierDateRangeQueryDto &
    Partial<Pick<CourierOverviewQueryDto, 'days'>>,
  now = new Date(),
): CourierRange {
  const timezone = query.timezone?.trim() || 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format();
  } catch {
    throw new BadRequestException('timezone must be a valid IANA timezone');
  }
  let from = query.from ?? null;
  let to = query.to ?? null;
  if (!from && !to && query.days) {
    to = dayString(now, timezone);
    const start = new Date(`${to}T00:00:00.000Z`);
    start.setUTCDate(start.getUTCDate() - (query.days - 1));
    from = start.toISOString().slice(0, 10);
  }
  for (const [name, value] of [
    ['from', from],
    ['to', to],
  ] as const) {
    if (value && !isRealDay(value)) {
      throw new BadRequestException(`${name} must be a real calendar date`);
    }
  }
  if (from && to && from > to) {
    throw new BadRequestException('from must be on or before to');
  }
  return {
    from,
    to,
    timezone,
    start: from ? dateInZone(from, timezone) : null,
    end: to ? dateInZone(nextDay(to), timezone) : null,
  };
}

/**
 * Prisma filter for "created in the range": the courier's own creation time,
 * or when Zomaal first stored the shipment if the courier gave none.
 */
export function courierCreatedWhere(range: CourierRange) {
  if (!range.start && !range.end) return {};
  const bounds = {
    ...(range.start ? { gte: range.start } : {}),
    ...(range.end ? { lt: range.end } : {}),
  };
  return {
    OR: [
      { providerCreatedAt: bounds },
      { providerCreatedAt: null, createdAt: bounds },
    ],
  };
}

type StatusGroup = {
  normalizedStatus: ShippingShipmentStatus;
  _count: { _all: number };
};
type CityGroup = StatusGroup & { city: string | null };

/** The minimal Prisma delegate surface the overview needs. */
export type CourierShipmentDelegate = {
  groupBy(args: unknown): Promise<unknown>;
  findFirst(args: unknown): Promise<unknown>;
};

export async function buildCourierOverview(
  delegate: CourierShipmentDelegate,
  storeId: string,
  query: CourierOverviewQueryDto,
): Promise<CourierOverviewResponseDto> {
  const range = resolveCourierRange(query);
  const where = { storeId, ...courierCreatedWhere(range) };
  const [statusGroups, cityGroups, latest] = await Promise.all([
    delegate.groupBy({
      by: ['normalizedStatus'],
      where,
      _count: { _all: true },
    }) as Promise<StatusGroup[]>,
    delegate.groupBy({
      by: ['city', 'normalizedStatus'],
      where: { ...where, city: { not: null } },
      _count: { _all: true },
    }) as Promise<CityGroup[]>,
    delegate.findFirst({
      where: { storeId },
      orderBy: { updatedAt: 'desc' },
      select: { updatedAt: true },
    }) as Promise<{ updatedAt: Date } | null>,
  ]);

  const counts = new Map(
    statusGroups.map((group) => [group.normalizedStatus, group._count._all]),
  );
  const count = (statuses: ShippingShipmentStatus[]) =>
    statuses.reduce((total, status) => total + (counts.get(status) ?? 0), 0);
  const totalShipments = [...counts.values()].reduce((a, b) => a + b, 0);
  const deliveredShipments = count([ShippingShipmentStatus.DELIVERED]);
  const returnedShipments = count(COURIER_RETURN_STATUSES);
  const resolvedShipments = count(COURIER_RESOLVED_STATUSES);

  return {
    period: { from: range.from, to: range.to, timezone: range.timezone },
    metrics: {
      totalShipments,
      activeShipments: totalShipments - resolvedShipments,
      deliveredShipments,
      returnedShipments,
      resolvedShipments,
      deliveredRate: percentage(deliveredShipments, resolvedShipments),
      returnRate: percentage(returnedShipments, resolvedShipments),
    },
    statusBreakdown: Object.values(ShippingShipmentStatus).map((status) => ({
      status,
      count: counts.get(status) ?? 0,
    })),
    topCities: topCities(cityGroups),
    dataUpdatedAt: latest?.updatedAt.toISOString() ?? null,
  };
}

export function percentage(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 10_000) / 100 : 0;
}

function topCities(groups: CityGroup[]) {
  const cities = new Map<string, { shipments: number; delivered: number }>();
  for (const group of groups) {
    const city = group.city?.trim();
    if (!city) continue;
    const current = cities.get(city) ?? { shipments: 0, delivered: 0 };
    current.shipments += group._count._all;
    if (group.normalizedStatus === ShippingShipmentStatus.DELIVERED) {
      current.delivered += group._count._all;
    }
    cities.set(city, current);
  }
  return [...cities.entries()]
    .map(([city, metrics]) => ({
      city,
      shipments: metrics.shipments,
      delivered: metrics.delivered,
      deliveryRate: percentage(metrics.delivered, metrics.shipments),
    }))
    .sort(
      (left, right) =>
        right.shipments - left.shipments || left.city.localeCompare(right.city),
    )
    .slice(0, 5);
}

/** Date filter for shipment lists, combinable with a search `OR`. */
export function courierRangeWhere(query: CourierDateRangeQueryDto) {
  if (!query.from && !query.to) return {};
  return { AND: [courierCreatedWhere(resolveCourierRange(query))] };
}
