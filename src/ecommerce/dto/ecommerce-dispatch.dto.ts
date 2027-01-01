import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsObject } from 'class-validator';

export enum ShippingProvider {
  SENDIT = 'SENDIT',
  QUICKLIVRAISON = 'QUICKLIVRAISON',
  FORCELOG = 'FORCELOG',
  OZONEEXPRESS = 'OZONEEXPRESS',
  OLIVRAISON = 'OLIVRAISON',
  CATHEDIS = 'CATHEDIS',
  DIGYLOG = 'DIGYLOG',
}

export class EcommerceDispatchDto {
  @ApiProperty({
    enum: ShippingProvider,
    description: 'Courier to dispatch to',
  })
  @IsEnum(ShippingProvider)
  provider: ShippingProvider;

  @ApiPropertyOptional({
    description:
      'Courier routing options. Sendit requires pickupDistrictId and destinationDistrictId. QuickLivraison requires destinationDistrictId. ForceLog, Olivraison, Cathedis and Digylog accept destinationCity when the source order city is not the courier city name. OzoneExpress needs a city ID: send the ID from GET /shipping/ozoneexpress/cities as destinationCity. Without it, the order city is used only if it is exactly one name in that list (ignoring case and accents); otherwise the answer is 400, or 503 if the list cannot be loaded. Cathedis also accepts destinationSector (default Autre) and rangeWeight (Entre 1.2 Kg et 5 Kg, Entre 6Kg et 10Kg or Entre 11Kg et 29Kg). Digylog uses the default network and store of the account unless digylogNetwork or digylogStore (ID or name) is given; if it has several and no default, the 400 answer lists them in choices. allowOpen, allowTry and fragile are optional booleans.',
    example: {
      pickupDistrictId: 1,
      destinationDistrictId: 58,
      destinationCity: 'Casablanca',
      allowOpen: false,
      allowTry: false,
    },
  })
  @IsObject()
  options: Record<string, unknown>;
}

export class EcommerceDispatchResponseDto {
  @ApiProperty({ description: 'Tracking number returned by the provider' })
  trackingNumber: string;

  @ApiProperty({ description: 'Status of the dispatch' })
  status: string;

  @ApiProperty({ enum: ShippingProvider })
  provider: ShippingProvider;

  @ApiProperty({ description: 'Stable Zomaal merchant parcel reference' })
  merchantTracking: string;
}
