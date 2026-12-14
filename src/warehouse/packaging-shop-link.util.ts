import { Prisma, ShopProductStatus } from '@prisma/client';
import { effectivePrice, variantLabel } from '../zomaal-shop/shop-pricing.util';

/**
 * Why a Shop-linked packaging item can't be bought right now. Auto Order uses
 * the same codes when it can't place an order.
 */
export type ShopLinkUnavailableReason =
  | 'SHOP_ITEM_REMOVED'
  | 'SHOP_ITEM_UNAVAILABLE'
  | 'VARIANT_REQUIRED'
  | 'OUT_OF_STOCK';

/** What the app needs to open the Shop product and show its variant/price. */
export interface PackagingShopLink {
  shopProductId: string | null;
  shopVariantId: string | null;
  variantLabel: string | null;
  size: string | null;
  color: string | null;
  colorHex: string | null;
  unitPrice: string | null;
  compareAtPrice: string | null;
  currency: string | null;
  shopStock: number | null;
  available: boolean;
  unavailableReason: ShopLinkUnavailableReason | null;
}

const PRODUCT_SELECT = {
  id: true,
  status: true,
  price: true,
  compareAtPrice: true,
  stock: true,
  category: { select: { isActive: true } },
  variants: { where: { isActive: true }, select: { id: true } },
} satisfies Prisma.ShopProductSelect;

type LinkedProduct = Prisma.ShopProductGetPayload<{
  select: typeof PRODUCT_SELECT;
}>;

/**
 * A Shop packaging item's `zomaalShopVariantId` holds the ShopProductVariant
 * id, or the ShopProduct id for a product without variants (same key the
 * delivery credit uses).
 */
export async function resolvePackagingShopLinks(
  db: Prisma.TransactionClient,
  catalogIds: (string | null)[],
): Promise<Map<string, PackagingShopLink>> {
  const ids = [...new Set(catalogIds.filter((id): id is string => !!id))];
  const links = new Map<string, PackagingShopLink>();
  if (!ids.length) return links;

  const [variants, products, settings] = await Promise.all([
    db.shopProductVariant.findMany({
      where: { id: { in: ids } },
      include: { product: { select: PRODUCT_SELECT } },
    }),
    db.shopProduct.findMany({
      where: { id: { in: ids } },
      select: PRODUCT_SELECT,
    }),
    db.shopSettings.findUnique({
      where: { id: 'default' },
      select: { currency: true },
    }),
  ]);
  const currency = settings?.currency ?? null;

  for (const v of variants) {
    const priced = effectivePrice(v.product, v);
    links.set(v.id, {
      shopProductId: v.productId,
      shopVariantId: v.id,
      variantLabel: variantLabel(v),
      size: v.size,
      color: v.color,
      colorHex: v.colorHex,
      unitPrice: priced.price.toFixed(2),
      compareAtPrice: priced.compareAtPrice?.toFixed(2) ?? null,
      currency,
      shopStock: v.stock,
      ...availability(v.product, { isActive: v.isActive, stock: v.stock }),
    });
  }
  for (const p of products) {
    if (links.has(p.id)) continue;
    const priced = effectivePrice(p);
    links.set(p.id, {
      shopProductId: p.id,
      shopVariantId: null,
      variantLabel: null,
      size: null,
      color: null,
      colorHex: null,
      unitPrice: priced.price.toFixed(2),
      compareAtPrice: priced.compareAtPrice?.toFixed(2) ?? null,
      currency,
      shopStock: p.stock,
      ...availability(p, null),
    });
  }
  for (const id of ids) {
    if (!links.has(id)) links.set(id, removedLink());
  }
  return links;
}

export function removedLink(): PackagingShopLink {
  return {
    shopProductId: null,
    shopVariantId: null,
    variantLabel: null,
    size: null,
    color: null,
    colorHex: null,
    unitPrice: null,
    compareAtPrice: null,
    currency: null,
    shopStock: null,
    available: false,
    unavailableReason: 'SHOP_ITEM_REMOVED',
  };
}

function availability(
  product: LinkedProduct,
  variant: { isActive: boolean; stock: number } | null,
): Pick<PackagingShopLink, 'available' | 'unavailableReason'> {
  let reason: ShopLinkUnavailableReason | null = null;
  if (product.status !== ShopProductStatus.ACTIVE || !product.category.isActive)
    reason = 'SHOP_ITEM_UNAVAILABLE';
  else if (variant && !variant.isActive) reason = 'SHOP_ITEM_UNAVAILABLE';
  else if (!variant && product.variants.length > 0) reason = 'VARIANT_REQUIRED';
  else if ((variant ? variant.stock : product.stock) <= 0)
    reason = 'OUT_OF_STOCK';
  return { available: reason === null, unavailableReason: reason };
}
