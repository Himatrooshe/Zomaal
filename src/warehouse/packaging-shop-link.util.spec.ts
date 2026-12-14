import { Prisma } from '@prisma/client';
import { resolvePackagingShopLinks } from './packaging-shop-link.util';

const D = (v: string) => new Prisma.Decimal(v);

function product(overrides: Record<string, unknown> = {}) {
  return {
    id: 'product-1',
    status: 'ACTIVE',
    price: D('10'),
    compareAtPrice: null,
    stock: 20,
    category: { isActive: true },
    variants: [],
    ...overrides,
  };
}

function variant(overrides: Record<string, unknown> = {}) {
  return {
    id: 'variant-1',
    productId: 'product-1',
    size: 'M',
    color: 'Brown',
    colorHex: '#000000',
    price: D('12.5'),
    compareAtPrice: D('15'),
    stock: 8,
    isActive: true,
    product: product({ variants: [{ id: 'variant-1' }] }),
    ...overrides,
  };
}

function db(variants: unknown[], products: unknown[], currency = 'MAD') {
  return {
    shopProductVariant: { findMany: jest.fn().mockResolvedValue(variants) },
    shopProduct: { findMany: jest.fn().mockResolvedValue(products) },
    shopSettings: { findUnique: jest.fn().mockResolvedValue({ currency }) },
  };
}

describe('resolvePackagingShopLinks', () => {
  it('skips the database when nothing is Shop-linked', async () => {
    const client = db([], []);
    const links = await resolvePackagingShopLinks(client as never, [null]);
    expect(links.size).toBe(0);
    expect(client.shopProduct.findMany).not.toHaveBeenCalled();
  });

  it('resolves a variant with its own price and a genuine was-price', async () => {
    const links = await resolvePackagingShopLinks(
      db([variant()], []) as never,
      ['variant-1'],
    );
    expect(links.get('variant-1')).toMatchObject({
      shopProductId: 'product-1',
      shopVariantId: 'variant-1',
      size: 'M',
      colorHex: '#000000',
      unitPrice: '12.50',
      compareAtPrice: '15.00',
      currency: 'MAD',
      shopStock: 8,
      available: true,
      unavailableReason: null,
    });
  });

  it('resolves a product without variants and marks removed items', async () => {
    const links = await resolvePackagingShopLinks(
      db([], [product()]) as never,
      ['product-1', 'gone', 'product-1'],
    );
    expect(links.get('product-1')).toMatchObject({
      shopVariantId: null,
      unitPrice: '10.00',
      available: true,
    });
    expect(links.get('gone')).toMatchObject({
      shopProductId: null,
      available: false,
      unavailableReason: 'SHOP_ITEM_REMOVED',
    });
  });

  it.each([
    [
      'a hidden product',
      variant({ product: product({ status: 'DRAFT' }) }),
      'SHOP_ITEM_UNAVAILABLE',
    ],
    [
      'an inactive category',
      variant({ product: product({ category: { isActive: false } }) }),
      'SHOP_ITEM_UNAVAILABLE',
    ],
    [
      'an inactive variant',
      variant({ isActive: false }),
      'SHOP_ITEM_UNAVAILABLE',
    ],
    ['a sold-out variant', variant({ stock: 0 }), 'OUT_OF_STOCK'],
  ])('explains %s', async (_label, row, reason) => {
    const links = await resolvePackagingShopLinks(db([row], []) as never, [
      'variant-1',
    ]);
    expect(links.get('variant-1')).toMatchObject({
      available: false,
      unavailableReason: reason,
    });
  });

  it('asks for a variant when a linked product later gained variants', async () => {
    const links = await resolvePackagingShopLinks(
      db([], [product({ variants: [{ id: 'variant-1' }] })]) as never,
      ['product-1'],
    );
    expect(links.get('product-1')?.unavailableReason).toBe('VARIANT_REQUIRED');
  });
});
