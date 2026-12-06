import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class MetaConversionEventTogglesDto {
  @ApiProperty({
    description: 'Send an event when a customer places an order.',
  })
  orderPlaced!: boolean;

  @ApiProperty({
    description:
      'Send an event when the order is confirmed (handed to a courier).',
  })
  orderConfirmed!: boolean;

  @ApiProperty({
    description:
      'Send a Purchase event when the courier reports the order delivered.',
  })
  orderDelivered!: boolean;

  @ApiProperty({
    description:
      'Send an event when the order is cancelled or refused at delivery.',
  })
  orderCancelled!: boolean;
}

export class MetaConversionTrackingDto {
  @ApiProperty({
    description:
      'false when no pixel is configured. Every other field is then null or defaults.',
  })
  configured!: boolean;

  @ApiProperty({
    description:
      'true when configured, at least one event is enabled and the saved credentials have not been rejected by Meta.',
  })
  active!: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Meta pixel (dataset) id.',
  })
  pixelId!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Pixel name as reported by Meta when the settings were saved.',
  })
  pixelName!: string | null;

  @ApiProperty({
    description:
      'Whether an access token is stored. The token itself is never returned.',
  })
  hasAccessToken!: boolean;

  @ApiProperty({ type: MetaConversionEventTogglesDto })
  events!: MetaConversionEventTogglesDto;

  @ApiPropertyOptional({
    nullable: true,
    format: 'date-time',
    description: 'Orders processed before this instant are never reported.',
  })
  trackingStartedAt!: string | null;

  @ApiPropertyOptional({ nullable: true, format: 'date-time' })
  lastSentAt!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Last delivery error from Meta. Non-null with active=false means the merchant must re-enter the access token.',
  })
  lastError!: string | null;

  @ApiProperty({ description: 'Events waiting to be sent to Meta.' })
  pendingEvents!: number;
}

export class UpdateMetaConversionTrackingDto {
  @ApiProperty({
    description: 'Meta pixel (dataset) id from Events Manager.',
    example: '<pixel-id>',
  })
  @IsString()
  @Matches(/^\d{5,30}$/, { message: 'pixelId must contain digits only' })
  pixelId!: string;

  @ApiPropertyOptional({
    description:
      'Conversions API access token from Events Manager. Required the first time and whenever pixelId changes; omit to keep the stored token.',
    example: '<conversions-api-access-token>',
  })
  @IsOptional()
  @IsString()
  @MinLength(20)
  @MaxLength(1024)
  accessToken?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  orderPlaced?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  orderConfirmed?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  orderDelivered?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  orderCancelled?: boolean;
}

export interface ScheduledMetaConversionsResponse {
  storesProcessed: number;
  eventsQueued: number;
  eventsSent: number;
  eventsSkipped: number;
  eventsFailed: number;
}
