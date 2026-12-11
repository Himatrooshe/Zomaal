import { Prisma } from '@prisma/client';
import { AdsRoasService } from './ads-roas.service';

const STORE = { id: 'store-1', baseCurrency: 'MAD' };
const RANGE = { from: '2026-12-01', to: '2026-12-10', timezone: 'Asia/Dubai' };
const RATES: Record<string, number> = { MAD: 1, USD: 10 };

interface Row {
  key: string;
  currency: string;
  day: string;
  amount: Prisma.Decimal;
}

function build(opts: {
  campaigns: { id: string; productId: string | null }[];
  spend: Row[];
  revenue: Row[];
}) {
  const prisma = {
    adsCampaign: {
      findMany: jest.fn(
        ({
          where,
        }: {
          where: { id?: { in: string[] }; productId?: { in: string[] } };
        }) =>
          Promise.resolve(
            opts.campaigns.filter((c) =>
              where.id
                ? where.id.in.includes(c.id)
                : c.productId !== null &&
                  where.productId!.in.includes(c.productId),
            ),
          ),
      ),
    },
    // First raw query is spend (by campaign), second is revenue (by product).
    $queryRaw: jest
      .fn()
      .mockResolvedValueOnce(opts.spend)
      .mockResolvedValueOnce(opts.revenue),
  };
  const currency = {
    convertOrNull: jest.fn((amount: Prisma.Decimal, from: string) =>
      RATES[from] ? new Prisma.Decimal(amount).times(RATES[from]) : null,
    ),
  };
  const service = new AdsRoasService(prisma as never, currency as never);
  return { service, prisma };
}

const row = (key: string, amount: string, currency = 'MAD'): Row => ({
  key,
  currency,
  day: '2026-12-05',
  amount: new Prisma.Decimal(amount),
});

function sqlText(call: unknown[]): string {
  return (call[0] as Prisma.Sql).strings.join('?');
}

describe('AdsRoasService.forCampaigns', () => {
  it('splits product revenue between campaigns by spend, across platforms', async () => {
    const { service } = build({
      campaigns: [
        { id: 'meta-1', productId: 'p-1' },
        { id: 'tiktok-1', productId: 'p-1' },
      ],
      // 30 MAD on Meta, 1 USD (= 10 MAD) on TikTok.
      spend: [row('meta-1', '30'), row('tiktok-1', '1', 'USD')],
      revenue: [row('p-1', '200')],
    });

    // Only the Meta card is shown, but the TikTok campaign shares the product.
    const result = await service.forCampaigns(STORE, ['meta-1'], RANGE);

    const meta = result.get('meta-1')!;
    expect(meta.spend?.toFixed(2)).toBe('30.00');
    expect(meta.revenue?.toFixed(2)).toBe('150.00'); // 200 × 30/40
    expect(meta.roas?.toFixed(2)).toBe('5.00');
  });

  it('gives a campaign without a linked product no ROAS', async () => {
    const { service, prisma } = build({
      campaigns: [{ id: 'c-1', productId: null }],
      spend: [row('c-1', '12')],
      revenue: [],
    });
    const result = await service.forCampaigns(STORE, ['c-1'], RANGE);
    expect(result.get('c-1')).toEqual({
      spend: new Prisma.Decimal(12),
      revenue: null,
      roas: null,
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1); // no revenue query
  });

  it('returns null ROAS when any shared spend has no exchange rate', async () => {
    const { service } = build({
      campaigns: [
        { id: 'a', productId: 'p-1' },
        { id: 'b', productId: 'p-1' },
      ],
      spend: [row('a', '10'), row('b', '5', 'XYZ')],
      revenue: [row('p-1', '100')],
    });
    const result = await service.forCampaigns(STORE, ['a', 'b'], RANGE);
    expect(result.get('a')).toMatchObject({ revenue: null, roas: null });
    expect(result.get('b')).toMatchObject({
      spend: null,
      revenue: null,
      roas: null,
    });
  });

  it('returns null ROAS when the revenue cannot be converted', async () => {
    const { service } = build({
      campaigns: [{ id: 'a', productId: 'p-1' }],
      spend: [row('a', '10')],
      revenue: [row('p-1', '100', 'XYZ')],
    });
    const result = await service.forCampaigns(STORE, ['a'], RANGE);
    expect(result.get('a')).toMatchObject({ revenue: null, roas: null });
  });

  it('shows revenue but no ROAS for a linked campaign with no spend', async () => {
    const { service } = build({
      campaigns: [{ id: 'a', productId: 'p-1' }],
      spend: [],
      revenue: [row('p-1', '80')],
    });
    const result = await service.forCampaigns(STORE, ['a'], RANGE);
    expect(result.get('a')?.revenue?.toFixed(2)).toBe('80.00');
    expect(result.get('a')?.roas).toBeNull();
  });

  it('counts delivered lines and kept units, by order date in the timezone', async () => {
    const { service, prisma } = build({
      campaigns: [{ id: 'a', productId: 'p-1' }],
      spend: [],
      revenue: [],
    });
    await service.forCampaigns(STORE, ['a'], RANGE);
    const call = prisma.$queryRaw.mock.calls[1] as unknown[];
    const sql = sqlText(call);
    expect(sql).toContain('REVENUE_RECOGNIZED');
    expect(sql).toContain(`'PARTIAL_SALE'`);
    expect(sql).toContain(`'partial-sale:' || line."id"`);
    expect(sql).toContain('orders."processedAt" >=');
    expect((call[0] as Prisma.Sql).values).toEqual(
      expect.arrayContaining([
        'store-1',
        'p-1',
        'Asia/Dubai',
        // Dec 1 00:00 in Dubai (UTC+4) and the end of Dec 10.
        new Date('2026-11-30T20:00:00.000Z'),
        new Date('2026-12-10T20:00:00.000Z'),
      ]),
    );
  });
});
