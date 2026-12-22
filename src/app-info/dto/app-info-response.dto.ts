import { ApiProperty } from '@nestjs/swagger';

export class AppInfoResponseDto {
  @ApiProperty({ example: 'Zomaal' })
  appName: string;

  @ApiProperty({
    description: 'App build / marketing version shown on About this App.',
    example: '1.0.0',
  })
  version: string;

  @ApiProperty({
    description: 'Public Privacy Policy URL. Null until configured.',
    example: 'https://zomaal.com/privacy',
    nullable: true,
    type: String,
  })
  privacyPolicyUrl: string | null;

  @ApiProperty({
    description: 'Public About this App URL. Null until configured.',
    example: 'https://zomaal.com/about',
    nullable: true,
    type: String,
  })
  aboutUrl: string | null;

  @ApiProperty({
    description: 'Public Terms of Service URL. Null until configured.',
    example: 'https://zomaal.com/terms',
    nullable: true,
    type: String,
  })
  termsOfServiceUrl: string | null;

  @ApiProperty({
    description: 'Support contact email. Null until configured.',
    example: 'support@example.com',
    nullable: true,
    type: String,
  })
  supportEmail: string | null;

  @ApiProperty({
    description:
      'Support phone number (E.164). Null until configured; hide the row then.',
    example: '+00000000000',
    nullable: true,
    type: String,
  })
  supportPhone: string | null;

  @ApiProperty({
    description:
      'Support WhatsApp number (E.164) for a wa.me link. Null until configured.',
    example: '+00000000000',
    nullable: true,
    type: String,
  })
  supportWhatsApp: string | null;

  @ApiProperty({
    description: 'Public Help Center URL. Null until configured.',
    example: 'https://example.com/help',
    nullable: true,
    type: String,
  })
  helpCenterUrl: string | null;

  @ApiProperty({
    description:
      'Public account/data deletion instructions URL. Null until configured.',
    example: 'https://example.com/data-deletion/',
    nullable: true,
    type: String,
  })
  dataDeletionUrl: string | null;

  @ApiProperty({
    description:
      'Short About this App text, shown as is. Null until configured; the app should not ship its own copy.',
    example: 'About text configured by Zomaal.',
    nullable: true,
    type: String,
  })
  aboutText: string | null;
}
