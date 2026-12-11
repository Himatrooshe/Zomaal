import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AdsBusinessAccountStatus,
  AdsConnectionStatus,
  AdsPlatform,
} from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export const BUSINESS_KINDS = ['BUSINESS', 'LOGIN'] as const;
export type AdsBusinessKind = (typeof BUSINESS_KINDS)[number];

export class AdsBusinessAccountDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: AdsPlatform }) platform!: AdsPlatform;
  @ApiProperty({
    enum: AdsBusinessAccountStatus,
    description:
      'PENDING_SELECTION: authorized, the merchant must pick a business ("Business Manager" screen). ' +
      'REAUTHORIZATION_REQUIRED: connect again. DISCONNECTED: show the Connect button.',
  })
  status!: AdsBusinessAccountStatus;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Provider business id. Null until a business is selected.',
  })
  externalBusinessId!: string | null;
  @ApiPropertyOptional({
    nullable: true,
    description:
      'Business name from the provider. Null for LOGIN businesses and when the provider gives no name.',
  })
  name!: string | null;
  @ApiPropertyOptional({
    enum: BUSINESS_KINDS,
    nullable: true,
    description:
      'BUSINESS: Meta Business Manager, TikTok Business Center or Snapchat organization. ' +
      'LOGIN: the ad accounts the signed-in login reaches directly (Google, and ad accounts outside any business).',
  })
  kind!: AdsBusinessKind | null;
  @ApiProperty({
    description:
      'Ad accounts in the selected business at the last authorization.',
  })
  adAccountCount!: number;
  @ApiProperty({ description: 'Ad accounts imported into Zomaal.' })
  importedAdAccountCount!: number;
  @ApiProperty({
    description: 'Businesses this login can choose from.',
  })
  availableBusinessCount!: number;
  @ApiProperty({ format: 'date-time' }) connectedAt!: string;
  @ApiPropertyOptional({
    nullable: true,
    format: 'date-time',
    description:
      'When the business and ad account list was read from the provider. Connect again to refresh it.',
  })
  directoryFetchedAt!: string | null;
}

export class AdsBusinessAccountListDto {
  @ApiProperty({ type: [AdsBusinessAccountDto] })
  data!: AdsBusinessAccountDto[];
}

export class AdsAuthCompleteResponseDto {
  @ApiProperty({
    type: AdsBusinessAccountDto,
    description:
      "The store's business account for this platform. With one business it is selected automatically; " +
      'otherwise status is PENDING_SELECTION.',
  })
  businessAccount!: AdsBusinessAccountDto;
}

export class AdsBusinessOptionDto {
  @ApiProperty() externalBusinessId!: string;
  @ApiPropertyOptional({ nullable: true }) name!: string | null;
  @ApiProperty({ enum: BUSINESS_KINDS }) kind!: AdsBusinessKind;
  @ApiProperty() adAccountCount!: number;
  @ApiProperty() selected!: boolean;
}

export class AdsBusinessOptionListDto {
  @ApiProperty({ type: [AdsBusinessOptionDto] })
  data!: AdsBusinessOptionDto[];
}

export class SelectAdsBusinessDto {
  @ApiProperty({
    description:
      'externalBusinessId from GET /ads/business-accounts/{id}/businesses.',
    example: '<business-id>',
  })
  @IsString()
  @MaxLength(128)
  externalBusinessId!: string;
}

export class AdsBusinessAdAccountDto {
  @ApiProperty({ description: 'Provider ad account id.' })
  externalAdAccountId!: string;
  @ApiPropertyOptional({ nullable: true }) name!: string | null;
  @ApiPropertyOptional({ nullable: true, example: 'MAD' }) currency!:
    | string
    | null;
  @ApiPropertyOptional({ nullable: true }) timezone!: string | null;
  @ApiProperty({ description: 'Imported into Zomaal and not disconnected.' })
  imported!: boolean;
  @ApiPropertyOptional({
    nullable: true,
    format: 'uuid',
    description: 'AdsConnection id once imported; use it for campaigns.',
  })
  connectionId!: string | null;
  @ApiPropertyOptional({ enum: AdsConnectionStatus, nullable: true })
  status!: AdsConnectionStatus | null;
  @ApiProperty({ description: 'Imported campaigns on this ad account.' })
  trackedCampaignCount!: number;
}

export class AdsBusinessAdAccountListDto {
  @ApiProperty({ type: [AdsBusinessAdAccountDto] })
  data!: AdsBusinessAdAccountDto[];
}

export class ImportAdAccountsDto {
  @ApiProperty({
    type: [String],
    description:
      'externalAdAccountId values to import. Already imported ones are kept; nothing is removed.',
    example: ['<ad-account-id>'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  externalAdAccountIds!: string[];
}

export class LinkCampaignProductDto {
  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'Warehouse product to link. null unlinks the campaign.',
  })
  @IsOptional()
  @IsUUID()
  productId!: string | null;
}

export class AdsLinkedProductDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
}

export class AdsImportedCampaignDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() externalCampaignId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'Raw platform status.' }) status!: string;
  @ApiProperty() active!: boolean;
  @ApiPropertyOptional({ nullable: true, format: 'date-time' })
  startDate!: string | null;
  @ApiPropertyOptional({ nullable: true, format: 'date-time' })
  endDate!: string | null;
  @ApiPropertyOptional({ type: AdsLinkedProductDto, nullable: true })
  linkedProduct!: AdsLinkedProductDto | null;
}

export class AdsImportedCampaignCountsDto {
  @ApiProperty() all!: number;
  @ApiProperty() active!: number;
  @ApiProperty() inactive!: number;
}

export class AdsImportedCampaignListDto {
  @ApiProperty({ format: 'uuid' }) connectionId!: string;
  @ApiPropertyOptional({ nullable: true }) accountName!: string | null;
  @ApiProperty({ type: AdsImportedCampaignCountsDto })
  counts!: AdsImportedCampaignCountsDto;
  @ApiProperty({ type: [AdsImportedCampaignDto] })
  data!: AdsImportedCampaignDto[];
}

export class AdsImportedCampaignQueryDto {
  @ApiPropertyOptional({ enum: ['all', 'active', 'inactive'], default: 'all' })
  @IsOptional()
  @IsIn(['all', 'active', 'inactive'])
  status?: 'all' | 'active' | 'inactive';

  @ApiPropertyOptional({
    description: 'Case-insensitive campaign name search.',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class AdsProductCampaignDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: AdsPlatform }) platform!: AdsPlatform;
  @ApiProperty() status!: string;
  @ApiProperty() active!: boolean;
  @ApiProperty({ format: 'uuid' }) connectionId!: string;
  @ApiPropertyOptional({ nullable: true }) accountName!: string | null;
  @ApiPropertyOptional({ nullable: true }) currency!: string | null;
  @ApiPropertyOptional({ nullable: true, format: 'date-time' })
  linkedAt!: string | null;
}

export class AdsProductCampaignListDto {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ type: [AdsProductCampaignDto] })
  data!: AdsProductCampaignDto[];
}
