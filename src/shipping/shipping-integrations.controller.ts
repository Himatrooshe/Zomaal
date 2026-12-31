import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiCreatedResponse,
  ApiConsumes,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiProduces,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ApiErrorDto } from '../common/dto/api-error.dto';
import {
  ConnectShippingIntegrationDto,
  ShippingIntegrationConnectionResponseDto,
  ShippingIntegrationsResponseDto,
} from './dto/shipping-integration.dto';
import { ShippingIntegrationsService } from './shipping-integrations.service';
import { ShippingIntegrationQueryDto } from './dto/shipping-integration-query.dto';
import {
  CreateShippingCourierSuggestionDto,
  ShippingCourierSuggestionResponseDto,
} from './dto/shipping-courier-suggestion.dto';
import { PermissionGuard } from '../access/permission.guard';
import { RequirePermission } from '../access/require-permission.decorator';
import { PERMISSIONS } from '../access/permissions';
import { CurrentStoreAccess } from '../access/current-store-access.decorator';
import type { StoreAccess } from '../access/store-access.service';
import { assertCanManageCouriers } from './courier-access';

const companyCodes = [
  'sendit',
  'quicklivraison',
  'forcelog',
  'ozoneexpress',
  'ameex',
  'olivraison',
  'cathedis',
  'digylog',
] as const;

@ApiTags('Shipping Integrations')
@ApiBearerAuth()
@ApiConsumes('application/json')
@ApiProduces('application/json')
@UseGuards(JwtAuthGuard, PermissionGuard)
@RequirePermission(PERMISSIONS.ORDERS_VIEW)
@Controller('shipping/integrations')
@ApiUnauthorizedResponse({
  description: 'Missing, invalid, expired, or non-access Zomaal bearer token.',
  type: ApiErrorDto,
})
export class ShippingIntegrationsController {
  constructor(
    private readonly shippingIntegrations: ShippingIntegrationsService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Load the complete shipping integration catalog',
    description:
      'Frontend bootstrap endpoint. Returns one flat list of shipping companies (there is no country step; companies not offered yet are left out unless the store is already connected to them), the active store’s connection state, instructions, and the exact fields needed to build each credentials form. No credential values are ever returned. The frontend can navigate and search the returned catalog locally without additional API calls.',
  })
  @ApiOkResponse({
    description: 'Complete frontend shipping catalog.',
    type: ShippingIntegrationsResponseDto,
  })
  list(
    @CurrentStoreAccess() access: StoreAccess,
    @Query() query: ShippingIntegrationQueryDto,
  ) {
    return this.shippingIntegrations.list(access.storeId, query);
  }

  @Post('suggestions')
  @ApiOperation({
    summary: 'Suggest a shipping courier',
    description:
      'Stores a courier integration request for review. The active store can submit a courier name, optional website, supported country, and notes. This operation does not contact the suggested courier.',
  })
  @ApiBody({ type: CreateShippingCourierSuggestionDto })
  @ApiCreatedResponse({
    description: 'Courier suggestion stored for review.',
    type: ShippingCourierSuggestionResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid courier name, URL, country, or notes.',
    type: ApiErrorDto,
  })
  suggestCourier(
    @CurrentStoreAccess() access: StoreAccess,
    @Body() payload: CreateShippingCourierSuggestionDto,
  ) {
    return this.shippingIntegrations.suggestCourier(access.userId, payload);
  }

  @Post(':companyCode/connection')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({
    summary: 'Connect or replace a shipping company account',
    description:
      'Submit only the credential fields declared in authFields for the selected company. Values marked inputType=secure_text must be masked by the frontend and excluded from logs and analytics. Credentials are validated by the provider before encrypted storage.',
  })
  @ApiParam({
    name: 'companyCode',
    enum: companyCodes,
    example: 'forcelog',
  })
  @ApiBody({
    description:
      'Provider-specific credentials. The companyCode path dropdown and request example dropdown are independent in Swagger UI; select the matching named request example below.',
    schema: {
      oneOf: [
        {
          title: 'Sendit credentials',
          type: 'object',
          required: ['credentials'],
          additionalProperties: false,
          properties: {
            credentials: {
              type: 'object',
              required: ['public_key', 'secret_key'],
              additionalProperties: false,
              properties: {
                public_key: {
                  type: 'string',
                  example: 'sendit-public-key',
                },
                secret_key: {
                  type: 'string',
                  writeOnly: true,
                  example: 'sendit-secret-key',
                },
              },
            },
          },
        },
        {
          title: 'QuickLivraison credentials',
          type: 'object',
          required: ['credentials'],
          additionalProperties: false,
          properties: {
            credentials: {
              type: 'object',
              required: ['apiKey'],
              additionalProperties: false,
              properties: {
                apiKey: {
                  type: 'string',
                  writeOnly: true,
                  example: 'sub_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
                },
              },
            },
          },
        },
        {
          title: 'ForceLog credentials',
          type: 'object',
          required: ['credentials'],
          additionalProperties: false,
          properties: {
            credentials: {
              type: 'object',
              required: ['apiKey'],
              additionalProperties: false,
              properties: {
                apiKey: {
                  type: 'string',
                  writeOnly: true,
                  example: 'your-forcelog-api-key',
                },
              },
            },
          },
        },
        {
          title: 'OzoneExpress credentials',
          type: 'object',
          required: ['credentials'],
          additionalProperties: false,
          properties: {
            credentials: {
              type: 'object',
              required: ['customerId', 'apiKey'],
              additionalProperties: false,
              properties: {
                customerId: { type: 'string', example: '12345' },
                apiKey: {
                  type: 'string',
                  writeOnly: true,
                  example: 'your-ozoneexpress-api-key',
                },
              },
            },
          },
        },
        {
          title: 'Ameex credentials',
          type: 'object',
          required: ['credentials'],
          additionalProperties: false,
          properties: {
            credentials: {
              type: 'object',
              required: ['apiId', 'apiKey'],
              additionalProperties: false,
              properties: {
                apiId: { type: 'string', example: '8024' },
                apiKey: {
                  type: 'string',
                  writeOnly: true,
                  example: 'your-ameex-api-key',
                },
              },
            },
          },
        },
        {
          title: 'Olivraison credentials',
          type: 'object',
          required: ['credentials'],
          additionalProperties: false,
          properties: {
            credentials: {
              type: 'object',
              required: ['apiKey', 'secretKey'],
              additionalProperties: false,
              properties: {
                apiKey: { type: 'string', example: 'your-olivraison-api-key' },
                secretKey: {
                  type: 'string',
                  writeOnly: true,
                  example: 'your-olivraison-secret-key',
                },
              },
            },
          },
        },
        {
          title: 'Cathedis credentials',
          type: 'object',
          required: ['credentials'],
          additionalProperties: false,
          properties: {
            credentials: {
              type: 'object',
              required: ['username', 'password'],
              additionalProperties: false,
              properties: {
                username: { type: 'string', example: 'your-cathedis-username' },
                password: {
                  type: 'string',
                  writeOnly: true,
                  example: 'your-cathedis-password',
                },
              },
            },
          },
        },
        {
          title: 'Digylog credentials',
          type: 'object',
          required: ['credentials'],
          additionalProperties: false,
          properties: {
            credentials: {
              type: 'object',
              required: ['apiKey'],
              additionalProperties: false,
              properties: {
                apiKey: {
                  type: 'string',
                  writeOnly: true,
                  example: 'your-digylog-api-token',
                },
              },
            },
          },
        },
      ],
    },
    examples: {
      sendit: {
        summary: 'Sendit credentials',
        value: {
          credentials: {
            public_key: 'sendit-public-key',
            secret_key: 'sendit-secret-key',
          },
        },
      },
      quicklivraison: {
        summary: 'QuickLivraison credentials',
        value: {
          credentials: {
            apiKey: 'sub_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
          },
        },
      },
      forcelog: {
        summary: 'ForceLog credentials',
        value: {
          credentials: {
            apiKey: 'your-forcelog-api-key',
          },
        },
      },
      ozoneexpress: {
        summary: 'OzoneExpress credentials',
        value: {
          credentials: {
            customerId: '12345',
            apiKey: 'your-ozoneexpress-api-key',
          },
        },
      },
      ameex: {
        summary: 'Ameex credentials',
        value: {
          credentials: {
            apiId: '8024',
            apiKey: 'your-ameex-api-key',
          },
        },
      },
      olivraison: {
        summary: 'Olivraison credentials',
        value: {
          credentials: {
            apiKey: 'your-olivraison-api-key',
            secretKey: 'your-olivraison-secret-key',
          },
        },
      },
      cathedis: {
        summary: 'Cathedis credentials',
        value: {
          credentials: {
            username: 'your-cathedis-username',
            password: 'your-cathedis-password',
          },
        },
      },
      digylog: {
        summary: 'Digylog credentials',
        value: { credentials: { apiKey: 'your-digylog-api-token' } },
      },
    },
  })
  @ApiCreatedResponse({
    description: 'Provider credentials verified and connection saved.',
    type: ShippingIntegrationConnectionResponseDto,
  })
  @ApiBadRequestResponse({
    description:
      'Missing, empty, unexpected, or provider-inappropriate credential field.',
    type: ApiErrorDto,
  })
  @ApiNotFoundResponse({
    description:
      'Unknown shipping company code, or a company not offered yet (`reason: COURIER_NOT_AVAILABLE`; Olivraison, Cathedis and Digylog until switched on).',
    type: ApiErrorDto,
  })
  @ApiBadGatewayResponse({
    description: 'The provider returned an invalid or failed response.',
    type: ApiErrorDto,
  })
  @ApiServiceUnavailableResponse({
    description: 'The provider is unreachable or encryption is unavailable.',
    type: ApiErrorDto,
  })
  @ApiForbiddenResponse({
    description:
      'Only the store owner can connect or disconnect a shipping company (`reason: OWNER_REQUIRED`).',
    type: ApiErrorDto,
  })
  connect(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('companyCode') companyCode: string,
    @Body() payload: ConnectShippingIntegrationDto,
  ) {
    assertCanManageCouriers(access);
    return this.shippingIntegrations.connect(
      access.storeId,
      companyCode,
      payload.credentials,
      access.userId,
    );
  }

  @Delete(':companyCode/connection')
  @RequirePermission(PERMISSIONS.ORDERS_EDIT)
  @ApiOperation({
    summary: 'Disconnect a shipping company account',
    description:
      'Deletes the active store’s encrypted credentials for the selected company. This operation is idempotent.',
  })
  @ApiParam({
    name: 'companyCode',
    enum: companyCodes,
    example: 'forcelog',
  })
  @ApiOkResponse({
    description: 'Shipping company account disconnected.',
    type: ShippingIntegrationConnectionResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Unknown or unsupported shipping company code.',
    type: ApiErrorDto,
  })
  disconnect(
    @CurrentStoreAccess() access: StoreAccess,
    @Param('companyCode') companyCode: string,
  ) {
    assertCanManageCouriers(access);
    return this.shippingIntegrations.disconnect(access.storeId, companyCode);
  }
}
