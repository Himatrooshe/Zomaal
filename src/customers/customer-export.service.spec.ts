import {
  CUSTOMER_EXPORT_BATCH,
  CustomerExportService,
  csvCell,
} from './customer-export.service';

const SETTINGS = {
  returnsLimit: 3,
  cancellationsLimit: 0,
  refusalsLimit: 0,
  noAnswerLimit: 0,
  useCombinedLimit: false,
  combinedLimit: 0,
};

function customer(i: number, extra: Record<string, unknown> = {}) {
  return {
    id: `c-${i}`,
    phone: '+212600000000',
    name: null,
    address: null,
    city: null,
    totalOrders: 1,
    returnsCount: 0,
    cancellationsCount: 0,
    refusalsCount: 0,
    noAnswerCount: 0,
    isBlacklisted: false,
    blacklistedAt: null,
    blacklistReason: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    ...extra,
  };
}

async function collect(gen: AsyncGenerator<string>): Promise<string> {
  let out = '';
  for await (const chunk of gen) out += chunk;
  return out;
}

describe('csvCell', () => {
  it.each([
    ['plain', 'plain'],
    ['a,b', '"a,b"'],
    ['say "hi"', '"say ""hi"""'],
    ['line\nbreak', '"line\nbreak"'],
    ['=HYPERLINK("x")', `"'=HYPERLINK(""x"")"`],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['-2+3', "'-2+3"],
    ['+212600000000', '+212600000000'],
    ['+1+1', "'+1+1"],
  ])('%j -> %j', (input, expected) => {
    expect(csvCell(input)).toBe(expected);
  });
});

describe('CustomerExportService', () => {
  function build(pages: unknown[][]) {
    const findMany = jest.fn();
    pages.forEach((page) => findMany.mockResolvedValueOnce(page));
    findMany.mockResolvedValue([]);
    const service = new CustomerExportService(
      { customer: { findMany } } as never,
      { getSettings: jest.fn().mockResolvedValue(SETTINGS) } as never,
    );
    return { service, findMany };
  }

  it('writes a BOM header even with no customers', async () => {
    const { service } = build([]);
    const csv = await collect(service.csvLines('store-1', undefined));
    expect(csv.startsWith('\uFEFFPhone,Name,Address')).toBe(true);
    expect(csv.split('\r\n').filter(Boolean)).toHaveLength(1);
  });

  it('pages with a stable keyset cursor and stops on a short page', async () => {
    const first = Array.from({ length: CUSTOMER_EXPORT_BATCH }, (_, i) =>
      customer(i),
    );
    const { service, findMany } = build([first, [customer(9999)]]);
    const csv = await collect(service.csvLines('store-1', ' 0600 '));
    expect(csv.split('\r\n').filter(Boolean)).toHaveLength(
      CUSTOMER_EXPORT_BATCH + 2,
    );
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findMany.mock.calls[0][0]).toMatchObject({
      where: { storeId: 'store-1', OR: expect.any(Array) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: CUSTOMER_EXPORT_BATCH,
    });
    expect(findMany.mock.calls[1][0]).toMatchObject({
      cursor: { id: `c-${CUSTOMER_EXPORT_BATCH - 1}` },
      skip: 1,
    });
  });

  it('marks high risk and blacklist columns like the list', async () => {
    const { service } = build([
      [
        customer(1, { returnsCount: 2 }),
        customer(2, {
          isBlacklisted: true,
          blacklistedAt: new Date('2026-12-02T00:00:00Z'),
          blacklistReason: '3 returns',
          returnsCount: 3,
        }),
      ],
    ]);
    const rows = (await collect(service.csvLines('store-1', undefined)))
      .split('\r\n')
      .filter(Boolean)
      .slice(1)
      .map((r) => r.split(','));
    expect(rows[0].slice(9, 12)).toEqual(['2', 'Yes', 'No']);
    expect(rows[1].slice(10, 14)).toEqual([
      'No',
      'Yes',
      '2026-12-02T00:00:00.000Z',
      '3 returns',
    ]);
  });
});
