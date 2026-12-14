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
} from 'class-validator';
import { MAX_LINE_QUANTITY } from '../cart.service';

// ---- Catalog ----

export class ListShopProductsDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({
    description: 'Case-insensitive match on product name.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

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
}

/** Figma My Orders tabs. PROCESSING = PENDING + CONFIRMED. */
export const SHOP_ORDER_LIST_TABS = [
  'ALL',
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
      'Figma My Orders tabs. Prefer this over status. PROCESSING covers PENDING and CONFIRMED.',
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
    description: 'Case-insensitive match on item product name (Figma search).',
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
