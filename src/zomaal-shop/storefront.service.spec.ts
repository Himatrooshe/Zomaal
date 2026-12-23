import { StorefrontService, searchTerms } from './storefront.service';

function build() {
  const prisma = {
    shopFavorite: { findMany: jest.fn().mockResolvedValue([]) },
    shopProduct: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const settings = { get: jest.fn().mockResolvedValue({ currency: 'XXX' }) };
  return {
    service: new StorefrontService(prisma as never, settings as never),
    prisma,
  };
}

function firstArg(mock: jest.Mock): { where: { AND: unknown[] } } {
  return (mock.mock.calls as unknown[][])[0][0] as { where: { AND: [] } };
}

describe('searchTerms', () => {
  it('splits into distinct lower-case words, at most 8', () => {
    expect(searchTerms('  Shipping   BOX box ')).toEqual(['shipping', 'box']);
    expect(searchTerms('a b c d e f g h i j')).toHaveLength(8);
    expect(searchTerms(undefined)).toEqual([]);
    expect(searchTerms('   ')).toEqual([]);
  });
});

describe('StorefrontService.listProducts (Search screen)', () => {
  it('requires every word to match one searchable field', async () => {
    const { service, prisma } = build();
    await service.listProducts('store-1', { search: 'kraft box' });

    const { AND } = firstArg(prisma.shopProduct.findMany).where;
    expect(AND).toHaveLength(3); // visible + 2 words
    const contains = { contains: 'kraft', mode: 'insensitive' };
    expect(AND[1]).toEqual({
      OR: [
        { name: contains },
        { description: contains },
        { sku: contains },
        { category: { name: contains } },
        { variants: { some: { isActive: true, sku: contains } } },
      ],
    });
    expect(firstArg(prisma.shopProduct.count).where).toEqual(
      firstArg(prisma.shopProduct.findMany).where,
    );
  });

  it('filters by category and stock, and pages', async () => {
    const { service, prisma } = build();
    prisma.shopProduct.count.mockResolvedValue(45);

    const page = await service.listProducts('store-1', {
      categoryId: 'cat-1',
      inStock: true,
      page: 2,
      pageSize: 20,
    });

    const args = (
      prisma.shopProduct.findMany.mock.calls as unknown[][]
    )[0][0] as { where: { AND: unknown[] }; skip: number; take: number };
    expect(args.where.AND).toContainEqual({ categoryId: 'cat-1' });
    expect(args.where.AND).toContainEqual({
      OR: [
        { variants: { some: { isActive: true, stock: { gt: 0 } } } },
        { variants: { none: { isActive: true } }, stock: { gt: 0 } },
      ],
    });
    expect(args).toMatchObject({ skip: 20, take: 20 });
    expect(page).toEqual({
      items: [],
      page: 2,
      pageSize: 20,
      total: 45,
      hasMore: true,
    });
  });
});
