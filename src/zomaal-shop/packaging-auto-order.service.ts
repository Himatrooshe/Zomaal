import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  NotificationCategory,
  NotificationSeverity,
  PackagingAutoOrderStatus,
  Prisma,
  ShopOrderStatus,
} from '@prisma/client';
import type { Subscription } from 'rxjs';
import type { StoreAccess } from '../access/store-access.service';
import { PERMISSIONS } from '../access/permissions';
import { SubscriptionService } from '../billing/subscription.service';
import { PLAN_FEATURES } from '../billing/plan-features';
import { packagingStockChanged } from '../common/packaging-stock-signal';
import { PrismaService } from '../prisma/prisma.service';
import type { UpdatePackagingAutoOrderDto } from '../warehouse/dto/packaging.dto';
import type { PackagingMaterialDetailResponseDto } from '../warehouse/dto/packaging-response.dto';
import { PackagingService } from '../warehouse/packaging.service';
import { AutoOrderFailure } from './auto-order-failure';
import { CheckoutService } from './checkout.service';
import { lockShopStore } from './shop-lock.util';
import { orderNumberLabel } from './shop-pricing.util';

/** Notification type for Auto Order events (in-app, Inventory tab). */
export const PACKAGING_AUTO_ORDER_NOTIFICATION = 'PACKAGING_AUTO_ORDER';

const OPEN_STATUSES: ShopOrderStatus[] = [
  ShopOrderStatus.PENDING,
  ShopOrderStatus.CONFIRMED,
  ShopOrderStatus.SHIPPED,
];
const SIGNAL_DEBOUNCE_MS = 2_000;

export type AutoOrderOutcome =
  | 'DISABLED'
  | 'HEALTHY'
  | 'OPEN_ORDER'
  | 'PAUSED_AFTER_CANCEL'
  | 'PLACED'
  | 'FAILED'
  | 'FAILED_ALREADY_REPORTED';

export interface AutoOrderRunSummary {
  stores: number;
  materials: number;
  placed: number;
  failed: number;
}

/**
 * Auto Order for Zomaal Shop packaging. When a material's available stock is
 * at or below its minimum level, it places a Cash on Delivery Shop order for
 * the configured quantity, to the store's default Shop address.
 *
 * - One open auto-order per material: nothing new until it is delivered or
 *   cancelled.
 * - A cancelled auto-order pauses the material until stock is seen above the
 *   minimum again, or Auto Order is saved again (so cancelling sticks).
 * - When it can't order, the merchant is told why once per reason per
 *   low-stock episode; it keeps retrying on the next stock change.
 *
 * Checks and order placement run in one transaction under the Shop store
 * lock, so concurrent triggers (several instances, signals, the scheduled
 * sweep) can never place two orders for the same episode.
 */
@Injectable()
export class PackagingAutoOrderService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PackagingAutoOrderService.name);
  private subscription?: Subscription;
  private readonly pending = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly checkout: CheckoutService,
    private readonly subscriptions: SubscriptionService,
    private readonly packaging: PackagingService,
  ) {}

  onModuleInit() {
    this.subscription = packagingStockChanged.subscribe(({ storeId }) =>
      this.schedule(storeId),
    );
  }

  onModuleDestroy() {
    this.subscription?.unsubscribe();
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
  }

  /** Debounced per store; reads committed stock after the change settles. */
  private schedule(storeId: string) {
    if (this.pending.has(storeId)) return;
    const timer = setTimeout(() => {
      this.pending.delete(storeId);
      this.evaluateStore(storeId).catch((error: Error) =>
        this.logger.error(
          `Auto Order check failed for store ${storeId}: ${error.message}`,
        ),
      );
    }, SIGNAL_DEBOUNCE_MS);
    timer.unref?.();
    this.pending.set(storeId, timer);
  }

  /** PUT /warehouse/packaging/:id/auto-order */
  async configure(
    access: StoreAccess,
    materialId: string,
    dto: UpdatePackagingAutoOrderDto,
  ): Promise<PackagingMaterialDetailResponseDto> {
    const material = await this.prisma.packagingMaterial.findFirst({
      where: { id: materialId, storeId: access.storeId, isActive: true },
      select: { id: true, zomaalShopVariantId: true, autoOrderQuantity: true },
    });
    if (!material) throw new NotFoundException('Packaging not found');
    if (dto.enabled && !material.zomaalShopVariantId) {
      throw new BadRequestException(
        'Auto Order works for Zomaal Shop packaging only. Use the low-stock alert for this item.',
      );
    }
    const quantity = dto.quantity ?? material.autoOrderQuantity;
    if (dto.enabled && !quantity) {
      throw new BadRequestException(
        'Set how many to order (quantity) to turn on Auto Order.',
      );
    }
    await this.prisma.packagingMaterial.update({
      where: { id: materialId },
      data: {
        autoOrderEnabled: dto.enabled,
        autoOrderQuantity: quantity ?? null,
        // Saving starts a new episode: a previously cancelled auto-order no
        // longer pauses this item.
        autoOrderArmedAt: new Date(),
      },
    });
    if (dto.enabled) await this.evaluateMaterial(access.storeId, materialId);
    return this.packaging.get(access.userId, materialId);
  }

  async evaluateStore(storeId: string): Promise<AutoOrderOutcome[]> {
    const materials = await this.prisma.packagingMaterial.findMany({
      where: { storeId, isActive: true, autoOrderEnabled: true },
      select: { id: true },
      orderBy: { name: 'asc' },
    });
    const outcomes: AutoOrderOutcome[] = [];
    for (const m of materials) {
      outcomes.push(await this.evaluateMaterial(storeId, m.id));
    }
    return outcomes;
  }

  /** Scheduled safety net: every store with Auto Order switched on. */
  async runAll(): Promise<AutoOrderRunSummary> {
    const stores = await this.prisma.packagingMaterial.findMany({
      where: { isActive: true, autoOrderEnabled: true },
      distinct: ['storeId'],
      select: { storeId: true },
    });
    const summary: AutoOrderRunSummary = {
      stores: stores.length,
      materials: 0,
      placed: 0,
      failed: 0,
    };
    for (const { storeId } of stores) {
      try {
        const outcomes = await this.evaluateStore(storeId);
        summary.materials += outcomes.length;
        summary.placed += outcomes.filter((o) => o === 'PLACED').length;
        summary.failed += outcomes.filter((o) => o === 'FAILED').length;
      } catch (error) {
        this.logger.error(
          `Auto Order sweep failed for store ${storeId}: ${String(error)}`,
        );
      }
    }
    return summary;
  }

  async evaluateMaterial(
    storeId: string,
    materialId: string,
  ): Promise<AutoOrderOutcome> {
    let failure: AutoOrderFailure | null = null;
    // Filled inside the transaction callback.
    const result: {
      decided?: AutoOrderOutcome;
      placed?: {
        orderId: string;
        orderNumber: number;
        quantity: number;
        name: string;
      };
    } = {};

    try {
      await this.prisma.$transaction(
        async (tx) => {
          await lockShopStore(tx, storeId);
          const state = await this.loadState(tx, storeId, materialId);
          if (state.decision) {
            result.decided = state.decision;
            if (state.decision === 'HEALTHY' && state.needsRearm) {
              await tx.packagingMaterial.update({
                where: { id: materialId },
                data: { autoOrderArmedAt: new Date() },
              });
            }
            return;
          }
          const m = state.material;
          await this.assertEntitled(storeId);
          if (!m.autoOrderQuantity) {
            throw new AutoOrderFailure(
              'QUANTITY_REQUIRED',
              'Set how many to order for Auto Order.',
            );
          }
          const target = await this.shopTarget(tx, m.zomaalShopVariantId!);
          const order = await this.checkout.placeAutoOrderInTx(tx, {
            storeId,
            productId: target.productId,
            variantId: target.variantId,
            quantity: m.autoOrderQuantity,
            note: `Auto Order for packaging "${m.name}" (stock ${state.available}, minimum ${m.minimumLevel}).`,
          });
          await tx.packagingAutoOrder.create({
            data: {
              storeId,
              packagingMaterialId: m.id,
              status: PackagingAutoOrderStatus.PLACED,
              quantity: m.autoOrderQuantity,
              shopOrderId: order.id,
            },
          });
          result.placed = {
            orderId: order.id,
            orderNumber: order.number,
            quantity: m.autoOrderQuantity,
            name: m.name,
          };
        },
        { timeout: 20_000 },
      );
    } catch (error) {
      if (!(error instanceof AutoOrderFailure)) throw error;
      failure = error;
    }

    if (result.placed) {
      await this.notifyPlaced(storeId, materialId, result.placed);
      return 'PLACED';
    }
    if (failure) return this.recordFailure(storeId, materialId, failure);
    return result.decided ?? 'DISABLED';
  }

  private async loadState(
    tx: Prisma.TransactionClient,
    storeId: string,
    materialId: string,
  ) {
    const material = await tx.packagingMaterial.findFirst({
      where: {
        id: materialId,
        storeId,
        isActive: true,
        autoOrderEnabled: true,
      },
      include: { inventoryItem: { include: { balances: true } } },
    });
    if (!material || !material.zomaalShopVariantId) {
      return { decision: 'DISABLED' as const };
    }
    const available = (material.inventoryItem?.balances ?? []).reduce(
      (sum, b) => sum + b.onHand - b.reserved - b.damaged,
      0,
    );
    const armedAt = material.autoOrderArmedAt ?? new Date(0);
    const latest = await tx.packagingAutoOrder.findFirst({
      where: { packagingMaterialId: materialId },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (available > material.minimumLevel) {
      return {
        decision: 'HEALTHY' as const,
        needsRearm: !!latest && latest.createdAt > armedAt,
      };
    }
    const open = await tx.packagingAutoOrder.findFirst({
      where: {
        packagingMaterialId: materialId,
        status: PackagingAutoOrderStatus.PLACED,
        shopOrder: { status: { in: OPEN_STATUSES } },
      },
      select: { id: true },
    });
    if (open) return { decision: 'OPEN_ORDER' as const };
    const lastPlaced = await tx.packagingAutoOrder.findFirst({
      where: {
        packagingMaterialId: materialId,
        status: PackagingAutoOrderStatus.PLACED,
        createdAt: { gt: armedAt },
      },
      orderBy: { createdAt: 'desc' },
      select: { shopOrder: { select: { status: true } } },
    });
    if (
      lastPlaced &&
      (!lastPlaced.shopOrder ||
        lastPlaced.shopOrder.status === ShopOrderStatus.CANCELLED)
    ) {
      return { decision: 'PAUSED_AFTER_CANCEL' as const };
    }
    return { decision: null, material, available };
  }

  private async assertEntitled(storeId: string) {
    const store = await this.prisma.store.findUniqueOrThrow({
      where: { id: storeId },
      select: { userId: true },
    });
    const state = await this.subscriptions.stateForOwner(store.userId);
    if (state.isReadOnly) {
      throw new AutoOrderFailure(
        'SUBSCRIPTION_INACTIVE',
        'Your Zomaal subscription is inactive, so Auto Order is paused.',
      );
    }
    if (!state.features.includes(PLAN_FEATURES.SHOP)) {
      throw new AutoOrderFailure(
        'PLAN_FEATURE_REQUIRED',
        'Your plan does not include the Zomaal Shop.',
      );
    }
  }

  /** zomaalShopVariantId is a ShopProductVariant id, else a ShopProduct id. */
  private async shopTarget(tx: Prisma.TransactionClient, catalogId: string) {
    const variant = await tx.shopProductVariant.findUnique({
      where: { id: catalogId },
      select: { id: true, productId: true },
    });
    if (variant) return { productId: variant.productId, variantId: variant.id };
    const product = await tx.shopProduct.findUnique({
      where: { id: catalogId },
      select: { id: true },
    });
    if (product) return { productId: product.id, variantId: null };
    throw new AutoOrderFailure(
      'SHOP_ITEM_REMOVED',
      'This item is no longer in the Zomaal Shop.',
    );
  }

  private async recordFailure(
    storeId: string,
    materialId: string,
    failure: AutoOrderFailure,
  ): Promise<AutoOrderOutcome> {
    const recorded = await this.prisma.$transaction(async (tx) => {
      await lockShopStore(tx, storeId);
      const material = await tx.packagingMaterial.findUnique({
        where: { id: materialId },
        select: { name: true, autoOrderArmedAt: true, autoOrderQuantity: true },
      });
      if (!material) return null;
      const lastPlaced = await tx.packagingAutoOrder.findFirst({
        where: {
          packagingMaterialId: materialId,
          status: PackagingAutoOrderStatus.PLACED,
        },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      const since = [material.autoOrderArmedAt, lastPlaced?.createdAt]
        .filter((d): d is Date => !!d)
        .reduce((a, b) => (a > b ? a : b), new Date(0));
      const already = await tx.packagingAutoOrder.findFirst({
        where: {
          packagingMaterialId: materialId,
          status: PackagingAutoOrderStatus.FAILED,
          failureCode: failure.code,
          createdAt: { gt: since },
        },
        select: { id: true },
      });
      if (already) return null;
      await tx.packagingAutoOrder.create({
        data: {
          storeId,
          packagingMaterialId: materialId,
          status: PackagingAutoOrderStatus.FAILED,
          quantity: material.autoOrderQuantity ?? 0,
          failureCode: failure.code,
          failureMessage: failure.message,
        },
      });
      return material.name;
    });
    if (recorded === null) return 'FAILED_ALREADY_REPORTED';
    await this.notify(storeId, {
      severity: NotificationSeverity.WARNING,
      title: `Auto Order couldn’t order ${recorded}`,
      message: `${failure.message} Auto Order stays on and will try again.`,
      materialId,
      metadata: { event: 'FAILED', failureCode: failure.code },
    });
    return 'FAILED';
  }

  private async notifyPlaced(
    storeId: string,
    materialId: string,
    placed: {
      orderId: string;
      orderNumber: number;
      quantity: number;
      name: string;
    },
  ) {
    const orderNumber = orderNumberLabel(placed.orderNumber);
    await this.notify(storeId, {
      severity: NotificationSeverity.INFO,
      title: `Auto Order placed: ${placed.quantity} × ${placed.name}`,
      message: `Stock was low, so we ordered ${placed.quantity} ${placed.name} from the Zomaal Shop (${orderNumber}), cash on delivery. You can cancel it while it is pending.`,
      materialId,
      metadata: {
        event: 'PLACED',
        shopOrderId: placed.orderId,
        orderNumber,
        quantity: placed.quantity,
      },
    });
  }

  /**
   * In-app notification (Inventory tab) for owner + staff with products.view.
   * One row per event; written directly so the notification type list stays
   * untouched. Never fails the caller.
   */
  private async notify(
    storeId: string,
    input: {
      severity: NotificationSeverity;
      title: string;
      message: string;
      materialId: string;
      metadata: Prisma.InputJsonObject;
    },
  ) {
    await this.prisma.notification
      .create({
        data: {
          storeId,
          type: PACKAGING_AUTO_ORDER_NOTIFICATION,
          severity: input.severity,
          category: NotificationCategory.INVENTORY,
          audiencePermission: PERMISSIONS.PRODUCTS_VIEW,
          title: input.title,
          message: input.message,
          entityType: 'PACKAGING_MATERIAL',
          entityId: input.materialId,
          metadata: input.metadata,
        },
      })
      .catch((error: Error) =>
        this.logger.warn(`Auto Order notification not saved: ${error.message}`),
      );
  }
}
