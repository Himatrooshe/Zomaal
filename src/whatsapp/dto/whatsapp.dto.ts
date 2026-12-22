import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AdsPlatform,
  WhatsAppBalanceEntryType,
  WhatsAppConnectionStatus,
  WhatsAppMessageKind,
  WhatsAppMessageStatus,
} from '@prisma/client';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsTimeZone,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  MAX_DELAY_MINUTES,
  WHATSAPP_LANGUAGES,
  WHATSAPP_TRIGGERS,
  WhatsAppTemplateStatus,
  type WhatsAppLanguage,
} from '../whatsapp.constants';

const TEMPLATE_STATUSES = Object.values(WhatsAppTemplateStatus);

// ---------- requests ----------

export class ConnectWhatsAppDto {
  @ApiProperty({
    description:
      'One-time `code` from the Embedded Signup FB.login response (response_type=code).',
    example: 'your-embedded-signup-code',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  code!: string;

  @ApiProperty({
    description: '`waba_id` from the WA_EMBEDDED_SIGNUP FINISH message event.',
    example: '100000000000000',
  })
  @IsString()
  @Matches(/^\d{5,30}$/, { message: 'wabaId must be a numeric Meta id' })
  wabaId!: string;

  @ApiProperty({
    description:
      '`phone_number_id` from the WA_EMBEDDED_SIGNUP FINISH message event.',
    example: '100000000000001',
  })
  @IsString()
  @Matches(/^\d{5,30}$/, {
    message: 'phoneNumberId must be a numeric Meta id',
  })
  phoneNumberId!: string;

  @ApiPropertyOptional({
    enum: WHATSAPP_LANGUAGES,
    description: 'Language of customer messages. Defaults to fr.',
  })
  @IsOptional()
  @IsIn(WHATSAPP_LANGUAGES)
  language?: WhatsAppLanguage;
}

export class UpdateWhatsAppConnectionDto {
  @ApiProperty({ enum: WHATSAPP_LANGUAGES })
  @IsIn(WHATSAPP_LANGUAGES)
  language!: WhatsAppLanguage;
}

export class UpdateStatusSettingDto {
  @ApiPropertyOptional({ description: 'Send this message automatically.' })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: MAX_DELAY_MINUTES,
    description:
      'Minutes to wait after the courier status changes. If the parcel moves on before then, the message is skipped.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_DELAY_MINUTES)
  delayMinutes?: number;
}

export class UpdateCampaignLaunchDto {
  @ApiProperty({
    description:
      'Send the owner a WhatsApp alert when the ads sync finds a new campaign.',
  })
  @IsBoolean()
  enabled!: boolean;
}

export class WhatsAppMessagesQueryDto {
  @ApiPropertyOptional({ enum: WhatsAppMessageStatus })
  @IsOptional()
  @IsEnum(WhatsAppMessageStatus)
  status?: WhatsAppMessageStatus;

  @ApiPropertyOptional({
    enum: WhatsAppMessageKind,
    description:
      'SHIPMENT_STATUS: customer courier updates. CAMPAIGN_LAUNCH: owner alerts for new ad campaigns.',
  })
  @IsOptional()
  @IsEnum(WhatsAppMessageKind)
  kind?: WhatsAppMessageKind;

  @ApiPropertyOptional({ enum: WHATSAPP_TRIGGERS })
  @IsOptional()
  @IsIn(WHATSAPP_TRIGGERS)
  trigger?: string;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Transform(({ value }) => parseInt(value, 10))
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Transform(({ value }) => parseInt(value, 10))
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class WhatsAppRangeQueryDto {
  @ApiPropertyOptional({
    description:
      'Start of the date filter. YYYY-MM-DD is a calendar day in `timezone` (inclusive); a full ISO 8601 timestamp is used as is (inclusive).',
    example: '2026-01-01',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({
    description:
      'End of the date filter. YYYY-MM-DD is a calendar day in `timezone` (inclusive, the whole day); a full ISO 8601 timestamp is exclusive.',
    example: '2026-01-31',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @ApiPropertyOptional({
    default: 'UTC',
    description:
      'Phone IANA timezone. Sets calendar-day boundaries for date-only `from`/`to`, "today" and the daily buckets.',
    example: 'UTC',
  })
  @IsOptional()
  @IsTimeZone()
  timezone?: string;
}

export class WhatsAppDashboardQueryDto extends WhatsAppRangeQueryDto {}

export class WhatsAppAnalyticsQueryDto extends WhatsAppRangeQueryDto {}

export class PageQueryDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Transform(({ value }) => parseInt(value, 10))
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Transform(({ value }) => parseInt(value, 10))
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class SetWhatsAppPricingDto {
  @ApiProperty({
    description: 'Zomaal fee per sent message, at most 2 decimals.',
    example: '0.50',
  })
  @IsString()
  @Matches(/^\d+(\.\d{1,2})?$/, {
    message: 'pricePerMessage must be a positive amount with up to 2 decimals',
  })
  pricePerMessage!: string;
}

export class AdminWhatsAppCreditDto {
  @ApiProperty({
    enum: ['TOP_UP', 'ADJUSTMENT'],
    description:
      'TOP_UP adds paid credit. ADJUSTMENT corrects the balance and may be negative.',
  })
  @IsIn(['TOP_UP', 'ADJUSTMENT'])
  type!: 'TOP_UP' | 'ADJUSTMENT';

  @ApiProperty({
    description: "Amount in the store's base currency, up to 2 decimals.",
    example: '100.00',
  })
  @IsString()
  @Matches(/^-?\d+(\.\d{1,2})?$/, {
    message: 'amount must be a number with up to 2 decimals',
  })
  amount!: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;

  @ApiProperty({
    description:
      'Client-generated key (e.g. a UUID). Retrying with the same key never credits twice.',
    example: 'c0a8012e-7f3b-4f43-9d1e-2b8f5e6a9c10',
  })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{8,100}$/, {
    message: 'idempotencyKey must be 8-100 letters, digits, - or _',
  })
  idempotencyKey!: string;
}

// ---------- responses ----------

export class WhatsAppConfigResponseDto {
  @ApiProperty() enabled!: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Meta app id for FB.init.',
  })
  appId!: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Embedded Signup configuration id for FB.login config_id.',
  })
  configId!: string | null;
  @ApiProperty({ example: 'v21.0' }) graphApiVersion!: string;
  // TEMPORARY — remove with src/whatsapp/mock/ once Meta access is live.
  @ApiPropertyOptional({
    description:
      'TEMPORARY. Present (true) only while the server runs with WHATSAPP_MOCK_DATA=true: every /whatsapp/* response is static preview data (also flagged by the X-Zomaal-Mock-Data header). Skip the Meta popup and call POST /whatsapp/connect with any code and any numeric wabaId / phoneNumberId.',
  })
  mock?: boolean;
}

export class WhatsAppConnectionDetailDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: WhatsAppConnectionStatus })
  status!: WhatsAppConnectionStatus;
  @ApiProperty() wabaId!: string;
  @ApiProperty() phoneNumberId!: string;
  @ApiProperty({ nullable: true, type: String }) displayPhoneNumber!:
    | string
    | null;
  @ApiProperty({ nullable: true, type: String }) verifiedName!: string | null;
  @ApiProperty({ enum: WHATSAPP_LANGUAGES }) language!: string;
  @ApiProperty({ nullable: true, type: String }) lastError!: string | null;
  @ApiProperty() connectedAt!: string;
  @ApiProperty({ nullable: true, type: String }) disconnectedAt!: string | null;
}

export class TemplateProvisionSummaryDto {
  @ApiProperty() total!: number;
  @ApiProperty({ description: 'Newly sent to Meta for approval.' })
  submitted!: number;
  @ApiProperty({
    description: 'Meta refused the submission; see templates list.',
  })
  failed!: number;
}

export class WhatsAppConnectionResponseDto {
  @ApiProperty({ description: 'True only while the connection is ACTIVE.' })
  connected!: boolean;
  @ApiProperty({ type: WhatsAppConnectionDetailDto, nullable: true })
  connection!: WhatsAppConnectionDetailDto | null;
}

export class WhatsAppConnectResponseDto extends WhatsAppConnectionResponseDto {
  @ApiProperty({
    type: TemplateProvisionSummaryDto,
    nullable: true,
    description:
      'Null when Meta could not be reached; retry with POST /whatsapp/templates/sync.',
  })
  templates!: TemplateProvisionSummaryDto | null;
}

export class WhatsAppDisconnectResponseDto {
  @ApiProperty() disconnected!: boolean;
  @ApiProperty({ description: 'Scheduled messages that were cancelled.' })
  cancelledMessages!: number;
}

export class WhatsAppStatusSettingDto {
  @ApiProperty({ enum: WHATSAPP_TRIGGERS }) trigger!: string;
  @ApiProperty({
    description:
      'Name to show for this status, e.g. "Order Received" for PICKED_UP.',
  })
  label!: string;
  @ApiProperty() enabled!: boolean;
  @ApiProperty() delayMinutes!: number;
  @ApiProperty() templateName!: string;
  @ApiProperty({
    enum: TEMPLATE_STATUSES,
    description: 'Messages are only sent once Meta has APPROVED the template.',
  })
  templateStatus!: string;
  @ApiProperty({
    description:
      'Template text with {{1}} customer name, {{2}} order number, {{3}} store name.',
  })
  body!: string;
}

export class WhatsAppCampaignLaunchSettingDto {
  @ApiProperty() enabled!: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'When alerts were turned on. Only campaigns found after this are announced.',
  })
  enabledAt!: string | null;
  @ApiProperty({
    description:
      "False when the owner's account phone is missing, invalid or the same as the connected WhatsApp number; alerts are then skipped.",
  })
  recipientConfigured!: boolean;
  @ApiProperty({
    type: [String],
    example: ['campaign_name', 'ad_platform', 'store_name'],
  })
  variables!: string[];
  @ApiProperty() templateName!: string;
  @ApiProperty({
    enum: TEMPLATE_STATUSES,
    description: 'Alerts are only sent once Meta has APPROVED the template.',
  })
  templateStatus!: string;
  @ApiProperty({
    description:
      'Template text with {{1}} campaign name, {{2}} ad platform, {{3}} store name.',
  })
  body!: string;
}

export class WhatsAppStatusSettingsResponseDto {
  @ApiProperty({ enum: WHATSAPP_LANGUAGES }) language!: string;
  @ApiProperty({
    type: [String],
    example: ['customer_name', 'order_number', 'store_name'],
  })
  variables!: string[];
  @ApiProperty({
    type: WhatsAppCampaignLaunchSettingDto,
    description:
      'Campaign Notification → Campaign Launch (for the store owner). Each alert is charged like any other message.',
  })
  campaignLaunch!: WhatsAppCampaignLaunchSettingDto;
  @ApiProperty({
    type: [WhatsAppStatusSettingDto],
    description: 'Shipment Status rows, in display order.',
  })
  data!: WhatsAppStatusSettingDto[];
}

export class WhatsAppTemplateDto {
  @ApiProperty({ enum: WhatsAppMessageKind }) kind!: WhatsAppMessageKind;
  @ApiProperty({
    enum: WHATSAPP_TRIGGERS,
    nullable: true,
    type: String,
    description: 'Null for CAMPAIGN_LAUNCH.',
  })
  trigger!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: WHATSAPP_LANGUAGES }) language!: string;
  @ApiProperty() body!: string;
  @ApiProperty({ enum: TEMPLATE_STATUSES }) status!: string;
  @ApiProperty({ nullable: true, type: String }) rejectedReason!: string | null;
  @ApiProperty({ nullable: true, type: String }) updatedAt!: string | null;
}

export class WhatsAppTemplatesResponseDto {
  @ApiProperty({ type: [String] }) variables!: string[];
  @ApiProperty({ type: [WhatsAppTemplateDto] }) data!: WhatsAppTemplateDto[];
}

export class WhatsAppTodayDto {
  @ApiProperty() sent!: number;
  @ApiProperty() delivered!: number;
  @ApiProperty() read!: number;
  @ApiProperty() failed!: number;
  @ApiProperty({ example: '0.00' }) cost!: string;
}

export class WhatsAppPeriodDto extends WhatsAppTodayDto {
  @ApiProperty({ description: 'Inclusive start (ISO 8601).' }) from!: string;
  @ApiProperty({ description: 'Exclusive end (ISO 8601).' }) to!: string;
  @ApiProperty({ example: 'UTC' }) timezone!: string;
  @ApiProperty() skipped!: number;
}

export class WhatsAppDashboardResponseDto {
  @ApiProperty({ enum: WhatsAppConnectionStatus, nullable: true })
  connectionStatus!: WhatsAppConnectionStatus | null;
  @ApiProperty() connected!: boolean;
  @ApiProperty({ example: '0.00' }) balance!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Null until Zomaal sets a price for this currency.',
  })
  pricePerMessage!: string | null;
  @ApiProperty({ nullable: true, type: Number })
  messagesRemaining!: number | null;
  @ApiProperty() lowBalance!: boolean;
  @ApiProperty({ description: 'Messages waiting for their delay.' })
  scheduled!: number;
  @ApiProperty({
    type: WhatsAppTodayDto,
    description: 'The current calendar day in `timezone` (UTC by default).',
  })
  today!: WhatsAppTodayDto;
  @ApiProperty({
    type: WhatsAppPeriodDto,
    description:
      'Counts for the date filter (`from`/`to`); today when no dates are sent.',
  })
  period!: WhatsAppPeriodDto;
}

class PageMetaDto {
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
  @ApiProperty() totalPages!: number;
}

class WhatsAppMessageOrderDto {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true, type: String }) orderName!: string | null;
}

class WhatsAppMessageCampaignDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: AdsPlatform }) platform!: AdsPlatform;
}

export class WhatsAppMessageDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: WhatsAppMessageKind }) kind!: WhatsAppMessageKind;
  @ApiProperty({
    enum: WHATSAPP_TRIGGERS,
    nullable: true,
    type: String,
    description: 'Courier status; null for CAMPAIGN_LAUNCH messages.',
  })
  trigger!: string | null;
  @ApiProperty({ enum: WhatsAppMessageStatus }) status!: WhatsAppMessageStatus;
  @ApiProperty({ nullable: true, type: String }) recipientPhone!: string | null;
  @ApiProperty() templateName!: string;
  @ApiProperty() language!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Rendered message text.',
  })
  text!: string | null;
  @ApiProperty({ type: WhatsAppMessageOrderDto, nullable: true })
  order!: WhatsAppMessageOrderDto | null;
  @ApiProperty({
    type: WhatsAppMessageCampaignDto,
    nullable: true,
    description: 'The new campaign a CAMPAIGN_LAUNCH alert is about.',
  })
  campaign!: WhatsAppMessageCampaignDto | null;
  @ApiProperty({ nullable: true, type: String }) cost!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'e.g. INSUFFICIENT_BALANCE, STATUS_CHANGED, NO_VALID_PHONE, TEMPLATE_NOT_APPROVED, OWNER_PHONE_MISSING, SENDER_IS_RECIPIENT, or a Meta error code.',
  })
  errorCode!: string | null;
  @ApiProperty({ nullable: true, type: String }) errorMessage!: string | null;
  @ApiProperty() sendAfter!: string;
  @ApiProperty({ nullable: true, type: String }) sentAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) deliveredAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) readAt!: string | null;
  @ApiProperty({ nullable: true, type: String }) failedAt!: string | null;
  @ApiProperty() createdAt!: string;
}

export class WhatsAppMessagesResponseDto {
  @ApiProperty({ type: [WhatsAppMessageDto] }) data!: WhatsAppMessageDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

class AnalyticsTotalsDto extends WhatsAppTodayDto {
  @ApiProperty() skipped!: number;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Percent, 1 decimal.',
  })
  deliveryRate!: number | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Percent, 1 decimal.',
  })
  readRate!: number | null;
}

class AnalyticsOutcomeDto {
  @ApiProperty() sent!: number;
  @ApiProperty() delivered!: number;
  @ApiProperty() failed!: number;
  @ApiProperty() skipped!: number;
}

class AnalyticsTriggerDto extends AnalyticsOutcomeDto {
  @ApiProperty({ enum: WHATSAPP_TRIGGERS }) trigger!: string;
}

class AnalyticsDayDto {
  @ApiProperty({ example: '2026-10-18' }) date!: string;
  @ApiProperty() sent!: number;
  @ApiProperty() delivered!: number;
  @ApiProperty() failed!: number;
  @ApiProperty({ example: '0.00' }) cost!: string;
}

export class WhatsAppAnalyticsResponseDto {
  @ApiProperty({ description: 'Inclusive start (ISO 8601).' }) from!: string;
  @ApiProperty({ description: 'Exclusive end (ISO 8601).' }) to!: string;
  @ApiProperty({ example: 'UTC' }) timezone!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({
    type: AnalyticsTotalsDto,
    description:
      'All messages, including campaign launch alerts. `cost` is the balance used.',
  })
  totals!: AnalyticsTotalsDto;
  @ApiProperty({
    type: [AnalyticsTriggerDto],
    description: 'Customer shipment status messages per courier status.',
  })
  byTrigger!: AnalyticsTriggerDto[];
  @ApiProperty({
    type: AnalyticsOutcomeDto,
    description: 'Owner alerts for new ad campaigns.',
  })
  campaignLaunch!: AnalyticsOutcomeDto;
  @ApiProperty({
    type: [AnalyticsDayDto],
    deprecated: true,
    description:
      'Per calendar day in `timezone`. The app no longer shows the Message volume chart; kept for older clients.',
  })
  daily!: AnalyticsDayDto[];
}

export class WhatsAppBalanceEntryDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: WhatsAppBalanceEntryType })
  type!: WhatsAppBalanceEntryType;
  @ApiProperty({
    description: 'Signed: negative for message charges.',
    example: '0.00',
  })
  amount!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ nullable: true, type: String }) note!: string | null;
  @ApiProperty({ nullable: true, type: String }) messageId!: string | null;
  @ApiProperty() createdAt!: string;
}

export class WhatsAppBalanceHistoryResponseDto {
  @ApiProperty({ example: '0.00' }) balance!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ type: [WhatsAppBalanceEntryDto] })
  data!: WhatsAppBalanceEntryDto[];
  @ApiProperty({ type: PageMetaDto }) meta!: PageMetaDto;
}

export class WhatsAppPricingDto {
  @ApiProperty({ example: 'MAD' }) currency!: string;
  @ApiProperty({ example: '0.00' }) pricePerMessage!: string;
  @ApiProperty() updatedAt!: string;
}

export class AdminWhatsAppCreditResponseDto {
  @ApiProperty({ type: WhatsAppBalanceEntryDto })
  entry!: WhatsAppBalanceEntryDto;
  @ApiProperty({ example: '0.00' }) balance!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({
    description: 'True when this idempotencyKey was already used.',
  })
  replayed!: boolean;
}
