import {
  MAX_QUERY_PAGE,
  strictInteger,
} from '../../common/query-transform.util';
import { SupplierNamesDto } from '../../common/dto/supplier-names.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { InventoryBarcodeType, WarehouseProductStatus } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class ProductOptionInputDto {
  @ApiProperty({
    description:
      'Display name of the option. Names are case-insensitively unique.',
    example: 'Size',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(50)
  name: string;

  @ApiProperty({
    description:
      'Ordered values shown in the UI. Values are case-insensitively unique within the option.',
    example: ['M', 'L', 'XL'],
    type: [String],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MinLength(1, { each: true })
  @MaxLength(50, { each: true })
  values: string[];
}

export class ProductVariantInputDto {
  @ApiProperty({
    type: [String],
    description: 'Values in the same order as the product options.',
    example: ['M', 'Black'],
  })
  @IsArray()
  @ArrayMaxSize(3)
  @IsString({ each: true })
  optionValues: string[];

  @ApiPropertyOptional({
    description:
      'Optional merchant SKU; unique across the authenticated store.',
    example: 'TSHIRT-M-BLACK',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  sku?: string;

  @ApiPropertyOptional({
    description:
      'Physical product barcode. A unique internal Code 128 value is generated when omitted.',
    example: 'SUPPLIER-TSHIRT-M-BLACK',
  })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  barcode?: string;

  @ApiPropertyOptional({
    enum: InventoryBarcodeType,
    description:
      'Omit when barcode is omitted. OTHER accepts merchant-specific codes.',
  })
  @IsOptional()
  @IsEnum(InventoryBarcodeType)
  barcodeType?: InventoryBarcodeType;

  @ApiProperty({
    example: 50,
    description: 'Retail price for this exact variant.',
  })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  price: number;

  @ApiPropertyOptional({
    example: 20,
    description: 'Uses the product-level costPrice when omitted.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  costPrice?: number;

  @ApiProperty({
    example: 10,
    description: 'Opening on-hand balance for this exact variant.',
  })
  @IsInt()
  @Min(0)
  stockQuantity: number;

  @ApiPropertyOptional({
    minimum: 0,
    default: 5,
    description: 'Uses the product-level threshold when omitted.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  lowStockAlertThreshold?: number;

  @ApiPropertyOptional({
    format: 'uuid',
    deprecated: true,
    description:
      'Deprecated: a product has one image (mainImageUploadId). Requests that send a variant image are rejected with 400.',
  })
  @IsOptional()
  @IsUUID()
  imageUploadId?: string;
}

export class ProductGiftInputDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Active variant belonging to another product in the same merchant store.',
  })
  @IsUUID()
  giftVariantId: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  quantity?: number;
}

export class ProductPackagingInputDto {
  @ApiProperty({
    format: 'uuid',
    description:
      'Owned material ID returned by GET /warehouse/packaging. A material can appear only once.',
  })
  @IsUUID()
  packagingMaterialId: string;

  @ApiProperty({
    minimum: 1,
    maximum: 1000,
    example: 1,
    description:
      'Units of this packaging material consumed per delivered product.',
  })
  @IsInt()
  @Min(1)
  @Max(1000)
  quantityPerUnit: number;
}

export class CreateWarehouseProductDto extends SupplierNamesDto {
  @ApiProperty({
    minLength: 8,
    maxLength: 100,
    example: 'mobile-create-018f8d5a',
    description:
      'Client-generated retry key. Resending the identical request returns the existing product; reusing it for changed data returns 409.',
  })
  @IsString()
  @MinLength(8)
  @MaxLength(100)
  idempotencyKey: string;

  @ApiProperty({ example: 'Premium Cotton T-Shirt' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name: string;

  @ApiPropertyOptional({
    example: 'Cotton T-shirt with size and colour options.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100000)
  description?: string;

  @ApiProperty({
    format: 'uuid',
    description: 'Active category returned by GET /warehouse/categories.',
  })
  @IsUUID()
  categoryId: string;

  @ApiPropertyOptional({
    enum: WarehouseProductStatus,
    default: 'ACTIVE',
    description:
      'Map the design status toggle to ACTIVE when on and DRAFT when off. Archive later with the archive endpoint.',
  })
  @IsOptional()
  @IsEnum(WarehouseProductStatus)
  status?: WarehouseProductStatus;

  @ApiProperty({
    format: 'uuid',
    description:
      'ID returned by POST /warehouse/media with purpose PRODUCT_MAIN. Required and single-use.',
  })
  @IsUUID()
  mainImageUploadId: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 0,
    deprecated: true,
    description:
      'Deprecated: a product has one image (mainImageUploadId). Omit it or send an empty array; any ID is rejected with 400.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(0, {
    message: 'A product has one image; use mainImageUploadId only',
  })
  @IsUUID('4', { each: true })
  galleryImageUploadIds?: string[];

  @ApiProperty({
    example: 50,
    description:
      'Price for a product without options. With options, each variant price is authoritative.',
  })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  basePrice: number;

  @ApiProperty({
    example: 20,
    description:
      'Cost for a product without options and fallback cost for variants that omit costPrice.',
  })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  costPrice: number;

  @ApiProperty({
    example: 10,
    description:
      'Opening stock for a product without options. With options, each variant stockQuantity is authoritative.',
  })
  @IsInt()
  @Min(0)
  stockQuantity: number;

  @ApiPropertyOptional({
    minimum: 0,
    default: 5,
    description: 'Default threshold and fallback for variants.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  lowStockAlertThreshold?: number;

  @ApiPropertyOptional({
    description:
      'SKU for a product without options. Supply SKU per variant when options are present.',
    example: 'TSHIRT-DEFAULT',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  sku?: string;

  @ApiPropertyOptional({
    description:
      'Barcode for a product without options. Generated when omitted. Supply barcode per variant when options are present.',
    example: 'SUPPLIER-ITEM-001',
  })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(100)
  barcode?: string;

  @ApiPropertyOptional({
    enum: InventoryBarcodeType,
    description: 'Barcode type for the product-without-options barcode.',
  })
  @IsOptional()
  @IsEnum(InventoryBarcodeType)
  barcodeType?: InventoryBarcodeType;

  @ApiPropertyOptional({
    type: [ProductOptionInputDto],
    maxItems: 3,
    description:
      'Omit for a simple product. When present, variants must contain every Cartesian combination exactly once.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @ValidateNested({ each: true })
  @Type(() => ProductOptionInputDto)
  options?: ProductOptionInputDto[];

  @ApiPropertyOptional({
    type: [ProductVariantInputDto],
    maxItems: 100,
    description:
      'Required when options are present and forbidden for a simple product.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ProductVariantInputDto)
  variants?: ProductVariantInputDto[];

  @ApiPropertyOptional({
    type: ProductGiftInputDto,
    deprecated: true,
    description:
      'Deprecated: the Add Product screen no longer offers a gift. Still accepted for older app versions; existing gifts keep counting in order financials.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ProductGiftInputDto)
  gift?: ProductGiftInputDto;

  @ApiPropertyOptional({
    type: [ProductPackagingInputDto],
    description: 'Omit or send an empty array when packaging tracking is off.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ProductPackagingInputDto)
  packaging?: ProductPackagingInputDto[];
}

export class UpdateWarehouseProductDto extends SupplierNamesDto {
  @ApiProperty({
    description:
      'Current version from the latest product response. A stale version returns 409.',
    example: 1,
  })
  @IsInt()
  @Min(1)
  version: number;

  @ApiPropertyOptional({ minLength: 1, maxLength: 255 })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(100000)
  description?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ enum: WarehouseProductStatus })
  @IsOptional()
  @IsEnum(WarehouseProductStatus)
  status?: WarehouseProductStatus;

  @ApiPropertyOptional({
    minimum: 0,
    description:
      'New selling price for a simple product or bundle default variant.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  basePrice?: number;

  @ApiPropertyOptional({
    minimum: 0,
    description:
      'New purchase cost for a simple product. Bundle costs are derived from their components.',
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  costPrice?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  lowStockAlertThreshold?: number;

  @ApiPropertyOptional({
    type: () => [UpdateWarehouseVariantDto],
    description:
      'Price, cost, and low-stock edits for products with multiple variants.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => UpdateWarehouseVariantDto)
  variants?: UpdateWarehouseVariantDto[];

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'New PRODUCT_MAIN upload that replaces the current main image (the old file is deleted).',
  })
  @IsOptional()
  @IsUUID()
  mainImageUploadId?: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: 0,
    deprecated: true,
    description:
      'Deprecated: a product has one image. Replace it with mainImageUploadId; any ID here is rejected with 400.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(0, {
    message: 'A product has one image; use mainImageUploadId only',
  })
  @IsUUID('4', { each: true })
  galleryImageUploadIds?: string[];

  @ApiPropertyOptional({
    type: [String],
    description:
      'Legacy gallery or variant image IDs to delete (products created before the one-image rule may still have them stored). The main image can only be replaced.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(110)
  @IsUUID('4', { each: true })
  removeMediaIds?: string[];

  @ApiPropertyOptional({
    type: ProductGiftInputDto,
    nullable: true,
    deprecated: true,
    description:
      'Deprecated: the Edit Product screen no longer offers a gift. Send null to remove an existing gift; setting one is still accepted for older app versions.',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @ValidateNested()
  @Type(() => ProductGiftInputDto)
  gift?: ProductGiftInputDto | null;

  @ApiPropertyOptional({
    type: [ProductPackagingInputDto],
    description:
      'Replaces the product-level packaging list. Send an empty array to stop tracking packaging.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ProductPackagingInputDto)
  packaging?: ProductPackagingInputDto[];

  @ApiPropertyOptional({
    type: () => [ProductBundleComponentInputDto],
    description:
      'Bundles only: replaces the components. The bundle cost is recalculated from them.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ProductBundleComponentInputDto)
  bundleComponents?: ProductBundleComponentInputDto[];

  @ApiPropertyOptional({
    type: [ProductVariantInputDto],
    description:
      'New variants for a product that already has options. optionValues follow the existing option order; unknown values are added to the option. stockQuantity is the opening balance.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ProductVariantInputDto)
  addVariants?: ProductVariantInputDto[];

  @ApiPropertyOptional({
    type: [String],
    description:
      'Variants to delete. Only unused variants may be removed. Nonzero stock, any actual inventory movement, purchase or order history, or gift/bundle use blocks removal. A zero opening-balance initialization alone does not block it; archive the product to preserve used variants.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('4', { each: true })
  removeVariantIds?: string[];
}

export class UpdateWarehouseVariantDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  id: string;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Merchant SKU, unique in the store. Send an empty string to clear it.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  sku?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    deprecated: true,
    description:
      'Deprecated: a product has one image (mainImageUploadId). Any value is rejected with 400.',
  })
  @IsOptional()
  @IsUUID()
  imageUploadId?: string;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  price?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  costPrice?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  lowStockAlertThreshold?: number;
}

export class ProductBundleComponentInputDto {
  @ApiProperty({
    format: 'uuid',
    description: 'Active store-owned variant included in the bundle.',
  })
  @IsUUID()
  variantId: string;

  @ApiProperty({ minimum: 1, maximum: 100, example: 1 })
  @IsInt()
  @Min(1)
  @Max(100)
  quantity: number;
}

export class CreateProductBundleDto {
  @ApiProperty({ minLength: 8, maxLength: 100 })
  @IsString()
  @MinLength(8)
  @MaxLength(100)
  idempotencyKey: string;

  @ApiProperty({ example: 'Wireless Essentials Bundle' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100000)
  description?: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  categoryId: string;

  @ApiPropertyOptional({ enum: WarehouseProductStatus, default: 'ACTIVE' })
  @IsOptional()
  @IsEnum(WarehouseProductStatus)
  status?: WarehouseProductStatus;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  mainImageUploadId: string;

  @ApiProperty({ minimum: 0, example: 299.99 })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  price: number;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  sku?: string;

  @ApiPropertyOptional({ minimum: 0, default: 5 })
  @IsOptional()
  @IsInt()
  @Min(0)
  lowStockAlertThreshold?: number;

  @ApiProperty({ type: [ProductBundleComponentInputDto], minItems: 2 })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ProductBundleComponentInputDto)
  components: ProductBundleComponentInputDto[];
}

export enum ProductPerformancePeriod {
  SEVEN_DAYS = '7D',
  THIRTY_DAYS = '30D',
  NINETY_DAYS = '90D',
  /** All time: from the product's first order up to today. */
  MAX = 'MAX',
  CUSTOM = 'CUSTOM',
}

export class ProductPerformanceQueryDto {
  @ApiPropertyOptional({
    enum: ProductPerformancePeriod,
    default: ProductPerformancePeriod.SEVEN_DAYS,
    description:
      '7D/30D/90D end today (UTC days). MAX = all time, from the first order of the product(s) to today. CUSTOM needs from and to (at most 366 days).',
  })
  @IsOptional()
  @IsEnum(ProductPerformancePeriod)
  period?: ProductPerformancePeriod;

  @ApiPropertyOptional({
    format: 'date',
    description: 'Required with period=CUSTOM.',
  })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({
    format: 'date',
    description: 'Required with period=CUSTOM.',
  })
  @IsOptional()
  @IsDateString()
  to?: string;
}

export enum CompareProductPlatform {
  WAREHOUSE = 'WAREHOUSE',
  SHOPIFY = 'SHOPIFY',
  YOUCAN = 'YOUCAN',
  LIGHTFUNNELS = 'LIGHTFUNNELS',
}

export class CompareProductsQueryDto extends ProductPerformanceQueryDto {
  @ApiPropertyOptional({
    enum: CompareProductPlatform,
    default: CompareProductPlatform.WAREHOUSE,
    description:
      'Catalog for product A. Defaults to WAREHOUSE for backward compatibility.',
  })
  @IsOptional()
  @IsEnum(CompareProductPlatform)
  platformA?: CompareProductPlatform;

  @ApiPropertyOptional({
    enum: CompareProductPlatform,
    default: CompareProductPlatform.WAREHOUSE,
    description:
      'Catalog for product B. Defaults to WAREHOUSE for backward compatibility.',
  })
  @IsOptional()
  @IsEnum(CompareProductPlatform)
  platformB?: CompareProductPlatform;

  @ApiProperty({
    description:
      'Product A id — warehouse UUID, or the platform product id from compare/products.',
    example: '48147007-8231-4702-a15c-62f423992583',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  productAId!: string;

  @ApiProperty({
    description:
      'Product B id — warehouse UUID, or the platform product id from compare/products.',
    example: '9172411547890',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  productBId!: string;
}

export class CompareCatalogQueryDto {
  @ApiProperty({ enum: CompareProductPlatform })
  @IsEnum(CompareProductPlatform)
  platform!: CompareProductPlatform;

  @ApiPropertyOptional({
    description: 'Name / title search. SKU search applies for warehouse only.',
    example: 'Headphones',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    minimum: 1,
    default: 1,
    description: 'Page number for WAREHOUSE and YOUCAN.',
    maximum: MAX_QUERY_PAGE,
  })
  @IsOptional()
  @Transform(strictInteger)
  @IsInt()
  @Min(1)
  @Max(MAX_QUERY_PAGE)
  page?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 100,
    default: 20,
    description: 'Page size (also used as Shopify/Lightfunnels `first`).',
  })
  @IsOptional()
  @Transform(strictInteger)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({
    description:
      'Cursor for SHOPIFY / LIGHTFUNNELS (previous page `pagination.nextCursor`).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  after?: string;
}

export enum ProductStockStatus {
  /** Product has more available units than its low-stock threshold. */
  IN_STOCK = 'IN_STOCK',
  /** Product has 1..threshold available units. */
  LOW_STOCK = 'LOW_STOCK',
  /** Product has 0 available units (including products without inventory). */
  OUT_OF_STOCK = 'OUT_OF_STOCK',
}

export class WarehouseProductQueryDto {
  @ApiPropertyOptional({
    description:
      'Case-insensitive product-name or SKU search; barcode matching is exact.',
    example: 'Headphones',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ enum: WarehouseProductStatus })
  @IsOptional()
  @IsEnum(WarehouseProductStatus)
  status?: WarehouseProductStatus;

  @ApiPropertyOptional({
    enum: ProductStockStatus,
    description:
      'Stock availability filter. Available = onHand - reserved - damaged summed across variants; low-stock threshold is the sum of the variants lowStockAlertThreshold.',
  })
  @IsOptional()
  @IsEnum(ProductStockStatus)
  stockStatus?: ProductStockStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_QUERY_PAGE, default: 1 })
  @IsOptional()
  @Transform(strictInteger)
  @IsInt()
  @Min(1)
  @Max(MAX_QUERY_PAGE)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Transform(strictInteger)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export enum ProductStockView {
  WASTED = 'wasted',
  INCOMING = 'incoming',
  RETURNED = 'returned',
}

export class ProductStockListQueryDto {
  @ApiPropertyOptional({
    description: 'Case-insensitive product-name or SKU search.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: MAX_QUERY_PAGE, default: 1 })
  @IsOptional()
  @Transform(strictInteger)
  @IsInt()
  @Min(1)
  @Max(MAX_QUERY_PAGE)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Transform(strictInteger)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ProductFilterCountsQueryDto {
  @ApiPropertyOptional({
    description:
      'Same search as GET /warehouse/products. Every count applies it.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Currently selected category. Applied to the stock-status and archived counts, not to the category counts.',
  })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({
    enum: ProductStockStatus,
    description:
      'Currently selected stock status. Applied to the category and archived counts, not to the stock-status counts.',
  })
  @IsOptional()
  @IsEnum(ProductStockStatus)
  stockStatus?: ProductStockStatus;
}

export class ProductVariantStockInputDto {
  @ApiProperty({ format: 'uuid', description: 'Variant of this product.' })
  @IsUUID()
  variantId: string;

  @ApiProperty({
    minimum: 0,
    description: 'Final on-hand quantity typed for this variant.',
  })
  @IsInt()
  @Min(0)
  @Max(2147483647)
  quantity: number;
}

export class UpdateProductStockDto {
  @ApiProperty({
    type: [ProductVariantStockInputDto],
    description:
      'One row per variant input in the Update Stock popup. Variants not listed are left unchanged.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ProductVariantStockInputDto)
  variants: ProductVariantStockInputDto[];

  @ApiProperty({ minLength: 3, maxLength: 500, example: 'Manual stock count' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;

  @ApiProperty({
    minLength: 8,
    maxLength: 90,
    description:
      'Client retry key for the whole popup save. Resending it does not move stock twice.',
  })
  @IsString()
  @MinLength(8)
  @MaxLength(90)
  idempotencyKey: string;
}
