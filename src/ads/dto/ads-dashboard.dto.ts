import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AdsPlatform } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Shared date filter: the same from/to/timezone contract as Home. */
export class AdsDateRangeQueryDto {
  @ApiPropertyOptional({
    description:
      'Inclusive first date (YYYY-MM-DD) in `timezone`. Ad spend uses the provider daily snapshot dates; ' +
      'ROAS revenue uses the order date in `timezone`. Omit from and to for all time (MAX).',
    example: '2026-12-01',
    pattern: DATE_PATTERN.source,
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  from?: string;

  @ApiPropertyOptional({
    description: 'Inclusive last date (YYYY-MM-DD) in `timezone`.',
    example: '2026-12-10',
    pattern: DATE_PATTERN.source,
  })
  @IsOptional()
  @Matches(DATE_PATTERN)
  to?: string;

  @ApiPropertyOptional({
    description: 'IANA timezone for the date boundaries and for "today".',
    default: 'UTC',
    example: 'Asia/Dubai',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;
}

export class AdsCampaignsQueryDto extends AdsDateRangeQueryDto {
  @ApiProperty({ enum: AdsPlatform })
  @IsIn(Object.values(AdsPlatform))
  platform!: AdsPlatform;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Ad account dropdown: only this AdsConnection. Omit for every ad account of the platform.',
  })
  @IsOptional()
  @IsUUID()
  connectionId?: string;

  @ApiPropertyOptional({ enum: ['all', 'active', 'inactive'], default: 'all' })
  @IsOptional()
  @IsIn(['all', 'active', 'inactive'])
  status?: 'all' | 'active' | 'inactive';

  @ApiPropertyOptional({
    description:
      'Legacy rolling window ending today in `timezone` (1 = Today). Do not combine with from/to. ' +
      'Without days, from and to, the range is all time.',
    enum: [1, 7, 30, 90],
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn([1, 7, 30, 90])
  days?: 1 | 7 | 30 | 90;
}

export class AdsCampaignMetricsDto {
  @ApiProperty({ example: '820.0000' }) spent!: string;
  @ApiProperty({ example: 88 }) clicks!: number;
  @ApiProperty({ example: 5 }) results!: number;
  @ApiPropertyOptional({ example: '5.0000', nullable: true }) costPerResult!:
    | string
    | null;
  @ApiPropertyOptional({ example: '5.0000', nullable: true }) cpm!:
    | string
    | null;
  @ApiPropertyOptional({ example: '5.0000', nullable: true }) ctr!:
    | string
    | null;
  @ApiPropertyOptional({ example: '1.2000', nullable: true }) frequency!:
    | string
    | null;
  @ApiPropertyOptional({ example: '820.0000', nullable: true }) budget!:
    | string
    | null;
  @ApiPropertyOptional({ example: 1000, nullable: true }) reach!: number | null;
  @ApiProperty({ example: 1200 }) impressions!: number;
  @ApiPropertyOptional({ example: '60.0000', nullable: true }) conversionRate!:
    | string
    | null;
  @ApiPropertyOptional({
    example: '820.00',
    nullable: true,
    description:
      "Spend converted to the store currency at each day's rate. Null when a day has no exchange rate.",
  })
  spentInStoreCurrency!: string | null;
  @ApiPropertyOptional({
    example: '2460.00',
    nullable: true,
    description:
      'Delivered revenue of the linked product attributed to this campaign, in the store currency. ' +
      'When several campaigns share a product, its revenue is split by spend. Null without a linked product or exchange rate.',
  })
  revenue!: string | null;
  @ApiPropertyOptional({
    example: '3.00',
    nullable: true,
    description:
      'Return on ad spend = revenue ÷ spentInStoreCurrency (3.00 means 3x). Null without spend, linked product or exchange rate.',
  })
  roas!: string | null;
}

export class AdsCampaignCardDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({
    description:
      'Raw platform status: TikTok ENABLE/DISABLE, Google ENABLED/PAUSED, Meta ACTIVE/PAUSED.',
  })
  status!: string;
  @ApiProperty({
    description: 'Whether the campaign is in a running/enabled state.',
  })
  active!: boolean;
  @ApiProperty({
    format: 'uuid',
    description:
      'Ad account connection the campaign belongs to (use it for pause/resume).',
  })
  connectionId!: string;
  @ApiPropertyOptional({
    nullable: true,
    description:
      'Ad account name — show it when the platform has several accounts.',
  })
  accountName!: string | null;
  @ApiProperty({
    example: 'MAD',
    description: "The ad account's currency for this campaign's money.",
  })
  currency!: string;
  @ApiPropertyOptional({
    nullable: true,
    description: 'Product linked to this campaign (ROAS source).',
    example: { id: '<product-id>', name: '<product-name>' },
  })
  linkedProduct!: { id: string; name: string } | null;

  @ApiProperty({ type: AdsCampaignMetricsDto })
  metrics!: AdsCampaignMetricsDto;
}

export class AdsCampaignListResponseDto {
  @ApiProperty({ enum: AdsPlatform }) platform!: AdsPlatform;
  @ApiProperty({
    description:
      'False when there is no ACTIVE connection for this platform yet.',
  })
  available!: boolean;
  @ApiProperty({
    example: 'MAD',
    description:
      "First account's currency. With several accounts, use each campaign's currency.",
  })
  currency!: string;
  @ApiProperty({
    example: 'MAD',
    description: 'Store currency for revenue, ROAS and spentInStoreCurrency.',
  })
  storeCurrency!: string;

  @ApiProperty({
    type: Object,
    description:
      'Resolved calendar range. from/to are null for all time; days is set only for the legacy days filter.',
    example: {
      days: null,
      from: '2026-12-01',
      to: '2026-12-10',
      timezone: 'UTC',
    },
  })
  period!: {
    days: number | null;
    from: string | null;
    to: string | null;
    timezone: string;
  };
  @ApiProperty({ type: [AdsCampaignCardDto] })
  campaigns!: AdsCampaignCardDto[];
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  dataUpdatedAt!: string | null;
}

const METRIC_KEYS = [
  'linkClicks',
  'spent',
  'results',
  'costPerResult',
  'cpm',
  'frequency',
  'ctr',
  'reach',
  'impressions',
  'conversionRate',
  'roas',
] as const;
export type AdsMetricKey = (typeof METRIC_KEYS)[number];
export { METRIC_KEYS };

export const STATISTICS_PERIODS = [
  'today',
  'week',
  'month',
  'quarter',
  'max',
] as const;
export type AdsStatisticsPeriod = (typeof STATISTICS_PERIODS)[number];

export class AdsStatisticsQueryDto extends AdsDateRangeQueryDto {
  @ApiPropertyOptional({
    enum: STATISTICS_PERIODS,
    default: 'month',
    description:
      'Rolling window ending today in `timezone` (week = 7 days, month = 30, quarter = 90; max = all time). ' +
      'Ignored when from or to is given.',
  })
  @IsOptional()
  @IsIn(STATISTICS_PERIODS)
  period?: AdsStatisticsPeriod;

  @ApiPropertyOptional({ enum: METRIC_KEYS, default: 'spent' })
  @IsOptional()
  @IsIn(METRIC_KEYS)
  metric?: AdsMetricKey;
}

export class AdsPlatformBreakdownDto {
  @ApiProperty({ enum: AdsPlatform }) platform!: AdsPlatform;
  @ApiProperty({ example: 25 }) value!: number;
  @ApiProperty({
    example: 25,
    description:
      "Share of the total. For roas: the platform's share of attributed revenue.",
  })
  sharePercentage!: number;
  @ApiProperty({
    description: 'False when there is no ACTIVE connection for this platform.',
  })
  available!: boolean;
}

export class AdsStatisticsResponseDto {
  @ApiPropertyOptional({
    enum: STATISTICS_PERIODS,
    nullable: true,
    description: 'Null when from/to were given.',
  })
  period!: AdsStatisticsPeriod | null;
  @ApiProperty({
    type: Object,
    example: { from: '2026-11-11', to: '2026-12-10', timezone: 'UTC' },
  })
  range!: { from: string | null; to: string | null; timezone: string };
  @ApiProperty({ enum: METRIC_KEYS }) metric!: AdsMetricKey;
  @ApiProperty({
    example: 'MAD',
    description:
      "Store currency. Money metrics (spent, costPerResult, cpm) are converted to it at each day's rate.",
  })
  currency!: string;
  @ApiProperty({
    example: 100,
    description:
      'Sum over platforms. For roas it is the blended ROAS (all attributed revenue ÷ all spend).',
  })
  total!: number;
  @ApiProperty({
    type: Object,
    isArray: true,
    example: [{ currency: '<ISO-4217>', amount: '0.00' }],
    description:
      'Spend with no exchange rate for its day, left out of money metrics.',
  })
  unconverted!: { currency: string; amount: string }[];
  @ApiProperty({ type: [AdsPlatformBreakdownDto] })
  byPlatform!: AdsPlatformBreakdownDto[];
  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  dataUpdatedAt!: string | null;
}
