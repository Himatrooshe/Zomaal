import { ApiProperty } from '@nestjs/swagger';
import { ProductStockView } from './product.dto';

/**
 * Units plus their value at cost price, in store currency. Mirrors Item
 * Value: a cost of 0 means "unknown", so those units are counted in
 * `units` and `unvaluedUnits` but not in `value`.
 */
export class StockQuantityValueDto {
  @ApiProperty({ example: 0 })
  units: number;

  @ApiProperty({
    example: '0.00',
    description: 'Units with a known cost × cost price (2 decimals).',
  })
  value: string;

  @ApiProperty({
    example: 0,
    description: 'Units left out of value because their cost price is 0.',
  })
  unvaluedUnits: number;
}

export class WastedStockQuantityDto extends StockQuantityValueDto {
  @ApiProperty({
    type: StockQuantityValueDto,
    description: 'Units currently in the DAMAGED bucket.',
  })
  damaged: StockQuantityValueDto;

  @ApiProperty({
    type: StockQuantityValueDto,
    description:
      'Units recorded LOST or MISSING when returns were verified (all time). Pack lines count their component units.',
  })
  missing: StockQuantityValueDto;
}

export class ProductStockSummaryResponseDto {
  @ApiProperty({ example: 'MAD' })
  currency: string;

  @ApiProperty({ format: 'date-time' })
  asOf: string;

  @ApiProperty({
    example: 0,
    description:
      'Products shown in the list (not archived, not deleted). Same as GET /warehouse/products pagination.total without filters.',
  })
  productCount: number;

  @ApiProperty({
    type: StockQuantityValueDto,
    description:
      'Physical on-hand units of all product variants (bundles excluded: their stock is their components).',
  })
  totalStock: StockQuantityValueDto;

  @ApiProperty({
    type: WastedStockQuantityDto,
    description: 'Wasted = damaged + missing.',
  })
  wastedStock: WastedStockQuantityDto;

  @ApiProperty({
    type: StockQuantityValueDto,
    description: 'Expected units not yet received (INCOMING bucket).',
  })
  incomingStock: StockQuantityValueDto;

  @ApiProperty({
    type: StockQuantityValueDto,
    description:
      'Units that came back through verified returns in GOOD, RETURNED or DAMAGED condition (all time). Pack lines count their component units.',
  })
  returnedStock: StockQuantityValueDto;
}

export class ProductStockListItemDto {
  @ApiProperty({ format: 'uuid' })
  productId: string;

  @ApiProperty({ example: 'Product name' })
  name: string;

  @ApiProperty({ nullable: true, example: '/warehouse/media/{id}/content' })
  imageUrl: string | null;

  @ApiProperty({
    example: '0.00',
    description:
      'Selling price of the product: the default variant price, or the lowest variant price when it has variants.',
  })
  price: string;

  @ApiProperty({ example: 0, description: 'Units in this view.' })
  units: number;

  @ApiProperty({ example: '0.00', description: 'Units × cost price.' })
  value: string;

  @ApiProperty({ example: 0 })
  unvaluedUnits: number;
}

export class ProductStockListPaginationDto {
  @ApiProperty({ example: 0 })
  total: number;

  @ApiProperty({ example: 1 })
  page: number;

  @ApiProperty({ example: 20 })
  limit: number;

  @ApiProperty({ example: 0 })
  totalPages: number;
}

export class ProductStockListResponseDto {
  @ApiProperty({ enum: ProductStockView })
  view: ProductStockView;

  @ApiProperty({ example: 'MAD' })
  currency: string;

  @ApiProperty({
    type: StockQuantityValueDto,
    description: 'Total over every product in this view (ignores paging).',
  })
  summary: StockQuantityValueDto;

  @ApiProperty({
    type: [ProductStockListItemDto],
    description:
      'Products with at least one unit in this view, most units first. Empty array when there are none.',
  })
  data: ProductStockListItemDto[];

  @ApiProperty({ type: ProductStockListPaginationDto })
  pagination: ProductStockListPaginationDto;
}

export class ProductStockVariantDto {
  @ApiProperty({ format: 'uuid' })
  variantId: string;

  @ApiProperty({ example: 'Option / Option' })
  title: string;

  @ApiProperty({ nullable: true, example: 'XXXXXXXX' })
  productCode: string | null;

  @ApiProperty({ example: '0.00', description: 'Selling price.' })
  price: string;

  @ApiProperty({ example: '0.00', description: 'Cost price per unit.' })
  unitCost: string;

  @ApiProperty({ example: 0 })
  units: number;

  @ApiProperty({
    example: '0.00',
    description: 'units × unitCost (0.00 when the cost is unknown).',
  })
  value: string;

  @ApiProperty({
    nullable: true,
    example: 0,
    description: 'Wasted view only: DAMAGED-bucket units. Null otherwise.',
  })
  damagedUnits: number | null;

  @ApiProperty({
    nullable: true,
    example: 0,
    description: 'Wasted view only: LOST/MISSING return units. Null otherwise.',
  })
  missingUnits: number | null;
}

export class ProductStockDetailResponseDto {
  @ApiProperty({ enum: ProductStockView })
  view: ProductStockView;

  @ApiProperty({ example: 'MAD' })
  currency: string;

  @ApiProperty({ format: 'uuid' })
  productId: string;

  @ApiProperty({ example: 'Product name' })
  name: string;

  @ApiProperty({ nullable: true })
  imageUrl: string | null;

  @ApiProperty({ example: '0.00' })
  price: string;

  @ApiProperty({
    type: [ProductStockVariantDto],
    description:
      'Every variant of the product, including variants with 0 units in this view.',
  })
  variants: ProductStockVariantDto[];

  @ApiProperty({ type: StockQuantityValueDto })
  total: StockQuantityValueDto;

  @ApiProperty({
    type: StockQuantityValueDto,
    nullable: true,
    description:
      'Wasted view only (the product details "Damaged Stock" row). Null otherwise.',
  })
  damaged: StockQuantityValueDto | null;

  @ApiProperty({
    type: StockQuantityValueDto,
    nullable: true,
    description:
      'Wasted view only (the product details "Missing Stock" row). Null otherwise.',
  })
  missing: StockQuantityValueDto | null;
}

export class ProductCategoryFilterCountDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Category name' })
  name: string;

  @ApiProperty({ example: 0 })
  count: number;
}

export class ProductStockStatusCountsDto {
  @ApiProperty({ example: 0 })
  IN_STOCK: number;

  @ApiProperty({ example: 0 })
  LOW_STOCK: number;

  @ApiProperty({ example: 0 })
  OUT_OF_STOCK: number;
}

export class ProductFilterCountsResponseDto {
  @ApiProperty({
    example: 0,
    description:
      '"All Products": non-archived products matching search and the selected stock status.',
  })
  allProducts: number;

  @ApiProperty({
    type: [ProductCategoryFilterCountDto],
    description:
      'Every active category with the number of non-archived products in it (search and stock status applied). Categories with 0 are included.',
  })
  categories: ProductCategoryFilterCountDto[];

  @ApiProperty({
    type: ProductStockStatusCountsDto,
    description:
      'Non-archived products per stock status (search and category applied).',
  })
  stockStatus: ProductStockStatusCountsDto;

  @ApiProperty({
    example: 0,
    description:
      'Archived products (search, category and stock status applied).',
  })
  archived: number;
}

export class LinkedCampaignDto {
  @ApiProperty({ format: 'uuid' })
  campaignId: string;

  @ApiProperty({ example: 'Campaign name' })
  name: string;

  @ApiProperty({ example: 'META' })
  platform: string;

  @ApiProperty({ nullable: true, format: 'date-time' })
  startDate: string | null;

  @ApiProperty({ nullable: true, format: 'date-time' })
  endDate: string | null;

  @ApiProperty({ example: '0.00' })
  totalSpent: string;

  @ApiProperty({ example: 'MAD' })
  currency: string;
}

export class ProductLinkedCampaignsResponseDto {
  @ApiProperty({ format: 'uuid' })
  productId: string;

  @ApiProperty({
    example: false,
    description:
      'False until campaign-to-product linking exists in the Ads module; campaigns is then always empty.',
  })
  available: boolean;

  @ApiProperty({ type: [LinkedCampaignDto] })
  campaigns: LinkedCampaignDto[];
}

export class DeleteWarehouseProductResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: true })
  deleted: boolean;

  @ApiProperty({ format: 'date-time' })
  deletedAt: string;
}
