import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ExpensePaymentMethod, MerchantPurchaseSource } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsTimeZone,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { IsCalendarDate, trimText } from '../../common/calendar-date.util';
import { MAX_MONEY_INPUT } from '../../common/persisted-money';

// ---- Purchases ----
//
// Two sources in one ledger:
//   SHOP   ("In App")   — auto-created when a Zomaal Shop order is delivered
//   MANUAL ("External") — the merchant records something bought outside the
//                         app (Add Purchase: name, photo, qty, price, date)

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Purchases List tabs. EXTERNAL = source MANUAL, IN_APP = source SHOP.
 * MANUAL and FROM_SHOP are the previous names and stay accepted.
 */
export const PURCHASE_LIST_TABS = [
  'ALL',
  'EXTERNAL',
  'IN_APP',
  'MANUAL',
  'FROM_SHOP',
] as const;
export type PurchaseListTab = (typeof PURCHASE_LIST_TABS)[number];

export class ListPurchasesDto {
  @ApiPropertyOptional({
    enum: PURCHASE_LIST_TABS,
    description:
      'Tabs: ALL / EXTERNAL (bought outside the app) / IN_APP (Zomaal Shop). MANUAL and FROM_SHOP are accepted aliases. Prefer this over source.',
  })
  @IsOptional()
  @IsIn([...PURCHASE_LIST_TABS])
  tab?: PurchaseListTab;

  @ApiPropertyOptional({
    enum: MerchantPurchaseSource,
    description:
      'Exact source filter. Ignored when tab is set. MANUAL = External; SHOP = In App.',
  })
  @IsOptional()
  @IsEnum(MerchantPurchaseSource)
  source?: MerchantPurchaseSource;

  @ApiPropertyOptional({ description: 'Case-insensitive name match.' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    example: '2026-01-01',
    description:
      'First calendar day (inclusive, YYYY-MM-DD) in timezone. Omit both dates for all time.',
  })
  @IsOptional()
  @Matches(DAY_ONLY, { message: 'from must be YYYY-MM-DD' })
  @IsCalendarDate()
  from?: string;

  @ApiPropertyOptional({
    example: '2026-01-31',
    description: 'Last calendar day (inclusive, YYYY-MM-DD) in timezone.',
  })
  @IsOptional()
  @Matches(DAY_ONLY, { message: 'to must be YYYY-MM-DD' })
  @IsCalendarDate()
  to?: string;

  @ApiPropertyOptional({
    default: 'UTC',
    description: 'Phone IANA timezone for the from/to calendar days.',
  })
  @IsOptional()
  @IsTimeZone()
  timezone?: string;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export const PURCHASE_ITEM_TYPES = ['PRODUCT', 'PACKAGING'] as const;
export type PurchaseItemType = (typeof PURCHASE_ITEM_TYPES)[number];
/** OTHER = an External purchase typed by name, not linked to an item. */
export type PurchaseRowItemType = PurchaseItemType | 'OTHER';

class PurchaseMoneyFieldsDto {
  @ApiProperty({ minimum: 1, maximum: 1_000_000, example: 1 })
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  quantity: number;

  @ApiProperty({
    minimum: 0,
    maximum: MAX_MONEY_INPUT,
    example: 1,
    description:
      'Unit purchase price in store currency. Total cost = quantity × unit price.',
  })
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(MAX_MONEY_INPUT)
  unitPrice: number;
}

export class CreatePurchaseDto extends PurchaseMoneyFieldsDto {
  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 200,
    example: 'Purchase name',
    description:
      'Add Purchase → Purchase Name. Required unless a legacy warehouseProductId or packagingMaterialId is sent.',
  })
  @ValidateIf(
    (o: CreatePurchaseDto) => !o.warehouseProductId && !o.packagingMaterialId,
  )
  @Transform(trimText)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  productName?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Product Image from POST /purchases/images (valid 24 hours until attached).',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsUUID()
  imageAssetId?: string;

  @ApiProperty({
    example: '2026-01-01',
    description:
      'Purchase Date. A date-only value is that calendar day in timezone; can’t be in the future.',
  })
  @IsDateString()
  purchaseDate: string;

  @ApiPropertyOptional({
    default: 'UTC',
    description: 'Phone IANA timezone for a date-only purchaseDate.',
  })
  @IsOptional()
  @IsTimeZone()
  timezone?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Attach Receipt: upload from POST /purchases/receipts (or POST /expenses/receipts).',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsUUID()
  receiptAssetId?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @ApiPropertyOptional({
    maxLength: 120,
    description:
      'Optional supplier snapshot. Free text for named purchases; for a legacy item link it must be one of that item’s supplierNames.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  supplierName?: string;

  @ApiPropertyOptional({
    maxLength: 100,
    description: 'Optional supplier invoice identifier.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  invoiceNumber?: string;

  @ApiPropertyOptional({
    enum: ExpensePaymentMethod,
    default: ExpensePaymentMethod.CASH,
    description: 'Payment method of the Purchase costs expense.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsEnum(ExpensePaymentMethod)
  paymentMethod?: ExpensePaymentMethod;

  @ApiPropertyOptional({
    format: 'uuid',
    deprecated: true,
    description:
      'Legacy (older app builds): one of your own warehouse products. Send productName instead.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsUUID()
  warehouseProductId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    deprecated: true,
    description: 'Legacy: variant of warehouseProductId.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsUUID()
  warehouseVariantId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    deprecated: true,
    description: 'Legacy: one of your packaging items.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsUUID()
  packagingMaterialId?: string;

  @ApiPropertyOptional({
    deprecated: true,
    description:
      'Legacy item links only (default true there). A named purchase never changes stock; true is rejected for it.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsBoolean()
  addToStock?: boolean;
}

export class UpdatePurchaseDto {
  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 200,
    description:
      'Rename a named (External, unlinked) purchase. Item-linked rows keep their item name.',
  })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @Transform(trimText)
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  productName?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description:
      'New Product Image from POST /purchases/images; null removes the current one.',
  })
  @IsOptional()
  @IsUUID()
  imageAssetId?: string | null;

  @ApiPropertyOptional({ maxLength: 120 })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  supplierName?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  invoiceNumber?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 1_000_000 })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  quantity?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_MONEY_INPUT })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  @Max(MAX_MONEY_INPUT)
  unitPrice?: number;

  @ApiPropertyOptional({ example: '2026-01-01' })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsDateString()
  purchaseDate?: string;

  @ApiPropertyOptional({
    default: 'UTC',
    description: 'Phone IANA timezone for a date-only purchaseDate.',
  })
  @IsOptional()
  @IsTimeZone()
  timezone?: string;

  @ApiPropertyOptional({ maxLength: 500, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @ApiPropertyOptional({ enum: ExpensePaymentMethod })
  @ValidateIf((_, value: unknown) => value !== undefined)
  @IsEnum(ExpensePaymentMethod)
  paymentMethod?: ExpensePaymentMethod;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description:
      'New receipt from POST /purchases/receipts; null removes the current one.',
  })
  @IsOptional()
  @IsUUID()
  receiptAssetId?: string | null;
}

export class PurchaseProductOptionsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @ApiPropertyOptional({
    enum: PURCHASE_ITEM_TYPES,
    description: 'Only products or only packaging. Both when omitted.',
  })
  @IsOptional()
  @IsIn([...PURCHASE_ITEM_TYPES])
  type?: PurchaseItemType;
}

// ---- Responses ----

export class PurchaseResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: MerchantPurchaseSource }) source: MerchantPurchaseSource;
  @ApiProperty({ enum: ['EXTERNAL', 'IN_APP'] }) tab: 'EXTERNAL' | 'IN_APP';
  @ApiProperty({ enum: ['External', 'In App'] }) sourceLabel: string;
  @ApiProperty({ enum: ['PRODUCT', 'PACKAGING', 'OTHER'] })
  itemType: PurchaseRowItemType;
  @ApiProperty({
    description: 'Opaque key for the legacy GET /purchases/groups/:key view.',
  })
  groupKey: string;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' })
  warehouseProductId: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' })
  warehouseVariantId: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' })
  packagingMaterialId: string | null;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' })
  shopProductId: string | null;
  @ApiProperty() productName: string;
  @ApiProperty({ example: 'piece' }) unitLabel: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Authenticated image path (product, packaging or photo).',
  })
  imageUrl: string | null;
  @ApiProperty() quantity: number;
  @ApiProperty({ example: '1 piece' }) quantityLabel: string;
  @ApiProperty({ example: '0.00' }) unitPrice: string;
  @ApiProperty({ example: '0.00', description: 'Same as unitPrice.' })
  boxPrice: string;
  @ApiProperty({ example: '0.00' }) totalCost: string;
  @ApiProperty({
    example: 'MAD',
    description: 'Currency of unitPrice/totalCost.',
  })
  currency: string;
  @ApiProperty({ format: 'date-time' }) purchaseDate: string;
  @ApiProperty({ nullable: true, type: String }) supplierName: string | null;
  @ApiProperty({ nullable: true, type: String }) invoiceNumber: string | null;
  @ApiProperty({ nullable: true, type: String }) notes: string | null;
  @ApiProperty({ description: 'This purchase added its quantity to stock.' })
  stockAdded: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'uuid' })
  expenseId: string | null;
  @ApiProperty({ nullable: true, enum: ExpensePaymentMethod })
  paymentMethod: ExpensePaymentMethod | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Legacy receipt path under /expenses (needs expenses.view).',
  })
  receiptUrl: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    example: '/purchases/00000000-0000-0000-0000-000000000000/receipt',
    description: 'Receipt Attachment path readable with purchases.view.',
  })
  receiptImageUrl: string | null;
  @ApiProperty({ description: 'External purchases can be edited/deleted.' })
  editable: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt: string;
}

export class PurchaseTabCountsDto {
  @ApiProperty() all: number;
  @ApiProperty() external: number;
  @ApiProperty() inApp: number;
}

export class PurchaseCurrencyAmountDto {
  @ApiProperty({ example: 'MAD' }) currency: string;
  @ApiProperty({ example: '0.00' }) amount: string;
}

export class PurchaseListSummaryDto {
  @ApiProperty({
    example: '0.00',
    description:
      'Total Purchase Cost in store currency for the selected tab, dates and search. In App rows use the store-currency amount recorded on their expense at delivery.',
  })
  totalPurchaseCost: string;
  @ApiProperty({ example: 'MAD', description: 'Store currency.' })
  currency: string;
  @ApiProperty({ description: 'Sum of quantities (the "N Items" label).' })
  itemCount: number;
  @ApiProperty() purchaseCount: number;
  @ApiProperty({
    description:
      'Rows left out of totalPurchaseCost because no store-currency amount exists for them.',
  })
  unconvertedCount: number;
  @ApiProperty({
    type: PurchaseTabCountsDto,
    description: 'Purchase counts per tab for the same dates and search.',
  })
  counts: PurchaseTabCountsDto;

  @ApiProperty({
    nullable: true,
    type: String,
    deprecated: true,
    description: 'Previous overview card; use totalPurchaseCost.',
  })
  totalSpent: string | null;
  @ApiProperty({ type: [PurchaseCurrencyAmountDto], deprecated: true })
  totalSpentByCurrency: PurchaseCurrencyAmountDto[];
  @ApiProperty({ deprecated: true, description: 'Same as itemCount.' })
  totalItems: number;
}

export class PurchasePaginationDto {
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() limit: number;
  @ApiProperty() totalPages: number;
}

export class PurchaseListResponseDto {
  @ApiProperty({ type: PurchaseListSummaryDto })
  summary: PurchaseListSummaryDto;
  @ApiProperty({
    type: [PurchaseResponseDto],
    description: 'One card per purchase, newest purchase date first.',
  })
  items: PurchaseResponseDto[];
  @ApiProperty({ type: PurchasePaginationDto })
  pagination: PurchasePaginationDto;
}

export class PurchaseUploadResponseDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'image/webp' }) contentType: string;
  @ApiProperty() sizeBytes: number;
  @ApiProperty({
    format: 'date-time',
    nullable: true,
    description: 'Unattached uploads expire after 24 hours.',
  })
  expiresAt: string | null;
}

export class PurchaseDeletedResponseDto {
  @ApiProperty({ example: 'Purchase deleted' }) message: string;
}
