import { Injectable, NotFoundException } from '@nestjs/common';
import {
  MediaAssetPurpose,
  Prisma,
  WarehouseProductKind,
  WarehouseProductStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ProductStockListQueryDto, ProductStockView } from './dto/product.dto';
import { productSearchWhere } from './product.service';
import { WarehouseStoreService } from './warehouse-store.service';

/** Return conditions whose units physically came back to the warehouse. */
const RETURNED_CONDITIONS = ['GOOD', 'RETURNED', 'DAMAGED'];
/** Return conditions whose units never came back. */
const MISSING_CONDITIONS = ['LOST', 'MISSING'];

const VARIANT_SELECT = {
  id: true,
  title: true,
  productCode: true,
  price: true,
  costPrice: true,
  position: true,
  inventoryItem: {
    select: {
      id: true,
      balances: {
        select: { onHand: true, damaged: true, incoming: true },
      },
    },
  },
} satisfies Prisma.WarehouseVariantSelect;

type VariantRow = Prisma.WarehouseVariantGetPayload<{
  select: typeof VARIANT_SELECT;
}>;

interface VariantUnits {
  onHand: number;
  damaged: number;
  incoming: number;
  missing: number;
  returned: number;
}

class Tally {
  units = 0;
  unvaluedUnits = 0;
  value = new Prisma.Decimal(0);

  add(units: number, unitCost: Prisma.Decimal) {
    if (units <= 0) return;
    this.units += units;
    // Item Value rule: a cost of 0 means the cost is unknown.
    if (unitCost.gt(0)) this.value = this.value.plus(unitCost.times(units));
    else this.unvaluedUnits += units;
  }

  toJSON() {
    return {
      units: this.units,
      value: this.value.toFixed(2),
      unvaluedUnits: this.unvaluedUnits,
    };
  }
}

/**
 * Products overview cards (Total, Wasted, Incoming, Returned stock) and
 * their list and detail screens. Read-only: every figure comes from the
 * existing stock buckets and verified return allocations.
 *
 * - Total stock = on-hand bucket.
 * - Wasted = damaged bucket (now) + units recorded LOST/MISSING on verified
 *   returns (all time).
 * - Incoming = incoming bucket.
 * - Returned = units verified back as GOOD/RETURNED/DAMAGED (all time).
 *
 * Only physical stock counts: pack products are skipped because their
 * stock is their component variants, and return allocations of pack lines
 * are already stored per component inventory item. Values are units × cost
 * price in store currency.
 */
@Injectable()
export class ProductStockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: WarehouseStoreService,
  ) {}

  async summary(userId: string) {
    const store = await this.stores.requireStore(userId);
    const [products, productCount, returns] = await Promise.all([
      this.physicalProducts(store.id),
      this.prisma.warehouseProduct.count({
        where: {
          storeId: store.id,
          deletedAt: null,
          status: { not: WarehouseProductStatus.ARCHIVED },
        },
      }),
      this.returnUnitsByItem(store.id),
    ]);
    const total = new Tally();
    const damaged = new Tally();
    const missing = new Tally();
    const incoming = new Tally();
    const returned = new Tally();
    for (const product of products) {
      for (const variant of product.variants) {
        const units = variantUnits(variant, returns);
        total.add(units.onHand, variant.costPrice);
        damaged.add(units.damaged, variant.costPrice);
        missing.add(units.missing, variant.costPrice);
        incoming.add(units.incoming, variant.costPrice);
        returned.add(units.returned, variant.costPrice);
      }
    }
    const wasted = damaged.toJSON();
    const lost = missing.toJSON();
    return {
      currency: store.baseCurrency,
      asOf: new Date().toISOString(),
      productCount,
      totalStock: total.toJSON(),
      wastedStock: {
        units: wasted.units + lost.units,
        value: damaged.value.plus(missing.value).toFixed(2),
        unvaluedUnits: wasted.unvaluedUnits + lost.unvaluedUnits,
        damaged: wasted,
        missing: lost,
      },
      incomingStock: incoming.toJSON(),
      returnedStock: returned.toJSON(),
    };
  }

  async list(
    userId: string,
    view: ProductStockView,
    query: ProductStockListQueryDto,
  ) {
    const store = await this.stores.requireStore(userId);
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [products, returns] = await Promise.all([
      this.physicalProducts(store.id, query.search),
      this.returnUnitsByItem(store.id),
    ]);
    const overall = new Tally();
    const rows = products
      .map((product) => {
        const tally = new Tally();
        for (const variant of product.variants) {
          const units = unitsForView(view, variantUnits(variant, returns));
          tally.add(units, variant.costPrice);
          overall.add(units, variant.costPrice);
        }
        return {
          productId: product.id,
          name: product.name,
          imageUrl: imageUrl(product.media),
          price: displayPrice(product.variants),
          ...tally.toJSON(),
        };
      })
      .filter((row) => row.units > 0)
      .sort(
        (left, right) =>
          right.units - left.units ||
          left.name.localeCompare(right.name) ||
          left.productId.localeCompare(right.productId),
      );
    return {
      view,
      currency: store.baseCurrency,
      summary: overall.toJSON(),
      data: rows.slice((page - 1) * limit, page * limit),
      pagination: {
        total: rows.length,
        page,
        limit,
        totalPages: Math.ceil(rows.length / limit),
      },
    };
  }

  async detail(userId: string, productId: string, view: ProductStockView) {
    const store = await this.stores.requireStore(userId);
    const product = await this.prisma.warehouseProduct.findFirst({
      where: { id: productId, storeId: store.id, deletedAt: null },
      select: {
        id: true,
        name: true,
        kind: true,
        media: mediaSelect,
        variants: { select: VARIANT_SELECT, orderBy: { position: 'asc' } },
      },
    });
    if (!product) throw new NotFoundException('Warehouse product not found');
    const isPack = product.kind === WarehouseProductKind.BUNDLE;
    const returns = isPack
      ? new Map<string, { returned: number; missing: number }>()
      : await this.returnUnitsByItem(store.id);
    const total = new Tally();
    const damaged = new Tally();
    const missing = new Tally();
    const variants = product.variants.map((variant) => {
      // A pack holds no stock of its own: everything is 0 for it.
      const units = isPack
        ? { onHand: 0, damaged: 0, incoming: 0, missing: 0, returned: 0 }
        : variantUnits(variant, returns);
      const count = unitsForView(view, units);
      total.add(count, variant.costPrice);
      if (view === ProductStockView.WASTED) {
        damaged.add(units.damaged, variant.costPrice);
        missing.add(units.missing, variant.costPrice);
      }
      return {
        variantId: variant.id,
        title: variant.title,
        productCode: variant.productCode,
        price: variant.price.toFixed(2),
        unitCost: variant.costPrice.toFixed(2),
        units: count,
        value: variant.costPrice.gt(0)
          ? variant.costPrice.times(count).toFixed(2)
          : '0.00',
        damagedUnits: view === ProductStockView.WASTED ? units.damaged : null,
        missingUnits: view === ProductStockView.WASTED ? units.missing : null,
      };
    });
    return {
      view,
      currency: store.baseCurrency,
      productId: product.id,
      name: product.name,
      imageUrl: imageUrl(product.media),
      price: displayPrice(product.variants),
      variants,
      total: total.toJSON(),
      damaged: view === ProductStockView.WASTED ? damaged.toJSON() : null,
      missing: view === ProductStockView.WASTED ? missing.toJSON() : null,
    };
  }

  /**
   * Linked Campaigns section. Campaign-to-product linking belongs to the Ads
   * module and does not exist yet, so this is the agreed empty state.
   */
  async linkedCampaigns(userId: string, productId: string) {
    const store = await this.stores.requireStore(userId);
    const product = await this.prisma.warehouseProduct.findFirst({
      where: { id: productId, storeId: store.id, deletedAt: null },
      select: { id: true },
    });
    if (!product) throw new NotFoundException('Warehouse product not found');
    return { productId, available: false, campaigns: [] };
  }

  /** Standard (non-pack) products shown in Products, with their variants. */
  private physicalProducts(storeId: string, search?: string) {
    return this.prisma.warehouseProduct.findMany({
      where: {
        storeId,
        deletedAt: null,
        kind: WarehouseProductKind.STANDARD,
        ...productSearchWhere(search),
      },
      select: {
        id: true,
        name: true,
        media: mediaSelect,
        variants: { select: VARIANT_SELECT, orderBy: { position: 'asc' } },
      },
    });
  }

  /**
   * Returned and missing units per inventory item, from verified return
   * allocations. Version-1 snapshots already list physical units per
   * component inventory item; older lines that only have a whole-line
   * condition count the line quantity (expanded to components for packs).
   */
  private async returnUnitsByItem(storeId: string) {
    const rows = await this.prisma.$queryRaw<
      Array<{ itemId: string; returned: number; missing: number }>
    >(Prisma.sql`
      WITH store_lines AS (
        SELECT l.*
        FROM "EcommerceOrderLine" l
        JOIN "EcommerceOrder" o ON o."id" = l."orderId"
        JOIN "EcommerceConnection" c ON c."id" = o."connectionId"
        WHERE c."storeId" = ${storeId}
      ), snapshot_units AS (
        SELECT u->>'inventoryItemId' AS item_id,
               (u->>'quantity')::int AS qty,
               e->>'condition' AS condition
        FROM store_lines l
        CROSS JOIN LATERAL jsonb_array_elements(l."conditionAllocations"->'entries') e
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(e->'units') = 'array' THEN e->'units' ELSE '[]'::jsonb END
        ) u
        WHERE l."conditionAllocations"->>'version' = '1'
          AND jsonb_typeof(l."conditionAllocations"->'entries') = 'array'
      ), legacy_lines AS (
        SELECT l.*
        FROM store_lines l
        WHERE l."condition" IS NOT NULL
          AND l."warehouseVariantId" IS NOT NULL
          AND (l."conditionAllocations" IS NULL
            OR l."conditionAllocations"->>'version' IS DISTINCT FROM '1')
      ), legacy_units AS (
        SELECT ii."id" AS item_id, l."quantity" AS qty, l."condition" AS condition
        FROM legacy_lines l
        JOIN "InventoryItem" ii ON ii."variantId" = l."warehouseVariantId"
        UNION ALL
        SELECT ii."id", l."quantity" * bc."quantity", l."condition"
        FROM legacy_lines l
        JOIN "WarehouseVariant" v ON v."id" = l."warehouseVariantId"
        JOIN "WarehouseProduct" p ON p."id" = v."productId" AND p."kind" = 'BUNDLE'
        JOIN "ProductBundleComponent" bc ON bc."bundleProductId" = p."id"
        JOIN "InventoryItem" ii ON ii."variantId" = bc."componentVariantId"
      ), all_units AS (
        SELECT * FROM snapshot_units
        UNION ALL
        SELECT * FROM legacy_units
      )
      SELECT item_id AS "itemId",
             COALESCE(SUM(CASE WHEN condition IN (${Prisma.join(RETURNED_CONDITIONS)}) THEN qty ELSE 0 END), 0)::int AS returned,
             COALESCE(SUM(CASE WHEN condition IN (${Prisma.join(MISSING_CONDITIONS)}) THEN qty ELSE 0 END), 0)::int AS missing
      FROM all_units
      WHERE item_id IS NOT NULL AND qty > 0
      GROUP BY item_id
    `);
    return new Map(
      rows.map((row) => [
        row.itemId,
        { returned: Number(row.returned), missing: Number(row.missing) },
      ]),
    );
  }
}

const mediaSelect = {
  where: { purpose: MediaAssetPurpose.PRODUCT_MAIN },
  orderBy: { position: 'asc' as const },
  take: 1,
  select: { id: true },
};

function variantUnits(
  variant: VariantRow,
  returns: Map<string, { returned: number; missing: number }>,
): VariantUnits {
  const balances = variant.inventoryItem?.balances ?? [];
  const sum = (field: 'onHand' | 'damaged' | 'incoming') =>
    balances.reduce((total, balance) => total + balance[field], 0);
  const fromReturns = variant.inventoryItem
    ? returns.get(variant.inventoryItem.id)
    : undefined;
  return {
    onHand: sum('onHand'),
    damaged: sum('damaged'),
    incoming: sum('incoming'),
    missing: fromReturns?.missing ?? 0,
    returned: fromReturns?.returned ?? 0,
  };
}

function unitsForView(view: ProductStockView, units: VariantUnits) {
  switch (view) {
    case ProductStockView.WASTED:
      return units.damaged + units.missing;
    case ProductStockView.INCOMING:
      return units.incoming;
    case ProductStockView.RETURNED:
      return units.returned;
  }
}

function imageUrl(media: { id: string }[]) {
  return media[0] ? `/warehouse/media/${media[0].id}/content` : null;
}

/** Default variant price, or the lowest variant price ("from" price). */
function displayPrice(variants: { price: Prisma.Decimal }[]) {
  if (!variants.length) return '0.00';
  return variants
    .reduce(
      (lowest, variant) => (variant.price.lt(lowest) ? variant.price : lowest),
      variants[0].price,
    )
    .toFixed(2);
}
