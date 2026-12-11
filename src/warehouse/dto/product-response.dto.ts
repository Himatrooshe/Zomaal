import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  WarehouseProductKind,
  WarehouseProductSource,
  WarehouseProductStatus,
} from '@prisma/client';
import { WarehouseBarcodeDto } from './barcode.dto';
import { ProductCategoryResponseDto } from './category-response.dto';

export class ProductOptionValueResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'M' })
  value: string;

  @ApiProperty({ example: 0 })
  position: number;
}

export class ProductOptionResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Size' })
  name: string;

  @ApiProperty({ example: 0 })
  position: number;

  @ApiProperty({ type: [ProductOptionValueResponseDto] })
  values: ProductOptionValueResponseDto[];
}

export class WarehouseMediaReferenceDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ enum: ['PRODUCT_MAIN', 'PRODUCT_GALLERY', 'VARIANT'] })
  purpose: string;

  @ApiProperty({ example: 0 })
  position: number;

  @ApiProperty({ example: 'image/webp' })
  contentType: string;

  @ApiProperty({
    description:
      'Authenticated relative URL. Prefix it with the API base URL and send the bearer token when loading.',
    example: '/warehouse/media/6ee20108-004a-49c8-bff1-f197b7b67939/content',
  })
  url: string;
}

export class WarehouseVariantOptionResponseDto {
  @ApiProperty({ example: 'Size' })
  name: string;

  @ApiProperty({ example: 'M' })
  value: string;
}

export class WarehouseInventoryLocationResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Main Warehouse' })
  name: string;

  @ApiProperty({ example: 10 })
  onHand: number;

  @ApiProperty({ example: 2 })
  reserved: number;

  @ApiProperty({ example: 1 })
  damaged: number;

  @ApiProperty({ example: 5 })
  incoming: number;

  @ApiProperty({ example: 7 })
  available: number;
}

export class WarehouseVariantInventoryResponseDto {
  @ApiProperty({ example: 10 })
  onHand: number;

  @ApiProperty({ example: 2 })
  reserved: number;

  @ApiProperty({ example: 1 })
  damaged: number;

  @ApiProperty({ example: 7 })
  available: number;

  @ApiProperty({
    example: 0,
    description: 'Expected units not yet received (INCOMING bucket).',
  })
  incoming: number;

  @ApiProperty({
    nullable: true,
    example: '0.00',
    description:
      'On-hand units × cost price, in store currency (2 decimals). Null when the cost is 0/unknown, as in Item Value.',
  })
  value: string | null;

  @ApiProperty({ type: [WarehouseInventoryLocationResponseDto] })
  locations: WarehouseInventoryLocationResponseDto[];
}

export class WarehouseVariantResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'M / Black' })
  title: string;

  @ApiProperty({ nullable: true, example: 'TSHIRT-M-BLACK' })
  sku: string | null;

  @ApiProperty({
    nullable: true,
    example: 'DH564BJ0',
    description:
      'Internal Product Tracking Code. Server-generated, immutable once issued. Printed on shipping tickets/QR labels instead of the full product title. For bundle products, this doubles as the pack code.',
  })
  productCode: string | null;

  @ApiProperty({ example: 50, description: 'Retail/base selling price.' })
  price: number;

  @ApiProperty({ example: 20, description: 'Merchant purchase cost.' })
  costPrice: number;

  @ApiProperty({ example: 5 })
  lowStockAlertThreshold: number;

  @ApiProperty({
    description:
      'True only for the hidden variant used by a product without options.',
    example: false,
  })
  isDefault: boolean;

  @ApiProperty({ type: [WarehouseVariantOptionResponseDto] })
  options: WarehouseVariantOptionResponseDto[];

  @ApiProperty({ nullable: true, format: 'uuid' })
  inventoryItemId: string | null;

  @ApiProperty({ nullable: true, type: WarehouseBarcodeDto })
  barcode: WarehouseBarcodeDto | null;

  @ApiProperty({ type: WarehouseVariantInventoryResponseDto })
  inventory: WarehouseVariantInventoryResponseDto;

  @ApiProperty({
    type: [WarehouseMediaReferenceDto],
    deprecated: true,
    description:
      'Always empty: a product has one image (product.image). Kept for older app versions.',
  })
  images: WarehouseMediaReferenceDto[];
}

export class WarehouseProductInventorySummaryDto {
  @ApiProperty({ description: 'Sum across all variants.', example: 30 })
  onHand: number;

  @ApiProperty({ description: 'Sum across all variants.', example: 27 })
  available: number;
}

export class WarehouseProductGiftResponseDto {
  @ApiProperty({ format: 'uuid' })
  variantId: string;

  @ApiProperty({ example: 1 })
  quantity: number;

  @ApiProperty({ format: 'uuid' })
  productId: string;

  @ApiProperty({ example: 'Wireless Noise-Cancelling Headphones' })
  productName: string;

  @ApiProperty({ example: 'Default' })
  variantTitle: string;

  @ApiProperty({ example: 249.99 })
  price: number;

  @ApiProperty({ nullable: true, type: WarehouseMediaReferenceDto })
  image: WarehouseMediaReferenceDto | null;
}

export class WarehouseProductPackagingResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  packagingMaterialId: string;

  @ApiProperty({ example: 'Large corrugated box' })
  name: string;

  @ApiProperty({ example: 1 })
  quantityPerUnit: number;

  @ApiProperty({ example: 20 })
  ownedQuantity: number;

  @ApiProperty({
    nullable: true,
    example: '/warehouse/packaging/2d5e2688-0818-429a-bb03-8351130c60ea/image',
  })
  imageUrl: string | null;
}

export class WarehouseProductBundleComponentDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  variantId: string;

  @ApiProperty({ format: 'uuid' })
  productId: string;

  @ApiProperty({ example: 'Wireless Mouse' })
  productName: string;

  @ApiProperty({ example: 'Default' })
  variantTitle: string;

  @ApiProperty({ nullable: true, example: 'MOUSE-001' })
  sku: string | null;

  @ApiProperty({ example: 1 })
  quantity: number;

  @ApiProperty({ example: 45 })
  availableUnits: number;

  @ApiProperty({ example: 45 })
  availableBundles: number;

  @ApiProperty({ example: 40 })
  unitCost: number;
}

export class WarehouseProductResponseDto {
  @ApiProperty({ type: [String] })
  supplierNames: string[];
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Premium Cotton T-Shirt' })
  name: string;

  @ApiProperty({ nullable: true, example: 'Cotton T-shirt with size options.' })
  description: string | null;

  @ApiProperty({ enum: WarehouseProductStatus, example: 'ACTIVE' })
  status: WarehouseProductStatus;

  @ApiProperty({ enum: WarehouseProductKind, example: 'STANDARD' })
  kind: WarehouseProductKind;

  @ApiProperty({
    enum: WarehouseProductSource,
    example: 'MANUAL',
    description:
      'MANUAL = created in Zomaal. SHOPIFY / YOUCAN / LIGHTFUNNELS = imported from that store.',
  })
  source: WarehouseProductSource;

  @ApiProperty({
    example: false,
    description:
      'True for products imported from an ecom store: name, description, options, variants, prices, SKUs and image are managed in the store and PATCH rejects them with 409 PRODUCT_EDIT_LOCKED. Stock, cost, low-stock threshold, category, status, suppliers and packaging stay editable.',
  })
  editLocked: boolean;

  @ApiProperty({
    example: true,
    description:
      'False for a product without options (one hidden default variant).',
  })
  hasVariants: boolean;

  @ApiProperty({
    nullable: true,
    example: 'XXXXXXXX',
    description:
      'Product-level tracking code: the default variant code for a product without variants. Null when the product has variants; each variant then has its own productCode.',
  })
  trackingCode: string | null;

  @ApiProperty({
    nullable: true,
    type: WarehouseMediaReferenceDto,
    description: 'The product image (a product has one image).',
  })
  image: WarehouseMediaReferenceDto | null;

  @ApiProperty({
    description: 'Optimistic-lock version required by PATCH.',
    example: 1,
  })
  version: number;

  @ApiProperty({ nullable: true, type: ProductCategoryResponseDto })
  category: ProductCategoryResponseDto | null;

  @ApiProperty({ type: [ProductOptionResponseDto] })
  options: ProductOptionResponseDto[];

  @ApiProperty({
    type: [WarehouseMediaReferenceDto],
    deprecated: true,
    description:
      'Deprecated: holds at most the one product image (same as image). Kept for older app versions.',
  })
  images: WarehouseMediaReferenceDto[];

  @ApiProperty({ type: [WarehouseVariantResponseDto] })
  variants: WarehouseVariantResponseDto[];

  @ApiProperty({ type: WarehouseProductInventorySummaryDto })
  inventory: WarehouseProductInventorySummaryDto;

  @ApiProperty({ nullable: true, type: WarehouseProductGiftResponseDto })
  gift: WarehouseProductGiftResponseDto | null;

  @ApiProperty({ type: [WarehouseProductPackagingResponseDto] })
  packaging: WarehouseProductPackagingResponseDto[];

  @ApiProperty({ type: [WarehouseProductBundleComponentDto] })
  bundleComponents: WarehouseProductBundleComponentDto[];

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;

  @ApiProperty({ nullable: true, format: 'date-time' })
  archivedAt: string | null;
}

export class WarehouseProductPaginationDto {
  @ApiProperty({ example: 45 })
  total: number;

  @ApiProperty({ example: 1 })
  page: number;

  @ApiProperty({ example: 20 })
  limit: number;

  @ApiProperty({ example: 3 })
  totalPages: number;
}

export class WarehouseProductListResponseDto {
  @ApiProperty({ type: [WarehouseProductResponseDto] })
  data: WarehouseProductResponseDto[];

  @ApiProperty({ type: WarehouseProductPaginationDto })
  pagination: WarehouseProductPaginationDto;
}

export class ProductPerformancePeriodDto {
  @ApiProperty({ enum: ['7D', '30D', '90D', 'CUSTOM'] })
  period: string;

  @ApiProperty({ format: 'date-time' })
  from: string;

  @ApiProperty({ format: 'date-time' })
  to: string;
}

export class ProductPerformanceMetricsDto {
  @ApiProperty() totalOrders: number;
  @ApiProperty() deliveredOrders: number;
  @ApiProperty() cancelledOrders: number;
  @ApiProperty() returnedOrders: number;
  @ApiProperty() totalUnits: number;
  @ApiProperty() totalRevenue: string;
  @ApiProperty({ description: 'Product purchase cost of realized units.' })
  totalCost: string;
  @ApiProperty({ description: 'Gift purchase cost for realized units.' })
  giftCost: string;
  @ApiProperty({
    description:
      "Packaging used by realized units, priced at the merchant's latest Zomaal Shop purchase.",
  })
  packagingCost: string;
  @ApiProperty({ description: 'Revenue − product cost.' })
  grossProfit: string;
  @ApiProperty({
    description:
      'Gross profit − gift − packaging. Order-level shipping and ad spend are not allocated per product.',
  })
  netProfit: string;
  @ApiProperty({
    nullable: true,
    description: 'Net profit ÷ (product + gift + packaging cost) × 100.',
  })
  roi: number | null;
  @ApiProperty() deliveryRate: number;
  @ApiProperty() cancellationRate: number;
  @ApiProperty() returnRate: number;
}

export class ProductPerformancePointDto {
  @ApiProperty({ format: 'date' })
  date: string;
  @ApiProperty() orders: number;
  @ApiProperty() units: number;
  @ApiProperty() revenue: string;
  @ApiProperty({
    description: 'Net profit for the day (same rule as metrics).',
  })
  profit: string;
}

export class ProductTopCityDto {
  @ApiProperty() city: string;
  @ApiProperty() orders: number;
  @ApiProperty() revenue: string;
}

export class ProductPerformanceResponseDto {
  @ApiProperty({ format: 'uuid' })
  productId: string;
  @ApiProperty() currency: string;
  @ApiProperty({ type: ProductPerformancePeriodDto })
  period: ProductPerformancePeriodDto;
  @ApiProperty({ type: ProductPerformanceMetricsDto })
  metrics: ProductPerformanceMetricsDto;
  @ApiProperty({ type: [ProductPerformancePointDto] })
  performance: ProductPerformancePointDto[];
  @ApiProperty({ type: [ProductTopCityDto] })
  topCities: ProductTopCityDto[];
  @ApiProperty({ nullable: true, format: 'date-time' })
  dataUpdatedAt: string | null;
}

// Deliberately a smaller metric set than ProductPerformanceMetricsDto — no
// daily series, no top cities, matching what the Compare Products screen
// actually shows. avgOrderValue/cpo are the two the mockup has that single-
// product performance doesn't: revenue/orders and cost/orders respectively.
export class ProductComparisonMetricsDto {
  @ApiProperty() totalOrders: number;
  @ApiProperty() deliveryRate: number;
  @ApiProperty() returnRate: number;
  @ApiProperty() cancellationRate: number;
  @ApiProperty() revenue: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Null when no warehouse cost is available for this product (platform-only catalog with no SKU link).',
  })
  profit: string | null;
  @ApiProperty({
    description: 'revenue ÷ totalOrders. "0.0000" when there were no orders.',
  })
  avgOrderValue: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Cost Per Order — product cost ÷ totalOrders. Null when no warehouse cost is available. Not ad spend.',
  })
  cpo: string | null;
}

export class ProductComparisonSideDto {
  @ApiProperty({
    enum: ['WAREHOUSE', 'SHOPIFY', 'YOUCAN', 'LIGHTFUNNELS'],
  })
  platform: string;
  @ApiProperty({
    description: 'Warehouse UUID or platform product id.',
  })
  productId: string;
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true, type: String })
  imageUrl: string | null;
  @ApiProperty({ type: ProductComparisonMetricsDto })
  metrics: ProductComparisonMetricsDto;
}

export class ComparePlatformOptionDto {
  @ApiProperty({
    enum: ['WAREHOUSE', 'SHOPIFY', 'YOUCAN', 'LIGHTFUNNELS'],
  })
  id: string;
  @ApiProperty() label: string;
  @ApiProperty({
    description:
      'False when the merchant has no active connection for this e-com platform. Warehouse is always true.',
  })
  available: boolean;
}

export class ComparePlatformsResponseDto {
  @ApiProperty({ type: [ComparePlatformOptionDto] })
  platforms: ComparePlatformOptionDto[];
}

export class CompareCatalogProductDto {
  @ApiProperty() id: string;
  @ApiProperty({
    enum: ['WAREHOUSE', 'SHOPIFY', 'YOUCAN', 'LIGHTFUNNELS'],
  })
  platform: string;
  @ApiProperty() name: string;
  @ApiProperty({ nullable: true, type: String })
  imageUrl: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'e.g. "142 In Stock". Null when inventory is unknown.',
  })
  stockLabel: string | null;
}

export class CompareCatalogPaginationDto {
  @ApiPropertyOptional({ nullable: true })
  page: number | null;
  @ApiPropertyOptional()
  limit: number;
  @ApiPropertyOptional({ nullable: true })
  total: number | null;
  @ApiPropertyOptional({ nullable: true })
  totalPages: number | null;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Cursor for the next SHOPIFY / LIGHTFUNNELS page.',
  })
  nextCursor: string | null;
  @ApiPropertyOptional()
  hasNextPage: boolean;
}

export class CompareCatalogResponseDto {
  @ApiProperty({ type: [CompareCatalogProductDto] })
  data: CompareCatalogProductDto[];
  @ApiProperty({ type: CompareCatalogPaginationDto })
  pagination: CompareCatalogPaginationDto;
}

export class ProductComparisonInsightDto {
  @ApiProperty({
    enum: [
      'deliveryRate',
      'returnRate',
      'cancellationRate',
      'revenue',
      'profit',
      'avgOrderValue',
      'cpo',
    ],
    description:
      'Whichever metric had the largest relative gap between the two products.',
  })
  metric: string;
  @ApiProperty({ enum: ['A', 'B'] }) winner: 'A' | 'B';
  @ApiProperty({
    example: 'Product A has 20% better delivery rate than Product B',
  })
  message: string;
}

export class ProductComparisonRowSideDto {
  @ApiProperty({
    nullable: true,
    oneOf: [{ type: 'number' }, { type: 'string' }],
    example: 0,
    description:
      'Counts and percentages are numbers; money is a 2-decimal string in store currency. Null when the value is not available for this product (for example ad metrics before a campaign is linked).',
  })
  value: number | string | null;

  @ApiProperty({
    nullable: true,
    example: 50,
    description:
      'This side’s share of the comparison bar, 0–100 (the two sides add up to 100). Null when either side has no value.',
  })
  score: number | null;
}

export class ProductComparisonRowDto {
  @ApiProperty({
    enum: [
      'totalOrders',
      'deliveredOrders',
      'cancelledOrders',
      'refusedOrders',
      'deliveryRate',
      'refusalRate',
      'cancellationRate',
      'revenue',
      'shippingCost',
      'income',
      'netProfit',
      'profitMargin',
      'adSpend',
      'linkClicks',
      'results',
      'cpr',
      'cpm',
      'ctr',
      'conversionRate',
    ],
  })
  key: string;

  @ApiProperty({ example: 'Total Orders' })
  label: string;

  @ApiProperty({ enum: ['count', 'percent', 'money'] })
  format: 'count' | 'percent' | 'money';

  @ApiProperty({
    description:
      'True when a higher value is better. For lower-is-better rows the score is flipped, so the bigger bar always means better.',
  })
  higherIsBetter: boolean;

  @ApiProperty({ type: ProductComparisonRowSideDto })
  productA: ProductComparisonRowSideDto;

  @ApiProperty({ type: ProductComparisonRowSideDto })
  productB: ProductComparisonRowSideDto;
}

export class ProductComparisonHeadToHeadDto {
  @ApiProperty({ example: 50, description: '0–100, 2 decimals.' })
  productA: number;

  @ApiProperty({ example: 50, description: '100 − productA.' })
  productB: number;

  @ApiProperty({
    example: 0,
    description: 'Rows that had a score on both sides and were averaged.',
  })
  scoredRows: number;
}

export class ProductComparisonResponseDto {
  @ApiProperty({ type: ProductPerformancePeriodDto })
  period: ProductPerformancePeriodDto;
  @ApiProperty() currency: string;
  @ApiProperty({ type: ProductComparisonSideDto })
  productA: ProductComparisonSideDto;
  @ApiProperty({ type: ProductComparisonSideDto })
  productB: ProductComparisonSideDto;
  @ApiProperty({
    type: ProductComparisonInsightDto,
    nullable: true,
    description:
      'Null when every metric ties (including both products having zero orders) — nothing meaningful to call out.',
  })
  insight: ProductComparisonInsightDto | null;
  @ApiProperty({
    type: [ProductComparisonRowDto],
    description:
      'The 19 compare-table rows in screen order, each with both values and bar scores.',
  })
  rows: ProductComparisonRowDto[];
  @ApiProperty({
    type: ProductComparisonHeadToHeadDto,
    nullable: true,
    description:
      'Head to Head card: the average of the row scores that exist on both sides. Null when no row could be scored.',
  })
  headToHead: ProductComparisonHeadToHeadDto | null;
  @ApiProperty({ nullable: true, format: 'date-time' })
  dataUpdatedAt: string | null;
}
