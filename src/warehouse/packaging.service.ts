import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  InventoryBucket,
  InventoryItemKind,
  InventoryMovementType,
  MediaAssetPurpose,
  MediaAssetStatus,
  PackagingAutoOrderStatus,
  PackagingUnit,
  Prisma,
  ShopOrderStatus,
  ShopProductStatus,
} from '@prisma/client';
import { signalPackagingStockChanged } from '../common/packaging-stock-signal';
import { PrismaService } from '../prisma/prisma.service';
import { orderNumberLabel } from '../zomaal-shop/shop-pricing.util';
import {
  removedLink,
  resolvePackagingShopLinks,
  type PackagingShopLink,
} from './packaging-shop-link.util';
import type {
  AddShopPackagingDto,
  CreatePackagingDto,
  PackagingListQueryDto,
  PackagingSource,
  PackagingStockStatus,
  UpdatePackagingDto,
} from './dto/packaging.dto';
import type {
  OwnedPackagingMaterialResponseDto,
  PackagingAutoOrderStateDto,
  PackagingMaterialDetailResponseDto,
  PackagingSummaryResponseDto,
} from './dto/packaging-response.dto';
import { MediaService } from './media.service';
import { WarehouseStoreService } from './warehouse-store.service';

const MATERIAL_INCLUDE = {
  inventoryItem: { include: { balances: true } },
  _count: { select: { requirements: true } },
} satisfies Prisma.PackagingMaterialInclude;

type MaterialRow = Prisma.PackagingMaterialGetPayload<{
  include: typeof MATERIAL_INCLUDE;
}>;

const OPEN_SHOP_ORDER_STATUSES: ShopOrderStatus[] = [
  ShopOrderStatus.PENDING,
  ShopOrderStatus.CONFIRMED,
  ShopOrderStatus.SHIPPED,
];

const VARIANT_SELECT = {
  id: true,
  title: true,
  productCode: true,
  optionValues: {
    select: {
      value: {
        select: {
          value: true,
          position: true,
          option: { select: { name: true, position: true } },
        },
      },
    },
  },
} satisfies Prisma.WarehouseVariantSelect;

type VariantRow = Prisma.WarehouseVariantGetPayload<{
  select: typeof VARIANT_SELECT;
}>;

function toVariantSummary(v: VariantRow) {
  return {
    id: v.id,
    title: v.title,
    productCode: v.productCode,
    options: v.optionValues
      .map((ov) => ov.value)
      .sort((a, b) => a.option.position - b.option.position)
      .map((value) => ({ name: value.option.name, value: value.value })),
  };
}

export interface DeliveredPackagingPurchase {
  zomaalShopVariantId: string;
  name: string;
  sku?: string;
  imageObjectName?: string;
  quantity: number;
  deliveryReference: string;
}

@Injectable()
export class PackagingService {
  private readonly logger = new Logger(PackagingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: WarehouseStoreService,
    private readonly media: MediaService,
  ) {}

  async listOwned(
    userId: string,
    query: PackagingListQueryDto = {},
  ): Promise<OwnedPackagingMaterialResponseDto[]> {
    const store = await this.stores.requireStore(userId);
    const materials = await this.prisma.packagingMaterial.findMany({
      where: {
        storeId: store.id,
        isActive: true,
        ...(query.search
          ? {
              OR: [
                { name: { contains: query.search, mode: 'insensitive' } },
                { sku: { contains: query.search, mode: 'insensitive' } },
              ],
            }
          : {}),
        ...(query.source === 'SHOP'
          ? { zomaalShopVariantId: { not: null } }
          : query.source === 'MANUAL'
            ? { zomaalShopVariantId: null }
            : {}),
      },
      include: MATERIAL_INCLUDE,
      orderBy: { name: 'asc' },
    });
    const links = await resolvePackagingShopLinks(
      this.prisma,
      materials.map((m) => m.zomaalShopVariantId),
    );
    return materials
      .map((m) => toListItem(m, links))
      .filter(
        (item) => !query.stockStatus || item.stockStatus === query.stockStatus,
      );
  }

  async get(
    userId: string,
    id: string,
  ): Promise<PackagingMaterialDetailResponseDto> {
    const store = await this.stores.requireStore(userId);
    return this.detail(store.id, id);
  }

  /** Auto Packaging header: chip counts and the "N items need reordering" banner. */
  async summary(userId: string): Promise<PackagingSummaryResponseDto> {
    const store = await this.stores.requireStore(userId);
    const materials = await this.prisma.packagingMaterial.findMany({
      where: { storeId: store.id, isActive: true },
      select: {
        minimumLevel: true,
        autoOrderEnabled: true,
        inventoryItem: {
          select: {
            balances: {
              select: { onHand: true, reserved: true, damaged: true },
            },
          },
        },
      },
    });
    const counts = { IN_STOCK: 0, LOW_STOCK: 0, OUT_OF_STOCK: 0 };
    for (const m of materials) {
      const available = (m.inventoryItem?.balances ?? []).reduce(
        (sum, b) => sum + b.onHand - b.reserved - b.damaged,
        0,
      );
      counts[packagingStockStatus(available, m.minimumLevel)] += 1;
    }
    return {
      total: materials.length,
      inStock: counts.IN_STOCK,
      lowStock: counts.LOW_STOCK,
      outOfStock: counts.OUT_OF_STOCK,
      needsReorder: counts.LOW_STOCK + counts.OUT_OF_STOCK,
      autoOrderEnabled: materials.filter((m) => m.autoOrderEnabled).length,
    };
  }

  /**
   * "Add to my packaging" from the Zomaal Shop before buying: a SHOP
   * packaging item with 0 stock, keyed like the delivery credit (variant id,
   * else product id), so a later delivery adds stock to this same item.
   * Re-adding returns the existing item (and restores an archived one).
   */
  async addFromShop(
    userId: string,
    dto: AddShopPackagingDto,
  ): Promise<PackagingMaterialDetailResponseDto & { created: boolean }> {
    const store = await this.stores.requireStore(userId);
    const product = await this.prisma.shopProduct.findFirst({
      where: {
        id: dto.shopProductId,
        status: ShopProductStatus.ACTIVE,
        category: { isActive: true },
      },
      select: {
        id: true,
        name: true,
        sku: true,
        images: {
          orderBy: { sortOrder: 'asc' },
          take: 1,
          select: { objectName: true },
        },
        variants: {
          where: { isActive: true },
          select: { id: true, sku: true },
        },
      },
    });
    if (!product) throw new NotFoundException('Shop product not found');
    let catalogId = product.id;
    let sku = product.sku;
    if (product.variants.length > 0) {
      const variant = product.variants.find((v) => v.id === dto.shopVariantId);
      if (!variant) {
        throw new BadRequestException(
          dto.shopVariantId
            ? 'This variant is not available for the product.'
            : 'Choose a variant (shopVariantId) for this product.',
        );
      }
      catalogId = variant.id;
      sku = variant.sku ?? product.sku;
    } else if (dto.shopVariantId) {
      throw new BadRequestException('This product has no variants.');
    }

    const result = await this.prisma
      .$transaction(
        async (tx) => {
          const existing = await tx.packagingMaterial.findUnique({
            where: {
              storeId_zomaalShopVariantId: {
                storeId: store.id,
                zomaalShopVariantId: catalogId,
              },
            },
            select: { id: true, isActive: true },
          });
          if (existing?.isActive) return { id: existing.id, created: false };
          const location = await tx.warehouseLocation.upsert({
            where: { storeId_code: { storeId: store.id, code: 'MAIN' } },
            create: {
              storeId: store.id,
              code: 'MAIN',
              name: 'Main Warehouse',
              isDefault: true,
            },
            update: {},
          });
          const material = await tx.packagingMaterial.upsert({
            where: {
              storeId_zomaalShopVariantId: {
                storeId: store.id,
                zomaalShopVariantId: catalogId,
              },
            },
            create: {
              storeId: store.id,
              zomaalShopVariantId: catalogId,
              name: product.name,
              sku,
              imageObjectName: product.images[0]?.objectName ?? null,
            },
            update: { isActive: true },
            select: { id: true },
          });
          await tx.inventoryItem.upsert({
            where: { packagingMaterialId: material.id },
            create: {
              storeId: store.id,
              kind: InventoryItemKind.PACKAGING_MATERIAL,
              packagingMaterialId: material.id,
              balances: { create: { locationId: location.id, onHand: 0 } },
            },
            update: {},
          });
          return { id: material.id, created: !existing };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      )
      .catch(async (error: unknown) => {
        // Two taps at once: the loser hits the unique key; return the winner.
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2002' || error.code === 'P2034')
        ) {
          const winner = await this.prisma.packagingMaterial.findUnique({
            where: {
              storeId_zomaalShopVariantId: {
                storeId: store.id,
                zomaalShopVariantId: catalogId,
              },
            },
            select: { id: true },
          });
          if (winner) return { id: winner.id, created: false };
        }
        throw error;
      });
    return {
      ...(await this.detail(store.id, result.id)),
      created: result.created,
    };
  }

  /** "Add packaging item": packaging the merchant bought outside Zomaal Shop. */
  async create(
    userId: string,
    dto: CreatePackagingDto,
  ): Promise<PackagingMaterialDetailResponseDto> {
    const store = await this.stores.requireStore(userId);
    const openingStock = dto.openingStock ?? 0;
    const id = await this.prisma.$transaction(async (tx) => {
      const material = await tx.packagingMaterial.create({
        data: {
          storeId: store.id,
          name: dto.name,
          supplierNames: dto.supplierNames,
          sku: dto.sku || null,
          unit: dto.unit ?? PackagingUnit.PIECES,
          minimumLevel: dto.minimumLevel ?? 0,
          lowStockAlert: dto.lowStockAlert ?? true,
        },
      });
      const location = await tx.warehouseLocation.upsert({
        where: { storeId_code: { storeId: store.id, code: 'MAIN' } },
        create: {
          storeId: store.id,
          code: 'MAIN',
          name: 'Main Warehouse',
          isDefault: true,
        },
        update: {},
      });
      await tx.inventoryItem.create({
        data: {
          storeId: store.id,
          kind: InventoryItemKind.PACKAGING_MATERIAL,
          packagingMaterialId: material.id,
          balances: {
            create: { locationId: location.id, onHand: openingStock },
          },
          ...(openingStock > 0
            ? {
                movements: {
                  create: {
                    locationId: location.id,
                    type: InventoryMovementType.OPENING_BALANCE,
                    bucket: InventoryBucket.ON_HAND,
                    quantityDelta: openingStock,
                    resultingQuantity: openingStock,
                    reason:
                      'Initial stock entered when the packaging was added',
                    idempotencyKey: `opening:${material.id}`,
                  },
                },
              }
            : {}),
        },
      });
      if (dto.imageUploadId) {
        await attachImage(tx, store.id, material.id, dto.imageUploadId);
      }
      return material.id;
    });
    return this.detail(store.id, id);
  }

  async update(
    userId: string,
    id: string,
    dto: UpdatePackagingDto,
  ): Promise<PackagingMaterialDetailResponseDto> {
    const store = await this.stores.requireStore(userId);
    const material = await this.requireActive(store.id, id);
    const changesCatalogFields =
      dto.name !== undefined ||
      dto.sku !== undefined ||
      dto.imageUploadId !== undefined;
    if (material.zomaalShopVariantId && changesCatalogFields) {
      throw new BadRequestException(
        'Name, SKU and photo of Zomaal Shop packaging come from the shop catalog and cannot be edited',
      );
    }

    const previousImage = await this.prisma.$transaction(async (tx) => {
      // Serialize replacements on this material before reading its attachment.
      // The update also takes this lock for metadata-only requests.
      await tx.$queryRaw`SELECT id FROM "PackagingMaterial" WHERE id = ${id} FOR UPDATE`;
      const currentImage = await tx.mediaAsset.findUnique({
        where: { packagingMaterialId: id },
        select: { id: true },
      });
      await tx.packagingMaterial.update({
        where: { id },
        data: {
          name: dto.name,
          supplierNames: dto.supplierNames,
          sku: dto.sku === undefined ? undefined : dto.sku || null,
          unit: dto.unit,
          minimumLevel: dto.minimumLevel,
          lowStockAlert: dto.lowStockAlert,
        },
      });
      if (dto.imageUploadId === undefined) return;
      // A replay of the currently attached upload is already complete.
      if (dto.imageUploadId && currentImage?.id === dto.imageUploadId) return;
      if (currentImage) {
        await tx.mediaAsset.update({
          where: { id: currentImage.id },
          data: { packagingMaterialId: null },
        });
      }
      if (dto.imageUploadId) {
        await attachImage(tx, store.id, id, dto.imageUploadId);
      } else {
        await tx.packagingMaterial.update({
          where: { id },
          data: { imageObjectName: null },
        });
      }
      return currentImage;
    });

    if (dto.minimumLevel !== undefined) signalPackagingStockChanged(store.id);
    if (dto.imageUploadId !== undefined && previousImage) {
      await this.media
        .deleteAttachedAsset(previousImage.id)
        .catch((err: Error) =>
          this.logger.warn(
            `Old packaging image ${previousImage.id} not deleted: ${err.message}`,
          ),
        );
    }
    return this.detail(store.id, id);
  }

  /**
   * Hides the material. Its stock history is kept, and a later Zomaal Shop
   * delivery of the same item makes it active again.
   */
  async archive(userId: string, id: string): Promise<{ archived: true }> {
    const store = await this.stores.requireStore(userId);
    await this.requireActive(store.id, id);
    const products = await this.prisma.productPackagingRequirement.findMany({
      // A deleted product keeps its requirements for history but no longer
      // uses the material.
      where: { packagingMaterialId: id, product: { deletedAt: null } },
      distinct: ['productId'],
      select: { productId: true },
    });
    if (products.length > 0) {
      throw new ConflictException(
        `This packaging is used by ${products.length} product${products.length === 1 ? '' : 's'}. Remove it from ${products.length === 1 ? 'that product' : 'those products'} first.`,
      );
    }
    await this.prisma.packagingMaterial.update({
      where: { id },
      data: { isActive: false },
    });
    return { archived: true };
  }

  private async requireActive(storeId: string, id: string) {
    const material = await this.prisma.packagingMaterial.findFirst({
      where: { id, storeId, isActive: true },
      select: { id: true, zomaalShopVariantId: true },
    });
    if (!material) throw new NotFoundException('Packaging not found');
    return material;
  }

  private async detail(
    storeId: string,
    id: string,
  ): Promise<PackagingMaterialDetailResponseDto> {
    const material = await this.prisma.packagingMaterial.findFirst({
      where: { id, storeId, isActive: true },
      include: {
        ...MATERIAL_INCLUDE,
        requirements: {
          where: { product: { deletedAt: null } },
          select: {
            quantityPerUnit: true,
            product: {
              select: {
                id: true,
                name: true,
                media: {
                  orderBy: { position: 'asc' },
                  take: 1,
                  select: { id: true },
                },
                variants: {
                  orderBy: [{ isDefault: 'desc' }, { position: 'asc' }],
                  select: VARIANT_SELECT,
                },
              },
            },
            variant: { select: VARIANT_SELECT },
          },
          orderBy: { product: { name: 'asc' } },
        },
      },
    });
    if (!material) throw new NotFoundException('Packaging not found');
    const balances = material.inventoryItem?.balances ?? [];
    const links = await resolvePackagingShopLinks(this.prisma, [
      material.zomaalShopVariantId,
    ]);
    return {
      ...toListItem(material, links),
      reserved: balances.reduce((sum, b) => sum + b.reserved, 0),
      damaged: balances.reduce((sum, b) => sum + b.damaged, 0),
      products: material.requirements.map((r) => ({
        productId: r.product.id,
        productName: r.product.name,
        imageUrl: r.product.media[0]
          ? `/warehouse/media/${r.product.media[0].id}/content`
          : null,
        variantId: r.variant?.id ?? null,
        variantTitle: r.variant?.title ?? null,
        quantityPerUnit: r.quantityPerUnit,
        variants: (r.variant ? [r.variant] : r.product.variants).map(
          toVariantSummary,
        ),
      })),
      autoOrderState: await this.autoOrderState(material),
    };
  }

  private async autoOrderState(material: {
    id: string;
    autoOrderEnabled: boolean;
    autoOrderQuantity: number | null;
    zomaalShopVariantId: string | null;
  }): Promise<PackagingAutoOrderStateDto> {
    const [open, last] = await Promise.all([
      this.prisma.packagingAutoOrder.findFirst({
        where: {
          packagingMaterialId: material.id,
          status: PackagingAutoOrderStatus.PLACED,
          shopOrder: { status: { in: OPEN_SHOP_ORDER_STATUSES } },
        },
        orderBy: { createdAt: 'desc' },
        include: {
          shopOrder: { select: { id: true, number: true, status: true } },
        },
      }),
      this.prisma.packagingAutoOrder.findFirst({
        where: { packagingMaterialId: material.id },
        orderBy: { createdAt: 'desc' },
        include: {
          shopOrder: { select: { id: true, number: true, status: true } },
        },
      }),
    ]);
    const order = (a: typeof open) =>
      a?.shopOrder
        ? {
            id: a.shopOrder.id,
            orderNumber: orderNumberLabel(a.shopOrder.number),
            status: a.shopOrder.status,
          }
        : null;
    return {
      supported: !!material.zomaalShopVariantId,
      enabled: material.autoOrderEnabled,
      quantity: material.autoOrderQuantity,
      openOrder: open
        ? {
            ...order(open)!,
            quantity: open.quantity,
            placedAt: open.createdAt.toISOString(),
          }
        : null,
      lastAttempt: last
        ? {
            status: last.status,
            quantity: last.quantity,
            failureCode: last.failureCode,
            failureMessage: last.failureMessage,
            order: order(last),
            createdAt: last.createdAt.toISOString(),
          }
        : null,
    };
  }

  async requireImageObject(userId: string, packagingMaterialId: string) {
    const store = await this.stores.requireStore(userId);
    const material = await this.prisma.packagingMaterial.findFirst({
      where: {
        id: packagingMaterialId,
        storeId: store.id,
        isActive: true,
        imageObjectName: { not: null },
      },
      select: { imageObjectName: true },
    });
    if (!material?.imageObjectName) {
      throw new NotFoundException('Packaging image not found');
    }
    return material.imageObjectName;
  }

  async creditDeliveredPurchase(
    storeId: string,
    item: DeliveredPackagingPurchase,
  ) {
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw new Error(
        'Delivered packaging quantity must be a positive integer',
      );
    }
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const movement = await this.prisma.$transaction(
          async (tx) => {
            const location = await tx.warehouseLocation.upsert({
              where: { storeId_code: { storeId, code: 'MAIN' } },
              create: {
                storeId,
                code: 'MAIN',
                name: 'Main Warehouse',
                isDefault: true,
              },
              update: {},
            });
            const material = await tx.packagingMaterial.upsert({
              where: {
                storeId_zomaalShopVariantId: {
                  storeId,
                  zomaalShopVariantId: item.zomaalShopVariantId,
                },
              },
              create: {
                storeId,
                zomaalShopVariantId: item.zomaalShopVariantId,
                name: item.name,
                sku: item.sku,
                imageObjectName: item.imageObjectName,
              },
              update: {
                name: item.name,
                sku: item.sku,
                imageObjectName: item.imageObjectName,
                isActive: true,
              },
            });
            const inventoryItem = await tx.inventoryItem.upsert({
              where: { packagingMaterialId: material.id },
              create: {
                storeId,
                kind: InventoryItemKind.PACKAGING_MATERIAL,
                packagingMaterialId: material.id,
              },
              update: {},
            });
            const priorMovement = await tx.inventoryMovement.findUnique({
              where: {
                inventoryItemId_idempotencyKey: {
                  inventoryItemId: inventoryItem.id,
                  idempotencyKey: `shop-delivery:${item.deliveryReference}`,
                },
              },
            });
            if (priorMovement) return priorMovement;
            const balance = await tx.inventoryBalance.upsert({
              where: {
                inventoryItemId_locationId: {
                  inventoryItemId: inventoryItem.id,
                  locationId: location.id,
                },
              },
              create: {
                inventoryItemId: inventoryItem.id,
                locationId: location.id,
                onHand: item.quantity,
              },
              update: {
                onHand: { increment: item.quantity },
                version: { increment: 1 },
              },
            });
            return tx.inventoryMovement.create({
              data: {
                inventoryItemId: inventoryItem.id,
                locationId: location.id,
                type: InventoryMovementType.PACKAGING_RECEIVED,
                bucket: InventoryBucket.ON_HAND,
                quantityDelta: item.quantity,
                resultingQuantity: balance.onHand,
                reason: 'Packaging received from a delivered Zomaal Shop order',
                referenceType: 'ZOMAAL_SHOP_DELIVERY',
                referenceId: item.deliveryReference,
                idempotencyKey: `shop-delivery:${item.deliveryReference}`,
              },
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
        signalPackagingStockChanged(storeId);
        return movement;
      } catch (error) {
        if (!isWriteConflict(error) || attempt === 3) throw error;
      }
    }
    throw new Error('Unable to credit packaging inventory');
  }
}

export function packagingStockStatus(
  available: number,
  minimumLevel: number,
): PackagingStockStatus {
  if (available <= 0) return 'OUT_OF_STOCK';
  if (available <= minimumLevel) return 'LOW_STOCK';
  return 'IN_STOCK';
}

function toListItem(
  material: MaterialRow,
  links: Map<string, PackagingShopLink>,
): OwnedPackagingMaterialResponseDto {
  const balances = material.inventoryItem?.balances ?? [];
  const onHand = balances.reduce((sum, b) => sum + b.onHand, 0);
  const available = balances.reduce(
    (sum, b) => sum + b.onHand - b.reserved - b.damaged,
    0,
  );
  const source: PackagingSource = material.zomaalShopVariantId
    ? 'SHOP'
    : 'MANUAL';
  return {
    id: material.id,
    source,
    zomaalShopVariantId: material.zomaalShopVariantId,
    name: material.name,
    supplierNames: material.supplierNames ?? [],
    sku: material.sku,
    unit: material.unit,
    imageUrl: material.imageObjectName
      ? `/warehouse/packaging/${material.id}/image`
      : null,
    inventoryItemId: material.inventoryItem?.id ?? null,
    onHand,
    available,
    minimumLevel: material.minimumLevel,
    lowStockAlert: material.lowStockAlert,
    stockStatus: packagingStockStatus(available, material.minimumLevel),
    usedInProducts: material._count.requirements,
    shop: material.zomaalShopVariantId
      ? (links.get(material.zomaalShopVariantId) ?? removedLink())
      : null,
    autoOrder: {
      enabled: material.autoOrderEnabled,
      quantity: material.autoOrderQuantity,
    },
    createdAt: material.createdAt.toISOString(),
    updatedAt: material.updatedAt.toISOString(),
  };
}

async function attachImage(
  tx: Prisma.TransactionClient,
  storeId: string,
  packagingMaterialId: string,
  uploadId: string,
) {
  const asset = await tx.mediaAsset.findFirst({
    where: {
      id: uploadId,
      storeId,
      status: MediaAssetStatus.TEMPORARY,
      purpose: MediaAssetPurpose.PACKAGING,
      expiresAt: { gt: new Date() },
    },
    select: { id: true, objectName: true },
  });
  if (!asset) {
    throw new BadRequestException(
      `Image ${uploadId} cannot be attached as PACKAGING`,
    );
  }
  await tx.mediaAsset.update({
    where: { id: asset.id },
    data: {
      status: MediaAssetStatus.ATTACHED,
      expiresAt: null,
      packagingMaterialId,
    },
  });
  await tx.packagingMaterial.update({
    where: { id: packagingMaterialId },
    data: { imageObjectName: asset.objectName },
  });
}

function isWriteConflict(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2034'
  );
}
