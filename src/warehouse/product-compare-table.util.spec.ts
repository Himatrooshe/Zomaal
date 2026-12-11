import { Prisma, WarehouseProductSource } from '@prisma/client';
import { ConflictException } from '@nestjs/common';
import {
  allocateToProduct,
  buildComparisonTable,
  COMPARISON_ROWS,
  ComparisonFigures,
  comparisonValues,
  orderShippingCost,
  scorePair,
} from './product-comparison.util';
import { assertEditAllowed } from './product.service';
import { UpdateWarehouseProductDto } from './dto/product.dto';

const d = (value: number) => new Prisma.Decimal(value);

function figures(
  overrides: Partial<ComparisonFigures> = {},
): ComparisonFigures {
  return {
    totalOrders: 10,
    deliveredOrders: 6,
    cancelledOrders: 2,
    refusedOrders: 2,
    revenue: d(1000),
    shippingCost: d(100),
    productCost: d(400),
    ads: null,
    ...overrides,
  };
}

describe('scorePair', () => {
  it('splits the bar by share when higher is better', () => {
    expect(scorePair(156, 98, true)).toEqual([61.42, 38.58]);
  });

  it('gives the bigger bar to the lower value when lower is better', () => {
    expect(scorePair(0, 5, false)).toEqual([100, 0]);
    expect(scorePair(30, 10, false)).toEqual([25, 75]);
  });

  it('is 50/50 when both are zero', () => {
    expect(scorePair(0, 0, true)).toEqual([50, 50]);
  });

  it('shifts a negative value (a loss) to zero', () => {
    expect(scorePair(-10, 20, true)).toEqual([0, 100]);
  });

  it('has no score when either side has no value', () => {
    expect(scorePair(null, 5, true)).toEqual([null, null]);
  });
});

describe('comparisonValues', () => {
  it('derives rates, income, net profit and margin', () => {
    const values = comparisonValues(figures());
    expect(values.deliveryRate).toBe(60);
    expect(values.refusalRate).toBe(20);
    expect(values.cancellationRate).toBe(20);
    expect(values.income).toEqual(d(900));
    expect(values.netProfit).toEqual(d(500));
    expect(values.profitMargin).toBe(50);
    expect(values.adSpend).toBeNull();
    expect(values.cpr).toBeNull();
  });

  it('subtracts ad spend and derives ad ratios once a campaign is linked', () => {
    const values = comparisonValues(
      figures({
        ads: { spend: d(200), linkClicks: 50, results: 10, impressions: 10000 },
      }),
    );
    expect(values.netProfit).toEqual(d(300));
    expect(values.cpr).toEqual(d(20));
    expect(values.cpm).toEqual(d(20));
    expect(values.ctr).toBe(0.5);
    expect(values.conversionRate).toBe(20);
  });

  it('has no net profit or margin when the cost is unknown', () => {
    const values = comparisonValues(figures({ productCost: null }));
    expect(values.netProfit).toBeNull();
    expect(values.profitMargin).toBeNull();
  });

  it('keeps rates at 0 with no orders', () => {
    const values = comparisonValues(
      figures({
        totalOrders: 0,
        deliveredOrders: 0,
        cancelledOrders: 0,
        refusedOrders: 0,
        revenue: d(0),
        shippingCost: d(0),
        productCost: d(0),
      }),
    );
    expect(values.deliveryRate).toBe(0);
    expect(values.profitMargin).toBeNull();
  });
});

describe('buildComparisonTable', () => {
  it('returns the 19 rows in screen order with money as 2-decimal strings', () => {
    const table = buildComparisonTable(
      comparisonValues(figures()),
      comparisonValues(figures({ revenue: d(500) })),
    );
    expect(table.rows.map((row) => row.label)).toEqual(
      COMPARISON_ROWS.map((row) => row.label),
    );
    expect(table.rows).toHaveLength(19);
    const revenue = table.rows.find((row) => row.key === 'revenue')!;
    expect(revenue.productA).toEqual({ value: '1000.00', score: 66.67 });
    expect(revenue.productB).toEqual({ value: '500.00', score: 33.33 });
  });

  it('averages the scored rows into Head to Head', () => {
    const same = comparisonValues(figures());
    const table = buildComparisonTable(same, same);
    // 12 rows have values on both sides; the 7 ad rows are null.
    expect(table.headToHead).toEqual({
      productA: 50,
      productB: 50,
      scoredRows: 12,
    });
  });
});

describe('order shipping cost allocation', () => {
  it('follows the financial summary ledger rules', () => {
    expect(
      orderShippingCost([
        { type: 'REVENUE_RECOGNIZED', shippingCost: d(30) },
        { type: 'REVENUE_REVERSED', shippingCost: d(30) },
        { type: 'SHIPPING_LOSS', shippingCost: d(25) },
        { type: 'DAMAGE_LOSS', shippingCost: d(99) },
      ]),
    ).toEqual(d(25));
  });

  it('splits by line value, or by quantity when the order has no value', () => {
    const lines = [
      { totalPrice: d(300), quantity: 1 },
      { totalPrice: d(100), quantity: 3 },
    ];
    expect(allocateToProduct(d(40), lines, [lines[0]])).toEqual(d(30));
    const free = [
      { totalPrice: d(0), quantity: 1 },
      { totalPrice: d(0), quantity: 3 },
    ];
    expect(allocateToProduct(d(40), free, [free[1]])).toEqual(d(30));
  });
});

describe('assertEditAllowed', () => {
  const dto = (
    value: Partial<UpdateWarehouseProductDto>,
  ): UpdateWarehouseProductDto => ({ version: 1, ...value });

  it('lets products created in Zomaal change anything', () => {
    expect(() =>
      assertEditAllowed(
        WarehouseProductSource.MANUAL,
        dto({ name: 'New name', basePrice: 10 }),
      ),
    ).not.toThrow();
  });

  it('allows Zomaal-owned fields on imported products', () => {
    expect(() =>
      assertEditAllowed(
        WarehouseProductSource.SHOPIFY,
        dto({
          costPrice: 5,
          lowStockAlertThreshold: 3,
          categoryId: '00000000-0000-4000-8000-000000000000',
          packaging: [],
          gift: null,
          variants: [{ id: 'v1', costPrice: 4 }],
        }),
      ),
    ).not.toThrow();
  });

  it('rejects store-managed fields with PRODUCT_EDIT_LOCKED', () => {
    let error: unknown;
    try {
      assertEditAllowed(
        WarehouseProductSource.YOUCAN,
        dto({
          name: 'x',
          variants: [{ id: 'v1', price: 4 }],
          addVariants: [{ optionValues: ['x'], price: 1, stockQuantity: 0 }],
        }),
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      reason: 'PRODUCT_EDIT_LOCKED',
      lockedFields: ['name', 'addVariants', 'variants.price'],
    });
  });
});
