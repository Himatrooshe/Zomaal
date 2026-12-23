import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { ShopOrderStatus, ShopPaymentMethod } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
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
import { MAX_LINE_QUANTITY } from '../cart.service';

function queryBoolean(value: unknown): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

// ---- Catalog ----

export class ListShopProductsDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({
    description:
      'Search screen text. Split into words; every word must match the product name, description, SKU, an option SKU or the category name (case-insensitive).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    description:
      'true = only products that can be bought now (stock > 0, or any active option in stock). false or omitted = all.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => queryBoolean(value))
  @IsBoolean()
  inStock?: boolean;

  @ApiPropertyOptional({
    enum: ['newest', 'price_asc', 'price_desc', 'name'],
    default: 'newest',
  })
  @IsOptional()
  @IsIn(['newest', 'price_asc', 'price_desc', 'name'])
  sort?: 'newest' | 'price_asc' | 'price_desc' | 'name';

  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 1_000_000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  page?: number;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  pageSize?: number;
}

// ---- Cart ----

export class AddCartItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Required when the product has options (size/color).',
  })
  @IsOptional()
  @IsUUID()
  variantId?: string;

  @ApiProperty({ minimum: 1, maximum: MAX_LINE_QUANTITY, example: 20 })
  @IsInt()
  @Min(1)
  @Max(MAX_LINE_QUANTITY)
  quantity: number;
}

export class UpdateCartItemDto {
  @ApiProperty({ minimum: 1, maximum: MAX_LINE_QUANTITY })
  @IsInt()
  @Min(1)
  @Max(MAX_LINE_QUANTITY)
  quantity: number;
}

// ---- Addresses ----

export class CreateShopAddressDto {
  @ApiProperty({ example: 'Home' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  label: string;

  @ApiProperty({ example: 'Youssef El Amrani' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  fullName: string;

  @ApiProperty({ example: '+212612345678' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(6)
  @MaxLength(30)
  phone: string;

  @ApiProperty({ example: 'Morocco' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  country: string;

  @ApiProperty({ example: 'Casablanca' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  city: string;

  @ApiPropertyOptional({ example: 'Maarif', nullable: true })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(80)
  district?: string | null;

  @ApiProperty({ example: '12 Rue Abou Bakr, Apt 4' })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  address: string;

  @ApiPropertyOptional({
    description: 'The first address is always the default.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateShopAddressDto extends PartialType(CreateShopAddressDto, {
  skipNullProperties: false,
}) {}

// ---- Checkout / orders ----

export class CheckoutPreviewDto {
  @ApiPropertyOptional({ example: 'WELCOME10' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  promoCode?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Defaults to the default address.',
  })
  @IsOptional()
  @IsUUID()
  addressId?: string;
}

/** My Cart "Auto Order" card, sent with the order. */
export class ShopOrderAutoOrderDto {
  @ApiProperty({
    description:
      'Auto Order switch from My Cart. true = when this order is delivered, its items become Shop packaging with Auto Order on.',
  })
  @IsBoolean()
  enabled: boolean;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 1_000_000,
    example: 0,
    description:
      'Min Stock Level. When the packaging stock is at or below it, Zomaal reorders the same quantity as this order. Required when enabled.',
  })
  @ValidateIf((o: ShopOrderAutoOrderDto) => o.enabled === true)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  minStockLevel?: number;
}

export class PlaceShopOrderDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  addressId: string;

  @ApiProperty({
    enum: ShopPaymentMethod,
    description: 'Only COD is accepted for now.',
  })
  @IsEnum(ShopPaymentMethod)
  paymentMethod: ShopPaymentMethod;

  @ApiPropertyOptional({ example: 'WELCOME10' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  promoCode?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiPropertyOptional({
    type: ShopOrderAutoOrderDto,
    description:
      'My Cart Auto Order card. Needs products.add and products.edit as well as shop.purchase. Applied when the order is delivered, so it never orders twice while this order is on its way.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ShopOrderAutoOrderDto)
  autoOrder?: ShopOrderAutoOrderDto;
}

/**
 * Figma My Orders filters: All / Pending / Processing / Shipped / Delivered /
 * Cancelled. PENDING = waiting for Zomaal; PROCESSING = confirmed.
 */
export const SHOP_ORDER_LIST_TABS = [
  'ALL',
  'PENDING',
  'PROCESSING',
  'SHIPPED',
  'DELIVERED',
  'CANCELLED',
] as const;
export type ShopOrderListTab = (typeof SHOP_ORDER_LIST_TABS)[number];

export class ListShopOrdersDto {
  @ApiPropertyOptional({
    enum: SHOP_ORDER_LIST_TABS,
    description:
      'Figma My Orders filters. Prefer this over status. PENDING = PENDING; PROCESSING = CONFIRMED (since the Pending filter was added, it no longer includes PENDING). Counts: GET /shop/orders/counts.',
  })
  @IsOptional()
  @IsIn([...SHOP_ORDER_LIST_TABS])
  tab?: ShopOrderListTab;

  @ApiPropertyOptional({
    enum: ShopOrderStatus,
    description: 'Exact status filter. Ignored when tab is set.',
  })
  @IsOptional()
  @IsEnum(ShopOrderStatus)
  status?: ShopOrderStatus;

  @ApiPropertyOptional({
    description:
      'Case-insensitive match on item product name. The My Orders search bar was removed; kept for older app builds.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class CancelShopOrderDto {
  @ApiPropertyOptional({ maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

// Purchases DTOs live in ./purchases.dto.
export * from './purchases.dto';
