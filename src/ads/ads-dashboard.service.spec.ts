import { BadRequestException } from '@nestjs/common';
import { AdsPlatform, Prisma } from '@prisma/client';
import { AdsDashboardService, resolveRange } from './ads-dashboard.service';
import type { CampaignReturn } from './ads-roas.service';

const NOW = new Date('2026-12-10T22:30:00.000Z');

function snapshot(
  spend: string,
  clicks: number,
  impressions: number,
  currency = 'MAD',
  date = '2026-12-10',
) {
  return {
    spend: new Prisma.Decimal(spend),
    clicks,
    impressions,
    results: 0,
    reach: null,
    frequency: null,
    currency,
    date: new Date(`${date}T00:00:00.000Z`),
  };
}

function account(
  id: string,
  currency: string,
  campaigns: {
    name: string;
    status: string;
    product?: { id: string; name: string } | null;
    metrics?: ReturnType<typeof snapshot>[];
  }[],
  lastSyncedAt: Date | null = null,
  platform: AdsPlatform = AdsPlatform.META,
) {
  return {
    id,
    platform,
    displayName: `Account ${id}`,
    currency,
    lastSyncedAt,
    campaigns: campaigns.map((c, i) => ({
      id: `${id}-camp-${i}`,
      name: c.name,
      status: c.status,
      currency,
      budget: null,
      product: c.product ?? null,
      metrics: c.metrics ?? [snapshot('10', 2, 100, currency)],
    })),
  };
}

// USD -> MAD at 10; anything else has no rate.
const RATES: Record<string, number> = { MAD: 1, USD: 10 };

type FindManyArgs = {
  where: Record<string, unknown>;
  include: { campaigns: { include: { metrics: { where: unknown } } } };
};

function build(
  connections: ReturnType<typeof account>[],
  returns = new Map<string, CampaignReturn>(),
) {
  const prisma = {
    adsConnection: { findMany: jest.fn().mockResolvedValue(connections) },
  };
  const storeAccess = {
    requireStore: jest
      .fn()
      .mockResolvedValue({ id: 'store-1', baseCurrency: 'MAD' }),
  };
  const roas = { forCampaigns: jest.fn().mockResolvedValue(returns) };
  const currency = {
    convertOrNull: jest.fn(
      (amount: Prisma.Decimal, from: string, to: string) =>
        RATES[from] && to === 'MAD'
          ? new Prisma.Decimal(amount).times(RATES[from])
          : null,
    ),
  };
  const service = new AdsDashboardService(
    prisma as never,
    storeAccess as never,
    roas as never,
    currency as never,
  );
  const findManyArgs = () =>
    (prisma.adsConnection.findMany.mock.calls[0] as [FindManyArgs])[0];
  return { service, roas, findManyArgs };
}

describe('resolveRange', () => {
  it('uses explicit dates as calendar days in the timezone', () => {
    expect(
      resolveRange(
        { from: '2026-12-01', to: '2026-12-10', timezone: 'Asia/Dubai' },
        null,
        NOW,
      ),
    ).toEqual({ from: '2026-12-01', to: '2026-12-10', timezone: 'Asia/Dubai' });
  });

  it('ends a rolling window on today in the requested timezone', () => {
    // 22:30 UTC on Dec 10 is already Dec 11 in Dubai (UTC+4).
    expect(resolveRange({ timezone: 'Asia/Dubai' }, 7, NOW)).toEqual({
      from: '2026-12-05',
      to: '2026-12-11',
      timezone: 'Asia/Dubai',
    });
  });

  it('is all time (MAX) without dates or days', () => {
    expect(resolveRange({}, null, NOW)).toEqual({
      from: null,
      to: null,
      timezone: 'UTC',
    });
  });

  it.each([
    [{ from: '2026-12-10', to: '2026-12-01' }],
    [{ from: '2026-02-30' }],
    [{ timezone: 'Not/AZone' }],
  ])('rejects %j', (query) => {
    expect(() => resolveRange(query, null, NOW)).toThrow(BadRequestException);
  });
});

describe('AdsDashboardService.getCampaigns', () => {
  it('shows campaigns from every ad account of the platform with ROAS', async () => {
    const { service, roas, findManyArgs } = build(
      [
        account('a', 'MAD', [
          {
            name: 'Sales',
            status: 'ACTIVE',
            product: { id: 'p-1', name: 'Product one' },
          },
        ]),
        account(
          'b',
          'EUR',
          [{ name: 'Leads', status: 'PAUSED' }],
          new Date('2026-10-17T10:00:00Z'),
        ),
      ],
      new Map([
        [
          'a-camp-0',
          {
            spend: new Prisma.Decimal(10),
            revenue: new Prisma.Decimal(35),
            roas: new Prisma.Decimal(3.5),
          },
        ],
        ['b-camp-0', { spend: null, revenue: null, roas: null }],
      ]),
    );

    const res = await service.getCampaigns(
      'user-1',
      { platform: AdsPlatform.META, from: '2026-12-01', to: '2026-12-10' },
      NOW,
    );

    expect(res.available).toBe(true);
    expect(res.storeCurrency).toBe('MAD');
    expect(res.period).toEqual({
      days: null,
      from: '2026-12-01',
      to: '2026-12-10',
      timezone: 'UTC',
    });
    expect(
      res.campaigns.map((c) => [c.name, c.active, c.connectionId, c.currency]),
    ).toEqual([
      ['Sales', true, 'a', 'MAD'],
      ['Leads', false, 'b', 'EUR'],
    ]);
    expect(res.campaigns[0].linkedProduct).toEqual({
      id: 'p-1',
      name: 'Product one',
    });
    expect(res.campaigns[0].metrics).toMatchObject({
      spent: '10.0000',
      spentInStoreCurrency: '10.00',
      revenue: '35.00',
      roas: '3.50',
    });
    expect(res.campaigns[1].metrics.roas).toBeNull();
    expect(res.campaigns[1].accountName).toBe('Account b');
    expect(res.dataUpdatedAt).toBe('2026-10-17T10:00:00.000Z');
    expect(roas.forCampaigns).toHaveBeenCalledWith(
      { id: 'store-1', baseCurrency: 'MAD' },
      ['a-camp-0', 'b-camp-0'],
      { from: '2026-12-01', to: '2026-12-10', timezone: 'UTC' },
    );
    expect(findManyArgs().include.campaigns.include.metrics.where).toEqual({
      date: {
        gte: new Date('2026-12-01T00:00:00.000Z'),
        lte: new Date('2026-12-10T00:00:00.000Z'),
      },
    });
  });

  it('filters by ad account and status', async () => {
    const { service, findManyArgs } = build([
      account('a', 'MAD', [
        { name: 'On', status: 'ACTIVE' },
        { name: 'Off', status: 'PAUSED' },
      ]),
    ]);
    const res = await service.getCampaigns(
      'user-1',
      { platform: AdsPlatform.META, connectionId: 'a', status: 'inactive' },
      NOW,
    );
    expect(res.campaigns.map((c) => c.name)).toEqual(['Off']);
    expect(findManyArgs().where).toMatchObject({
      id: 'a',
      platform: AdsPlatform.META,
    });
  });

  it('reads all time when no date filter is given', async () => {
    const { service, findManyArgs } = build([account('a', 'MAD', [])]);
    const res = await service.getCampaigns(
      'user-1',
      { platform: AdsPlatform.META },
      NOW,
    );
    expect(res.period).toMatchObject({ from: null, to: null });
    expect(
      findManyArgs().include.campaigns.include.metrics.where,
    ).toBeUndefined();
  });

  it('rejects days combined with from/to', async () => {
    const { service } = build([]);
    await expect(
      service.getCampaigns(
        'user-1',
        { platform: AdsPlatform.META, days: 7, from: '2026-12-01' },
        NOW,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reports available=false with no active ad account', async () => {
    const { service } = build([]);
    const res = await service.getCampaigns(
      'user-1',
      { platform: AdsPlatform.SNAPCHAT, days: 1 },
      NOW,
    );
    expect(res).toMatchObject({
      available: false,
      campaigns: [],
      period: { days: 1, from: '2026-12-10', to: '2026-12-10' },
    });
  });

  it.each([
    ['ENABLE', true],
    ['CAMPAIGN_STATUS_ENABLE', true],
    ['ENABLED', true],
    ['ACTIVE', true],
    ['DISABLE', false],
    ['PAUSED', false],
  ])('treats %s as active=%s', async (status, active) => {
    const { service } = build([account('a', 'MAD', [{ name: 'X', status }])]);
    const res = await service.getCampaigns(
      'user-1',
      { platform: AdsPlatform.TIKTOK, days: 1 },
      NOW,
    );
    expect(res.campaigns[0].active).toBe(active);
  });
});

describe('AdsDashboardService.getStatistics', () => {
  it('converts spend to the store currency before adding platforms', async () => {
    const { service } = build([
      account('a', 'MAD', [
        { name: 'x', status: 'ACTIVE', metrics: [snapshot('10', 1, 100)] },
      ]),
      account(
        'b',
        'USD',
        [
          {
            name: 'y',
            status: 'ACTIVE',
            metrics: [snapshot('3', 1, 100, 'USD')],
          },
        ],
        null,
        AdsPlatform.TIKTOK,
      ),
    ]);
    const result = await service.getStatistics(
      'user-1',
      { period: 'week', metric: 'spent' },
      NOW,
    );
    const byPlatform = Object.fromEntries(
      result.byPlatform.map((p) => [p.platform, p.value]),
    );
    expect(byPlatform.META).toBe(10);
    expect(byPlatform.TIKTOK).toBe(30);
    expect(result.total).toBe(40);
    expect(result.currency).toBe('MAD');
    expect(result.unconverted).toEqual([]);
    expect(result.range).toEqual({
      from: '2026-12-04',
      to: '2026-12-10',
      timezone: 'UTC',
    });
  });

  it('lists spend without an exchange rate instead of adding it', async () => {
    const { service } = build([
      account('a', 'XYZ', [
        {
          name: 'x',
          status: 'ACTIVE',
          metrics: [snapshot('7', 1, 100, 'XYZ')],
        },
      ]),
    ]);
    const result = await service.getStatistics(
      'user-1',
      { metric: 'spent' },
      NOW,
    );
    expect(result.total).toBe(0);
    expect(result.unconverted).toEqual([{ currency: 'XYZ', amount: '7.00' }]);
  });

  it('computes ratio metrics from the combined totals', async () => {
    const { service } = build([
      account('a', 'MAD', [
        { name: 'x', status: 'ACTIVE', metrics: [snapshot('10', 1, 100)] },
      ]),
      account('b', 'MAD', [
        { name: 'y', status: 'ACTIVE', metrics: [snapshot('10', 9, 100)] },
      ]),
    ]);
    const result = await service.getStatistics(
      'user-1',
      { period: 'week', metric: 'ctr' },
      NOW,
    );
    const meta = result.byPlatform.find((p) => p.platform === 'META');
    expect(meta?.value).toBe(5); // 10 clicks / 200 impressions
  });

  it('reports blended ROAS and each platform share of attributed revenue', async () => {
    const { service } = build(
      [
        account('a', 'MAD', [{ name: 'x', status: 'ACTIVE' }]),
        account(
          'b',
          'MAD',
          [{ name: 'y', status: 'ACTIVE' }],
          null,
          AdsPlatform.TIKTOK,
        ),
      ],
      new Map([
        [
          'a-camp-0',
          {
            spend: new Prisma.Decimal(10),
            revenue: new Prisma.Decimal(30),
            roas: new Prisma.Decimal(3),
          },
        ],
        [
          'b-camp-0',
          {
            spend: new Prisma.Decimal(10),
            revenue: new Prisma.Decimal(10),
            roas: new Prisma.Decimal(1),
          },
        ],
      ]),
    );
    const result = await service.getStatistics(
      'user-1',
      { period: 'max', metric: 'roas' },
      NOW,
    );
    expect(result.total).toBe(2); // 40 revenue / 20 spend
    const meta = result.byPlatform.find((p) => p.platform === 'META');
    const tiktok = result.byPlatform.find((p) => p.platform === 'TIKTOK');
    expect([meta?.value, meta?.sharePercentage]).toEqual([3, 75]);
    expect([tiktok?.value, tiktok?.sharePercentage]).toEqual([1, 25]);
    expect(result.range).toMatchObject({ from: null, to: null });
  });
});
