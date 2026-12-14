import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ExpensePaymentMethod,
  InventoryItemKind,
  InventoryMovementType,
  MediaAssetPurpose,
  MediaAssetStatus,
  MerchantPurchase,
  MerchantPurchaseSource,
  Prisma,
  WarehouseProductKind,
  WarehouseProductStatus,
} from '@prisma/client';
import type { Response } from 'express';
import { dateInZone } from '../common/calendar-date.util';
import { assertPersistedMoney } from '../common/persisted-money';
import { PrismaService } from '../prisma/prisma.service';
import type { StoreAccess } from '../access/store-access.service';
import {
  attachReceipt,
  receiptPreviewPath,
} from '../common/media/attach-receipt.util';
import {
  MediaService,
  type WarehouseMediaUploadFile,
} from '../warehouse/media.service';
import {
  isWriteConflict,
  moveOnHandInTx,
} from '../warehouse/inventory-balance.util';
import { resolvePackagingUnitCosts } from '../warehouse/packaging-cost.util';
import { packagingUnitLabel } from '../warehouse/packaging-unit.util';
import type {
  CreatePurchaseDto,
  ListPurchasesDto,
  PurchaseItemType,
  PurchaseListResponseDto,
  PurchaseListTab,
  PurchaseResponseDto,
  PurchaseRowItemType,
  PurchaseUploadResponseDto,
  UpdatePurchaseDto,
} from './dto/purchases.dto';
import {
  createPurchaseExpense,
  purchaseExpenseTitle,
} from './purchase-expense.util';
import { money } from './shop-pricing.util';

const PURCHASE_INCLUDE = {
  expense: { select: { id: true, paymentMethod: true, receiptUrl: true } },
  image: { select: { id: true } },
} satisfies Prisma.MerchantPurchaseInclude;

type PurchaseRow = Prisma.MerchantPurchaseGetPayload<{
  include: typeof PURCHASE_INCLUDE;
}>;

const DEFAULT_PAGE_SIZE = 50;
const NAMED_UNIT_LABEL = 'piece';

const STOCK_IN_USE =
  'Part of this stock is already reserved, sold or marked damaged, so this purchase can’t be reduced. Adjust the stock first.';

/** Where a manual purchase's units go. */
interface PurchaseTarget {
  warehouseProductId: string | null;
  warehouseVariantId: string | null;
  packagingMaterialId: string | null;
  productName: string;
  unitLabel: string;
  imageUrl: string | null;
  inventoryItemId: string | null;
  supplierNames: string[];
}

// A purchases-list row groups every purchase of the same product from the
// same source. Keys are stable, URL-safe, and say where the product lives:
//   m_<warehouseProductId>   manual purchase of the merchant's own product
//   p_<packagingMaterialId>  manual purchase of the merchant's packaging
//   s_<shopProductId>        delivered Zomaal Shop product
//   mn_/sn_<base64url name>  product has since been deleted — grouped by name
function legacyGroupKey(
  p: Pick<
    MerchantPurchase,
    | 'source'
    | 'warehouseProductId'
    | 'packagingMaterialId'
    | 'shopProductId'
    | 'productName'
    | 'currency'
  >,
) {
  if (p.source === MerchantPurchaseSource.MANUAL && p.warehouseProductId)
    return `m_${p.warehouseProductId}`;
  if (p.source === MerchantPurchaseSource.MANUAL && p.packagingMaterialId)
    return `p_${p.packagingMaterialId}`;
  if (p.source === MerchantPurchaseSource.SHOP && p.shopProductId)
    return `s_${p.shopProductId}`;
  const prefix = p.source === MerchantPurchaseSource.MANUAL ? 'mn_' : 'sn_';
  return prefix + Buffer.from(p.productName, 'utf8').toString('base64url');
}

function groupKey(p: Parameters<typeof legacyGroupKey>[0]) {
  return `${legacyGroupKey(p)}~${p.currency}`;
}

function whereForKey(
  storeId: string,
  key: string,
): Prisma.MerchantPurchaseWhereInput {
  const delimiter = key.lastIndexOf('~');
  if (delimiter !== -1) {
    const currency = key.slice(delimiter + 1);
    if (!/^[A-Z]{3}$/.test(currency))
      throw new NotFoundException('Purchase group not found');
    return { ...whereForKey(storeId, key.slice(0, delimiter)), currency };
  }
  const [prefix, ...rest] = key.split('_');
  const value = rest.join('_');
  if (!value) throw new NotFoundException('Purchase group not found');
  switch (prefix) {
    case 'm':
      return {
        storeId,
        source: MerchantPurchaseSource.MANUAL,
        warehouseProductId: value,
      };
    case 'p':
      return {
        storeId,
        source: MerchantPurchaseSource.MANUAL,
        packagingMaterialId: value,
      };
    case 's':
      return {
        storeId,
        source: MerchantPurchaseSource.SHOP,
        shopProductId: value,
      };
    case 'mn':
      return {
        storeId,
        source: MerchantPurchaseSource.MANUAL,
        warehouseProductId: null,
        packagingMaterialId: null,
        productName: Buffer.from(value, 'base64url').toString('utf8'),
      };
    case 'sn':
      return {
        storeId,
        source: MerchantPurchaseSource.SHOP,
        shopProductId: null,
        productName: Buffer.from(value, 'base64url').toString('utf8'),
      };
    default:
      throw new NotFoundException('Purchase group not found');
  }
}

function sourceLabel(source: MerchantPurchaseSource): 'External' | 'In App' {
  return source === MerchantPurchaseSource.SHOP ? 'In App' : 'External';
}

function sourceTab(source: MerchantPurchaseSource): 'EXTERNAL' | 'IN_APP' {
  return source === MerchantPurchaseSource.SHOP ? 'IN_APP' : 'EXTERNAL';
}

/** True for an External purchase typed by name (no product/packaging link). */
function isNamed(
  p: Pick<
    MerchantPurchase,
    | 'source'
    | 'warehouseProductId'
    | 'warehouseVariantId'
    | 'packagingMaterialId'
  >,
) {
  return (
    p.source === MerchantPurchaseSource.MANUAL &&
    !p.warehouseProductId &&
    !p.warehouseVariantId &&
    !p.packagingMaterialId
  );
}

/** Zomaal Shop deliveries are credited as packaging. */
function itemType(
  p: Pick<
    MerchantPurchase,
    | 'source'
    | 'packagingMaterialId'
    | 'warehouseProductId'
    | 'warehouseVariantId'
  >,
): PurchaseRowItemType {
  if (p.packagingMaterialId || p.source === MerchantPurchaseSource.SHOP)
    return 'PACKAGING';
  return p.warehouseProductId || p.warehouseVariantId ? 'PRODUCT' : 'OTHER';
}

function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function quantityLabel(quantity: number, unitLabel: string) {
  return `${quantity} ${unitLabel}`.trim();
}

@Injectable()
export class PurchasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly media: MediaService,
  ) {}

  /**
   * Purchases List: one card per purchase (newest first), the Total Purchase
   * Cost card in store currency and the per-tab counts. Tab totals and
   * counts follow the same dates and search.
   */
  async list(
    access: Pick<StoreAccess, 'storeId' | 'baseCurrency'>,
    query: ListPurchasesDto = {},
  ): Promise<PurchaseListResponseDto> {
    const { storeId, baseCurrency } = access;
    const source = this.resolveSource(query.tab, query.source);
    const range = this.dateRange(query);
    const search = query.search?.trim() || undefined;
    const baseWhere: Prisma.MerchantPurchaseWhereInput = {
      storeId,
      ...(range ? { purchaseDate: range } : {}),
      ...(search
        ? { productName: { contains: search, mode: 'insensitive' } }
        : {}),
    };
    const where: Prisma.MerchantPurchaseWhereInput = {
      ...baseWhere,
      ...(source ? { source } : {}),
    };
    const page = query.page ?? 1;
    const limit = query.limit ?? DEFAULT_PAGE_SIZE;

    const [rows, totals, byCurrency] = await Promise.all([
      this.prisma.merchantPurchase.findMany({
        where,
        include: PURCHASE_INCLUDE,
        orderBy: [
          { purchaseDate: 'desc' },
          { createdAt: 'desc' },
          { id: 'desc' },
        ],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.sourceTotals(storeId, baseCurrency, range, search),
      this.prisma.merchantPurchase.groupBy({
        by: ['currency'],
        where,
        _sum: { totalCost: true },
        orderBy: { currency: 'asc' },
      }),
    ]);

    const selected = totals.filter((t) => !source || t.source === source);
    const sum = <K extends 'count' | 'quantity' | 'unconverted'>(
      list: typeof totals,
      key: K,
    ) => list.reduce((acc, t) => acc + t[key], 0);
    const totalCost = selected.reduce(
      (acc, t) => acc.plus(t.storeCurrencyTotal),
      new Prisma.Decimal(0),
    );
    const purchaseCount = sum(selected, 'count');
    const legacyByCurrency = byCurrency.map((g) => ({
      currency: g.currency,
      amount: (g._sum.totalCost ?? new Prisma.Decimal(0)).toFixed(2),
    }));
    const count = (s: MerchantPurchaseSource) =>
      totals.find((t) => t.source === s)?.count ?? 0;

    return {
      summary: {
        totalPurchaseCost: totalCost.toFixed(2),
        currency: baseCurrency,
        itemCount: sum(selected, 'quantity'),
        purchaseCount,
        unconvertedCount: sum(selected, 'unconverted'),
        counts: {
          all: sum(totals, 'count'),
          external: count(MerchantPurchaseSource.MANUAL),
          inApp: count(MerchantPurchaseSource.SHOP),
        },
        totalSpent:
          legacyByCurrency.length === 1
            ? legacyByCurrency[0].amount
            : legacyByCurrency.length === 0
              ? '0.00'
              : null,
        totalSpentByCurrency: legacyByCurrency,
        totalItems: sum(selected, 'quantity'),
      },
      items: rows.map((r) => this.toResponse(r)),
      pagination: {
        total: purchaseCount,
        page,
        limit,
        totalPages: Math.ceil(purchaseCount / limit),
      },
    };
  }

  /** Purchase Details: date, quantity, price and receipt of one purchase. */
  async get(storeId: string, id: string): Promise<PurchaseResponseDto> {
    const row = await this.prisma.merchantPurchase.findFirst({
      where: { id, storeId },
      include: PURCHASE_INCLUDE,
    });
    if (!row) throw new NotFoundException('Purchase not found');
    return this.toResponse(row);
  }

  async uploadImage(
    storeId: string,
    file?: WarehouseMediaUploadFile,
  ): Promise<PurchaseUploadResponseDto> {
    return this.uploadResponse(
      await this.media.uploadForStore(
        storeId,
        MediaAssetPurpose.PURCHASE_IMAGE,
        file,
      ),
    );
  }

  async uploadReceipt(
    storeId: string,
    file?: WarehouseMediaUploadFile,
  ): Promise<PurchaseUploadResponseDto> {
    return this.uploadResponse(
      await this.media.uploadForStore(storeId, MediaAssetPurpose.RECEIPT, file),
    );
  }

  async streamImage(storeId: string, id: string, response: Response) {
    const asset = await this.prisma.mediaAsset.findFirst({
      where: {
        storeId,
        merchantPurchaseId: id,
        merchantPurchase: { storeId },
      },
      select: { id: true },
    });
    if (!asset) throw new NotFoundException('Purchase image not found');
    return this.media.streamForStore(storeId, asset.id, response);
  }

  async streamReceipt(storeId: string, id: string, response: Response) {
    const row = await this.prisma.merchantPurchase.findFirst({
      where: { id, storeId },
      select: { expenseId: true },
    });
    const asset = row?.expenseId
      ? await this.prisma.mediaAsset.findFirst({
          where: { storeId, expenseId: row.expenseId },
          select: { id: true },
        })
      : null;
    if (!asset) throw new NotFoundException('Receipt not found');
    return this.media.streamForStore(storeId, asset.id, response);
  }

  async group(storeId: string, key: string) {
    const rows = await this.prisma.merchantPurchase.findMany({
      where: whereForKey(storeId, key),
      include: PURCHASE_INCLUDE,
      orderBy: [{ purchaseDate: 'desc' }, { createdAt: 'desc' }],
    });
    if (!rows.length) throw new NotFoundException('Purchase group not found');
    const latest = rows[0];
    const totalQty = rows.reduce((sum, r) => sum + r.quantity, 0);
    return {
      key,
      source: latest.source,
      sourceLabel: sourceLabel(latest.source),
      itemType: itemType(latest),
      productName: latest.productName,
      imageUrl: rows.map(purchaseImageUrl).find((url) => url !== null) ?? null,
      unitLabel: latest.unitLabel,
      quantityLabel: quantityLabel(totalQty, latest.unitLabel),
      warehouseProductId: latest.warehouseProductId,
      packagingMaterialId: latest.packagingMaterialId,
      shopProductId: latest.shopProductId,
      totalQuantity: totalQty,
      totalCost:
        new Set(rows.map((r) => r.currency)).size === 1
          ? rows
              .reduce((sum, r) => sum.plus(r.totalCost), new Prisma.Decimal(0))
              .toFixed(2)
          : null,
      currency:
        new Set(rows.map((r) => r.currency)).size === 1
          ? latest.currency
          : null,
      totalCostByCurrency: [...new Set(rows.map((r) => r.currency))].map(
        (currency) => ({
          currency,
          amount: rows
            .filter((r) => r.currency === currency)
            .reduce((sum, r) => sum.plus(r.totalCost), new Prisma.Decimal(0))
            .toFixed(2),
        }),
      ),
      editable: latest.source === MerchantPurchaseSource.MANUAL,
      history: rows.map((r) => this.toHistoryRow(r)),
    };
  }

  async create(
    access: StoreAccess,
    dto: CreatePurchaseDto,
  ): Promise<PurchaseResponseDto> {
    const { storeId } = access;
    if (dto.packagingMaterialId && dto.warehouseProductId) {
      throw new BadRequestException(
        'Choose either a product or a packaging item, not both.',
      );
    }
    const linked = !!(dto.packagingMaterialId || dto.warehouseProductId);
    if (!linked && dto.warehouseVariantId) {
      throw new BadRequestException(
        'warehouseVariantId needs its warehouseProductId.',
      );
    }
    // Add Purchase records what was bought outside the app by name. It is a
    // cost record only; stock is updated from the product itself.
    if (!linked && dto.addToStock === true) {
      throw new BadRequestException(
        'A purchase recorded by name can’t add stock. Update the stock from the product or packaging instead.',
      );
    }
    const target: PurchaseTarget = dto.packagingMaterialId
      ? await this.packagingTarget(storeId, dto.packagingMaterialId)
      : dto.warehouseProductId
        ? await this.productTarget(
            storeId,
            dto.warehouseProductId,
            dto.warehouseVariantId,
          )
        : this.namedTarget(dto.productName);
    const addToStock = linked ? (dto.addToStock ?? true) : false;
    const unitPrice = new Prisma.Decimal(dto.unitPrice);
    assertPersistedMoney(unitPrice, 'unitPrice');
    const totalCost = unitPrice.times(dto.quantity).toDecimalPlaces(2);
    assertPersistedMoney(totalCost, 'totalCost');
    const supplierName = linked
      ? this.selectedSupplier(dto.supplierName, target.supplierNames)
      : this.freeSupplier(dto.supplierName);
    const invoiceNumber = this.invoiceNumber(dto.invoiceNumber);
    const purchaseDate = this.parseDate(dto.purchaseDate, dto.timezone);
    const notes = dto.notes?.trim() || null;

    const row = await this.serializable(async (tx) => {
      const expense = await createPurchaseExpense(tx, {
        storeId,
        productName: target.productName,
        amount: totalCost,
        paymentMethod: dto.paymentMethod ?? ExpensePaymentMethod.CASH,
        spentAt: purchaseDate,
        notes,
        createdByUserId: access.userId,
        receiptUrl: dto.receiptAssetId
          ? receiptPreviewPath(dto.receiptAssetId)
          : null,
      });
      if (dto.receiptAssetId) {
        await attachReceipt(tx, storeId, dto.receiptAssetId, {
          expenseId: expense.id,
        });
      }
      const created = await tx.merchantPurchase.create({
        data: {
          storeId,
          source: MerchantPurchaseSource.MANUAL,
          warehouseProductId: target.warehouseProductId,
          warehouseVariantId: target.warehouseVariantId,
          packagingMaterialId: target.packagingMaterialId,
          supplierName,
          invoiceNumber,
          productName: target.productName,
          unitLabel: target.unitLabel,
          imageUrl: target.imageUrl,
          quantity: dto.quantity,
          unitPrice,
          totalCost,
          currency: access.baseCurrency,
          purchaseDate,
          notes,
          createdByUserId: access.userId,
          stockAdded: addToStock,
          expenseId: expense.id,
        },
        select: { id: true },
      });
      if (dto.imageAssetId) {
        await attachPurchaseImage(tx, storeId, dto.imageAssetId, created.id);
      }
      if (addToStock) {
        await moveOnHandInTx(
          tx,
          storeId,
          target.inventoryItemId ??
            (await this.ensureInventoryItem(tx, storeId, target)),
          {
            type: InventoryMovementType.PURCHASE_RECEIVED,
            quantityDelta: dto.quantity,
            reason: 'Stock bought (manual purchase)',
            referenceType: 'MERCHANT_PURCHASE',
            referenceId: created.id,
            idempotencyKey: `purchase:${created.id}`,
          },
        );
      }
      return tx.merchantPurchase.findUniqueOrThrow({
        where: { id: created.id },
        include: PURCHASE_INCLUDE,
      });
    });
    return this.toResponse(row);
  }

  async update(
    storeId: string,
    id: string,
    dto: UpdatePurchaseDto,
  ): Promise<PurchaseResponseDto> {
    const result = await this.serializable(async (tx) => {
      const row = await this.requireEditable(storeId, id, tx);
      const named = isNamed(row);
      if (dto.productName !== undefined && !named) {
        throw new BadRequestException(
          'This purchase is linked to a product or packaging item; its name follows that item.',
        );
      }
      const productName = dto.productName ?? row.productName;
      const quantity = dto.quantity ?? row.quantity;
      const unitPrice =
        dto.unitPrice !== undefined
          ? new Prisma.Decimal(dto.unitPrice)
          : row.unitPrice;
      assertPersistedMoney(unitPrice, 'unitPrice');
      const totalCost = unitPrice.times(quantity).toDecimalPlaces(2);
      assertPersistedMoney(totalCost, 'totalCost');
      const supplierName =
        dto.supplierName === undefined
          ? row.supplierName
          : named
            ? this.freeSupplier(dto.supplierName)
            : this.selectedSupplier(
                dto.supplierName,
                await this.targetSuppliers(tx, storeId, row),
              );
      const invoiceNumber =
        dto.invoiceNumber === undefined
          ? row.invoiceNumber
          : this.invoiceNumber(dto.invoiceNumber);
      const purchaseDate =
        dto.purchaseDate !== undefined
          ? this.parseDate(dto.purchaseDate, dto.timezone)
          : row.purchaseDate;
      const notes =
        dto.notes !== undefined ? dto.notes?.trim() || null : row.notes;
      const delta = quantity - row.quantity;
      const inventoryItemId =
        row.stockAdded && delta !== 0 ? await this.stockItemId(row, tx) : null;
      const previousReceipt =
        dto.receiptAssetId !== undefined && row.expenseId
          ? await tx.mediaAsset.findUnique({
              where: { expenseId: row.expenseId },
              select: { id: true },
            })
          : null;
      const replacedReceipt =
        previousReceipt && previousReceipt.id !== dto.receiptAssetId
          ? previousReceipt
          : null;
      const previousImage =
        dto.imageAssetId !== undefined
          ? await tx.mediaAsset.findUnique({
              where: { merchantPurchaseId: id },
              select: { id: true },
            })
          : null;
      const replacedImage =
        previousImage && previousImage.id !== dto.imageAssetId
          ? previousImage
          : null;

      if (inventoryItemId) {
        await this.moveStock(tx, storeId, inventoryItemId, delta, {
          reason: 'Manual purchase quantity changed',
          referenceId: id,
        });
      }

      let expenseId = row.expenseId;
      if (expenseId) {
        if (replacedReceipt) {
          await tx.mediaAsset.update({
            where: { id: replacedReceipt.id },
            data: { expenseId: null },
          });
        }
        if (dto.receiptAssetId && dto.receiptAssetId !== previousReceipt?.id) {
          await attachReceipt(tx, storeId, dto.receiptAssetId, { expenseId });
        }
        await tx.expense.update({
          where: { id: expenseId },
          data: {
            title: purchaseExpenseTitle(productName),
            amount: totalCost,
            spentAt: purchaseDate,
            notes,
            ...(dto.paymentMethod ? { paymentMethod: dto.paymentMethod } : {}),
            ...(dto.receiptAssetId !== undefined
              ? {
                  receiptUrl: dto.receiptAssetId
                    ? receiptPreviewPath(dto.receiptAssetId)
                    : null,
                }
              : {}),
          },
        });
      } else {
        const expense = await createPurchaseExpense(tx, {
          storeId,
          productName,
          amount: totalCost,
          paymentMethod: dto.paymentMethod ?? ExpensePaymentMethod.CASH,
          spentAt: purchaseDate,
          notes,
          createdByUserId: row.createdByUserId,
          receiptUrl: dto.receiptAssetId
            ? receiptPreviewPath(dto.receiptAssetId)
            : null,
        });
        expenseId = expense.id;
        if (dto.receiptAssetId) {
          await attachReceipt(tx, storeId, dto.receiptAssetId, { expenseId });
        }
      }

      if (replacedImage) {
        await tx.mediaAsset.update({
          where: { id: replacedImage.id },
          data: { merchantPurchaseId: null },
        });
      }
      if (dto.imageAssetId && dto.imageAssetId !== previousImage?.id) {
        await attachPurchaseImage(tx, storeId, dto.imageAssetId, id);
      }

      const updated = await tx.merchantPurchase.update({
        where: { id },
        data: {
          productName,
          supplierName,
          invoiceNumber,
          quantity,
          unitPrice,
          totalCost,
          purchaseDate,
          notes,
          expenseId,
        },
        include: PURCHASE_INCLUDE,
      });
      return { updated, replaced: [replacedReceipt, replacedImage] };
    });

    for (const asset of result.replaced) {
      if (asset) {
        await this.media.deleteAttachedAsset(asset.id).catch(() => undefined);
      }
    }
    return this.toResponse(result.updated);
  }

  async remove(storeId: string, id: string) {
    const assets = await this.serializable(async (tx) => {
      const row = await this.requireEditable(storeId, id, tx);
      const inventoryItemId = row.stockAdded
        ? await this.stockItemId(row, tx)
        : null;
      const receipt = row.expenseId
        ? await tx.mediaAsset.findUnique({
            where: { expenseId: row.expenseId },
            select: { id: true },
          })
        : null;
      const image = await tx.mediaAsset.findUnique({
        where: { merchantPurchaseId: id },
        select: { id: true },
      });

      if (inventoryItemId) {
        await this.moveStock(tx, storeId, inventoryItemId, -row.quantity, {
          reason: 'Manual purchase deleted',
          referenceId: id,
        });
      }
      await tx.merchantPurchase.delete({ where: { id } });
      if (row.expenseId) {
        await tx.expense.delete({ where: { id: row.expenseId } });
      }
      return [receipt, image];
    });

    for (const asset of assets) {
      if (asset) {
        await this.media.deleteAttachedAsset(asset.id).catch(() => undefined);
      }
    }
    return { message: 'Purchase deleted' };
  }

  // "Select Product" sheet: the merchant's own active, non-bundle products
  // (with their variants) and active packaging, each with available stock
  // (on hand − reserved − damaged) and a suggested unit purchase price.
  async productOptions(
    storeId: string,
    search?: string,
    type?: PurchaseItemType,
  ) {
    const nameFilter = search
      ? { contains: search.trim(), mode: 'insensitive' as const }
      : undefined;
    const store = await this.prisma.store.findUniqueOrThrow({
      where: { id: storeId },
      select: { baseCurrency: true },
    });

    const products =
      type === 'PACKAGING'
        ? []
        : await this.prisma.warehouseProduct.findMany({
            where: {
              storeId,
              kind: WarehouseProductKind.STANDARD,
              status: { not: WarehouseProductStatus.ARCHIVED },
              ...(nameFilter ? { name: nameFilter } : {}),
            },
            orderBy: { name: 'asc' },
            take: 50,
            select: {
              id: true,
              name: true,
              supplierNames: true,
              media: {
                orderBy: { position: 'asc' },
                take: 1,
                select: { id: true },
              },
              variants: {
                orderBy: [{ isDefault: 'desc' }, { position: 'asc' }],
                select: {
                  id: true,
                  title: true,
                  price: true,
                  costPrice: true,
                  inventoryItem: {
                    select: {
                      balances: {
                        select: { onHand: true, reserved: true, damaged: true },
                      },
                    },
                  },
                },
              },
            },
          });

    const packaging =
      type === 'PRODUCT'
        ? []
        : await this.prisma.packagingMaterial.findMany({
            where: {
              storeId,
              isActive: true,
              ...(nameFilter ? { name: nameFilter } : {}),
            },
            orderBy: { name: 'asc' },
            take: 50,
            select: {
              id: true,
              name: true,
              supplierNames: true,
              unit: true,
              imageObjectName: true,
              inventoryItem: {
                select: {
                  balances: {
                    select: { onHand: true, reserved: true, damaged: true },
                  },
                },
              },
            },
          });
    const packagingCosts = await resolvePackagingUnitCosts(
      this.prisma,
      packaging.map((p) => p.id),
    );

    const available = (
      balances: { onHand: number; reserved: number; damaged: number }[] = [],
    ) => balances.reduce((s, b) => s + b.onHand - b.reserved - b.damaged, 0);

    return [
      ...products.map((p) => {
        const variants = p.variants.map((v) => ({
          id: v.id,
          title: v.title,
          price: money(v.price),
          costPrice: money(v.costPrice),
          stock: available(v.inventoryItem?.balances),
        }));
        const first = p.variants[0];
        return {
          itemType: 'PRODUCT' as const,
          id: p.id,
          name: p.name,
          supplierNames: p.supplierNames,
          imageUrl: p.media[0]
            ? `/warehouse/media/${p.media[0].id}/content`
            : null,
          unit: null,
          price: money(first?.price),
          // Suggested unit purchase price for the Add Purchase form.
          costPrice: money(first?.costPrice),
          currency: store.baseCurrency,
          stock: variants.reduce((sum, v) => sum + v.stock, 0),
          variants,
        };
      }),
      ...packaging.map((m) => ({
        itemType: 'PACKAGING' as const,
        id: m.id,
        name: m.name,
        supplierNames: m.supplierNames,
        imageUrl: m.imageObjectName
          ? `/warehouse/packaging/${m.id}/image`
          : null,
        unit: m.unit,
        price: null,
        // Last price paid for it, if any.
        costPrice: money(packagingCosts.get(m.id)),
        currency: store.baseCurrency,
        stock: available(m.inventoryItem?.balances),
        variants: [],
      })),
    ].sort((a, b) => a.name.localeCompare(b.name));
  }

  private resolveSource(
    tab?: PurchaseListTab,
    source?: MerchantPurchaseSource,
  ): MerchantPurchaseSource | undefined {
    if (tab && tab !== 'ALL') {
      return tab === 'FROM_SHOP' || tab === 'IN_APP'
        ? MerchantPurchaseSource.SHOP
        : MerchantPurchaseSource.MANUAL;
    }
    return source;
  }

  /** Local calendar days [from, to] as UTC instants [gte, lt). */
  private dateRange(query: {
    from?: string;
    to?: string;
    timezone?: string;
  }): { gte?: Date; lt?: Date } | null {
    if (!query.from && !query.to) return null;
    const timezone = query.timezone ?? 'UTC';
    if (query.from && query.to && query.from > query.to) {
      throw new BadRequestException('from must be on or before to');
    }
    return {
      ...(query.from ? { gte: dateInZone(query.from, timezone) } : {}),
      ...(query.to ? { lt: dateInZone(nextDay(query.to), timezone) } : {}),
    };
  }

  /**
   * Count, quantity and store-currency cost per source. A row in another
   * currency (a Zomaal Shop order priced in the Shop currency) counts its
   * Purchase costs expense, which was converted to store currency when the
   * order was delivered. Rows without either are reported as unconverted.
   */
  private async sourceTotals(
    storeId: string,
    baseCurrency: string,
    range: { gte?: Date; lt?: Date } | null,
    search?: string,
  ) {
    const conditions = [Prisma.sql`p."storeId" = ${storeId}`];
    if (range?.gte)
      conditions.push(Prisma.sql`p."purchaseDate" >= ${range.gte}`);
    if (range?.lt) conditions.push(Prisma.sql`p."purchaseDate" < ${range.lt}`);
    if (search) {
      const pattern = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      conditions.push(Prisma.sql`p."productName" ILIKE ${pattern}`);
    }
    const rows = await this.prisma.$queryRaw<
      {
        source: MerchantPurchaseSource;
        count: number;
        quantity: bigint | null;
        total: Prisma.Decimal | null;
        unconverted: number;
      }[]
    >`
      SELECT p."source" AS "source",
             COUNT(*)::int AS "count",
             SUM(p."quantity")::bigint AS "quantity",
             SUM(CASE WHEN p."currency" = ${baseCurrency} THEN p."totalCost"
                      ELSE e."amount" END) AS "total",
             (COUNT(*) FILTER (
               WHERE p."currency" <> ${baseCurrency} AND e."id" IS NULL
             ))::int AS "unconverted"
      FROM "MerchantPurchase" p
      LEFT JOIN "Expense" e ON e."id" = p."expenseId"
      WHERE ${Prisma.join(conditions, ' AND ')}
      GROUP BY p."source"`;
    return rows.map((r) => ({
      source: r.source,
      count: r.count,
      quantity: Number(r.quantity ?? 0),
      storeCurrencyTotal: new Prisma.Decimal(r.total ?? 0),
      unconverted: r.unconverted,
    }));
  }

  private namedTarget(name: string | undefined): PurchaseTarget {
    const productName = name?.trim();
    if (!productName) throw new BadRequestException('productName is required');
    return {
      warehouseProductId: null,
      warehouseVariantId: null,
      packagingMaterialId: null,
      supplierNames: [],
      productName,
      unitLabel: NAMED_UNIT_LABEL,
      imageUrl: null,
      inventoryItemId: null,
    };
  }

  private freeSupplier(value: string | undefined): string | null {
    if (value === undefined) return null;
    const name = value.trim();
    if (!name) throw new BadRequestException('supplierName cannot be blank');
    return name;
  }

  private uploadResponse(asset: {
    id: string;
    contentType: string;
    sizeBytes: number;
    expiresAt: string | null;
  }): PurchaseUploadResponseDto {
    return {
      id: asset.id,
      contentType: asset.contentType,
      sizeBytes: asset.sizeBytes,
      expiresAt: asset.expiresAt,
    };
  }

  private async productTarget(
    storeId: string,
    productId: string,
    variantId?: string,
  ): Promise<PurchaseTarget> {
    const product = await this.prisma.warehouseProduct.findFirst({
      where: {
        id: productId,
        storeId,
        status: { not: WarehouseProductStatus.ARCHIVED },
      },
      select: {
        id: true,
        name: true,
        supplierNames: true,
        kind: true,
        media: { orderBy: { position: 'asc' }, take: 1, select: { id: true } },
        variants: {
          orderBy: [{ isDefault: 'desc' }, { position: 'asc' }],
          select: { id: true, inventoryItem: { select: { id: true } } },
        },
      },
    });
    if (!product) throw new NotFoundException('Product not found');
    if (product.kind === WarehouseProductKind.BUNDLE) {
      throw new BadRequestException(
        'Bundles are made from other products — record purchases for the products inside it.',
      );
    }
    const variant = variantId
      ? product.variants.find((v) => v.id === variantId)
      : product.variants.length === 1
        ? product.variants[0]
        : undefined;
    if (!variant) {
      throw new BadRequestException(
        variantId
          ? 'This variant does not belong to the product.'
          : 'This product has several variants — choose which one you bought (warehouseVariantId).',
      );
    }
    return {
      warehouseProductId: product.id,
      warehouseVariantId: variant.id,
      packagingMaterialId: null,
      supplierNames: product.supplierNames ?? [],
      productName: product.name,
      unitLabel: 'piece',
      imageUrl: product.media[0]
        ? `/warehouse/media/${product.media[0].id}/content`
        : null,
      inventoryItemId: variant.inventoryItem?.id ?? null,
    };
  }

  private async packagingTarget(
    storeId: string,
    packagingMaterialId: string,
  ): Promise<PurchaseTarget> {
    const material = await this.prisma.packagingMaterial.findFirst({
      where: { id: packagingMaterialId, storeId, isActive: true },
      select: {
        id: true,
        name: true,
        supplierNames: true,
        unit: true,
        imageObjectName: true,
        inventoryItem: { select: { id: true } },
      },
    });
    if (!material) throw new NotFoundException('Packaging not found');
    return {
      warehouseProductId: null,
      warehouseVariantId: null,
      packagingMaterialId: material.id,
      supplierNames: material.supplierNames ?? [],
      productName: material.name,
      unitLabel: packagingUnitLabel(material.unit, 1),
      imageUrl: material.imageObjectName
        ? `/warehouse/packaging/${material.id}/image`
        : null,
      inventoryItemId: material.inventoryItem?.id ?? null,
    };
  }

  private async ensureInventoryItem(
    tx: Prisma.TransactionClient,
    storeId: string,
    target: PurchaseTarget,
  ): Promise<string> {
    const item = target.packagingMaterialId
      ? await tx.inventoryItem.upsert({
          where: { packagingMaterialId: target.packagingMaterialId },
          create: {
            storeId,
            kind: InventoryItemKind.PACKAGING_MATERIAL,
            packagingMaterialId: target.packagingMaterialId,
          },
          update: {},
          select: { id: true },
        })
      : await tx.inventoryItem.upsert({
          where: { variantId: target.warehouseVariantId! },
          create: {
            storeId,
            kind: InventoryItemKind.PRODUCT_VARIANT,
            variantId: target.warehouseVariantId,
          },
          update: {},
          select: { id: true },
        });
    return item.id;
  }

  /** The inventory item a purchase added stock to; null once it is gone. */
  private async stockItemId(
    row: MerchantPurchase,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<string | null> {
    if (!row.packagingMaterialId && !row.warehouseVariantId) return null;
    const item = await tx.inventoryItem.findFirst({
      where: row.packagingMaterialId
        ? { packagingMaterialId: row.packagingMaterialId }
        : { variantId: row.warehouseVariantId },
      select: { id: true },
    });
    return item?.id ?? null;
  }

  private async moveStock(
    tx: Prisma.TransactionClient,
    storeId: string,
    inventoryItemId: string,
    quantityDelta: number,
    ref: { reason: string; referenceId: string },
  ) {
    try {
      await moveOnHandInTx(tx, storeId, inventoryItemId, {
        type: InventoryMovementType.PURCHASE_RECEIVED,
        quantityDelta,
        reason: ref.reason,
        referenceType: 'MERCHANT_PURCHASE',
        referenceId: ref.referenceId,
      });
    } catch (error) {
      if (error instanceof BadRequestException && quantityDelta < 0) {
        throw new ConflictException(STOCK_IN_USE);
      }
      throw error;
    }
  }

  private async serializable<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.prisma.$transaction(fn, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        if (!isWriteConflict(error)) throw error;
        if (attempt === 3) {
          throw new ConflictException(
            'Stock changed at the same time; please try again.',
          );
        }
      }
    }
  }

  private async requireEditable(
    storeId: string,
    id: string,
    tx: Prisma.TransactionClient = this.prisma,
  ) {
    const row = await tx.merchantPurchase.findFirst({
      where: { id, storeId },
    });
    if (!row) throw new NotFoundException('Purchase not found');
    if (row.source === MerchantPurchaseSource.SHOP) {
      throw new ForbiddenException(
        'Purchases from the Zomaal Shop are recorded automatically and can’t be edited.',
      );
    }
    return row;
  }

  private selectedSupplier(
    value: string | undefined,
    names: string[],
  ): string | null {
    if (value === undefined) return null;
    const name = value.trim();
    if (!name || !names.includes(name))
      throw new BadRequestException(
        'Choose a supplier from this item supplierNames',
      );
    return name;
  }

  private invoiceNumber(value: string | undefined): string | null {
    if (value === undefined) return null;
    const invoice = value.trim();
    if (!invoice)
      throw new BadRequestException('invoiceNumber cannot be blank');
    return invoice;
  }

  private async targetSuppliers(
    tx: Prisma.TransactionClient,
    storeId: string,
    row: MerchantPurchase,
  ): Promise<string[]> {
    const target = row.warehouseProductId
      ? await tx.warehouseProduct.findFirst({
          where: { id: row.warehouseProductId, storeId },
          select: { supplierNames: true },
        })
      : row.packagingMaterialId
        ? await tx.packagingMaterial.findFirst({
            where: { id: row.packagingMaterialId, storeId },
            select: { supplierNames: true },
          })
        : null;
    return target?.supplierNames ?? [];
  }

  private parseDate(value: string, timezone = 'UTC') {
    if (typeof value !== 'string')
      throw new BadRequestException('purchaseDate must be a valid date');
    // A date-only Purchase Date is that calendar day on the phone.
    const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? dateInZone(value, timezone)
      : new Date(value);
    if (Number.isNaN(date.getTime()))
      throw new BadRequestException('purchaseDate must be a valid date');
    if (date.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
      throw new BadRequestException('purchaseDate can’t be in the future');
    }
    return date;
  }

  /** Figma Purchases History row. */
  private toHistoryRow(r: PurchaseRow) {
    const unit = money(r.unitPrice);
    return {
      id: r.id,
      source: r.source,
      sourceLabel: sourceLabel(r.source),
      date: r.purchaseDate.toISOString(),
      purchaseDate: r.purchaseDate.toISOString(),
      quantity: r.quantity,
      quantityLabel: quantityLabel(r.quantity, r.unitLabel),
      unitLabel: r.unitLabel,
      /** Figma "Box Price" — same as unit purchase price. */
      boxPrice: unit,
      unitPrice: unit,
      totalCost: money(r.totalCost),
      currency: r.currency,
      supplierName: r.supplierName,
      invoiceNumber: r.invoiceNumber,
      notes: r.notes,
      warehouseVariantId: r.warehouseVariantId,
      stockAdded: r.stockAdded,
      expenseId: r.expenseId,
      paymentMethod: r.expense?.paymentMethod ?? null,
      receiptUrl: r.expense?.receiptUrl ?? null,
      receiptImageUrl: r.expense?.receiptUrl
        ? `/purchases/${r.id}/receipt`
        : null,
      imageUrl: purchaseImageUrl(r),
      editable: r.source === MerchantPurchaseSource.MANUAL,
      createdAt: r.createdAt.toISOString(),
    };
  }

  private toResponse(r: PurchaseRow): PurchaseResponseDto {
    const unit = money(r.unitPrice)!;
    return {
      id: r.id,
      source: r.source,
      tab: sourceTab(r.source),
      sourceLabel: sourceLabel(r.source),
      itemType: itemType(r),
      groupKey: groupKey(r),
      warehouseProductId: r.warehouseProductId,
      warehouseVariantId: r.warehouseVariantId,
      packagingMaterialId: r.packagingMaterialId,
      shopProductId: r.shopProductId,
      productName: r.productName,
      unitLabel: r.unitLabel,
      imageUrl: purchaseImageUrl(r),
      quantity: r.quantity,
      quantityLabel: quantityLabel(r.quantity, r.unitLabel),
      unitPrice: unit,
      boxPrice: unit,
      totalCost: money(r.totalCost)!,
      currency: r.currency,
      purchaseDate: r.purchaseDate.toISOString(),
      supplierName: r.supplierName,
      invoiceNumber: r.invoiceNumber,
      notes: r.notes,
      stockAdded: r.stockAdded,
      expenseId: r.expenseId,
      paymentMethod: r.expense?.paymentMethod ?? null,
      receiptUrl: r.expense?.receiptUrl ?? null,
      receiptImageUrl: r.expense?.receiptUrl
        ? `/purchases/${r.id}/receipt`
        : null,
      editable: r.source === MerchantPurchaseSource.MANUAL,
      createdAt: r.createdAt.toISOString(),
    };
  }
}

/** A photo added on Add Purchase wins over the item image snapshot. */
function purchaseImageUrl(r: PurchaseRow): string | null {
  return r.image ? `/purchases/${r.id}/image` : r.imageUrl;
}

/**
 * Attaches a PURCHASE_IMAGE upload (POST /purchases/images) to a purchase:
 * TEMPORARY -> ATTACHED, clears the 24h expiry, sets the owner. Scoped to the
 * store and to unexpired, unattached uploads.
 */
async function attachPurchaseImage(
  tx: Prisma.TransactionClient,
  storeId: string,
  assetId: string,
  merchantPurchaseId: string,
): Promise<void> {
  const result = await tx.mediaAsset.updateMany({
    where: {
      id: assetId,
      storeId,
      purpose: MediaAssetPurpose.PURCHASE_IMAGE,
      status: MediaAssetStatus.TEMPORARY,
      expiresAt: { gt: new Date() },
    },
    data: {
      status: MediaAssetStatus.ATTACHED,
      expiresAt: null,
      merchantPurchaseId,
    },
  });
  if (result.count === 0) {
    throw new BadRequestException(
      'Image not found, already used, or expired. Upload it again.',
    );
  }
}
