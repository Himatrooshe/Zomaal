import { BadRequestException } from '@nestjs/common';
import { ShippingShipmentStatus } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { AmeexOverviewService } from './ameex-overview.service';
import {
  buildCourierOverview,
  courierRangeWhere,
  percentage,
  resolveCourierRange,
} from './courier-range';
import { ForceLogOverviewService } from './forcelog-overview.service';
import { OzoneExpressOverviewService } from './ozoneexpress-overview.service';
import { QuickLivraisonOverviewService } from './quicklivraison-overview.service';
import { SenditOverviewService } from './sendit-overview.service';

const S = ShippingShipmentStatus;
const status = (normalizedStatus: ShippingShipmentStatus, count: number) => ({
  normalizedStatus,
  _count: { _all: count },
});
const city = (
  name: string | null,
  normalizedStatus: ShippingShipmentStatus,
  count: number,
) => ({ city: name, normalizedStatus, _count: { _all: count } });

function delegate() {
  return { groupBy: jest.fn(), findFirst: jest.fn() };
}

describe('resolveCourierRange', () => {
  it('treats omitted bounds as all time', () => {
    expect(resolveCourierRange({})).toEqual({
      from: null,
      to: null,
      timezone: 'UTC',
      start: null,
      end: null,
    });
  });

  it('turns calendar days into an inclusive start and exclusive end in the timezone', () => {
    // Asia/Dubai is a fixed UTC+4 offset.
    const range = resolveCourierRange({
      from: '2026-12-01',
      to: '2026-12-31',
      timezone: 'Asia/Dubai',
    });
    expect(range.start?.toISOString()).toBe('2026-11-30T20:00:00.000Z');
    expect(range.end?.toISOString()).toBe('2026-12-31T20:00:00.000Z');
  });

  it('supports an open start or an open end', () => {
    expect(resolveCourierRange({ to: '2026-12-10' }).start).toBeNull();
    expect(resolveCourierRange({ from: '2026-12-10' }).end).toBeNull();
  });

  it('keeps the deprecated days window, ending today in the timezone', () => {
    const range = resolveCourierRange(
      { days: 7, timezone: 'Asia/Dubai' },
      new Date('2026-12-10T21:00:00.000Z'), // already Dec 11 in Dubai
    );
    expect(range.from).toBe('2026-12-05');
    expect(range.to).toBe('2026-12-11');
  });

  it('prefers explicit dates over days', () => {
    const range = resolveCourierRange({ days: 30, from: '2026-12-01' });
    expect(range.from).toBe('2026-12-01');
    expect(range.to).toBeNull();
  });

  it.each([
    [{ from: '2026-02-30' }, 'from must be a real calendar date'],
    [{ to: '2026-13-01' }, 'to must be a real calendar date'],
    [{ from: '2026-1-01' }, 'from must be a real calendar date'],
    [{ from: '2026-12-10', to: '2026-12-01' }, 'from must be on or before to'],
    [{ timezone: 'Mars/Olympus' }, 'timezone must be a valid IANA timezone'],
  ])('rejects %j', (query, message) => {
    expect(() => resolveCourierRange(query)).toThrow(
      new BadRequestException(message),
    );
  });
});

describe('courierRangeWhere', () => {
  it('adds nothing without dates', () => {
    expect(courierRangeWhere({})).toEqual({});
  });

  it('uses the courier creation time, or the stored time when the courier gave none', () => {
    const where = courierRangeWhere({ from: '2026-12-01', to: '2026-12-01' });
    const bounds = {
      gte: new Date('2026-12-01T00:00:00.000Z'),
      lt: new Date('2026-12-02T00:00:00.000Z'),
    };
    expect(where).toEqual({
      AND: [
        {
          OR: [
            { providerCreatedAt: bounds },
            { providerCreatedAt: null, createdAt: bounds },
          ],
        },
      ],
    });
  });
});

describe('percentage', () => {
  it('rounds to two decimals and is zero-safe', () => {
    expect(percentage(1, 3)).toBe(33.33);
    expect(percentage(0, 0)).toBe(0);
  });
});

describe('buildCourierOverview', () => {
  it('computes the three cards from finished shipments in the range', async () => {
    const shipments = delegate();
    shipments.groupBy
      .mockResolvedValueOnce([
        status(S.DELIVERED, 80),
        status(S.CANCELLED, 5),
        status(S.REFUSED, 5),
        status(S.RETURNED_TO_SELLER, 10),
        status(S.IN_TRANSIT, 20),
      ])
      .mockResolvedValueOnce([
        city('Casablanca', S.DELIVERED, 40),
        city('Casablanca', S.IN_TRANSIT, 10),
        city('Rabat', S.DELIVERED, 20),
        city('Rabat', S.CANCELLED, 5),
        city('  ', S.DELIVERED, 3),
      ]);
    shipments.findFirst.mockResolvedValue({
      updatedAt: new Date('2026-12-09T11:30:00Z'),
    });

    const result = await buildCourierOverview(shipments, 'store-1', {
      from: '2026-12-01',
      to: '2026-12-09',
      timezone: 'Asia/Dubai',
    });

    expect(result.period).toEqual({
      from: '2026-12-01',
      to: '2026-12-09',
      timezone: 'Asia/Dubai',
    });
    // 100 finished (80 delivered, 5 cancelled, 5 refused, 10 returned).
    expect(result.metrics).toEqual({
      totalShipments: 120,
      activeShipments: 20,
      deliveredShipments: 80,
      returnedShipments: 15,
      resolvedShipments: 100,
      deliveredRate: 80,
      returnRate: 15,
    });
    expect(result.statusBreakdown).toContainEqual({
      status: S.IN_TRANSIT,
      count: 20,
    });
    expect(result.statusBreakdown).toContainEqual({
      status: S.PENDING,
      count: 0,
    });
    expect(result.topCities).toEqual([
      { city: 'Casablanca', shipments: 50, delivered: 40, deliveryRate: 80 },
      { city: 'Rabat', shipments: 25, delivered: 20, deliveryRate: 80 },
    ]);
    expect(result.dataUpdatedAt).toBe('2026-12-09T11:30:00.000Z');
    expect(result).not.toHaveProperty('performance');
    expect(result.metrics).not.toHaveProperty('averageDeliveryDays');

    const [statusArgs] = shipments.groupBy.mock.calls[0] as [
      { where: Record<string, unknown> },
    ];
    expect(statusArgs.where.storeId).toBe('store-1');
    expect(statusArgs.where).toHaveProperty('OR');
    // Freshness is for the whole account, not the range.
    expect(shipments.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { storeId: 'store-1' } }),
    );
  });

  it('returns zero-safe metrics for an empty store and does not filter all-time', async () => {
    const shipments = delegate();
    shipments.groupBy.mockResolvedValue([]);
    shipments.findFirst.mockResolvedValue(null);

    const result = await buildCourierOverview(shipments, 'store-1', {});

    expect(result.metrics).toEqual({
      totalShipments: 0,
      activeShipments: 0,
      deliveredShipments: 0,
      returnedShipments: 0,
      resolvedShipments: 0,
      deliveredRate: 0,
      returnRate: 0,
    });
    expect(result.topCities).toEqual([]);
    expect(result.dataUpdatedAt).toBeNull();
    expect(shipments.groupBy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ where: { storeId: 'store-1' } }),
    );
  });

  it('keeps only the five busiest cities', async () => {
    const shipments = delegate();
    shipments.groupBy
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(
        ['A', 'B', 'C', 'D', 'E', 'F'].map((name, index) =>
          city(name, S.DELIVERED, index + 1),
        ),
      );
    shipments.findFirst.mockResolvedValue(null);

    const result = await buildCourierOverview(shipments, 'store-1', {});

    expect(result.topCities.map((item) => item.city)).toEqual([
      'F',
      'E',
      'D',
      'C',
      'B',
    ]);
  });
});

describe('courier overview services', () => {
  it.each([
    ['senditShipment', SenditOverviewService],
    ['quickLivraisonShipment', QuickLivraisonOverviewService],
    ['forceLogShipment', ForceLogOverviewService],
    ['ozoneExpressShipment', OzoneExpressOverviewService],
    ['ameexShipment', AmeexOverviewService],
  ] as const)(
    '%s reads its own shipments for the store',
    async (model, Service) => {
      const shipments = delegate();
      shipments.groupBy.mockResolvedValue([status(S.DELIVERED, 2)]);
      shipments.findFirst.mockResolvedValue(null);
      const service = new Service({
        [model]: shipments,
      } as unknown as PrismaService);

      const result = await service.getOverview('store-1', {});

      expect(result.metrics.deliveredShipments).toBe(2);
      expect(shipments.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({ where: { storeId: 'store-1' } }),
      );
    },
  );
});
