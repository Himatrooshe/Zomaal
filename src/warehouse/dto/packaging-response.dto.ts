import { ApiProperty } from '@nestjs/swagger';
import { PackagingUnit } from '@prisma/client';
import {
  PACKAGING_SOURCES,
  PACKAGING_STOCK_STATUSES,
  type PackagingSource,
  type PackagingStockStatus,
} from './packaging.dto';

export const SHOP_LINK_UNAVAILABLE_REASONS = [
  'SHOP_ITEM_REMOVED',
  'SHOP_ITEM_UNAVAILABLE',
  'VARIANT_REQUIRED',
  'OUT_OF_STOCK',
] as const;

export class PackagingShopLinkDto {
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description:
      'Open GET /shop/products/{shopProductId} (null once removed from the Shop).',
  })
  shopProductId: string | null;

  @ApiProperty({ nullable: true, type: String, format: 'uuid' })
  shopVariantId: string | null;

  @ApiProperty({ nullable: true, type: String, example: 'M · Brown' })
  variantLabel: string | null;

  @ApiProperty({ nullable: true, type: String }) size: string | null;
  @ApiProperty({ nullable: true, type: String }) color: string | null;
  @ApiProperty({ nullable: true, type: String, example: '#000000' })
  colorHex: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    example: '0.00',
    description: 'Current Shop unit price (pricing card).',
  })
  unitPrice: string | null;

  @ApiProperty({ nullable: true, type: String, example: '0.00' })
  compareAtPrice: string | null;

  @ApiProperty({ nullable: true, type: String, example: 'MAD' })
  currency: string | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Shop stock left.',
  })
  shopStock: number | null;

  @ApiProperty({ description: 'Can be ordered from the Shop right now.' })
  available: boolean;

  @ApiProperty({ nullable: true, enum: SHOP_LINK_UNAVAILABLE_REASONS })
  unavailableReason: (typeof SHOP_LINK_UNAVAILABLE_REASONS)[number] | null;
}

export class PackagingAutoOrderSettingsDto {
  @ApiProperty() enabled: boolean;
  @ApiProperty({ nullable: true, type: Number }) quantity: number | null;
}

export class OwnedPackagingMaterialResponseDto {
  @ApiProperty({ type: [String] })
  supplierNames: string[];
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    enum: PACKAGING_SOURCES,
    description:
      'SHOP = credited from a delivered Zomaal Shop purchase (name, SKU and photo come from the shop catalog). MANUAL = added by the merchant.',
  })
  source: PackagingSource;

  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Variant identifier from the Zomaal packaging shop catalog. Null for merchant-added packaging.',
    example: 'shop-box-large-brown',
  })
  zomaalShopVariantId: string | null;

  @ApiProperty({ example: 'Large corrugated box' })
  name: string;

  @ApiProperty({ nullable: true, type: String, example: 'BOX-LARGE-BROWN' })
  sku: string | null;

  @ApiProperty({ enum: PackagingUnit })
  unit: PackagingUnit;

  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Authenticated relative image URL. Null when there is no photo.',
    example: '/warehouse/packaging/2d5e2688-0818-429a-bb03-8351130c60ea/image',
  })
  imageUrl: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description:
      'Use with /warehouse/inventory/items/:id for Update stock (PUT …/stock) and stock history (GET …/movements).',
  })
  inventoryItemId: string | null;

  @ApiProperty({ description: 'Physical stock across locations.', example: 25 })
  onHand: number;

  @ApiProperty({
    description:
      'On-hand minus reserved and damaged quantities across locations.',
    example: 20,
  })
  available: number;

  @ApiProperty({ example: 10 })
  minimumLevel: number;

  @ApiProperty({ description: 'Auto Reorder Alert on/off.' })
  lowStockAlert: boolean;

  @ApiProperty({
    enum: PACKAGING_STOCK_STATUSES,
    description:
      'OUT_OF_STOCK when available ≤ 0, LOW_STOCK when available ≤ minimumLevel.',
  })
  stockStatus: PackagingStockStatus;

  @ApiProperty({ description: 'Products that use this packaging.' })
  usedInProducts: number;

  @ApiProperty({
    type: PackagingShopLinkDto,
    nullable: true,
    description:
      'Zomaal Shop item behind SHOP packaging: variant (colour/size dots), current price and whether it can be ordered. Null for MANUAL packaging.',
  })
  shop: PackagingShopLinkDto | null;

  @ApiProperty({ type: PackagingAutoOrderSettingsDto })
  autoOrder: PackagingAutoOrderSettingsDto;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;
}

export class VariantOptionValueDto {
  @ApiProperty({ example: 'Size' }) name: string;
  @ApiProperty({ example: 'M' }) value: string;
}

export class PackagingVariantSummaryDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() title: string;
  @ApiProperty({ nullable: true, type: String }) productCode: string | null;
  @ApiProperty({ type: [VariantOptionValueDto] })
  options: VariantOptionValueDto[];
}

export class PackagingProductUsageDto {
  @ApiProperty({ nullable: true, type: String })
  imageUrl: string | null;

  @ApiProperty({
    type: [PackagingVariantSummaryDto],
    description:
      'Variants that use this packaging: the one variant, or every variant for a product-level link.',
  })
  variants: PackagingVariantSummaryDto[];

  @ApiProperty({ format: 'uuid' })
  productId: string;

  @ApiProperty()
  productName: string;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description: 'Set when only one variant uses it; null = every variant.',
  })
  variantId: string | null;

  @ApiProperty({ nullable: true, type: String })
  variantTitle: string | null;

  @ApiProperty({
    description: 'Units of packaging used per unit of product sold.',
    example: 1,
  })
  quantityPerUnit: number;
}

export class PackagingAutoOrderOrderDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'ZS-1' }) orderNumber: string;
  @ApiProperty({
    enum: ['PENDING', 'CONFIRMED', 'SHIPPED', 'DELIVERED', 'CANCELLED'],
  })
  status: string;
}

export class PackagingAutoOrderOpenOrderDto extends PackagingAutoOrderOrderDto {
  @ApiProperty() quantity: number;
  @ApiProperty({ format: 'date-time' }) placedAt: string;
}

export class PackagingAutoOrderAttemptDto {
  @ApiProperty({ enum: ['PLACED', 'FAILED'] }) status: string;
  @ApiProperty() quantity: number;
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Why it could not order, e.g. ADDRESS_REQUIRED, OUT_OF_STOCK, SHOP_ITEM_UNAVAILABLE, COD_RESTRICTED, SUBSCRIPTION_INACTIVE.',
  })
  failureCode: string | null;
  @ApiProperty({ nullable: true, type: String }) failureMessage: string | null;
  @ApiProperty({ type: PackagingAutoOrderOrderDto, nullable: true })
  order: PackagingAutoOrderOrderDto | null;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class PackagingAutoOrderStateDto {
  @ApiProperty({
    description: 'Auto Order is only possible for Zomaal Shop packaging.',
  })
  supported: boolean;
  @ApiProperty() enabled: boolean;
  @ApiProperty({ nullable: true, type: Number }) quantity: number | null;
  @ApiProperty({
    type: PackagingAutoOrderOpenOrderDto,
    nullable: true,
    description:
      'The auto-order still in progress; no new one is placed until it is delivered or cancelled.',
  })
  openOrder: PackagingAutoOrderOpenOrderDto | null;
  @ApiProperty({ type: PackagingAutoOrderAttemptDto, nullable: true })
  lastAttempt: PackagingAutoOrderAttemptDto | null;
}

export class PackagingMaterialDetailResponseDto extends OwnedPackagingMaterialResponseDto {
  @ApiProperty()
  reserved: number;

  @ApiProperty()
  damaged: number;

  @ApiProperty({ type: [PackagingProductUsageDto] })
  products: PackagingProductUsageDto[];

  @ApiProperty({ type: PackagingAutoOrderStateDto })
  autoOrderState: PackagingAutoOrderStateDto;
}

export class PackagingSummaryResponseDto {
  @ApiProperty({ description: 'All chip count.' }) total: number;
  @ApiProperty() inStock: number;
  @ApiProperty({ description: 'Low Stock chip count.' }) lowStock: number;
  @ApiProperty({ description: 'Out of Stock chip count.' }) outOfStock: number;
  @ApiProperty({
    description: '"N items need reordering" banner: low + out of stock.',
  })
  needsReorder: number;
  @ApiProperty() autoOrderEnabled: number;
}

export class AddShopPackagingResponseDto extends PackagingMaterialDetailResponseDto {
  @ApiProperty({
    description: 'false when the Shop item was already in the packaging list.',
  })
  created: boolean;
}

export class ArchivePackagingResponseDto {
  @ApiProperty({ example: true })
  archived: boolean;
}
