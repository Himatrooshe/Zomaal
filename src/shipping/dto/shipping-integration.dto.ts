import { Type } from 'class-transformer';
import {
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export type ShippingCompanyCode =
  | 'sendit'
  | 'quicklivraison'
  | 'forcelog'
  | 'ozoneexpress'
  | 'ameex'
  | 'olivraison'
  | 'cathedis'
  | 'digylog';

export const SHIPPING_COMPANY_CODES: ShippingCompanyCode[] = [
  'sendit',
  'quicklivraison',
  'forcelog',
  'ozoneexpress',
  'ameex',
  'olivraison',
  'cathedis',
  'digylog',
];

export class ShippingIntegrationCredentialsDto {
  @ApiPropertyOptional({
    description: 'Sendit public key.',
    example: 'sendit-public-key',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  public_key?: string;

  @ApiPropertyOptional({
    description: 'Sendit secret key.',
    example: 'sendit-secret-key',
    writeOnly: true,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  secret_key?: string;

  @ApiPropertyOptional({
    description: 'OzoneExpress customer identifier.',
    example: '12345',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  customerId?: string;

  @ApiPropertyOptional({
    description:
      'QuickLivraison, ForceLog, OzoneExpress, Ameex or Olivraison API key, or Digylog API token.',
    example: 'provider-api-key',
    writeOnly: true,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  apiKey?: string;

  @ApiPropertyOptional({ description: 'Ameex API ID.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  apiId?: string;

  @ApiPropertyOptional({
    description: 'Olivraison secret key.',
    example: 'provider-secret-key',
    writeOnly: true,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  secretKey?: string;

  @ApiPropertyOptional({
    description: 'Cathedis account username.',
    example: 'provider-username',
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  username?: string;

  @ApiPropertyOptional({
    description: 'Cathedis account password.',
    example: 'provider-password',
    writeOnly: true,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  password?: string;
}

export class ConnectShippingIntegrationDto {
  @ApiProperty({
    description:
      'Provider-specific credential object. Use only the fields returned in authFields for the selected company.',
    type: ShippingIntegrationCredentialsDto,
  })
  @IsObject()
  @ValidateNested()
  @Type(() => ShippingIntegrationCredentialsDto)
  credentials: ShippingIntegrationCredentialsDto;
}

export class ShippingAuthFieldDto {
  @ApiProperty({ example: 'apiKey' })
  key: string;

  @ApiProperty({ example: 'API key' })
  label: string;

  @ApiProperty({ example: 'Enter your API key' })
  placeholder: string;

  @ApiProperty({ enum: ['text', 'secure_text'], example: 'secure_text' })
  inputType: 'text' | 'secure_text';

  @ApiProperty({ example: true })
  required: boolean;

  @ApiProperty({
    description:
      'When true, the frontend should mask the value and must not persist it in logs or analytics.',
    example: true,
  })
  sensitive: boolean;
}

export class ShippingCompanyDto {
  @ApiProperty({
    enum: SHIPPING_COMPANY_CODES,
    example: 'forcelog',
  })
  code: ShippingCompanyCode;

  @ApiProperty({ example: 'ForceLog' })
  name: string;

  @ApiProperty({ example: 'Moroccan delivery and COD service' })
  description: string;

  @ApiProperty({ nullable: true, type: String, example: null })
  logoUrl: string | null;

  @ApiProperty({ enum: ['available'], example: 'available' })
  status: 'available';

  @ApiProperty({ example: false })
  connected: boolean;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    example: null,
  })
  connectedAt: string | null;

  @ApiProperty({ example: 'Enter the API key from your ForceLog account.' })
  instructions: string;

  @ApiProperty({ type: [ShippingAuthFieldDto] })
  authFields: ShippingAuthFieldDto[];

  @ApiProperty({
    description:
      'Whether this provider currently has local shipment analytics implemented.',
    example: true,
  })
  analyticsAvailable: boolean;

  @ApiProperty({ example: 1842 })
  totalShipments: number;

  @ApiProperty({ example: 120 })
  activeShipments: number;

  @ApiPropertyOptional({ nullable: true, format: 'date-time' })
  dataUpdatedAt: string | null;
}

export class ShippingIntegrationsResponseDto {
  @ApiProperty({
    example: {
      connectedCouriers: 2,
      totalShipments: 1942,
      activeShipments: 140,
    },
  })
  summary: {
    connectedCouriers: number;
    totalShipments: number;
    activeShipments: number;
  };

  @ApiProperty({
    type: [ShippingCompanyDto],
    description:
      'Every supported shipping company, as one list. There is no country step.',
  })
  companies: ShippingCompanyDto[];
}

export class ShippingIntegrationConnectionResponseDto {
  @ApiProperty({
    enum: SHIPPING_COMPANY_CODES,
    example: 'forcelog',
  })
  companyCode: ShippingCompanyCode;

  @ApiProperty({ example: true })
  connected: boolean;

  @ApiProperty({
    nullable: true,
    type: String,
    format: 'date-time',
    example: '2026-07-16T10:30:00.000Z',
  })
  connectedAt: string | null;

  @ApiProperty({ example: 'ForceLog account is connected' })
  message: string;
}
