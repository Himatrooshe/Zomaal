import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ShopOrderStatus, ShopProductStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { lockShopStore } from './shop-lock.util';
import { ShopSettingsService } from './shop-settings.service';
import { imageUrl } from './shop-catalog.util';
import {
  effectivePrice,
  money,
  priceOrder,
  variantLabel,
} from './shop-pricing.util';

export const MAX_LINE_QUANTITY = 10000;

export const CART_INCLUDE = {
  product: {
    include: {
      category: { select: { isActive: true } },
      images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { id: true } },
      variants: { where: { isActive: true }, select: { id: true } },
    },
  },
  variant: true,
} satisfies Prisma.ShopCartItemInclude;

export type CartRow = Prisma.ShopCartItemGetPayload<{
  include: typeof CART_INCLUDE;
}>;

export type CartLineProblem =
  | 'UNAVAILABLE' // product/category no longer active, or variant removed/disabled
  | 'VARIANT_REQUIRED' // product gained variants after it was added
  | 'OUT_OF_STOCK'
  | 'INSUFFICIENT_STOCK';

/** Order again: what happened to one line of the old order. */
export type ReorderLineStatus =
  | 'ADDED' // full quantity added at today's price
  | 'REDUCED' // only part of it is in stock; that part was added
  | 'UNAVAILABLE' // product or option removed or no longer on sale
  | 'OPTIONS_CHANGED' // product now needs a size/color choice
  | 'OUT_OF_STOCK';

const REORDER_MESSAGES: Record<Exclude<ReorderLineStatus, 'ADDED'>, string> = {
  REDUCED: 'Only part of the quantity is in stock; that part was added.',
  UNAVAILABLE: 'No longer available in the Zomaal Shop.',
  OPTIONS_CHANGED:
    'This product now has options. Open it and choose size or color.',
  OUT_OF_STOCK: 'Out of stock right now.',
};

export interface EvaluatedLine {
  row: CartRow;
  unitPrice: Prisma.Decimal;
  compareAtPrice: Prisma.Decimal | null;
  stock: number;
  problem: CartLineProblem | null;
}

@Injectable()
export class CartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: ShopSettingsService,
  ) {}

  rows(storeId: string, db: Prisma.TransactionClient = this.prisma) {
    return db.shopCartItem.findMany({
      where: { storeId },
      orderBy: { createdAt: 'asc' },
      include: CART_INCLUDE,
    });
  }

  // Re-checks every line against the live catalog: prices always come from
  // the product now (never from when it was added), and anything that can no
  // longer be bought is flagged instead of silently dropped.
  evaluate(rows: CartRow[]): EvaluatedLine[] {
    return rows.map((row) => {
      const p = row.product;
      const priced = effectivePrice(p, row.variant);
      const stock = row.variant ? row.variant.stock : p.stock;
      let problem: CartLineProblem | null = null;
      if (p.status !== ShopProductStatus.ACTIVE || !p.category.isActive)
        problem = 'UNAVAILABLE';
      else if (row.variant && !row.variant.isActive) problem = 'UNAVAILABLE';
      else if (!row.variant && p.variants.length > 0)
        problem = 'VARIANT_REQUIRED';
      else if (stock <= 0) problem = 'OUT_OF_STOCK';
      else if (row.quantity > stock) problem = 'INSUFFICIENT_STOCK';
      return {
        row,
        unitPrice: priced.price,
        compareAtPrice: priced.compareAtPrice,
        stock,
        problem,
      };
    });
  }

  lineResponse(line: EvaluatedLine, currency: string) {
    const { row } = line;
    return {
      id: row.id,
      product: {
        id: row.product.id,
        name: row.product.name,
        unitLabel: row.product.unitLabel,
        imageUrl: row.product.images[0]
          ? imageUrl(row.product.images[0].id)
          : null,
      },
      variant: row.variant
        ? { id: row.variant.id, label: variantLabel(row.variant) }
        : null,
      unitPrice: money(line.unitPrice),
      compareAtPrice: money(line.compareAtPrice),
      quantity: row.quantity,
      lineTotal: line.unitPrice.times(row.quantity).toFixed(2),
      compareAtLineTotal: line.compareAtPrice
        ? line.compareAtPrice.times(row.quantity).toFixed(2)
        : null,
      currency,
      stock: line.stock,
      problem: line.problem,
    };
  }

  async get(storeId: string) {
    const [settings, rows] = await Promise.all([
      this.settings.get(),
      this.rows(storeId),
    ]);
    const lines = this.evaluate(rows);
    const buyable = lines.filter((l) => !l.problem);
    const pricing = priceOrder({
      lines: buyable.map((l) => ({
        unitPrice: l.unitPrice,
        quantity: l.row.quantity,
      })),
      settings,
    });
    return {
      currency: settings.currency,
      items: lines.map((l) => this.lineResponse(l, settings.currency)),
      itemCount: rows.reduce((sum, r) => sum + r.quantity, 0),
      subtotal: pricing.subtotal.toFixed(2),
      deliveryFee: pricing.deliveryFee.toFixed(2),
      freeDeliveryMinSubtotal:
        settings.freeDeliveryMinSubtotal?.toFixed(2) ?? null,
      total: pricing.total.toFixed(2),
      hasProblems: lines.some((l) => l.problem),
      canCheckout: rows.length > 0 && lines.every((l) => !l.problem),
      autoOrder: await this.autoOrderState(storeId, rows),
    };
  }

  /**
   * My Cart "Auto Order" card: current packaging Auto Order of the items in
   * the cart. Turning it on is sent with POST /shop/orders and applied on
   * delivery.
   */
  private async autoOrderState(storeId: string, rows: CartRow[]) {
    const catalogIds = rows.map((r) => r.variantId ?? r.productId);
    const materials = catalogIds.length
      ? await this.prisma.packagingMaterial.findMany({
          where: {
            storeId,
            isActive: true,
            zomaalShopVariantId: { in: catalogIds },
          },
          select: {
            id: true,
            zomaalShopVariantId: true,
            minimumLevel: true,
            autoOrderEnabled: true,
            autoOrderQuantity: true,
          },
        })
      : [];
    const byCatalog = new Map(materials.map((m) => [m.zomaalShopVariantId, m]));
    const items = rows.map((r) => {
      const m = byCatalog.get(r.variantId ?? r.productId);
      return {
        cartItemId: r.id,
        packagingMaterialId: m?.id ?? null,
        enabled: m?.autoOrderEnabled ?? false,
        minimumLevel: m?.minimumLevel ?? null,
        quantity: m?.autoOrderEnabled ? m.autoOrderQuantity : null,
      };
    });
    const levels = new Set(items.map((i) => i.minimumLevel));
    const enabled = items.length > 0 && items.every((i) => i.enabled);
    return {
      enabled,
      minStockLevel:
        enabled && levels.size === 1 ? ([...levels][0] ?? null) : null,
      items,
    };
  }

  /**
   * Order again: puts the old order's items back in the cart at today's
   * prices and stock, merged with what is already there. Lines that can't be
   * bought are skipped (or reduced to what's in stock) and reported.
   */
  async addFromOrder(storeId: string, orderId: string) {
    const results = await this.prisma.$transaction(async (tx) => {
      await lockShopStore(tx, storeId);
      const order = await tx.shopOrder.findFirst({
        where: { id: orderId, storeId },
        include: { items: { orderBy: { productName: 'asc' } } },
      });
      if (!order) throw new NotFoundException('Order not found');
      if (order.status === ShopOrderStatus.PENDING)
        throw new ConflictException(
          'This order is still pending. Cancel it or wait until it is confirmed to order again.',
        );

      const productIds = [
        ...new Set(
          order.items
            .map((i) => i.productId)
            .filter((id): id is string => !!id),
        ),
      ];
      const products = await tx.shopProduct.findMany({
        where: { id: { in: productIds } },
        include: {
          category: { select: { isActive: true } },
          variants: { where: { isActive: true } },
        },
      });
      const byId = new Map(products.map((p) => [p.id, p]));
      const cartRows = await tx.shopCartItem.findMany({ where: { storeId } });
      const key = (productId: string, variantId: string | null) =>
        `${productId}:${variantId ?? ''}`;
      const inCart = new Map<string, number>();
      for (const r of cartRows) {
        const k = key(r.productId, r.variantId);
        inCart.set(k, (inCart.get(k) ?? 0) + r.quantity);
      }

      const out: {
        orderItemId: string;
        productId: string | null;
        variantId: string | null;
        productName: string;
        variantLabel: string | null;
        requestedQuantity: number;
        addedQuantity: number;
        status: ReorderLineStatus;
        message: string | null;
        previousUnitPrice: string;
        currentUnitPrice: string | null;
        priceChanged: boolean;
      }[] = [];

      for (const item of order.items) {
        const base = {
          orderItemId: item.id,
          productId: item.productId,
          variantId: item.variantId,
          productName: item.productName,
          variantLabel: item.variantLabel,
          requestedQuantity: item.quantity,
          previousUnitPrice: item.unitPrice.toFixed(2),
        };
        const skip = (status: Exclude<ReorderLineStatus, 'ADDED'>) =>
          out.push({
            ...base,
            addedQuantity: 0,
            status,
            message: REORDER_MESSAGES[status],
            currentUnitPrice: null,
            priceChanged: false,
          });

        const product = item.productId ? byId.get(item.productId) : undefined;
        if (
          !product ||
          product.status !== ShopProductStatus.ACTIVE ||
          !product.category.isActive
        ) {
          skip('UNAVAILABLE');
          continue;
        }
        const variant = item.variantId
          ? product.variants.find((v) => v.id === item.variantId)
          : null;
        if (item.variantId && !variant) {
          skip('UNAVAILABLE');
          continue;
        }
        if (!item.variantId && product.variants.length > 0) {
          skip('OPTIONS_CHANGED');
          continue;
        }

        const k = key(product.id, variant?.id ?? null);
        const already = inCart.get(k) ?? 0;
        const stock = variant ? variant.stock : product.stock;
        const room = Math.min(stock, MAX_LINE_QUANTITY) - already;
        const addQty = Math.min(item.quantity, Math.max(0, room));
        if (addQty <= 0) {
          skip('OUT_OF_STOCK');
          continue;
        }

        const existing = cartRows.find(
          (r) =>
            r.productId === product.id && r.variantId === (variant?.id ?? null),
        );
        if (existing) {
          await tx.shopCartItem.update({
            where: { id: existing.id },
            data: { quantity: { increment: addQty } },
          });
        } else {
          const created = await tx.shopCartItem.create({
            data: {
              storeId,
              productId: product.id,
              variantId: variant?.id ?? null,
              quantity: addQty,
            },
          });
          cartRows.push(created);
        }
        inCart.set(k, already + addQty);

        const current = effectivePrice(product, variant).price;
        const reduced = addQty < item.quantity;
        out.push({
          ...base,
          addedQuantity: addQty,
          status: reduced ? 'REDUCED' : 'ADDED',
          message: reduced
            ? `Only ${addQty} of ${item.quantity} could be added; the rest is out of stock.`
            : null,
          currentUnitPrice: current.toFixed(2),
          priceChanged: !current.equals(item.unitPrice),
        });
      }
      return out;
    });

    const added = results.filter((r) => r.addedQuantity > 0).length;
    return {
      orderId,
      addedLineCount: added,
      unavailableLineCount: results.filter((r) => r.addedQuantity === 0).length,
      allAdded: results.every((r) => r.status === 'ADDED'),
      items: results,
      cart: await this.get(storeId),
    };
  }

  async addItem(
    storeId: string,
    dto: { productId: string; variantId?: string; quantity: number },
  ) {
    await this.prisma.$transaction(async (tx) => {
      await lockShopStore(tx, storeId);
      const product = await tx.shopProduct.findUnique({
        where: { id: dto.productId },
        include: {
          category: { select: { isActive: true } },
          variants: { where: { isActive: true } },
        },
      });
      if (
        !product ||
        product.status !== ShopProductStatus.ACTIVE ||
        !product.category.isActive
      ) {
        throw new NotFoundException('Product not found');
      }

      let stock = product.stock;
      if (product.variants.length) {
        if (!dto.variantId) {
          throw new BadRequestException(
            'Choose an option (size / color) for this product.',
          );
        }
        const variant = product.variants.find((v) => v.id === dto.variantId);
        if (!variant)
          throw new NotFoundException('That option is not available.');
        stock = variant.stock;
      } else if (dto.variantId) {
        throw new BadRequestException('This product has no options.');
      }

      const existingRows = await tx.shopCartItem.findMany({
        where: {
          storeId,
          productId: dto.productId,
          variantId: dto.variantId ?? null,
        },
      });
      const existing = existingRows[0];
      const newQuantity =
        existingRows.reduce((n, row) => n + row.quantity, 0) + dto.quantity;
      this.assertStock(newQuantity, stock, product.name);

      if (existingRows.length > 1) {
        await tx.shopCartItem.deleteMany({
          where: { id: { in: existingRows.slice(1).map((row) => row.id) } },
        });
      }
      if (existing) {
        await tx.shopCartItem.update({
          where: { id: existing.id },
          data: { quantity: newQuantity },
        });
      } else {
        await tx.shopCartItem.create({
          data: {
            storeId,
            productId: dto.productId,
            variantId: dto.variantId ?? null,
            quantity: dto.quantity,
          },
        });
      }
    });
    return this.get(storeId);
  }

  async updateItem(storeId: string, itemId: string, quantity: number) {
    await this.prisma.$transaction(async (tx) => {
      await lockShopStore(tx, storeId);
      const row = await tx.shopCartItem.findFirst({
        where: { id: itemId, storeId },
        include: { product: true, variant: true },
      });
      if (!row) throw new NotFoundException('Cart item not found');
      const stock = row.variant ? row.variant.stock : row.product.stock;
      // Lowering the quantity is always allowed, even when stock has since
      // dropped below it — that's how the merchant fixes the line.
      if (quantity > row.quantity)
        this.assertStock(quantity, stock, row.product.name);
      await tx.shopCartItem.update({
        where: { id: row.id },
        data: { quantity },
      });
    });
    return this.get(storeId);
  }

  async removeItem(storeId: string, itemId: string) {
    await this.prisma.$transaction(async (tx) => {
      await lockShopStore(tx, storeId);
      const { count } = await tx.shopCartItem.deleteMany({
        where: { id: itemId, storeId },
      });
      if (!count) throw new NotFoundException('Cart item not found');
    });
    return this.get(storeId);
  }

  async clear(storeId: string) {
    await this.prisma.$transaction(async (tx) => {
      await lockShopStore(tx, storeId);
      await tx.shopCartItem.deleteMany({ where: { storeId } });
    });
    return this.get(storeId);
  }

  private assertStock(quantity: number, stock: number, name: string) {
    if (quantity > MAX_LINE_QUANTITY) {
      throw new BadRequestException(
        `You can order at most ${MAX_LINE_QUANTITY} of one item at a time.`,
      );
    }
    if (stock <= 0) throw new ConflictException(`"${name}" is out of stock.`);
    if (quantity > stock) {
      throw new ConflictException(`Only ${stock} of "${name}" left in stock.`);
    }
  }
}
